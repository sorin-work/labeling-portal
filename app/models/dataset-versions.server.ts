import { createHash } from 'node:crypto';

import { Prisma, type DatasetVersion, type Project } from '@prisma/client';

import type { Answer } from '~/domain/answers';
import {
  DATASET_PARTS,
  DEFAULT_SHARES,
  describeShares,
  finishedOnly,
  partOf,
  pointsOf,
  readShares,
  sameShares,
  type DatasetChange,
  type DatasetPart,
  type KeptAnnotation,
  type ResultFacts,
  type Shares,
} from '~/domain/dataset-versions';
import { finalLabel, type ExportTask } from '~/domain/export';
import { labelText } from '~/domain/label-tree';
import {
  filterParams,
  filterParts,
  isFiltered,
  readTaskView,
  type TaskFilter,
} from '~/domain/task-filters';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { REVIEW_BADGES, TASK_STATUS_BADGES } from '~/lib/format';
import { notFound } from '~/lib/http';
import { enqueueJob, type JobHandler, type JobRun } from '~/lib/jobs.server';
import { paginate, readPage } from '~/lib/pagination';
import { can } from '~/lib/permissions';

import { logActivity } from './activity.server';
import {
  countExportSelection,
  countExportTasks,
  exportTasks,
  type ExportOptions,
} from './export.server';
import { runFilterWords } from './model-runs.server';
import { projectSchema } from './projects.server';

/**
 * Versions of a dataset. A version is made by a job in one read of the
 * database (`makeVersion`), and after that nothing here or anywhere writes to
 * its contents; triggers refuse it. What it holds:
 *
 * - `DatasetItem`, one per task: its number, its point in the split and a
 *   pointer to its result;
 * - `DatasetResult`, once per task and distinct result;
 * - `DatasetAnswer`, once per distinct answer of the project.
 *
 * The task's own data is not copied. A deleted task takes its results along
 * and leaves its items, which are the gaps a version names. Answers that no
 * result points at any more are removed by the sweep.
 *
 * Locks: writing a page and sweeping exclude each other through an advisory
 * lock per project (`contentLock`), so an answer never goes while a page is
 * about to point at it. The order is the job's row, that lock, the version's
 * row, then answers and results in the order of their keys. Tasks are only
 * locked `FOR KEY SHARE`, which no claim or submission waits for.
 */

type Tx = Prisma.TransactionClient;

export const DATASET_JOB = 'dataset-version';
export const DATASET_SWEEP_JOB = 'dataset-sweep';

/** Tasks written in one transaction. */
const PAGE = 500;
/** How long the one read behind a version may take: a project of 40,000 tasks needs seconds. */
const READ_TIMEOUT_MS = 30 * 60_000;
const WRITE_TIMEOUT_MS = 2 * 60_000;

// Hashes ----------------------------------------------------------------------

/**
 * The point of a task in the split, 0 to 99: the first eight hex digits of the
 * SHA-256 of its external id, or of its own id when it has none, modulo 100.
 * The external id comes first so that a task that is imported again, or into
 * another project, stays in its part. Fixed for good: `docs/import-export.md`
 * tells people how to work it out themselves.
 */
export function splitPoint(task: { id: string; externalId: string | null }): number {
  const hash = createHash('sha256')
    .update(task.externalId || task.id)
    .digest('hex');
  return parseInt(hash.slice(0, 8), 16) % 100;
}

/**
 * The key of something by its content: half a SHA-256, as a uuid. What goes in
 * was read from jsonb columns, which keep the keys of an object in one order,
 * so equal answers give equal text.
 */
function contentKey(value: unknown): string {
  const hash = createHash('sha256').update(JSON.stringify(value)).digest('hex');
  return [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20)]
    .concat(hash.slice(20, 32))
    .join('-');
}

// Making one ------------------------------------------------------------------

/** The filter in words, with the names as they are now. Finished tasks are a given, unless asked. */
export async function filterInWords(
  project: Pick<Project, 'id' | 'schema'>,
  filter: TaskFilter,
  { withStatus = false } = {},
): Promise<string> {
  const [batches, people, run] = await Promise.all([
    prisma.batch.findMany({
      where: { projectId: project.id, id: { in: filter.batches } },
      select: { id: true, name: true },
    }),
    prisma.user.findMany({
      where: {
        id: { in: filter.annotators },
        assignments: { some: { projectId: project.id } },
      },
      select: { id: true, name: true },
    }),
    filter.run ? runFilterWords(project, filter.run) : null,
  ]);
  const schema = projectSchema(project);
  const nameIn = (list: Array<{ id: string; name: string }>) => (id: string) =>
    list.find((entry) => entry.id === id)?.name ?? 'one that is not in this project';
  return filterParts(withStatus ? filter : { ...filter, status: [] }, {
    batch: nameIn(batches),
    annotator: nameIn(people),
    status: (status) => TASK_STATUS_BADGES[status].label,
    review: (status) => REVIEW_BADGES[status].label,
    run,
    label: (id) => ('labels' in schema ? labelText(schema.labels, id) : id),
  })
    .map((part) => part.label)
    .join('; ');
}

/** The filter of a version from its stored address, narrowed to finished tasks. */
function selectionOf(query: string): ExportOptions['selection'] {
  if (!query) return null;
  const filter = finishedOnly(readTaskView(new URLSearchParams(query)).filter);
  if (!filter) throw new Error('The filter of this version leaves out finished tasks.');
  return { kind: 'filter', filter };
}

const countFor = (project: Project, query: string, db: typeof prisma | Tx = prisma) => {
  const selection = selectionOf(query);
  return selection
    ? countExportSelection(project, selection, db)
    : countExportTasks(project, 'complete', null, db);
};

/** The address of a filter without the status, which is always "finished". */
const queryOf = (filter: TaskFilter) => filterParams({ ...filter, status: [] }).toString();

/** What the form shows: how many finished tasks a version would take now, and the filter in words. */
export async function versionPlan(project: Project, filter: TaskFilter) {
  if (!isFiltered(filter)) return { tasks: await countFor(project, ''), filter: '' };
  const [tasks, text] = await Promise.all([
    finishedOnly(filter) ? countFor(project, queryOf(filter)) : 0,
    filterInWords(project, filter),
  ]);
  return { tasks, filter: text };
}

/**
 * The shares of a project: those of its versions, which all have the same.
 * Null while there is no version, or none any more: then they can be chosen.
 */
export async function fixedShares(
  projectId: string,
  db: typeof prisma | Tx = prisma,
): Promise<{ shares: Shares; since: number } | null> {
  const first = await db.datasetVersion.findFirst({
    where: { projectId, deletedAt: null },
    orderBy: { number: 'asc' },
    select: { number: true, shares: true },
  });
  return first && { shares: readShares(first.shares), since: first.number };
}

export type NewVersion = {
  name: string;
  note: string;
  filter: TaskFilter;
  /** null when the form did not ask, because they are fixed */
  shares: Shares | null;
  requestKey: string;
};

export type CreateVersionResult =
  { ok: true; number: number; repeated: boolean } | { ok: false; error: string; status: 400 | 409 };

/**
 * Starts a version: its row and the job that fills it, in one transaction. A
 * form posted twice makes one version. The number and the shares are read
 * under a lock of the project's versions, so two managers at once get two
 * numbers and one split.
 */
export async function createVersion(
  project: Project,
  actor: { id: string },
  input: NewVersion,
): Promise<CreateVersionResult> {
  const repeated = () =>
    prisma.datasetVersion.findUnique({
      where: { projectId_requestKey: { projectId: project.id, requestKey: input.requestKey } },
      select: { number: true },
    });
  const earlier = await repeated();
  if (earlier) return { ok: true, number: earlier.number, repeated: true };
  if (!finishedOnly(input.filter)) {
    return {
      ok: false,
      status: 400,
      error: 'A version holds finished tasks, and this filter leaves them out.',
    };
  }
  const query = queryOf(input.filter);
  const plan = await versionPlan(project, input.filter);
  if (plan.tasks === 0) {
    return {
      ok: false,
      status: 400,
      error: 'No finished task matches, so there is nothing to keep.',
    };
  }
  return prisma.$transaction(async (tx): Promise<CreateVersionResult> => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dataset-number:${project.id}`}))`;
    const again = await tx.datasetVersion.findUnique({
      where: { projectId_requestKey: { projectId: project.id, requestKey: input.requestKey } },
      select: { number: true },
    });
    if (again) return { ok: true, number: again.number, repeated: true };
    const fixed = await fixedShares(project.id, tx);
    if (fixed && input.shares && !sameShares(fixed.shares, input.shares)) {
      return {
        ok: false,
        status: 409,
        error: `Version ${fixed.since} was made meanwhile with ${describeShares(fixed.shares)}. Every version of a project has the same split, so a task stays in its part. Look at the shares and send the form again.`,
      };
    }
    const last = await tx.datasetVersion.aggregate({
      where: { projectId: project.id },
      _max: { number: true },
    });
    const number = (last._max.number ?? 0) + 1;
    const { name: createdByName } = await tx.user.findUniqueOrThrow({
      where: { id: actor.id },
      select: { name: true },
    });
    const version = await tx.datasetVersion.create({
      data: {
        projectId: project.id,
        number,
        name: input.name,
        note: input.note,
        projectName: project.name,
        query,
        filter: plan.filter,
        // the job writes both again from the moment the version shows
        schema: project.schema as Prisma.InputJsonValue,
        total: plan.tasks,
        shares: fixed?.shares ?? input.shares ?? DEFAULT_SHARES,
        requestKey: input.requestKey,
        createdById: actor.id,
        createdByName,
      },
    });
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId: actor.id,
      action: 'dataset.created',
      detail: {
        versionId: version.id,
        number,
        name: version.name,
        tasks: plan.tasks,
        filter: plan.filter,
        shares: version.shares as Prisma.InputJsonValue,
      },
    });
    await startMaking(tx, version.id);
    return { ok: true, number, repeated: false };
  });
}

const startMaking = (tx: Tx, versionId: string) =>
  enqueueJob(tx, {
    kind: DATASET_JOB,
    payload: { versionId },
    key: `${DATASET_JOB}:${versionId}`,
  });

/** Lets a version that could not be made be made again. It then shows the moment of that. */
export async function retryVersion(version: Pick<DatasetVersion, 'id'>): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const changed = await tx.datasetVersion.updateMany({
      where: { id: version.id, state: 'FAILED', deletedAt: null },
      data: { state: 'MAKING', error: null, done: 0 },
    });
    if (changed.count > 0) await startMaking(tx, version.id);
    return changed.count > 0;
  });
}

/** Another attempt took over, or the version was deleted: this run writes nothing more. */
class NotWanted extends Error {}

/** Pages take it shared, the sweep alone (see the head of this file). */
const contentLock = (projectId: string) => `dataset-content:${projectId}`;

/**
 * Runs one write of the job: only while this attempt holds the job and the
 * version is still being made.
 */
async function writing<T>(
  run: Pick<JobRun, 'holds'>,
  version: Pick<DatasetVersion, 'id' | 'projectId'>,
  data: Prisma.DatasetVersionUpdateManyMutationInput,
  write: (tx: Tx) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      if (!(await run.holds(tx))) throw new NotWanted();
      await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${contentLock(version.projectId)}))`;
      const mine = await tx.datasetVersion.updateMany({
        where: { id: version.id, state: 'MAKING', deletedAt: null },
        data,
      });
      if (mine.count === 0) throw new NotWanted();
      return write(tx);
    },
    { timeout: WRITE_TIMEOUT_MS, maxWait: 30_000 },
  );
}

type Kept = {
  id: string;
  position: number;
  point: number;
  result: Omit<StoredResult, 'annotations'> & { id: string; annotations: KeptAnnotation[] };
  answers: Array<[key: string, answer: Answer]>;
};

type StoredResult = {
  batch: string;
  labelKey: string | null;
  consensusKey: string | null;
  consensusSource: string | null;
  agreement: number | null;
  suggestionKey: string | null;
  suggestionSource: string | null;
  annotations: unknown;
};

/** A task of the export as a version stores it. */
function keep(task: ExportTask): Kept {
  const answers = new Map<string, Answer>();
  const point = (answer: Answer | null) => {
    if (answer === null) return null;
    const key = contentKey(answer);
    answers.set(key, answer);
    return key;
  };
  const content = {
    batch: task.batch,
    labelKey: point(finalLabel(task)),
    consensusKey: point(task.consensus),
    consensusSource: task.consensusSource ?? null,
    agreement: task.agreement,
    suggestionKey: point(task.suggestion?.answer ?? null),
    suggestionSource: task.suggestion?.source ?? null,
    annotations: task.annotations.map((a): KeptAnnotation => ({
      user: a.annotator,
      answer: point(a.answer)!,
      review: a.reviewStatus,
      qa: a.qaScore,
      seconds: a.activeSeconds,
      at: a.submittedAt,
      suggested: a.fromSuggestion ?? false,
      unchanged: a.suggestionUnchanged ?? null,
      claimed: a.versions?.claimed ?? null,
      handedIn: a.versions?.handedIn ?? null,
    })),
  };
  return {
    id: task.id,
    position: task.position ?? 0,
    point: splitPoint(task),
    result: { id: contentKey([task.id, content]), ...content },
    answers: [...answers],
  };
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Writes one page. What earlier versions have already is pointed at. A task
 * that was deleted since the read began is a gap from the start.
 */
async function writePage(tx: Tx, version: Pick<DatasetVersion, 'id' | 'projectId'>, page: Kept[]) {
  const answers = [...new Map(page.flatMap((task) => task.answers))]
    .sort(([a], [b]) => byText(a, b))
    .map(([key, answer]) => ({ key, answer }));
  await tx.$executeRaw`
    INSERT INTO "DatasetAnswer" ("projectId", key, answer)
    SELECT ${version.projectId}, x.key, x.answer
    FROM jsonb_to_recordset(${JSON.stringify(answers)}::jsonb) AS x(key uuid, answer jsonb)
    ORDER BY x.key
    ON CONFLICT DO NOTHING`;
  const results = page
    .map((task) => ({ taskId: task.id, ...task.result }))
    .sort((a, b) => byText(a.id, b.id));
  await tx.$executeRaw`
    INSERT INTO "DatasetResult" (id, "taskId", batch, "labelKey", "consensusKey", "consensusSource",
                                 agreement, "suggestionKey", "suggestionSource", annotations)
    SELECT x.id, x."taskId", x.batch, x."labelKey", x."consensusKey", x."consensusSource",
           x.agreement, x."suggestionKey", x."suggestionSource", x.annotations
    FROM jsonb_to_recordset(${JSON.stringify(results)}::jsonb)
      AS x(id uuid, "taskId" text, batch text, "labelKey" uuid, "consensusKey" uuid,
           "consensusSource" text, agreement double precision, "suggestionKey" uuid,
           "suggestionSource" text, annotations jsonb)
    JOIN "Task" t ON t.id = x."taskId"
    ORDER BY x.id
    FOR KEY SHARE OF t
    ON CONFLICT DO NOTHING`;
  const items = page.map((task) => ({
    taskId: task.id,
    position: task.position,
    point: task.point,
    resultId: task.result.id,
  }));
  await tx.$executeRaw`
    INSERT INTO "DatasetItem" ("versionId", position, "taskId", point, "resultId")
    SELECT ${version.id}, x.position, x."taskId", x.point, r.id
    FROM jsonb_to_recordset(${JSON.stringify(items)}::jsonb)
      AS x("taskId" text, position int, point smallint, "resultId" uuid)
    LEFT JOIN "DatasetResult" r ON r.id = x."resultId"`;
}

/**
 * Fills a version. Everything is read in one transaction with one snapshot of
 * the database (repeatable read), so a task never shows as it was before a
 * review and its neighbour as it was after: people go on working meanwhile,
 * and none of it is seen. It is read through `exportTasks`, so what an export
 * takes and how an answer is decided is said in one place. The writes are
 * transactions of their own beside it, page by page, which is where the
 * progress comes from; the version only counts once its last one is in.
 *
 * Every attempt starts over with a new snapshot.
 */
async function makeVersion(versionId: string, run: JobRun) {
  const version = await prisma.datasetVersion.findUnique({ where: { id: versionId } });
  if (!version || version.state !== 'MAKING' || version.deletedAt) return;
  await writing(run, version, { done: 0 }, (tx) =>
    tx.datasetItem.deleteMany({ where: { versionId } }),
  );
  const ready = await prisma.$transaction(
    async (snapshot) => {
      const project = await snapshot.project.findUniqueOrThrow({
        where: { id: version.projectId },
      });
      const takenAt = run.now();
      const total = await countFor(project, version.query, snapshot);
      await writing(run, version, { total }, async () => {});
      const tasks = exportTasks(
        project,
        {
          scope: 'complete',
          annotators: 'id',
          needs: 'annotations',
          versions: true,
          selection: selectionOf(version.query),
        },
        snapshot,
      );
      let page: Kept[] = [];
      let written = 0;
      const flush = async () => {
        if (page.length === 0) return;
        const full = page;
        page = [];
        await writing(run, version, { done: { increment: full.length } }, (tx) =>
          writePage(tx, version, full),
        );
        written += full.length;
      };
      for await (const task of tasks) {
        page.push(keep(task));
        if (page.length >= PAGE) await flush();
      }
      await flush();
      return { project, takenAt, written };
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      timeout: READ_TIMEOUT_MS,
      maxWait: 30_000,
    },
  );
  await writing(
    run,
    version,
    {
      state: 'READY',
      takenAt: ready.takenAt,
      schema: ready.project.schema as Prisma.InputJsonValue,
      projectName: ready.project.name,
      total: ready.written,
      done: ready.written,
      error: null,
    },
    async () => {},
  );
}

const versionIdIn = (payload: unknown) => (payload as { versionId: string }).versionId;

/** Mostly waits for the database, so it runs beside the other jobs of its take. */
export const datasetVersionJob: JobHandler = {
  beside: true,
  run: async (payload, run) => {
    try {
      await makeVersion(versionIdIn(payload), run);
    } catch (error) {
      if (!(error instanceof NotWanted)) throw error;
    }
  },
  giveUp: async (payload, error) => {
    const versionId = versionIdIn(payload);
    await prisma.$transaction(async (tx) => {
      const failed = await tx.datasetVersion.updateMany({
        where: { id: versionId, state: 'MAKING' },
        data: { state: 'FAILED', error },
      });
      if (failed.count > 0) await tx.datasetItem.deleteMany({ where: { versionId } });
    });
  },
};

// Cleaning up -------------------------------------------------------------------

/**
 * Removes what nothing points at any more: the contents of deleted versions,
 * results no version has, and answers no result has. A task that is deleted
 * takes its results along at once; what was only said about it, a rationale
 * say, goes here.
 */
export async function sweepDatasets(projectId: string) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${contentLock(projectId)}))`;
      const items = await tx.$executeRaw`
        DELETE FROM "DatasetItem" i USING "DatasetVersion" v
        WHERE v.id = i."versionId" AND v."projectId" = ${projectId}
          AND (v."deletedAt" IS NOT NULL OR v.state = 'FAILED')`;
      const results = await tx.$executeRaw`
        DELETE FROM "DatasetResult" r USING "Task" t
        WHERE t.id = r."taskId" AND t."projectId" = ${projectId}
          AND NOT EXISTS (SELECT 1 FROM "DatasetItem" i WHERE i."resultId" = r.id)`;
      const answers = await tx.$executeRaw`
        WITH used AS (
          SELECT r."labelKey", r."consensusKey", r."suggestionKey", r.annotations
          FROM "DatasetResult" r JOIN "Task" t ON t.id = r."taskId"
          WHERE t."projectId" = ${projectId}
        )
        DELETE FROM "DatasetAnswer" a
        WHERE a."projectId" = ${projectId} AND NOT EXISTS (
          SELECT 1 FROM (
            SELECT "labelKey" AS key FROM used
            UNION SELECT "consensusKey" FROM used
            UNION SELECT "suggestionKey" FROM used
            UNION SELECT (n ->> 'answer')::uuid FROM used, jsonb_array_elements(used.annotations) n
          ) kept WHERE kept.key = a.key)`;
      return { items, results, answers };
    },
    { timeout: READ_TIMEOUT_MS, maxWait: 30_000 },
  );
}

/** After a deletion for its project, and once a day for every project with versions. */
export const datasetSweepJob: JobHandler = {
  daily: true,
  beside: true,
  run: async (payload) => {
    const { projectId } = payload as { projectId?: string };
    const projects = projectId
      ? [projectId]
      : (
          await prisma.datasetVersion.findMany({
            distinct: ['projectId'],
            select: { projectId: true },
          })
        ).map((v) => v.projectId);
    for (const id of projects) await sweepDatasets(id);
  },
};

// Renaming and deleting ---------------------------------------------------------

export async function renameVersion(
  project: Pick<Project, 'id' | 'orgId'>,
  version: Pick<DatasetVersion, 'id' | 'number'>,
  actorId: string,
  input: { name: string; note: string },
): Promise<'changed' | 'unchanged' | 'gone'> {
  return prisma.$transaction(async (tx) => {
    const [before] = await tx.$queryRaw<Array<{ name: string; note: string }>>`
      SELECT name, note FROM "DatasetVersion"
      WHERE id = ${version.id} AND "deletedAt" IS NULL FOR UPDATE`;
    if (!before) return 'gone';
    if (before.name === input.name && before.note === input.note) return 'unchanged';
    await tx.datasetVersion.update({ where: { id: version.id }, data: input });
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'dataset.renamed',
      detail: {
        versionId: version.id,
        number: version.number,
        from: before.name,
        name: input.name,
        note: before.note !== input.note,
      },
    });
    return 'changed';
  });
}

/** Whoever made a version may delete it, and an admin may delete any. */
export function mayDeleteVersion(
  current: CurrentUser,
  version: Pick<DatasetVersion, 'createdById'>,
): boolean {
  const { role } = current.membership;
  return (
    can(role, 'deleteAnyVersion') ||
    (can(role, 'manageProjects') && version.createdById === current.user.id)
  );
}

/**
 * Deletes a version: from now on it cannot be read, and the sweep removes its
 * contents. Its row stays with its number and name, so number 3 never means
 * two things and the list can say what became of it.
 */
export async function deleteVersion(
  project: Pick<Project, 'id' | 'orgId'>,
  version: Pick<DatasetVersion, 'id' | 'number' | 'name'>,
  actorId: string,
  now = new Date(),
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const { name } = await tx.user.findUniqueOrThrow({
      where: { id: actorId },
      select: { name: true },
    });
    const [deleted] = await tx.datasetVersion.updateManyAndReturn({
      where: { id: version.id, deletedAt: null },
      data: { deletedAt: now, deletedByName: name, note: '' },
      select: { name: true, total: true },
    });
    if (!deleted) return false;
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'dataset.deleted',
      detail: {
        versionId: version.id,
        number: version.number,
        name: deleted.name,
        tasks: deleted.total,
      },
    });
    await enqueueJob(tx, { kind: DATASET_SWEEP_JOB, payload: { projectId: project.id } });
    return true;
  });
}

// Reading -------------------------------------------------------------------------

/** How many tasks of each version were deleted since. */
async function gapCounts(versionIds: string[]): Promise<Map<string, number>> {
  const rows = await prisma.datasetItem.groupBy({
    by: ['versionId'],
    where: { versionId: { in: versionIds }, resultId: null },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.versionId, row._count._all]));
}

/** The versions of a project, the newest first; deleted ones only when asked for. */
export async function listVersions(
  projectId: string,
  options: { deleted?: boolean; page?: { skip: number; take: number } } = {},
) {
  const versions = await prisma.datasetVersion.findMany({
    where: { projectId, ...(options.deleted ? {} : { deletedAt: null }) },
    orderBy: { number: 'desc' },
    omit: { schema: true },
    ...options.page,
  });
  const gaps = await gapCounts(versions.filter((v) => v.state === 'READY').map((v) => v.id));
  return versions.map((version) => ({
    ...version,
    shares: readShares(version.shares),
    gaps: gaps.get(version.id) ?? 0,
  }));
}

const PANEL_PAGE = 10;

/** The versions on the export page, in pages, with the deleted ones named. */
export async function versionsPanel(current: CurrentUser, projectId: string, url: URL) {
  const count = await prisma.datasetVersion.count({ where: { projectId } });
  const page = paginate(count, readPage(url), PANEL_PAGE);
  const [versions, comparable] = await Promise.all([
    listVersions(projectId, { deleted: true, page: { skip: page.skip, take: page.take } }),
    comparableVersions(projectId),
  ]);
  return {
    canMake: can(current.membership.role, 'manageProjects'),
    page,
    comparable,
    versions: versions.map((version) => ({
      number: version.number,
      name: version.name,
      state: version.state,
      filter: version.filter,
      total: version.total,
      done: version.done,
      gaps: version.gaps,
      takenAt: version.takenAt,
      createdAt: version.createdAt,
      createdBy: version.createdByName,
      deleted: version.deletedAt && {
        at: version.deletedAt,
        by: version.deletedByName ?? 'somebody',
      },
    })),
  };
}

/**
 * A version by its number. The project comes from `requireProject`, so a
 * version of another organisation is as missing as its project. A deleted one
 * is 410 with who deleted it, not a 404: somebody has that number written down.
 */
export async function requireVersion(projectId: string, number: string | undefined) {
  const n = /^[1-9]\d{0,8}$/.test(number ?? '') ? Number(number) : null;
  const version =
    n === null
      ? null
      : await prisma.datasetVersion.findUnique({
          where: { projectId_number: { projectId, number: n } },
        });
  if (!version) throw notFound('This project has no such version.');
  if (version.deletedAt) {
    throw new Response(
      `Version ${version.number} was deleted by ${version.deletedByName} on ${version.deletedAt.toISOString().slice(0, 10)}.`,
      { status: 410, statusText: 'Gone' },
    );
  }
  return version;
}

/** The split of a version in numbers, and the tasks that were deleted since. */
export async function versionFacts(version: Pick<DatasetVersion, 'id' | 'shares'>) {
  const shares = readShares(version.shares);
  const [points, gaps] = await Promise.all([
    prisma.datasetItem.groupBy({
      by: ['point'],
      where: { versionId: version.id },
      _count: { _all: true, resultId: true },
    }),
    prisma.datasetItem.findMany({
      where: { versionId: version.id, resultId: null },
      orderBy: [{ position: 'asc' }, { taskId: 'asc' }],
      select: { position: true, taskId: true, point: true },
    }),
  ]);
  const parts = DATASET_PARTS.map((part) => {
    const mine = points.filter((row) => partOf(row.point, shares) === part);
    const sum = (pick: (row: (typeof mine)[number]) => number) =>
      mine.reduce((n, row) => n + pick(row), 0);
    return {
      part,
      percent: shares[part],
      tasks: sum((row) => row._count._all),
      /** without the deleted ones */
      present: sum((row) => row._count.resultId),
    };
  });
  return {
    parts,
    gaps: gaps.map((gap) => ({
      taskId: gap.taskId,
      position: gap.position,
      part: partOf(gap.point, shares),
    })),
  };
}

type ItemRow = StoredResult & {
  position: number;
  taskId: string;
  point: number;
  resultId: string | null;
  externalId: string | null;
  data: Record<string, unknown> | null;
};

const READ_PAGE = 200;

const inPart = (part: DatasetPart | null, shares: Shares) => {
  if (!part) return Prisma.empty;
  const { from, to } = pointsOf(part, shares);
  return Prisma.sql`AND i.point >= ${from}::int AND i.point < ${to}::int`;
};

/** How many tasks of a version, or of one part of it, a file holds: the deleted ones are not in it. */
export async function countVersionTasks(
  version: Pick<DatasetVersion, 'id' | 'shares'>,
  part: DatasetPart | null,
): Promise<{ all: number; present: number }> {
  const [row] = await prisma.$queryRaw<Array<{ all: number; present: number }>>`
    SELECT count(*)::int AS all, count(i."resultId")::int AS present
    FROM "DatasetItem" i
    WHERE i."versionId" = ${version.id} ${inPart(part, readShares(version.shares))}`;
  return row;
}

async function answersByKey(projectId: string, keys: Array<string | null>) {
  const wanted = [...new Set(keys.filter((key) => key !== null))];
  const rows = await prisma.datasetAnswer.findMany({
    where: { projectId, key: { in: wanted } },
    select: { key: true, answer: true },
  });
  const byKey = new Map(rows.map((row) => [row.key, row.answer as Answer]));
  return (key: string | null): Answer | null => {
    if (key === null) return null;
    const answer = byKey.get(key);
    // never write a file with an answer missing
    if (!answer) throw new Error(`A version points at an answer that is gone (${key})`);
    return answer;
  };
}

/**
 * The tasks of a version for the writers of `domain/export.ts`, the shape and
 * the order `exportTasks` gives them: a file from a version is the file the
 * project would have given at that moment. Deleted tasks are left out.
 *
 * `all` is what `countVersionTasks` said before the first byte. When the pages
 * do not add up to it, the version was deleted while it was read, and the
 * download breaks off with an error in place of ending early like a whole one.
 */
export async function* versionTasks(
  version: Pick<DatasetVersion, 'id' | 'projectId' | 'shares' | 'number'>,
  options: {
    part: DatasetPart | null;
    /** the name of an annotator in the file */
    annotator: (userIds: string[]) => Promise<(userId: string) => string>;
    versions: boolean;
    split: boolean;
    all: number;
  },
): AsyncGenerator<ExportTask> {
  const shares = readShares(version.shares);
  let after: { position: number; taskId: string } | null = null;
  let seen = 0;
  for (;;) {
    const rows: ItemRow[] = await prisma.$queryRaw<ItemRow[]>`
      SELECT i.position, i."taskId", i.point, i."resultId"::text AS "resultId",
             r.batch, r."labelKey"::text AS "labelKey", r."consensusKey"::text AS "consensusKey",
             r."consensusSource", r.agreement, r."suggestionKey"::text AS "suggestionKey",
             r."suggestionSource", r.annotations, t."externalId", t.data
      FROM (
        SELECT * FROM "DatasetItem" i
        WHERE i."versionId" = ${version.id} ${inPart(options.part, shares)}
          ${after ? Prisma.sql`AND (i.position, i."taskId") > (${after.position}::int, ${after.taskId})` : Prisma.empty}
        ORDER BY i.position, i."taskId" LIMIT ${READ_PAGE}
      ) i
      LEFT JOIN "DatasetResult" r ON r.id = i."resultId"
      LEFT JOIN "Task" t ON t.id = r."taskId"
      ORDER BY i.position, i."taskId"`;
    seen += rows.length;
    const present = rows.filter((row) => row.resultId !== null);
    const annotations = new Map(
      present.map((row) => [row.taskId, row.annotations as KeptAnnotation[]]),
    );
    const everyone = [...annotations.values()].flat();
    const [answer, nameOf] = await Promise.all([
      answersByKey(version.projectId, [
        ...present.flatMap((row) => [row.consensusKey, row.suggestionKey]),
        ...everyone.map((a) => a.answer),
      ]),
      options.annotator([...new Set(everyone.map((a) => a.user))]),
    ]);
    for (const row of present) {
      const suggestion = answer(row.suggestionKey);
      yield {
        id: row.taskId,
        externalId: row.externalId,
        batch: row.batch,
        data: row.data ?? {},
        // a version only takes finished tasks
        status: 'COMPLETE',
        consensus: answer(row.consensusKey),
        consensusSource: row.consensusSource as ExportTask['consensusSource'],
        agreement: row.agreement,
        suggestion: suggestion && { answer: suggestion, source: row.suggestionSource ?? 'file' },
        annotations: annotations.get(row.taskId)!.map((a) => ({
          annotator: nameOf(a.user),
          answer: answer(a.answer)!,
          reviewStatus: a.review,
          qaScore: a.qa,
          activeSeconds: a.seconds,
          submittedAt: a.at,
          fromSuggestion: a.suggested,
          suggestionUnchanged: a.unchanged,
          ...(options.versions ? { versions: { claimed: a.claimed, handedIn: a.handedIn } } : {}),
        })),
        ...(options.split ? { split: partOf(row.point, shares) } : {}),
      };
    }
    if (rows.length < READ_PAGE) break;
    after = rows[rows.length - 1];
  }
  if (seen !== options.all) {
    throw new Error(`Version ${version.number} was deleted while it was read`);
  }
}

// Comparing -------------------------------------------------------------------

/**
 * The tasks that differ between two versions, `d`: two lists of a project's
 * tasks joined by task, without those whose result is the same row. A task
 * that was deleted from both cannot be told apart and is left out.
 */
const differences = (from: string, to: string) => Prisma.sql`
  SELECT COALESCE(b."taskId", a."taskId") AS "taskId",
         COALESCE(b.position, a.position) AS position,
         a."resultId" AS before, b."resultId" AS after,
         CASE WHEN a."taskId" IS NULL THEN 'added'
              WHEN b."taskId" IS NULL THEN 'gone'
              WHEN ra."labelKey" IS DISTINCT FROM rb."labelKey" THEN 'changed'
              ELSE 'details' END AS change
  FROM (SELECT * FROM "DatasetItem" WHERE "versionId" = ${from}) a
  FULL JOIN (SELECT * FROM "DatasetItem" WHERE "versionId" = ${to}) b ON b."taskId" = a."taskId"
  LEFT JOIN "DatasetResult" ra ON ra.id = a."resultId"
  LEFT JOIN "DatasetResult" rb ON rb.id = b."resultId"
  WHERE a."taskId" IS NULL OR b."taskId" IS NULL OR a."resultId" IS DISTINCT FROM b."resultId"`;

type VersionRef = Pick<DatasetVersion, 'id' | 'projectId'>;

/** How many tasks changed in which way, and how many are the same in both. */
export async function countDifferences(from: VersionRef, to: VersionRef) {
  const [rows, both] = await Promise.all([
    prisma.$queryRaw<Array<{ change: DatasetChange; n: number }>>`
      SELECT d.change, count(*)::int AS n FROM (${differences(from.id, to.id)}) d
      GROUP BY d.change`,
    prisma.$queryRaw<Array<{ same: number; gaps: number }>>`
      SELECT count(a."resultId")::int AS same,
             count(*) FILTER (WHERE a."resultId" IS NULL)::int AS gaps
      FROM "DatasetItem" a JOIN "DatasetItem" b
        ON b."versionId" = ${to.id} AND b."taskId" = a."taskId"
      WHERE a."versionId" = ${from.id} AND a."resultId" IS NOT DISTINCT FROM b."resultId"`,
  ]);
  const count = (change: DatasetChange) => rows.find((row) => row.change === change)?.n ?? 0;
  return {
    changes: {
      changed: count('changed'),
      added: count('added'),
      gone: count('gone'),
      details: count('details'),
    } satisfies Record<DatasetChange, number>,
    same: both[0].same,
    /** in both, and deleted since */
    gaps: both[0].gaps,
  };
}

/** One page of the tasks that changed in one way, in the order of the tasks. */
export async function listDifferences(
  from: VersionRef,
  to: VersionRef,
  change: DatasetChange,
  page: { skip: number; take: number },
) {
  const rows = await prisma.$queryRaw<
    Array<{ taskId: string; position: number; before: string | null; after: string | null }>
  >`
    SELECT d."taskId", d.position, d.before::text AS before, d.after::text AS after
    FROM (${differences(from.id, to.id)}) d
    WHERE d.change = ${change}
    ORDER BY d.position, d."taskId"
    LIMIT ${page.take} OFFSET ${page.skip}`;
  const ids = rows.flatMap((row) => [row.before, row.after]).filter((id) => id !== null);
  const [results, tasks] = await Promise.all([
    prisma.datasetResult.findMany({ where: { id: { in: ids } } }),
    prisma.task.findMany({
      where: { id: { in: rows.map((row) => row.taskId) }, projectId: to.projectId },
      select: { id: true, externalId: true, data: true },
    }),
  ]);
  const answer = await answersByKey(
    to.projectId,
    results.map((result) => result.labelKey),
  );
  const resultOf = new Map(results.map((result) => [result.id, result]));
  const taskOf = new Map(tasks.map((task) => [task.id, task]));
  const side = (id: string | null) => {
    const result = id === null ? undefined : resultOf.get(id);
    if (!result) return null;
    return {
      label: answer(result.labelKey),
      facts: {
        batch: result.batch,
        agreement: result.agreement,
        consensusSource: result.consensusSource,
        annotations: result.annotations as KeptAnnotation[],
      } satisfies ResultFacts,
    };
  };
  return rows.map((row) => {
    const task = taskOf.get(row.taskId);
    return {
      taskId: row.taskId,
      position: row.position,
      externalId: task?.externalId ?? null,
      /** null: the task was deleted since */
      data: (task?.data as Record<string, unknown> | undefined) ?? null,
      before: side(row.before),
      after: side(row.after),
    };
  });
}

/** The versions that can be compared, for the two lists to pick from. */
export function comparableVersions(projectId: string) {
  return prisma.datasetVersion.findMany({
    where: { projectId, state: 'READY', deletedAt: null },
    orderBy: { number: 'desc' },
    select: { number: true, name: true },
  });
}
