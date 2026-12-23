import { Prisma, type ExportRun, type Project } from '@prisma/client';

import { toCsvLine } from '~/domain/csv';
import { exportFormatsFor, type ExportFormat, type ExportTask } from '~/domain/export';
import {
  FAILURES_BEFORE_NOTICE,
  readExportSettings,
  TAKEN_BACK,
  TAKEN_BACK_HEADER,
  takenBackKey,
  type ExportSettings,
  type TakenBackReason,
} from '~/domain/scheduled-exports';
import { MAX_ZIP_ENTRIES } from '~/domain/zip';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma, utc } from '~/lib/db.server';
import {
  fileStorage,
  storageProblem,
  type FileStorage,
  type PreparedFile,
} from '~/lib/file-storage.server';
import { gone, notFound } from '~/lib/http';
import { JobFailed, JobLater, type JobHandler, type JobRun } from '~/lib/jobs.server';

import { logActivity } from './activity.server';
import { exportTasks } from './export.server';
import { managersOf, notify } from './notifications.server';
import { projectSchema } from './projects.server';
import { ACCEPTED_SQL } from './review-state.server';
import {
  armAll,
  countSelected,
  exportActor,
  exportSelection,
  hasFile,
  keysOf,
  lockExport,
  runJobKey,
} from './scheduled-exports.server';
import { selectionWhere } from './task-query.server';
import { logError } from '~/lib/log.server';

/**
 * Writes the files of scheduled exports, hands them out and removes them.
 *
 * Everything a file says is read in one snapshot of the database (repeatable
 * read) and goes to the storage piece by piece under no name yet. A second,
 * short transaction then holds the job, the export and the run, writes down
 * what was sent, and gives the file its name as its last step. So:
 *
 * - a process that stops before that leaves no file; one that stops between
 *   the name and the commit leaves a file that the next try replaces, since
 *   the name was decided when the run was started;
 * - a slow attempt whose job was taken over gives no name to anything.
 *
 * What is new is found by comparing and not by the clock. `ExportSent` holds a
 * mark of each result as the files have told it; a task is in the next file
 * when its mark is another one now. A change that commits while a file is
 * written is not in the snapshot, so its mark is not written down either and
 * the next file has it, whatever time it carries. Nothing is missed and
 * nothing is told twice.
 */

type Tx = Prisma.TransactionClient;

/** How long the one read behind a file may take. */
const READ_TIMEOUT_MS = 30 * 60_000;
/** Putting a long file together is up to the service. */
const FINISH_TIMEOUT_MS = 5 * 60_000;
/** Tasks asked for at once by their ids, and marks written at once. */
const SLICE = 200;
const MARKS = 5_000;
/** How long a run waits while another one of the same export is at work. */
const BUSY_MS = 30_000;
/** The lines of files that are gone are kept this long. */
const LINES_KEPT_DAYS = 365;
const DAY_MS = 24 * 3600_000;

const NO_STORAGE = 'No storage for files is set up on this server';

// What is new ------------------------------------------------------------------------

/**
 * A hash of all an export says about the result of task `t`: the result, how
 * it came about, and each accepted answer with its reviews. Made by the
 * database, so finding what changed reads no answers into the app. The name of
 * the batch and the data of the task are no result and not in it.
 */
const RESULT_MARK = Prisma.sql`md5(jsonb_build_array(
  t.consensus, t."adjudicatedAt" IS NOT NULL, t.agreement,
  (SELECT jsonb_agg(jsonb_build_array(
      a.id, a.answer, a."reviewStatus", a."submittedAt",
      (SELECT jsonb_agg(jsonb_build_array(
          r.decision, r."correctedAnswer", r."overturnedAt" IS NOT NULL, r."qaScore"
        ) ORDER BY r."createdAt", r.id)
       FROM "Review" r WHERE r."assignmentId" = a.id AND NOT r."spotCheck")
    ) ORDER BY a.id)
   FROM "Assignment" a WHERE a."taskId" = t.id AND ${ACCEPTED_SQL})
)::text)`;

type Changed = { id: string; externalId: string | null; mark: string };
type TakenBack = { id: string; externalId: string | null; reason: TakenBackReason };

/**
 * What the files of the export have not said yet. The ids and marks are held
 * in memory, some two hundred bytes a task; the tasks themselves are not.
 */
async function whatIsNew(
  tx: Tx,
  project: Project,
  scheduleId: string,
  settings: ExportSettings,
): Promise<{ changed: Changed[]; takenBack: TakenBack[] }> {
  const chosen = exportSelection(settings);
  if (!chosen) throw new JobFailed('The filter leaves out finished tasks');
  const matches = Prisma.sql`${
    chosen.selection
      ? selectionWhere(project, chosen.selection)
      : Prisma.sql`t."projectId" = ${project.id}`
  } AND t.status = 'COMPLETE' AND NOT t."isGold" AND NOT t."isQualification"`;
  const changed = await tx.$queryRaw<Changed[]>`
    SELECT m.id, m."externalId", m.mark
    FROM (
      SELECT t.id, t."externalId", t.position, ${RESULT_MARK} AS mark
      FROM "Task" t WHERE ${matches}
    ) m
    LEFT JOIN "ExportSent" s ON s."scheduleId" = ${scheduleId} AND s."taskId" = m.id
    WHERE s.mark IS DISTINCT FROM m.mark
    ORDER BY m.position, m.id`;
  const takenBack = await tx.$queryRaw<TakenBack[]>`
    SELECT s."taskId" AS id, s."externalId",
      CASE WHEN x.id IS NULL THEN 'deleted'
           WHEN x.status <> 'COMPLETE' THEN 'reopened'
           ELSE 'not_selected' END AS reason
    FROM "ExportSent" s LEFT JOIN "Task" x ON x.id = s."taskId"
    WHERE s."scheduleId" = ${scheduleId}
      AND NOT EXISTS (SELECT 1 FROM "Task" t WHERE t.id = s."taskId" AND ${matches})
    ORDER BY s."taskId"`;
  return { changed, takenBack };
}

async function* tasksOf(
  project: Project,
  ids: string[],
  options: Omit<Parameters<typeof exportTasks>[1], 'scope' | 'selection'>,
  tx: Tx,
): AsyncGenerator<ExportTask> {
  for (let i = 0; i < ids.length; i += SLICE) {
    const slice = ids.slice(i, i + SLICE);
    const selection = { kind: 'picked' as const, ids: slice };
    yield* exportTasks(project, { ...options, scope: 'complete', selection }, tx);
  }
}

async function* takenBackLines(list: TakenBack[]): AsyncGenerator<string> {
  yield toCsvLine(TAKEN_BACK_HEADER);
  for (const { id, externalId, reason } of list) {
    yield toCsvLine([id, externalId ?? '', TAKEN_BACK[reason]]);
  }
}

// Writing ------------------------------------------------------------------------------

/** Another attempt took over, or the export was removed: this run writes nothing more. */
class NotWanted extends Error {}

type Written = {
  takenAt: Date;
  tasks: number;
  /** null when there was nothing new */
  file: PreparedFile | null;
  takenBackFile: PreparedFile | null;
  news: { round: number; changed: Changed[]; takenBack: TakenBack[] } | null;
};

/** Reads one snapshot and brings its files to the storage, without a name. */
async function prepareFiles(
  tx: Tx,
  storage: FileStorage,
  run: ExportRun & { scheduleId: string },
  settings: ExportSettings,
  format: ExportFormat,
  takenAt: Date,
): Promise<Written> {
  const project = await tx.project.findUniqueOrThrow({ where: { id: run.projectId } });
  const schema = projectSchema(project);
  const overfull = (tasks: number) => {
    if (!format.archive || tasks <= MAX_ZIP_ENTRIES - 2) return;
    throw new JobFailed(
      `A ${format.label} file holds at most ${MAX_ZIP_ENTRIES - 2} tasks, and there are ${tasks}. Use a filter or another format`,
    );
  };
  const versions = format.needs === 'annotations' && settings.versions;
  const options = { annotators: settings.annotators, needs: format.needs, versions };

  let source: AsyncIterable<ExportTask>;
  let news: Written['news'] = null;
  if (settings.content === 'new') {
    // read before anything else that counts: a "start over" after it is seen at the end
    const { round } = await tx.exportSchedule.findUniqueOrThrow({
      where: { id: run.scheduleId },
      select: { round: true },
    });
    const { changed, takenBack } = await whatIsNew(tx, project, run.scheduleId, settings);
    news = { round, changed, takenBack };
    if (changed.length + takenBack.length === 0) {
      return { takenAt, tasks: 0, file: null, takenBackFile: null, news };
    }
    overfull(changed.length);
    const ids = changed.map((task) => task.id);
    source = tasksOf(project, ids, options, tx);
  } else {
    const chosen = exportSelection(settings);
    if (!chosen) throw new JobFailed('The filter leaves out finished tasks');
    if (format.archive) overfull(await countSelected(project, settings, tx));
    source = exportTasks(project, { ...options, ...chosen }, tx);
  }

  let tasks = 0;
  const counted = async function* () {
    for await (const task of source) {
      tasks += 1;
      yield task;
    }
  };
  const context = { schema, projectName: project.name, now: takenAt, versions };
  const file = await storage.prepare(run.key, format.write(context, counted()), format.contentType);
  let takenBackFile: PreparedFile | null = null;
  if (news && news.takenBack.length > 0) {
    try {
      takenBackFile = await storage.prepare(
        takenBackKey(run.key),
        takenBackLines(news.takenBack),
        'text/csv; charset=utf-8',
      );
    } catch (error) {
      await dropAll([file]);
      throw error;
    }
  }
  return { takenAt, tasks, file, takenBackFile, news };
}

async function dropAll(files: Array<PreparedFile | null>) {
  for (const file of files) {
    await file?.drop().catch((e: unknown) => logError('could not take back a file', e));
  }
}

/** Writes down what the files of the export have said about these tasks. */
async function rememberSent(tx: Tx, scheduleId: string, news: NonNullable<Written['news']>) {
  for (let i = 0; i < news.takenBack.length; i += MARKS) {
    const ids = news.takenBack.slice(i, i + MARKS).map((task) => task.id);
    await tx.exportSent.deleteMany({ where: { scheduleId, taskId: { in: ids } } });
  }
  for (let i = 0; i < news.changed.length; i += MARKS) {
    const slice = JSON.stringify(news.changed.slice(i, i + MARKS));
    await tx.$executeRaw`
      INSERT INTO "ExportSent" ("scheduleId", "taskId", "externalId", mark)
      SELECT ${scheduleId}, x.id, x."externalId", x.mark
      FROM jsonb_to_recordset(${slice}::jsonb) AS x(id text, "externalId" text, mark text)
      ON CONFLICT ("scheduleId", "taskId") DO UPDATE
      SET mark = EXCLUDED.mark, "externalId" = EXCLUDED."externalId"`;
  }
}

/** Takes the run, unless it is over or another run of the export is at work. */
async function takeRun(runId: string, job: JobRun) {
  return prisma.$transaction(async (tx) => {
    if (!(await job.holds(tx))) throw new NotWanted();
    const found = await tx.exportRun.findUnique({ where: { id: runId } });
    if (!found?.scheduleId) throw new NotWanted();
    if (!(await lockExport(tx, found.scheduleId))) throw new NotWanted();
    const other = await tx.exportRun.count({
      where: { scheduleId: found.scheduleId, state: 'RUNNING', id: { not: runId } },
    });
    if (other > 0) throw new JobLater(new Date(job.now().getTime() + BUSY_MS));
    const taken = await tx.exportRun.updateMany({
      where: { id: runId, state: { in: ['WAITING', 'RUNNING'] } },
      data: { state: 'RUNNING' },
    });
    if (taken.count === 0) throw new NotWanted();
    return { ...found, scheduleId: found.scheduleId };
  });
}

async function writeRun(runId: string, job: JobRun) {
  const run = await takeRun(runId, job);
  const storage = fileStorage();
  if (!storage) throw new JobFailed(NO_STORAGE);
  const settings = readExportSettings(run.settings);
  const project = await prisma.project.findUniqueOrThrow({ where: { id: run.projectId } });
  const format = exportFormatsFor(projectSchema(project).kind).find(
    (f) => f.name === settings?.format,
  );
  if (!settings || !format) throw new JobFailed('The settings of this export cannot be read');

  const written = await prisma.$transaction(
    (tx) => prepareFiles(tx, storage, run, settings, format, job.now()),
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      timeout: READ_TIMEOUT_MS,
      maxWait: 30_000,
    },
  );
  const { file, takenBackFile, tasks, news } = written;
  const takenBack = news?.takenBack.length ?? 0;
  try {
    await prisma.$transaction(
      async (tx) => {
        if (!(await job.holds(tx))) throw new NotWanted();
        const schedule = await lockExport(tx, run.scheduleId);
        if (!schedule) throw new NotWanted();
        // "start over" came meanwhile: this file would not hold everything
        if (news && news.round !== schedule.round) throw new JobLater(job.now());
        const now = job.now();
        const done = await tx.exportRun.updateMany({
          where: { id: run.id, state: 'RUNNING' },
          data: {
            state: 'DONE',
            tasks,
            takenBack: news ? takenBack : null,
            bytes: file ? file.bytes : null,
            takenAt: written.takenAt,
            finishedAt: now,
          },
        });
        if (done.count === 0) throw new NotWanted();
        await tx.exportSchedule.update({ where: { id: schedule.id }, data: { failures: 0 } });
        if (news && readExportSettings(schedule.settings)?.content === 'new') {
          await rememberSent(tx, schedule.id, news);
        }
        if (file) {
          await logActivity(tx, {
            orgId: project.orgId,
            projectId: project.id,
            ...exportActor(schedule),
            action: 'scheduled_export.written',
            detail: {
              exportId: schedule.id,
              runId: run.id,
              format: format.name,
              tasks,
              takenBack,
              annotators: settings.annotators,
            },
            createdAt: now,
          });
        }
        // an earlier try may have given names to files this one does not have
        if (job.job.attempts > 1) {
          if (!file) await storage.remove(run.key);
          if (!takenBackFile) await storage.remove(takenBackKey(run.key));
        }
        // the names come last, the main file's at the very end: who waits for it finds the other
        await takenBackFile?.place();
        await file?.place();
      },
      { timeout: FINISH_TIMEOUT_MS, maxWait: 30_000 },
    );
  } catch (error) {
    await dropAll([takenBackFile, file]);
    throw error;
  }
}

const runIdIn = (payload: unknown) => (payload as { runId: string }).runId;

/** The error as the page may show it. What it does not know goes to the log and is not repeated. */
function inWords(error: unknown): string {
  const problem = storageProblem(error);
  if (problem) return problem;
  logError('a scheduled export failed', error);
  return 'Something went wrong on the server; its log says more';
}

/**
 * The last try failed. The second time in a row tells the managers, and then
 * nobody again until a file was written. The export stays on: a storage that
 * comes back is used again without anyone having to think of it.
 */
export async function failRun(runId: string, error: string, now = new Date()) {
  const run = await prisma.$transaction(async (tx) => {
    const found = await tx.exportRun.findUnique({ where: { id: runId } });
    const schedule = found?.scheduleId ? await lockExport(tx, found.scheduleId) : null;
    if (!found || !schedule) return null;
    const failed = await tx.exportRun.updateMany({
      where: { id: runId, state: { in: ['WAITING', 'RUNNING'] } },
      data: { state: 'FAILED', error, finishedAt: now },
    });
    if (failed.count === 0) return null;
    const { failures } = await tx.exportSchedule.update({
      where: { id: schedule.id },
      data: { failures: { increment: 1 } },
    });
    if (failures === FAILURES_BEFORE_NOTICE) {
      const project = await tx.project.findUniqueOrThrow({ where: { id: schedule.projectId } });
      await notify(
        tx,
        (await managersOf(tx, project.orgId)).map((userId) => ({
          userId,
          orgId: project.orgId,
          projectId: project.id,
          kind: 'export.failed' as const,
          link: `/projects/${project.id}/export/schedules/${schedule.id}`,
          detail: { projectName: project.name, name: schedule.name },
          createdAt: now,
        })),
      );
    }
    return found;
  });
  // a try that stopped after naming a file left it there; the daily job tries again
  if (run)
    await removeFiles([run], now).catch((e: unknown) =>
      logError('could not remove the files of an export', e),
    );
}

/** Mostly waits for the database and the storage, so it runs beside the other jobs of its take. */
export const exportRunJob: JobHandler = {
  beside: true,
  async run(payload, run) {
    try {
      await writeRun(runIdIn(payload), run);
    } catch (error) {
      if (error instanceof NotWanted) return;
      if (error instanceof JobFailed || error instanceof JobLater) throw error;
      // kept on the job and on the run, so it holds nothing of the storage
      throw new Error(inWords(error));
    }
  },
  giveUp: (payload, error) => failRun(runIdIn(payload), error),
};

// Removing -----------------------------------------------------------------------------

/** Removes the objects of runs and then says so on their lines. */
async function removeFiles(runs: Array<Pick<ExportRun, 'id' | 'key'>>, now: Date) {
  const storage = fileStorage();
  if (!storage) return;
  for (const run of runs) {
    for (const key of keysOf(run)) await storage.remove(key);
    await prisma.exportRun.updateMany({
      where: { id: run.id, removedAt: null },
      data: { removedAt: now },
    });
  }
}

/** Runs that have a file whose time is over, that failed, or whose export was removed. */
function filesToRemove(now: Date) {
  return prisma.$queryRaw<Array<{ id: string; key: string }>>`
    SELECT r.id, r.key FROM "ExportRun" r LEFT JOIN "ExportSchedule" s ON s.id = r."scheduleId"
    WHERE r."removedAt" IS NULL AND (
      s.id IS NULL
      OR r.state = 'FAILED'
      OR (r.state = 'DONE' AND r.bytes IS NOT NULL
          AND r."finishedAt" < ${utc(now)} - s."keepDays" * interval '1 day')
    )
    ORDER BY r.id LIMIT 200`;
}

export async function cleanUpExports(now: Date): Promise<void> {
  if (fileStorage()) {
    for (;;) {
      const runs = await filesToRemove(now);
      if (runs.length === 0) break;
      await removeFiles(runs, now);
    }
  }
  await prisma.exportRun.deleteMany({
    where: {
      OR: [
        { scheduleId: null, removedAt: { not: null } },
        {
          finishedAt: { lt: new Date(now.getTime() - LINES_KEPT_DAYS * DAY_MS) },
          OR: [{ removedAt: { not: null } }, { state: 'DONE', bytes: null }],
        },
      ],
    },
  });
}

/** Runs nobody works on any more, because their job is gone, would hold up the export for good. */
async function endLostRuns(now: Date) {
  const runs = await prisma.exportRun.findMany({
    where: {
      state: { in: ['WAITING', 'RUNNING'] },
      createdAt: { lt: new Date(now.getTime() - DAY_MS) },
      scheduleId: { not: null },
    },
    select: { id: true },
  });
  for (const { id } of runs) {
    const open = await prisma.job.count({
      where: { key: runJobKey(id), doneAt: null, failedAt: null },
    });
    if (open === 0) await failRun(id, 'The file was never written: its job is gone', now);
  }
}

/** Once a day, and after an export was removed. */
export const exportDayJob: JobHandler = {
  daily: true,
  beside: true,
  async run(_payload, run) {
    const now = run.now();
    await armAll(now);
    await endLostRuns(now);
    try {
      await cleanUpExports(now);
    } catch (error) {
      throw new Error(inWords(error));
    }
  },
};

// Handing out ----------------------------------------------------------------------------

/**
 * The file of a run, for somebody `requireProject` let have the labels. Who
 * took it is recorded before the first byte goes out, as with every export.
 */
export async function downloadFile(
  current: CurrentUser,
  project: Project,
  runId: string,
  part: 'file' | 'taken-back',
  headOnly: boolean,
): Promise<Response> {
  const run = await prisma.exportRun.findFirst({
    where: { id: runId, projectId: project.id, scheduleId: { not: null } },
    include: { schedule: { select: { name: true } } },
  });
  if (!run || (part === 'taken-back' && !run.takenBack)) throw notFound('File not found');
  const key = part === 'file' ? run.key : takenBackKey(run.key);
  const size = hasFile(run) ? await fileStorage()?.size(key) : null;
  if (size === null || size === undefined) {
    throw gone('This file is not in the storage any more.');
  }
  const format = readExportSettings(run.settings)?.format;
  const type =
    part === 'taken-back'
      ? 'text/csv; charset=utf-8'
      : exportFormatsFor(projectSchema(project).kind).find((f) => f.name === format)?.contentType;
  const headers = {
    'Content-Type': type ?? 'application/octet-stream',
    'Content-Length': String(size),
    'Content-Disposition': `attachment; filename="${key.slice(key.lastIndexOf('/') + 1)}"`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  };
  if (headOnly) return new Response(null, { headers });
  const body = await fileStorage()!.stream(key);
  if (!body) throw gone('This file is not in the storage any more.');
  await logActivity(prisma, {
    orgId: project.orgId,
    projectId: project.id,
    actorId: current.user.id,
    action: 'export.scheduled_file',
    detail: {
      runId: run.id,
      name: run.schedule?.name ?? '',
      file: run.key.split('/').pop()!,
      part,
    },
  });
  return new Response(body, { headers });
}
