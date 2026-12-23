import { Prisma, type Batch, type ImportFormat, type TaskStatus } from '@prisma/client';

import type { Answer } from '~/domain/answers';
import type { AudienceChoice } from '~/domain/audience';
import { contentHasher } from '~/domain/content-hash';
import {
  duplicatesIn,
  findDuplicates,
  readDuplicateCounts,
  reportDuplicates,
  type DuplicateChoice,
  type DuplicateReport,
} from '~/domain/duplicates';
import type { ImportError, ImportRow } from '~/domain/import';
import type { MoveReport, Tool } from '~/domain/moving/common';
import { taskPreview } from '~/domain/preview';
import { diffSchema } from '~/domain/schema-diff';
import { parseTaskSchema, type TaskSchema } from '~/domain/task-schema';
import type { TokenRef } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';

import { logActivity, type ActivityInput } from './activity.server';
import type { ApiCall } from './api-answers.server';
import {
  audiencesOf,
  batchCoverage,
  QUALIFICATION_FOR_ALL,
  resolveAudience,
  writeAudience,
} from './audience.server';
import { queueMoved } from './automation-events.server';
import { hashesMissing, lockImports, tasksWithHashes } from './duplicates.server';
import { claimFiles, dropUnusedFiles, FilesChanged, type BatchFile } from './files.server';
import { lockPracticeLine, practiceContent } from './practice-content.server';
import { startPrelabel } from './prelabel.server';

export type CreateBatchResult =
  | {
      ok: true;
      batch: Batch;
      /** tasks in the batch */
      tasks: number;
      /** an earlier upload with the same Idempotency-Key made it; nothing new was written */
      repeated: boolean;
      /** rows that were there already; null for a qualification test, which is not compared */
      duplicates: DuplicateReport | null;
    }
  /** `files_changed`: a file its rows name was removed, or brought by another import */
  | { ok: false; error: 'schema_changed' | 'key_reused' | 'files_changed' }
  /**
   * Nothing was written: the file has rows that are there already and the
   * choice was to stop then (`duplicates`), or to leave them out and that
   * was all of them (`nothing_left`).
   */
  | { ok: false; error: 'duplicates' | 'nothing_left'; duplicates: DuplicateReport }
  /** gold tasks or test questions whose content is a practice task: people know their answer */
  | { ok: false; error: 'practice'; rows: ImportError[] }
  /** who the batch is for could not be used, and why */
  | { ok: false; error: 'audience'; message: string };

/** What a line number of a file in this format counts. */
const lineUnit = (format: ImportFormat) =>
  format === 'JSON' || format === 'YOLO' ? 'item' : 'line';

/**
 * The batch an earlier upload with this key made, as its first result said,
 * when the body was the same. The same key with another body is refused: the
 * file it carries would otherwise be dropped without a word.
 */
export async function earlierBatch(
  db: Prisma.TransactionClient | typeof prisma,
  projectId: string,
  key: string,
  hash: string | null,
): Promise<CreateBatchResult | null> {
  const batch = await db.batch.findUnique({
    where: { projectId_idempotencyKey: { projectId, idempotencyKey: key } },
  });
  if (!batch) return null;
  if (batch.idempotencyHash !== hash) return { ok: false, error: 'key_reused' };
  const tasks = await db.task.count({ where: { batchId: batch.id } });
  const counts = readDuplicateCounts(batch.duplicates);
  return {
    ok: true,
    batch,
    tasks,
    repeated: true,
    duplicates: counts && {
      ...counts,
      rows: tasks + counts.leftOut,
      unit: lineUnit(batch.format),
      examples: [],
    },
  };
}

/**
 * Creates a batch and its tasks, all of them or none. Task positions continue
 * after the project's last task.
 *
 * `schema` is the one the rows, and their gold answers, were validated
 * against. The project row is held while the tasks are written, and the batch
 * is refused when the saved schema is no longer that one. A settings save
 * asks for a stronger lock on the same row, so it either waits for this import
 * and then counts its gold answers, or it was first, and then the file has to
 * be read again against the new schema.
 *
 * Imports into one project run one after the other (`lockImports`), so rows
 * that are there already are looked for in what every other import has
 * written, and two of them at once cannot both take in the same row when it
 * was to be left out.
 */
export async function createBatch(
  projectId: string,
  input: {
    name: string;
    format: ImportFormat;
    rows: ImportRow[];
    qualification?: boolean;
    schema: TaskSchema;
    /** who imports it, for the audit trail */
    actorId: string;
    /**
     * An upload that is sent again with the same key, in the same project,
     * gets the batch the first one made instead of a second copy.
     */
    idempotencyKey?: string | null;
    /** the SHA-256 of the upload's body, kept with the key */
    idempotencyHash?: string | null;
    /** for the audit trail: the import page or the API */
    via?: 'page' | 'api';
    token?: TokenRef;
    /**
     * Who the batch is for; left out or null is everyone. It is written with
     * the tasks, so nobody else gets one of them in between.
     */
    audience?: AudienceChoice;
    /** what to do with rows that are there already; they are taken in when it is left out */
    duplicates?: DuplicateChoice;
    /** the files of this installation that the rows name; they get their names here */
    files?: BatchFile[];
    /**
     * Work from another tool. A row with a `result` is finished, or waits in
     * adjudication when somebody is to look at it first. It gets no Assignment:
     * nobody here did it, so nothing that counts submissions, pay or time may
     * see it (docs/architecture.md, "Work from another tool").
     */
    moved?: {
      tool: Tool;
      review: boolean;
      report: Pick<MoveReport, 'as' | 'leftOut' | 'unit' | 'problems' | 'more'>;
    };
  },
  /** a transaction to write in, when the project is made in the same one */
  outer?: Prisma.TransactionClient,
): Promise<CreateBatchResult> {
  const key = input.idempotencyKey ?? null;
  try {
    return await writeBatch(projectId, input, key, outer);
  } catch (error) {
    // two uploads with the same key at once: the second one's insert breaks
    // the unique key, and it answers with the first one's batch
    if (key && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const earlier = await earlierBatch(prisma, projectId, key, input.idempotencyHash ?? null);
      if (earlier) return earlier;
    }
    if (error instanceof FilesChanged) return { ok: false, error: 'files_changed' };
    throw error;
  }
}

/** The columns of a task that was answered in another tool. */
function resultFrom(tool: Tool, answer: Answer, review: boolean, now: Date) {
  const value = answer as Prisma.InputJsonValue;
  return review
    ? {
        importedFrom: tool,
        status: 'ADJUDICATION' as const,
        majority: value,
        escalatedAt: now,
      }
    : { importedFrom: tool, status: 'COMPLETE' as const, consensus: value, completedAt: now };
}

async function writeBatch(
  projectId: string,
  input: Parameters<typeof createBatch>[1],
  key: string | null,
  outer?: Prisma.TransactionClient,
): Promise<CreateBatchResult> {
  const { moved } = input;
  const hasher = contentHasher(input.schema);
  // Made before any lock is taken. A gold row repeats another one on purpose
  // and a test question is not work, so neither has one: it is not compared
  // and nothing is ever found to be the same as it.
  const hashes = input.rows.map((row) =>
    hasher === null || input.qualification || row.gold !== undefined ? null : hasher.hash(row.data),
  );
  const write = async (tx: Prisma.TransactionClient): Promise<CreateBatchResult> => {
    await lockImports(tx, projectId);
    const tests = input.rows.filter((row) => input.qualification || row.gold !== undefined);
    if (tests.length > 0) await lockPracticeLine(tx, projectId);
    if (key) {
      const earlier = await earlierBatch(tx, projectId, key, input.idempotencyHash ?? null);
      if (earlier) return earlier;
    }
    const [project] = await tx.$queryRaw<
      Array<{ orgId: string; schema: unknown; prelabel: unknown }>
    >`
      SELECT "orgId", schema, prelabel FROM "Project" WHERE id = ${projectId} FOR SHARE`;
    const saved = parseTaskSchema(project?.schema);
    if (!saved.ok || diffSchema(saved.schema, input.schema).length > 0) {
      return { ok: false, error: 'schema_changed' };
    }
    if (tests.length > 0) {
      const isPractice = await practiceContent(tx, projectId, input.schema);
      const rows = tests.flatMap(({ line, data }) => {
        const number = isPractice(data);
        return number === undefined
          ? []
          : [
              {
                line,
                message: `This is practice task ${number}, so people have seen the right answer. It cannot be gold or a question of the test`,
              },
            ];
      });
      if (rows.length > 0) return { ok: false, error: 'practice', rows };
    }
    const choice = input.audience ?? null;
    if (choice && input.qualification) {
      return { ok: false, error: 'audience', message: QUALIFICATION_FOR_ALL };
    }
    const resolved = await resolveAudience(tx, { id: projectId, orgId: project.orgId }, choice);
    if (!resolved.ok) return { ok: false, error: 'audience', message: resolved.error };

    let report: DuplicateReport | null = null;
    let kept = input.rows.map((row, i) => ({ row, hash: hashes[i] }));
    if (!input.qualification) {
      const known = await tasksWithHashes(tx, projectId, [
        ...new Set(hashes.filter((hash) => hash !== null)),
      ]);
      const found = findDuplicates(hashes, known);
      report = reportDuplicates(input.rows, found, {
        complete: !(await hashesMissing(tx, projectId, hasher)),
        unit: lineUnit(input.format),
        preview: (data) => taskPreview(input.schema, data),
      });
      if (found.size > 0 && input.duplicates === 'stop') {
        return { ok: false, error: 'duplicates', duplicates: report };
      }
      if (found.size > 0 && input.duplicates === 'skip') {
        kept = kept.filter((_, i) => !found.has(i));
        report.leftOut = found.size;
        if (kept.length === 0) return { ok: false, error: 'nothing_left', duplicates: report };
      }
    }

    const now = new Date();
    const answered = kept.filter(
      ({ row }) =>
        row.result !== undefined || row.suggestion !== undefined || row.gold !== undefined,
    ).length;
    const last = await tx.task.aggregate({ where: { projectId }, _max: { position: true } });
    const start = (last._max.position ?? 0) + 1;
    const batch = await tx.batch.create({
      data: {
        projectId,
        name: input.name,
        format: input.format,
        importedFrom: moved?.tool,
        importReport: moved && { ...moved.report, answered, open: kept.length - answered },
        idempotencyKey: key,
        idempotencyHash: key ? (input.idempotencyHash ?? null) : null,
        // the project's rule runs over the batch after the import, off the request
        prelabelState: project?.prelabel != null && !input.qualification ? 'PENDING' : null,
        duplicates: report
          ? {
              inProject: report.inProject,
              inFile: report.inFile,
              leftOut: report.leftOut,
              complete: report.complete,
            }
          : undefined,
      },
    });
    await tx.task.createMany({
      data: kept.map(({ row, hash }, i) => ({
        projectId,
        batchId: batch.id,
        externalId: row.externalId,
        position: start + i,
        data: row.data as Prisma.InputJsonValue,
        contentHash: hash,
        isGold: row.gold !== undefined && !input.qualification,
        isQualification: input.qualification ?? false,
        goldAnswer: row.gold === undefined ? undefined : (row.gold as Prisma.InputJsonValue),
        // a suggestion from the file, kept apart from every answer
        suggestion:
          row.suggestion === undefined ? undefined : (row.suggestion as Prisma.InputJsonValue),
        suggestionSource: row.suggestion === undefined ? undefined : 'file',
        ...(moved && row.result !== undefined
          ? resultFrom(moved.tool, row.result, moved.review, now)
          : {}),
      })),
    });
    if (choice) await writeAudience(tx, batch.id, choice);
    if (input.files?.length) await claimFiles(tx, projectId, input.files);
    // the job commits with the batch, so a crash cannot leave one without the other
    if (batch.prelabelState === 'PENDING') await startPrelabel(tx, batch.id);
    await logActivity(tx, {
      projectId,
      actorId: input.actorId,
      token: input.token,
      action: 'batch.imported',
      detail: {
        batchId: batch.id,
        name: input.name,
        format: input.format,
        tasks: kept.length,
        qualification: input.qualification ?? false,
        ...(moved
          ? {
              from: moved.tool,
              finished: moved.review
                ? 0
                : kept.filter(({ row }) => row.result !== undefined).length,
            }
          : {}),
        ...(report && report.leftOut > 0
          ? { leftOut: report.leftOut }
          : report && duplicatesIn(report) > 0
            ? { duplicates: duplicatesIn(report) }
            : {}),
        ...(input.via === 'api' ? { via: 'api' } : {}),
        ...(choice ? { audience: resolved.audience.names } : {}),
      },
    });
    await queueMoved(tx, projectId);
    return { ok: true, batch, tasks: kept.length, repeated: false, duplicates: report };
  };
  if (outer) return write(outer);
  // room for waiting behind other imports into the project
  return prisma.$transaction(write, { maxWait: 10_000, timeout: 60_000 });
}

/**
 * A project's batches with their progress. Gold tasks and qualification
 * questions never complete, so they are counted apart (as `projectProgress`
 * does) and a batch that contains some can still read as done. Each comes with
 * who it is for and whether they can finish it.
 */
export async function listBatches(projectId: string) {
  const [batches, counts] = await Promise.all([
    prisma.batch.findMany({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
      // up to 500 lines, which only the page of the batch shows
      omit: { importReport: true },
    }),
    prisma.task.groupBy({
      by: ['batchId', 'status', 'isGold', 'isQualification'],
      where: { projectId },
      _count: { _all: true },
    }),
  ]);
  const [audiences, coverage] = await Promise.all([
    audiencesOf(batches),
    batchCoverage({ projectId }),
  ]);
  return batches.map((batch) => {
    const mine = counts.filter((c) => c.batchId === batch.id);
    const sum = (rows: typeof mine) => rows.reduce((n, c) => n + c._count._all, 0);
    const regular = mine.filter((c) => !c.isGold && !c.isQualification);
    return {
      ...batch,
      total: sum(regular),
      complete: sum(regular.filter((c) => c.status === 'COMPLETE')),
      adjudication: sum(regular.filter((c) => c.status === 'ADJUDICATION')),
      gold: sum(mine.filter((c) => c.isGold)),
      qualification: sum(mine.filter((c) => c.isQualification)),
      audienceNames: audiences.get(batch.id)?.names ?? null,
      coverage: coverage.get(batch.id) ?? null,
    };
  });
}

/** How far one batch is, counted as in `listBatches`; null when the project has no such batch. */
export async function batchProgress(projectId: string, batchId: string) {
  const [batch, counts] = await Promise.all([
    prisma.batch.findFirst({
      where: { id: batchId, projectId },
      select: { id: true, name: true },
    }),
    prisma.task.groupBy({
      by: ['status'],
      where: { projectId, batchId, isGold: false, isQualification: false },
      _count: { _all: true },
    }),
  ]);
  if (!batch) return null;
  const count = (status: TaskStatus) =>
    counts.find((row) => row.status === status)?._count._all ?? 0;
  return {
    ...batch,
    tasks: counts.reduce((n, row) => n + row._count._all, 0),
    complete: count('COMPLETE'),
    adjudication: count('ADJUDICATION'),
  };
}

type QueueChange = { ok: true } | { ok: false; error: 'not_found' | 'unchanged' };

/** Who changes a batch: a person, or an automation by its name. */
export type BatchActor = Pick<ActivityInput, 'actorId' | 'actorName' | 'token'>;

/**
 * Sets how early a batch is handed out: batches with a higher number come
 * first. It changes which task the next claim gets and nothing else: claims
 * that exist keep their task.
 */
export async function setBatchPriority(
  projectId: string,
  batchId: string,
  actorId: string,
  priority: number,
  now = new Date(),
): Promise<QueueChange> {
  return prisma.$transaction((tx) =>
    changeBatchPriority(tx, projectId, batchId, { actorId }, priority, now),
  );
}

export async function changeBatchPriority(
  tx: Prisma.TransactionClient,
  projectId: string,
  batchId: string,
  actor: BatchActor,
  priority: number,
  now: Date,
): Promise<QueueChange> {
  const batch = await tx.batch.findFirst({ where: { id: batchId, projectId } });
  if (!batch) return { ok: false, error: 'not_found' };
  const changed = await tx.batch.updateMany({
    where: { id: batchId, priority: { not: priority } },
    data: { priority },
  });
  if (changed.count === 0) return { ok: false, error: 'unchanged' };
  await logActivity(tx, {
    projectId,
    ...actor,
    action: 'batch.priority',
    detail: { batchId, name: batch.name, from: batch.priority, to: priority },
    createdAt: now,
  });
  return { ok: true };
}

/**
 * Pauses a batch or resumes it. A paused batch hands out nothing new from the
 * next claim on. Tasks that are being worked on can be finished, and nothing
 * else about the batch changes, so resuming picks up exactly where it was:
 * tasks that have some of their answers get the rest then.
 */
export async function setBatchPaused(
  projectId: string,
  batchId: string,
  actorId: string,
  paused: boolean,
  now = new Date(),
): Promise<QueueChange> {
  return prisma.$transaction(async (tx) => {
    const result = await changeBatchPaused(tx, projectId, batchId, { actorId }, paused, now);
    if (result.ok) await queueMoved(tx, projectId, now);
    return result;
  });
}

export async function changeBatchPaused(
  tx: Prisma.TransactionClient,
  projectId: string,
  batchId: string,
  actor: BatchActor,
  paused: boolean,
  now: Date,
): Promise<QueueChange> {
  const batch = await tx.batch.findFirst({ where: { id: batchId, projectId } });
  if (!batch) return { ok: false, error: 'not_found' };
  // the write names the state it expects, so two managers pressing the
  // button at once leave one entry in the activity log
  const changed = await tx.batch.updateMany({
    where: { id: batchId, pausedAt: paused ? null : { not: null } },
    data: { pausedAt: paused ? now : null },
  });
  if (changed.count === 0) return { ok: false, error: 'unchanged' };
  await logActivity(tx, {
    projectId,
    ...actor,
    action: paused ? 'batch.paused' : 'batch.resumed',
    detail: { batchId, name: batch.name },
    createdAt: now,
  });
  return { ok: true };
}

/**
 * Pauses or resumes a batch and sets its priority in one go, for the API:
 * what is given is made so, and what is so already is no change. The two
 * parts are those of the batch page, with their entries in the audit trail.
 */
export async function changeBatch(
  projectId: string,
  batchId: string,
  actorId: string,
  change: { priority?: number; paused?: boolean },
  api: ApiCall<{ batch: Batch; changed: boolean }>,
  now = new Date(),
): Promise<{ batch: Batch; changed: boolean } | null> {
  const actor = { actorId, token: api.token };
  return prisma.$transaction(async (tx) => {
    let changed = false;
    if (change.priority !== undefined) {
      const set = await changeBatchPriority(tx, projectId, batchId, actor, change.priority, now);
      if (set.ok) changed = true;
    }
    if (change.paused !== undefined) {
      const set = await changeBatchPaused(tx, projectId, batchId, actor, change.paused, now);
      if (set.ok) {
        changed = true;
        await queueMoved(tx, projectId, now);
      }
    }
    const batch = await tx.batch.findFirst({ where: { id: batchId, projectId } });
    if (!batch) return null;
    const result = { batch, changed };
    if (changed) await api.keep(tx, result);
    return result;
  });
}

/**
 * What is going on in a batch right now, for its page: open tasks, how many
 * of those already have some answers (they wait while the batch is paused),
 * and claims that are being worked on.
 */
export async function batchStanding(batchId: string, now = new Date()) {
  const regular = { batchId, status: 'OPEN', isGold: false, isQualification: false } as const;
  const [open, partial, claims] = await Promise.all([
    prisma.task.count({ where: regular }),
    prisma.task.count({
      where: { ...regular, assignments: { some: { status: 'SUBMITTED' } } },
    }),
    prisma.assignment.count({
      where: { task: { batchId }, status: 'ACTIVE', expiresAt: { gt: now } },
    }),
  ]);
  return { open, partial, claims };
}

export type DeleteBatchResult = { ok: true; tasks: number } | { ok: false; error: string };

/**
 * Removes a batch and its tasks. Only allowed while nobody has submitted or
 * skipped any of its tasks, so no paid or reviewed work is lost.
 */
export async function deleteBatch(
  projectId: string,
  batchId: string,
  actorId: string,
): Promise<DeleteBatchResult> {
  return prisma.$transaction(async (tx) => {
    // waits for tasks on their way in from another batch (moveTasks), which
    // may bring work with them, before it looks for work
    await tx.$queryRaw`
      SELECT id FROM "Batch" WHERE id = ${batchId} AND "projectId" = ${projectId} FOR UPDATE`;
    const batch = await tx.batch.findFirst({ where: { id: batchId, projectId } });
    if (!batch) return { ok: false, error: 'Batch not found.' };
    const worked = await tx.assignment.count({
      where: { task: { batchId }, status: { in: ['SUBMITTED', 'SKIPPED'] } },
    });
    if (worked > 0) {
      return { ok: false, error: 'Tasks in this batch already have work on them.' };
    }
    // answers from another tool have no assignment, but there is what came after them
    if ((await tx.clientVerdict.count({ where: { batchId } })) > 0) {
      return { ok: false, error: 'A client has decided on this batch already.' };
    }
    const settled = await tx.task.count({
      where: { batchId, importedFrom: { not: null }, adjudicatedAt: { not: null } },
    });
    if (settled > 0) {
      return { ok: false, error: 'Reviewers have settled tasks of this batch already.' };
    }
    const tasks = await tx.task.count({ where: { batchId } });
    await tx.batch.delete({ where: { id: batchId } });
    await dropUnusedFiles(tx, projectId);
    await logActivity(tx, {
      projectId,
      actorId,
      action: 'batch.deleted',
      detail: { batchId, name: batch.name, tasks },
    });
    return { ok: true, tasks };
  });
}
