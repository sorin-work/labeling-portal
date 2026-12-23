import { createHash } from 'node:crypto';

import { Prisma, type ModelRun, type ModelRunScope, type Project } from '@prisma/client';

import type { Answer } from '~/domain/answers';
import {
  MAX_LISTED_PROBLEMS,
  readRunFile,
  type LineProblem,
  type LineRefusal,
  type RefusedCounts,
  type RunLine,
} from '~/domain/model-run-file';
import { otherRuns, sliceWords, type RunFilter } from '~/domain/model-run-slices';
import {
  compareAnswer,
  MAX_RUN_NAME,
  MAX_RUN_NOTE,
  MAX_RUNS,
  partResult,
  runParts,
  type CellCount,
  type RunCell,
  partInUse,
} from '~/domain/model-runs';
import { finalAnswer } from '~/domain/outcome';
import { parsePrediction } from '~/domain/prelabel';
import type { TaskSchema } from '~/domain/task-schema';
import { prisma } from '~/lib/db.server';
import { notFound } from '~/lib/http';
import { enqueueJob, JobFailed, wakeJobs, type JobHandler, type JobRun } from '~/lib/jobs.server';

import { logActivity } from './activity.server';
import { runWhere, sharedTasks } from './model-run-query.server';
import { projectSchema } from './projects.server';
import { ACCEPTED, ACCEPTED_SQL } from './review-state.server';

/**
 * Comparing a model with the labels. A run is the answers of one model to
 * tasks of a project, from an uploaded file.
 *
 * - The job `model-run` reads the file (`readAnswers`): each line finds its
 *   task and has to pass the schema like a `_prediction`, or is counted with
 *   its reason. The file is removed when that is done.
 * - Every answer is compared with the result of its task and what comes of it
 *   is stored next to it, so that a number, the list behind it and what is
 *   done with that list are one query.
 * - The result can change afterwards, unless the run is about a version. Each
 *   stored comparison names what it was made with (`ModelAnswer.seen`), and
 *   `catchUp` makes the ones again whose result is another one by now. Every
 *   page about a run calls it first.
 *
 * Nothing outside of this file, `model-run-query.server.ts` and the pages of
 * runs reads these tables. What a model said about a task must not reach
 * anybody who labels, reviews or audits it, no client and no language model.
 */

type Tx = Prisma.TransactionClient;
type Db = typeof prisma | Tx;

export const MODEL_RUN_JOB = 'model-run';

/** Lines read, or answers compared, in one go. */
const PAGE = 500;
/** Answers a page compares itself before it leaves the rest to the job. */
export const INLINE_LIMIT = 3000;

/** A run with what it is compared with. */
const WITH_VERSION = {
  version: { select: { id: true, number: true, name: true, schema: true, deletedAt: true } },
} satisfies Prisma.ModelRunInclude;
export type RunWithVersion = Prisma.ModelRunGetPayload<{ include: typeof WITH_VERSION }>;

/** The schema a run is read and compared with: that of its version, or the project's of today. */
export function runSchema(run: RunWithVersion, project: Pick<Project, 'schema'>): TaskSchema {
  return projectSchema(run.version ?? project);
}

/** Its version was deleted: the results it was compared with are gone, or go with the next sweep. */
const isGone = (run: RunWithVersion) =>
  run.scope === 'VERSION' && (!run.version || run.version.deletedAt !== null);

// Making one --------------------------------------------------------------------

export type RunTarget =
  | { scope: 'PROJECT' }
  | { scope: 'BATCH'; batchId: string }
  | { scope: 'VERSION'; versionId: string };

/** `project`, `batch:<id>` or `version:<id>`, as the form of a new run sends it. */
export function readTarget(raw: unknown): RunTarget | null {
  const [kind, id = ''] = String(raw ?? '').split(':');
  if (kind === 'project') return { scope: 'PROJECT' };
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
  if (kind === 'batch') return { scope: 'BATCH', batchId: id };
  return kind === 'version' ? { scope: 'VERSION', versionId: id } : null;
}

type Named = { ok: true; value: { name: string; note: string } } | { ok: false; error: string };

export function parseRunName(form: FormData): Named {
  const field = (key: string) =>
    String(form.get(key) ?? '')
      .replaceAll('\0', '')
      .trim();
  const [name, note] = [field('name'), field('note')];
  if (!name) return { ok: false, error: 'Give the run a name, the name of the model say.' };
  if (name.length > MAX_RUN_NAME) {
    return { ok: false, error: `Keep the name under ${MAX_RUN_NAME} characters.` };
  }
  if (note.length > MAX_RUN_NOTE) {
    return { ok: false, error: `Keep the note under ${MAX_RUN_NOTE} characters.` };
  }
  return { ok: true, value: { name, note } };
}

/** What a run can be compared with, for the form. */
export async function runTargets(projectId: string) {
  const [batches, versions] = await Promise.all([
    prisma.batch.findMany({
      where: { projectId, tasks: { none: { isQualification: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, name: true },
    }),
    prisma.datasetVersion.findMany({
      where: { projectId, state: 'READY', deletedAt: null },
      orderBy: { number: 'desc' },
      select: { id: true, number: true, name: true },
    }),
  ]);
  return { batches, versions };
}

export type CreateRunResult =
  { ok: true; id: string } | { ok: false; status: 400 | 409; error: string };

const refused = (error: string, status: 400 | 409 = 409) => ({ ok: false as const, status, error });
const NAME_TAKEN = 'There is a run with this name already. Give this one another.';

const isDuplicate = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/**
 * Keeps an upload and adds the job that reads it. What is wrong with the file
 * as a whole is said at once; single lines are looked at by the job. The same
 * form posted twice makes one run.
 */
export async function createRun(
  project: Project,
  actor: { id: string },
  input: {
    name: string;
    note: string;
    target: RunTarget;
    bytes: Uint8Array<ArrayBuffer>;
    fileName: string;
    requestKey: string;
  },
): Promise<CreateRunResult> {
  const byKey = () =>
    prisma.modelRun.findUnique({
      where: { projectId_requestKey: { projectId: project.id, requestKey: input.requestKey } },
      select: { id: true },
    });
  const earlier = await byKey();
  if (earlier) return { ok: true, id: earlier.id };
  const read = readRunFile(input.bytes, input.fileName);
  if (!read.ok) return refused(read.error, 400);

  const { target } = input;
  try {
    return await prisma.$transaction(
      async (tx): Promise<CreateRunResult> => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`model-runs:${project.id}`}))`;
        if ((await tx.modelRun.count({ where: { projectId: project.id } })) >= MAX_RUNS) {
          return refused(`A project keeps at most ${MAX_RUNS} runs. Delete one first.`);
        }
        const batch =
          target.scope === 'BATCH'
            ? await tx.batch.findFirst({
                where: { id: target.batchId, projectId: project.id },
                select: { id: true, name: true },
              })
            : null;
        if (target.scope === 'BATCH' && !batch) return refused('That batch is not there any more.');
        const version =
          target.scope === 'VERSION'
            ? await tx.datasetVersion.findFirst({
                where: {
                  id: target.versionId,
                  projectId: project.id,
                  state: 'READY',
                  deletedAt: null,
                },
                select: { id: true, number: true },
              })
            : null;
        if (target.scope === 'VERSION' && !version) {
          return refused('That version is not there any more.');
        }
        const { name: createdByName } = await tx.user.findUniqueOrThrow({
          where: { id: actor.id },
          select: { name: true },
        });
        const lines = read.lines.length + read.problems.length;
        const run = await tx.modelRun.create({
          data: {
            projectId: project.id,
            name: input.name,
            note: input.note,
            scope: target.scope,
            batchId: batch?.id,
            batchName: batch?.name,
            versionId: version?.id,
            fileName: input.fileName.replaceAll('\0', '').slice(0, 200),
            lines,
            requestKey: input.requestKey,
            createdById: actor.id,
            createdByName,
            file: { create: { bytes: input.bytes } },
          },
        });
        await logActivity(tx, {
          orgId: project.orgId,
          projectId: project.id,
          actorId: actor.id,
          action: 'model_run.created',
          detail: {
            runId: run.id,
            name: run.name,
            lines,
            ...(batch ? { batch: batch.name } : {}),
            ...(version ? { version: version.number } : {}),
          },
        });
        await startWork(tx, run.id);
        return { ok: true, id: run.id };
      },
      // the file goes to the database in one statement
      { timeout: 60_000, maxWait: 10_000 },
    );
  } catch (error) {
    if (!isDuplicate(error)) throw error;
    // the same form twice at once, or another run with the name
    const same = await byKey();
    return same ? { ok: true, id: same.id } : refused(NAME_TAKEN);
  }
}

const jobKey = (runId: string) => `${MODEL_RUN_JOB}:${runId}`;
const startWork = (db: Db, runId: string) =>
  enqueueJob(db, { kind: MODEL_RUN_JOB, payload: { runId }, key: jobKey(runId) });

/** Lets a run whose file could not be read be read again. */
export async function retryRun(run: Pick<ModelRun, 'id'>): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const changed = await tx.modelRun.updateMany({
      where: { id: run.id, state: 'FAILED', file: { isNot: null } },
      data: { state: 'READING', error: null, done: 0 },
    });
    if (changed.count > 0) await startWork(tx, run.id);
    return changed.count > 0;
  });
}

// Reading the file ----------------------------------------------------------------

/** Another attempt took over, or the run was deleted: this one writes nothing more. */
class NotWanted extends Error {}

/** One write of the job while it reads: only for the attempt that holds it. */
async function writing<T>(run: Pick<ModelRun, 'id'>, job: JobRun, write: (tx: Tx) => Promise<T>) {
  return prisma.$transaction(
    async (tx) => {
      if (!(await job.holds(tx))) throw new NotWanted();
      const [mine] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "ModelRun" WHERE id = ${run.id} AND state = 'READING' FOR NO KEY UPDATE`;
      if (!mine) throw new NotWanted();
      return write(tx);
    },
    { timeout: 60_000, maxWait: 30_000 },
  );
}

type FoundTask = {
  id: string;
  externalId: string | null;
  data: Record<string, unknown>;
  /** gold, or a question of the qualification test */
  special: boolean;
  /** among the tasks this run is about */
  within: boolean;
};

/** The tasks of the project that these lines could mean. */
function namedTasks(run: RunWithVersion, lines: RunLine[]): Promise<FoundTask[]> {
  const ids = lines.map((line) => line.ref.id);
  const external = lines.flatMap(({ ref }) => (ref.by === 'external' ? [ref.id] : []));
  const within = {
    PROJECT: Prisma.sql`TRUE`,
    BATCH: Prisma.sql`t."batchId" = ${run.batchId}::text`,
    VERSION: Prisma.sql`EXISTS (
      SELECT 1 FROM "DatasetItem" i
      WHERE i."versionId" = ${run.versionId}::text AND i.position = t.position
        AND i."taskId" = t.id)`,
  } satisfies Record<ModelRunScope, Prisma.Sql>;
  return prisma.$queryRaw<FoundTask[]>`
    SELECT t.id, t."externalId", t.data, (t."isGold" OR t."isQualification") AS special,
           COALESCE(${within[run.scope]}, FALSE) AS within
    FROM "Task" t
    WHERE t."projectId" = ${run.projectId}
      AND (t.id = ANY(${ids}::text[]) OR t."externalId" = ANY(${external}::text[]))`;
}

/** The one task a line means, or why there is none. */
function taskFor(
  { ref }: RunLine,
  byId: ReadonlyMap<string, FoundTask>,
  byExternal: ReadonlyMap<string, FoundTask[]>,
): FoundTask | LineRefusal {
  const named = ref.by === 'external' ? byExternal.get(ref.id) : undefined;
  const own = byId.get(ref.id);
  const candidates = named ?? (own ? [own] : []);
  if (candidates.length === 0) return 'unknown';
  const regular = candidates.filter((task) => !task.special);
  if (regular.length === 0) return 'special';
  const within = regular.filter((task) => task.within);
  if (within.length === 0) return 'outside';
  return within.length === 1 ? within[0] : 'several';
}

const cut = (text: string, max = 200) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * Finds the task of every line, checks its answer and stores it, page by page,
 * which is where the progress comes from. An attempt starts over: what an
 * earlier one stored is removed first.
 */
async function readAnswers(run: RunWithVersion, schema: TaskSchema, job: JobRun) {
  const file = await prisma.modelRunFile.findUnique({ where: { runId: run.id } });
  if (!file) throw new JobFailed('The file is not there any more. Upload it again.');
  const read = readRunFile(file.bytes, run.fileName);
  if (!read.ok) throw new JobFailed(read.error);

  const counts: RefusedCounts = {};
  const problems: LineProblem[] = [];
  const refuse = (problem: LineProblem) => {
    counts[problem.kind] = (counts[problem.kind] ?? 0) + 1;
    problems.push(problem);
  };
  read.problems.forEach(refuse);
  await writing(run, job, async (tx) => {
    await tx.modelAnswer.deleteMany({ where: { runId: run.id } });
    await tx.modelRun.update({
      where: { id: run.id },
      data: { done: read.problems.length, taken: 0 },
    });
  });

  const seen = new Set<string>();
  let taken = 0;
  for (let from = 0; from < read.lines.length; from += PAGE) {
    const page = read.lines.slice(from, from + PAGE);
    const found = await namedTasks(run, page);
    const byId = new Map(found.map((task) => [task.id, task]));
    const byExternal = new Map<string, FoundTask[]>();
    for (const task of found) {
      if (task.externalId === null) continue;
      byExternal.set(task.externalId, [...(byExternal.get(task.externalId) ?? []), task]);
    }
    const answers: Array<{ taskId: string; answer: Answer }> = [];
    for (const line of page) {
      const task = taskFor(line, byId, byExternal);
      const no = (kind: LineRefusal, detail = line.ref.id) =>
        refuse({ line: line.line, kind, detail: cut(detail) });
      if (typeof task === 'string') {
        no(task);
        continue;
      }
      if (seen.has(task.id)) {
        no('twice');
        continue;
      }
      seen.add(task.id);
      const parsed = parsePrediction(schema, task.data, line.answer);
      if (parsed.ok) answers.push({ taskId: task.id, answer: parsed.answer });
      else no('invalid', `${cut(line.ref.id, 60)}: ${parsed.error}`);
    }
    taken += await writing(run, job, async (tx) => {
      // a task that was deleted since it was read is left out
      const stored = await tx.$executeRaw`
        INSERT INTO "ModelAnswer" ("runId", "taskId", answer)
        SELECT ${run.id}, t.id, x.answer
        FROM jsonb_to_recordset(${JSON.stringify(answers)}::jsonb) AS x("taskId" text, answer jsonb)
        JOIN "Task" t ON t.id = x."taskId"
        ORDER BY t.id
        FOR KEY SHARE OF t`;
      await tx.modelRun.update({
        where: { id: run.id },
        data: { done: { increment: page.length }, taken: { increment: stored } },
      });
      return stored;
    });
  }
  problems.sort((a, b) => a.line - b.line);
  await writing(run, job, (tx) =>
    tx.modelRun.update({
      where: { id: run.id },
      data: { taken, refused: counts, problems: problems.slice(0, MAX_LISTED_PROBLEMS) },
    }),
  );
}

const runIdIn = (payload: unknown) => (payload as { runId: string }).runId;

/**
 * Reads the file of a new run and compares its answers. For a run that was
 * read before it only compares, when a page found too much to do by itself.
 */
export const modelRunJob: JobHandler = {
  beside: true,
  run: async (payload, job) => {
    const run = await prisma.modelRun.findUnique({
      where: { id: runIdIn(payload) },
      include: { ...WITH_VERSION, project: true },
    });
    if (!run || run.state === 'FAILED') return;
    try {
      if (run.state === 'READING') {
        if (isGone(run)) {
          throw new JobFailed('The version it was to be compared with was deleted.');
        }
        if (run.scope === 'BATCH' && !run.batchId) {
          throw new JobFailed('The batch it was to be compared with was deleted.');
        }
        await readAnswers(run, runSchema(run, run.project), job);
      }
      await catchUp(run, run.project, Number.POSITIVE_INFINITY);
      if (run.state === 'READING') {
        await writing(run, job, async (tx) => {
          await tx.modelRun.update({
            where: { id: run.id },
            data: { state: 'READY', error: null, done: run.lines },
          });
          await tx.modelRunFile.deleteMany({ where: { runId: run.id } });
        });
      }
    } catch (error) {
      if (!(error instanceof NotWanted)) throw error;
    }
  },
  giveUp: async (payload, error) => {
    await prisma.modelRun.updateMany({
      where: { id: runIdIn(payload), state: 'READING' },
      data: { state: 'FAILED', error },
    });
  },
};

// Comparing -----------------------------------------------------------------------

/** Half a SHA-256 of something read from jsonb, which has the keys of an object in one order. */
const hashOf = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);

/**
 * What the result of task `t` was made of, in one text that is another one
 * when the result is. For a version it is the row that holds the result,
 * which never changes.
 */
function resultKey(run: RunWithVersion, schema: TaskSchema): Prisma.Sql {
  if (run.scope === 'VERSION') {
    return Prisma.sql`(
      SELECT i."resultId"::text FROM "DatasetItem" i
      WHERE i."versionId" = ${run.versionId}::text AND i.position = t.position
        AND i."taskId" = t.id)`;
  }
  return Prisma.sql`CASE
    WHEN t.status = 'COMPLETE' AND NOT t."isGold" AND NOT t."isQualification" THEN md5(concat_ws('|',
      ${hashOf(schema)}::text, t.agreement::text, t.consensus::text, (
        SELECT string_agg(concat(a.id, a."reviewStatus", a."reviewedAt"), ',' ORDER BY a.id)
        FROM "Assignment" a WHERE a."taskId" = t.id AND ${ACCEPTED_SQL})))
    ELSE 'none' END`;
}

export type Result = {
  answer: Answer;
  /** people whose accepted answers it was made from */
  people: number;
  agreement: number | null;
};

/**
 * The results of tasks as the label formats of an export give them: the
 * consensus, or the only accepted answer. A task without one is not in the map.
 */
export async function resultsOf(
  run: RunWithVersion,
  taskIds: string[],
): Promise<Map<string, Result>> {
  if (isGone(run)) return new Map();
  if (run.scope === 'VERSION') {
    const rows = await prisma.$queryRaw<Array<{ taskId: string } & Result>>`
      SELECT t.id AS "taskId", a.answer, k.agreement, jsonb_array_length(k.annotations)::int AS people
      FROM "Task" t
      JOIN "DatasetItem" i
        ON i."versionId" = ${run.versionId}::text AND i.position = t.position AND i."taskId" = t.id
      JOIN "DatasetResult" k ON k.id = i."resultId"
      JOIN "DatasetAnswer" a ON a."projectId" = ${run.projectId} AND a.key = k."labelKey"
      WHERE t.id = ANY(${taskIds}::text[])`;
    return new Map(rows.map(({ taskId, ...result }) => [taskId, result]));
  }
  const tasks = await prisma.task.findMany({
    where: { id: { in: taskIds }, status: 'COMPLETE', isGold: false, isQualification: false },
    select: {
      id: true,
      consensus: true,
      agreement: true,
      assignments: {
        where: ACCEPTED,
        select: {
          answer: true,
          reviews: {
            where: { spotCheck: false },
            select: { decision: true, correctedAnswer: true, createdAt: true, overturnedAt: true },
          },
        },
      },
    },
  });
  return new Map(
    tasks.flatMap(({ id, consensus, agreement, assignments }) => {
      const only = assignments.length === 1 ? assignments[0] : null;
      const answer = (consensus ??
        (only ? finalAnswer(only.answer, only.reviews) : null)) as Answer | null;
      return answer ? [[id, { answer, agreement, people: assignments.length }]] : [];
    }),
  );
}

/** Several people, and all of them the same: only then can both sides be said to be sure. */
const allAgreed = ({ people, agreement }: Result) => people > 1 && agreement === 1;

/**
 * Compares again what was compared with another result than the task has now,
 * or never. At most `limit` answers; what is left goes to the job. Says
 * whether something is left.
 *
 * The key is read before the result. When the result changes in between, the
 * stored key is the older one and the next look finds the row again. Two
 * pages at once do the same work twice, and write one after the other.
 */
export async function catchUp(
  run: RunWithVersion,
  project: Pick<Project, 'schema'>,
  limit = INLINE_LIMIT,
): Promise<{ left: boolean; compared: number }> {
  // its contents are gone; what was compared stays as it was
  if (isGone(run)) return { left: false, compared: 0 };
  const schema = runSchema(run, project);
  const key = resultKey(run, schema);
  for (let done = 0; ; done += PAGE) {
    const stale = await prisma.$queryRaw<Array<{ taskId: string; answer: Answer; key: string }>>`
      SELECT s."taskId", s.answer, s.key FROM (
        SELECT m."taskId", m.answer, m.seen, ${key} AS key
        FROM "ModelAnswer" m JOIN "Task" t ON t.id = m."taskId"
        WHERE m."runId" = ${run.id}
      ) s
      WHERE s.key IS NOT NULL AND s.seen IS DISTINCT FROM s.key
      LIMIT ${PAGE}`;
    if (stale.length === 0) return { left: false, compared: done };
    if (done >= limit) {
      await startWork(prisma, run.id);
      wakeJobs();
      return { left: true, compared: done };
    }
    const results = await resultsOf(
      run,
      stale.map((row) => row.taskId),
    );
    const compared = stale.map(({ taskId, answer, key: seen }) => {
      const result = results.get(taskId);
      if (!result) return { taskId, seen, truth: null, score: null, agreed: false, cells: [] };
      const { score, cells } = compareAnswer(schema, result.answer, answer);
      const agreed = allAgreed(result);
      return { taskId, seen, truth: hashOf(result.answer), score, agreed, cells };
    });
    await prisma.$transaction(
      async (tx) => {
        // rows are written in no particular order, so one after the other
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`model-run-compare:${run.id}`}))`;
        await tx.$executeRaw`
          UPDATE "ModelAnswer" m
          SET seen = x.seen, truth = x.truth, score = x.score, agreed = x.agreed, cells = x.cells
          FROM jsonb_to_recordset(${JSON.stringify(compared)}::jsonb)
            AS x("taskId" text, seen text, truth text, score double precision, agreed boolean,
                 cells jsonb)
          WHERE m."runId" = ${run.id} AND m."taskId" = x."taskId"`;
      },
      { timeout: 60_000, maxWait: 30_000 },
    );
  }
}

// Changing and deleting --------------------------------------------------------------

export async function renameRun(
  project: Pick<Project, 'id' | 'orgId'>,
  run: Pick<ModelRun, 'id'>,
  actorId: string,
  input: { name: string; note: string },
): Promise<'changed' | 'unchanged' | 'gone' | 'taken'> {
  try {
    return await prisma.$transaction(async (tx) => {
      const [before] = await tx.$queryRaw<Array<{ name: string; note: string }>>`
        SELECT name, note FROM "ModelRun" WHERE id = ${run.id} FOR UPDATE`;
      if (!before) return 'gone';
      if (before.name === input.name && before.note === input.note) return 'unchanged';
      await tx.modelRun.update({ where: { id: run.id }, data: input });
      await logActivity(tx, {
        orgId: project.orgId,
        projectId: project.id,
        actorId,
        action: 'model_run.renamed',
        detail: { runId: run.id, from: before.name, name: input.name },
      });
      return 'changed';
    });
  } catch (error) {
    if (isDuplicate(error)) return 'taken';
    throw error;
  }
}

export const RUN_NAME_TAKEN = NAME_TAKEN;

/** Deletes a run with its answers, and its file when it was not read yet. */
export async function deleteRun(
  project: Pick<Project, 'id' | 'orgId'>,
  run: Pick<ModelRun, 'id'>,
  actorId: string,
): Promise<boolean> {
  return prisma.$transaction(
    async (tx) => {
      const [gone] = await tx.$queryRaw<Array<{ name: string; taken: number }>>`
        DELETE FROM "ModelRun" WHERE id = ${run.id} AND "projectId" = ${project.id}
        RETURNING name, taken`;
      if (!gone) return false;
      await logActivity(tx, {
        orgId: project.orgId,
        projectId: project.id,
        actorId,
        action: 'model_run.deleted',
        detail: { runId: run.id, name: gone.name, answers: gone.taken },
      });
      return true;
    },
    { timeout: 60_000 },
  );
}

// Reading -----------------------------------------------------------------------------

/**
 * A run of the project by its id. The project comes from `requireProject`, so
 * a run of another organisation is as missing as its project.
 */
export async function requireRun(projectId: string, runId: string | undefined) {
  const run = await prisma.modelRun.findFirst({
    where: { id: runId ?? '', projectId },
    include: WITH_VERSION,
  });
  if (!run) throw notFound('This project has no such run. It may have been deleted.');
  return run;
}

export type RunNumbers = {
  /** answers of the model to tasks that are still there */
  answers: number;
  /** of those, compared with a result */
  judged: number;
  right: number;
  /** mean score of the compared ones, as for gold tasks */
  score: number | null;
  /** wrong, where several people all said the same */
  agreed: number;
};

/** The numbers of runs, as they were compared last. */
export async function runNumbers(runIds: string[]): Promise<Map<string, RunNumbers>> {
  const rows = await prisma.$queryRaw<Array<RunNumbers & { runId: string }>>`
    SELECT m."runId", count(*)::int AS answers, count(m.score)::int AS judged,
           count(*) FILTER (WHERE m.score = 1)::int AS right, avg(m.score) AS score,
           count(*) FILTER (WHERE m.score < 1 AND m.agreed)::int AS agreed
    FROM "ModelAnswer" m WHERE m."runId" = ANY(${runIds}::text[])
    GROUP BY m."runId"`;
  const byRun = new Map(rows.map(({ runId, ...numbers }) => [runId, numbers]));
  const none: RunNumbers = { answers: 0, judged: 0, right: 0, score: null, agreed: 0 };
  return new Map(runIds.map((id) => [id, byRun.get(id) ?? none]));
}

/** The cells of runs added up, over all their tasks or only some. */
async function cellCounts(
  runIds: string[],
  only: Prisma.Sql = Prisma.sql`TRUE`,
): Promise<Map<string, CellCount[]>> {
  const rows = await prisma.$queryRaw<Array<CellCount & { runId: string }>>`
    SELECT m."runId", c ->> 'p' AS p, c ->> 't' AS t, c ->> 'm' AS m, c ? 'off' AS off,
           sum((c ->> 'n')::int)::int AS n
    FROM "ModelAnswer" m, jsonb_array_elements(m.cells) c
    WHERE m."runId" = ANY(${runIds}::text[]) AND ${only}
    GROUP BY 1, 2, 3, 4, 5`;
  const byRun = new Map<string, CellCount[]>(runIds.map((id) => [id, []]));
  for (const { runId, ...cell } of rows) byRun.get(runId)?.push(cell);
  return byRun;
}

/** How many tasks have a result and no answer of the model; null when the version is gone. */
async function countMissing(run: RunWithVersion): Promise<number | null> {
  if (isGone(run)) return null;
  const [row] = await prisma.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM "Task" t
    WHERE t."projectId" = ${run.projectId}
      AND ${runWhere({ run: run.id, slice: { of: 'missing' } })}`;
  return row.n;
}

/** Everything the page of one run shows, after `catchUp`. */
export async function runResults(run: RunWithVersion, schema: TaskSchema) {
  const [numbers, cells, missing] = await Promise.all([
    runNumbers([run.id]),
    cellCounts([run.id]),
    countMissing(run),
  ]);
  const counts = cells.get(run.id)!;
  return {
    ...numbers.get(run.id)!,
    missing,
    parts: runParts(schema).map((part) => partResult(partInUse(part, counts), counts)),
  };
}

/** What a run is compared with, in words, and whether that can still change. */
export function truthOf(run: RunWithVersion) {
  return {
    scope: run.scope,
    batch: run.batchName === null ? null : { id: run.batchId, name: run.batchName },
    version: run.version && {
      number: run.version.number,
      name: run.version.name,
      deleted: run.version.deletedAt !== null,
    },
  };
}
export type RunTruth = ReturnType<typeof truthOf>;

/** The runs of a project, the newest first, with what they are compared with. */
export function listRuns(projectId: string) {
  return prisma.modelRun.findMany({
    where: { projectId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    include: WITH_VERSION,
  });
}

/**
 * `catchUp` for several runs that a page shows, which compare no more than one
 * alone would. Says whether one of them is behind still.
 */
export async function openRuns(project: Project, runs: RunWithVersion[]): Promise<boolean> {
  let behind = false;
  let limit = INLINE_LIMIT;
  for (const run of runs) {
    if (run.state !== 'READY') continue;
    const { left, compared } = await catchUp(run, project, limit);
    limit = Math.max(0, limit - compared);
    behind ||= left;
  }
  return behind;
}

/** The runs of the project among these ids that can be looked at, in the order of the ids. */
export async function readyRuns(projectId: string, ids: string[]): Promise<RunWithVersion[]> {
  const runs = await prisma.modelRun.findMany({
    where: { id: { in: ids }, projectId, state: 'READY' },
    include: WITH_VERSION,
  });
  return ids.flatMap((id) => runs.find((run) => run.id === id) ?? []);
}

/** Catches up with the runs a filter of the task table names, and says the filter in words. */
export async function openRunFilter(project: Project, filter: RunFilter): Promise<string> {
  const ids = [...new Set([filter.run, ...otherRuns(filter.slice)])];
  await openRuns(project, await readyRuns(project.id, ids));
  return runFilterWords(project, filter);
}

/** `Model run “cedar-2”: tasks the model got wrong`. */
export async function runFilterWords(
  project: Pick<Project, 'id' | 'schema'>,
  filter: RunFilter,
): Promise<string> {
  const runs = await prisma.modelRun.findMany({
    where: { id: { in: [filter.run, ...otherRuns(filter.slice)] }, projectId: project.id },
    include: WITH_VERSION,
  });
  const run = runs.find(({ id }) => id === filter.run);
  if (!run) return 'A model run that is not in this project';
  const nameOf = (id: string) => runs.find((other) => other.id === id)?.name ?? 'a deleted run';
  const words = sliceWords(filter.slice, runParts(runSchema(run, project)), nameOf);
  return `Model run “${run.name}”: tasks ${words}`;
}

/** The answers of runs to tasks, by task and run, for a list of them. */
export async function answersTo(runIds: string[], taskIds: string[]) {
  const rows = await prisma.modelAnswer.findMany({
    where: { runId: { in: runIds }, taskId: { in: taskIds } },
    select: { runId: true, taskId: true, answer: true, score: true, cells: true },
  });
  return new Map(
    rows.map((row) => [
      `${row.taskId}:${row.runId}`,
      {
        answer: row.answer as Answer,
        score: row.score,
        cells: row.cells as RunCell[],
      },
    ]),
  );
}

/**
 * Runs next to each other, on the tasks all of them have an answer and the
 * same result for. `beats[i][j]` is how many of those run `i` got right and
 * run `j` did not.
 */
export async function compareRuns(runs: RunWithVersion[], schema: TaskSchema) {
  const ids = runs.map((run) => run.id);
  const shared = Prisma.sql`m."taskId" IN (${sharedTasks(ids)})`;
  const [rows, cells, own, [answered]] = await Promise.all([
    prisma.$queryRaw<Array<{ right: string[]; n: number; score: number[] }>>`
      SELECT per."right", count(*)::int AS n,
             ARRAY[${Prisma.join(
               ids.map((_, i) => Prisma.sql`sum(per.scores[${i + 1}::int])`),
             )}]::float8[] AS score
      FROM (
        SELECT m."taskId",
               array_agg(m."runId" ORDER BY m."runId") FILTER (WHERE m.score = 1) AS "right",
               array_agg(m.score ORDER BY array_position(${ids}::text[], m."runId")) AS scores
        FROM "ModelAnswer" m
        WHERE m."runId" = ANY(${ids}::text[]) AND ${shared}
        GROUP BY m."taskId"
      ) per
      GROUP BY per."right"`,
    cellCounts(ids, shared),
    runNumbers(ids),
    prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM (
        SELECT 1 FROM "ModelAnswer" m
        WHERE m."runId" = ANY(${ids}::text[]) AND m.score IS NOT NULL
        GROUP BY m."taskId" HAVING count(*) = ${ids.length}::int) found`,
  ]);
  // each row is the tasks that exactly these runs got right
  const count = (holds: (right: string[]) => boolean) =>
    rows.reduce((sum, row) => sum + (holds(row.right ?? []) ? row.n : 0), 0);
  const tasks = count(() => true);
  const every = [...cells.values()].flat();
  const parts = runParts(schema).map((part) => partInUse(part, every));
  return {
    tasks,
    /** answered by all, but not compared with the same result */
    differing: answered.n - tasks,
    allRight: count((right) => right.length === ids.length),
    allWrong: count((right) => right.length === 0),
    beats: ids.map((a) => ids.map((b) => count((r) => r.includes(a) && !r.includes(b)))),
    runs: runs.map((run, i) => ({
      id: run.id,
      name: run.name,
      truth: truthOf(run),
      /** compared on its own page, so more than are shared */
      judged: own.get(run.id)!.judged,
      right: count((right) => right.includes(run.id)),
      score: tasks === 0 ? null : rows.reduce((sum, row) => sum + row.score[i], 0) / tasks,
      parts: parts.map((part) => partResult(part, cells.get(run.id)!)),
    })),
  };
}
