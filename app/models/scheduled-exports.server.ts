import { createHash } from 'node:crypto';

import type { ExportRun, ExportSchedule, Prisma, Project } from '@prisma/client';

import { exportFormatsFor, findExportFormat } from '~/domain/export';
import {
  describeExport,
  exportFileBase,
  exportFilter,
  isExportDays,
  nextTime,
  nextTimes,
  readExportSettings,
  takenBackKey,
  type ExportCause,
  type ExportInput,
  type ExportSettings,
  type ExportTimes,
} from '~/domain/scheduled-exports';
import { filterParams, isFiltered, readTaskView } from '~/domain/task-filters';
import { prisma } from '~/lib/db.server';
import { fileStorage, storageKey } from '~/lib/file-storage.server';
import { notFound } from '~/lib/http';
import { enqueueJob, wakeJobs, type JobHandler } from '~/lib/jobs.server';
import { paginate, readPage } from '~/lib/pagination';

import { logActivity } from './activity.server';
import { filterInWords } from './dataset-versions.server';
import { countExportSelection, countExportTasks, type ExportOptions } from './export.server';
import { slug } from './label-export.server';
import { projectSchema } from './projects.server';
import { listTaskBatches } from './task-query.server';

/**
 * Exports a project writes to its file storage by itself: making and changing
 * them, when they are due and what starts one. Writing the file is
 * `export-files.server.ts`.
 *
 * An export belongs to the project and runs in its own name, so it goes on
 * when whoever made it leaves. Making one takes the right to export labels,
 * and what it writes is what the Export tab gives a person with that right.
 *
 * Every change of an export and every start takes the lock of its row, so a
 * run is never started twice for one event and never by two at once.
 */

type Tx = Prisma.TransactionClient;
/** `schema`: a filter names the labels of the project */
type ProjectRef = Pick<Project, 'id' | 'orgId' | 'schema'>;

export const EXPORT_RUN_JOB = 'export-run';
export const EXPORT_TIME_JOB = 'export-time';
export const EXPORT_DAY_JOB = 'export-day';

/** Exports one project can have. */
export const MAX_EXPORTS = 20;
/** Tries before a run counts as failed: now, after half a minute and a minute after that. */
const RUN_ATTEMPTS = 3;

/** Who the audit trail names for what an export does by itself. */
export function exportActor(schedule: { name: string }) {
  return { actorId: null, actorName: `Scheduled export “${schedule.name}”` };
}

export async function lockExport(tx: Tx, id: string): Promise<ExportSchedule | null> {
  await tx.$queryRaw`SELECT id FROM "ExportSchedule" WHERE id = ${id} FOR UPDATE`;
  return tx.exportSchedule.findUnique({ where: { id } });
}

export function timesOf(
  schedule: Pick<ExportSchedule, 'days' | 'dayOfMonth' | 'hour'>,
): ExportTimes {
  const { days, dayOfMonth, hour } = schedule;
  // a key from a newer version is not guessed at
  return { days: isExportDays(days) ? days : 'never', dayOfMonth, hour };
}

/** The tasks the settings ask for, in the words of `exportTasks`. Null when they can match nothing. */
export function exportSelection(
  settings: ExportSettings,
): Pick<ExportOptions, 'scope' | 'selection'> | null {
  const filter = exportFilter(settings);
  if (!filter) return null;
  const scope = settings.content === 'all' ? 'all' : 'complete';
  const filtered = settings.query !== '';
  return { scope, selection: filtered ? { kind: 'filter', filter } : null };
}

export async function countSelected(
  project: Project,
  settings: ExportSettings,
  db: typeof prisma | Tx = prisma,
): Promise<number> {
  const chosen = exportSelection(settings);
  if (!chosen) return 0;
  return chosen.selection
    ? countExportSelection(project, chosen.selection, db)
    : countExportTasks(project, chosen.scope, null, db);
}

async function wordsOf(
  project: Pick<Project, 'id' | 'schema'>,
  settings: ExportSettings,
): Promise<string> {
  const filter = exportFilter(settings);
  if (!filter || !isFiltered(filter)) return '';
  return filterInWords(project, filter, { withStatus: settings.content === 'all' });
}

/** The whole export in one sentence, with the names as they are now. */
export async function exportSentence(
  project: Pick<Project, 'id' | 'schema'>,
  input: Pick<ExportInput, 'settings' | 'times' | 'keepDays'>,
): Promise<string> {
  const { settings } = input;
  return describeExport(input, {
    format: findExportFormat(settings.format)?.label ?? settings.format,
    filter: await wordsOf(project, settings),
  });
}

/** What the form starts from: the formats, the batches, and the filter with what it finds now. */
export async function exportForm(project: Project, address: string, now = new Date()) {
  const { filter } = readTaskView(new URLSearchParams(address));
  const query = filterParams(filter).toString();
  const settings: ExportSettings = {
    format: '',
    content: 'complete',
    query,
    annotators: 'pseudonym',
    versions: false,
  };
  const several = filter.batches.length > 1;
  const [filterText, finished, all, batches] = await Promise.all([
    // with the status, also where finished tasks are a given: it may be what does not fit
    isFiltered(filter) ? filterInWords(project, filter, { withStatus: true }) : '',
    countSelected(project, settings),
    countSelected(project, { ...settings, content: 'all' }),
    listTaskBatches(project.id),
  ]);
  return {
    formats: exportFormatsFor(projectSchema(project).kind).map((format) => ({
      name: format.name,
      label: format.label,
      hint: format.hint,
      annotations: format.needs === 'annotations',
    })),
    batches: several || batches.length < 2 ? null : batches.map(({ id, name }) => ({ id, name })),
    batch: several ? '' : (filter.batches[0] ?? ''),
    filter: several ? query : filterParams({ ...filter, batches: [] }).toString(),
    filterText,
    tasks: { finished, all },
    now,
  };
}

const inputOf = (schedule: ExportSchedule): ExportInput | null => {
  const settings = readExportSettings(schedule.settings);
  if (!settings) return null;
  const { name, keepDays } = schedule;
  return { name, settings, times: timesOf(schedule), keepDays };
};

/** Changes with every setting and with nothing else: a run does not make an open form old. */
function versionOf(schedule: ExportSchedule): string {
  const { name, settings, days, dayOfMonth, hour, keepDays } = schedule;
  const read = readExportSettings(settings);
  return createHash('sha256')
    .update(JSON.stringify([name, read, days, dayOfMonth, hour, keepDays]))
    .digest('hex')
    .slice(0, 16);
}

// Making and changing ----------------------------------------------------------------

/** Puts the next time into the queue. The key names the time, so one time has one job. */
async function arm(tx: Tx, schedule: Pick<ExportSchedule, 'id'>, nextAt: Date | null) {
  if (!nextAt) return;
  const at = nextAt.toISOString();
  await enqueueJob(tx, {
    kind: EXPORT_TIME_JOB,
    payload: { scheduleId: schedule.id, at },
    key: `${EXPORT_TIME_JOB}:${schedule.id}:${at}`,
    runAt: nextAt,
  });
}

const columnsOf = ({ name, settings, times, keepDays }: ExportInput) => ({
  name,
  settings: settings as Prisma.InputJsonObject,
  ...times,
  keepDays,
});

/** Makes an export. The same form posted twice makes one. */
export async function createExport(
  project: ProjectRef,
  actorId: string,
  input: ExportInput & { requestKey: string },
  now = new Date(),
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const { requestKey } = input;
  const rule = await exportSentence(project, input);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`export-schedules:${project.id}`}))`;
    const again = await tx.exportSchedule.findUnique({
      where: { projectId_requestKey: { projectId: project.id, requestKey } },
      select: { id: true },
    });
    if (again) return { ok: true, id: again.id };
    if ((await tx.exportSchedule.count({ where: { projectId: project.id } })) >= MAX_EXPORTS) {
      return {
        ok: false,
        error: `A project has at most ${MAX_EXPORTS} scheduled exports. Remove one first.`,
      };
    }
    const maker = await tx.user.findUniqueOrThrow({
      where: { id: actorId },
      select: { name: true },
    });
    const schedule = await tx.exportSchedule.create({
      data: {
        projectId: project.id,
        ...columnsOf(input),
        nextAt: nextTime(input.times, now),
        requestKey,
        createdByName: maker.name,
        createdAt: now,
      },
    });
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'scheduled_export.created',
      detail: { exportId: schedule.id, name: schedule.name, rule },
      createdAt: now,
    });
    await arm(tx, schedule, schedule.nextAt);
    return { ok: true, id: schedule.id };
  });
}

/** Forgets what the files have said so far, so the next one holds everything. */
async function forgetSent(tx: Tx, scheduleId: string) {
  await tx.exportSent.deleteMany({ where: { scheduleId } });
  await tx.exportSchedule.update({ where: { id: scheduleId }, data: { round: { increment: 1 } } });
}

export type ChangeResult = 'changed' | 'unchanged' | 'stale' | 'gone';

/** Saves the form. `version` is what it was opened with: a change made meanwhile is not lost. */
export async function changeExport(
  project: ProjectRef,
  actorId: string,
  id: string,
  version: string,
  input: ExportInput,
  now = new Date(),
): Promise<ChangeResult> {
  const rule = await exportSentence(project, input);
  return prisma.$transaction(async (tx) => {
    const schedule = await lockExport(tx, id);
    if (schedule?.projectId !== project.id) return 'gone';
    if (versionOf(schedule) !== version) return 'stale';
    const before = inputOf(schedule);
    const changed = { ...schedule, ...columnsOf(input) } as ExportSchedule;
    if (versionOf(changed) === version) return 'unchanged';
    const nextAt = schedule.enabled ? nextTime(input.times, now) : null;
    await tx.exportSchedule.update({ where: { id }, data: { ...columnsOf(input), nextAt } });
    // whoever comes back to "what is new" later starts with everything again
    if (before?.settings.content === 'new' && input.settings.content !== 'new') {
      await forgetSent(tx, id);
    }
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'scheduled_export.changed',
      detail: {
        exportId: id,
        name: input.name,
        rule,
        ...(schedule.name !== input.name ? { from: schedule.name } : {}),
      },
      createdAt: now,
    });
    await arm(tx, schedule, nextAt);
    return 'changed';
  });
}

/** Turns it on or off. Off, it can still be started by hand. */
export async function switchExport(
  project: ProjectRef,
  actorId: string,
  id: string,
  on: boolean,
  now = new Date(),
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const schedule = await lockExport(tx, id);
    if (schedule?.projectId !== project.id || schedule.enabled === on) return false;
    const nextAt = on ? nextTime(timesOf(schedule), now) : null;
    await tx.exportSchedule.update({ where: { id }, data: { enabled: on, nextAt } });
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'scheduled_export.switched',
      detail: { exportId: id, name: schedule.name, on },
      createdAt: now,
    });
    await arm(tx, schedule, nextAt);
    return true;
  });
}

/** Lets the next file hold everything again. A file being written now starts over too. */
export async function startOver(
  project: ProjectRef,
  actorId: string,
  id: string,
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const schedule = await lockExport(tx, id);
    if (schedule?.projectId !== project.id) return false;
    if (readExportSettings(schedule.settings)?.content !== 'new') return false;
    await forgetSent(tx, id);
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'scheduled_export.started_over',
      detail: { exportId: id, name: schedule.name },
    });
    return true;
  });
}

/** Removes an export. A job removes its files, and the lines about them with them. */
export async function removeExport(
  project: ProjectRef,
  actorId: string,
  id: string,
): Promise<boolean> {
  const removed = await prisma.$transaction(async (tx) => {
    const schedule = await lockExport(tx, id);
    if (schedule?.projectId !== project.id) return false;
    await tx.exportSchedule.delete({ where: { id } });
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'scheduled_export.removed',
      detail: { exportId: id, name: schedule.name },
    });
    await enqueueJob(tx, {
      kind: EXPORT_DAY_JOB,
      payload: {},
      // one of its own: a job that is at work already may have looked past this one
      key: `${EXPORT_DAY_JOB}:removed:${id}`,
    });
    return true;
  });
  if (removed) wakeJobs();
  return removed;
}

// Starting one --------------------------------------------------------------------------

export type Started = 'started' | 'waiting' | 'again';

/**
 * Writes the line of a run and adds its job, in the transaction that has the
 * lock of the export. An event that was here already starts nothing
 * ("again"). Neither does one while a run still waits for its turn
 * ("waiting"): that run will read everything this one would.
 */
export async function startRun(
  tx: Tx,
  schedule: ExportSchedule,
  project: Pick<Project, 'name'>,
  start: { cause: ExportCause; causeName?: string; eventKey: string },
  now: Date,
): Promise<Started> {
  const { eventKey, cause, causeName } = start;
  const scheduleId = schedule.id;
  const again = await tx.exportRun.count({ where: { scheduleId, eventKey } });
  if (again > 0) return 'again';
  const waits = await tx.exportRun.count({ where: { scheduleId, state: 'WAITING' } });
  if (waits > 0) return 'waiting';
  const settings = readExportSettings(schedule.settings);
  const extension = findExportFormat(settings?.format ?? '')?.extension ?? 'txt';
  const base = exportFileBase(slug(project.name), now, settings?.content ?? 'complete');
  const keyOf = (n: number) =>
    storageKey.export({
      projectId: schedule.projectId,
      scheduleId,
      name: `${base}${n > 1 ? `-${n}` : ''}.${extension}`,
    });
  let n = 1;
  while ((await tx.exportRun.count({ where: { key: keyOf(n) } })) > 0) n += 1;
  const run = await tx.exportRun.create({
    data: {
      projectId: schedule.projectId,
      scheduleId,
      eventKey,
      cause,
      causeName,
      settings: schedule.settings as Prisma.InputJsonValue,
      key: keyOf(n),
      createdAt: now,
    },
  });
  await enqueueJob(tx, {
    kind: EXPORT_RUN_JOB,
    payload: { runId: run.id },
    key: runJobKey(run.id),
    maxAttempts: RUN_ATTEMPTS,
    runAt: now,
  });
  return 'started';
}

export const runJobKey = (runId: string) => `${EXPORT_RUN_JOB}:${runId}`;

/** Somebody pressed "Write a file now". */
export async function startByHand(
  project: Pick<Project, 'id' | 'orgId' | 'name'>,
  actorId: string,
  id: string,
  requestKey: string,
  now = new Date(),
): Promise<Started | 'gone'> {
  const result = await prisma.$transaction(async (tx) => {
    const schedule = await lockExport(tx, id);
    if (schedule?.projectId !== project.id) return 'gone';
    const actor = await tx.user.findUniqueOrThrow({
      where: { id: actorId },
      select: { name: true },
    });
    const started = await startRun(
      tx,
      schedule,
      project,
      { cause: 'hand', causeName: actor.name, eventKey: `hand:${requestKey}` },
      now,
    );
    if (started === 'started') {
      await logActivity(tx, {
        orgId: project.orgId,
        projectId: project.id,
        actorId,
        action: 'scheduled_export.started',
        detail: { exportId: id, name: schedule.name },
        createdAt: now,
      });
    }
    return started;
  });
  wakeJobs();
  return result;
}

/**
 * The time has come. The next time is counted from now and not from the time
 * that was due: after days without a server one file is written and not one
 * for each day. A job for a time the export no longer has does nothing.
 */
export const exportTimeJob: JobHandler = {
  async run(payload, run) {
    const { scheduleId, at } = payload as { scheduleId: string; at: string };
    const now = run.now();
    await prisma.$transaction(async (tx) => {
      const schedule = await lockExport(tx, scheduleId);
      if (!schedule?.enabled || schedule.nextAt?.toISOString() !== at) return;
      // later than this one too, should the clock have been set back since
      const nextAt = nextTime(timesOf(schedule), later(schedule.nextAt, now));
      await tx.exportSchedule.update({ where: { id: scheduleId }, data: { nextAt } });
      await arm(tx, schedule, nextAt);
      const project = await tx.project.findUniqueOrThrow({ where: { id: schedule.projectId } });
      // a draft has nothing to export, and a project that is over does not change
      if (project.status !== 'ACTIVE' && project.status !== 'PAUSED') return;
      await startRun(tx, schedule, project, { cause: 'time', eventKey: `time:${at}` }, now);
    });
    wakeJobs();
  },
};

/** Once a day: gives every export its next job, should one have got lost. */
export async function armAll(now: Date): Promise<void> {
  const schedules = await prisma.exportSchedule.findMany({
    where: { enabled: true },
    select: { id: true },
  });
  for (const { id } of schedules) {
    await prisma.$transaction(async (tx) => {
      const schedule = await lockExport(tx, id);
      if (!schedule?.enabled) return;
      const nextAt = schedule.nextAt ?? nextTime(timesOf(schedule), now);
      if (nextAt && !schedule.nextAt) {
        await tx.exportSchedule.update({ where: { id }, data: { nextAt } });
      }
      await arm(tx, schedule, nextAt);
    });
  }
}

// The pages -------------------------------------------------------------------------------

/** A run as the pages show it. */
function shownRun(run: ExportRun) {
  const { id, state, cause, causeName, tasks, takenBack, error, createdAt, finishedAt } = run;
  return {
    id,
    state,
    cause: cause as ExportCause,
    causeName,
    file: run.key.slice(run.key.lastIndexOf('/') + 1),
    bytes: run.bytes === null ? null : Number(run.bytes),
    tasks,
    takenBack,
    error,
    createdAt,
    finishedAt,
    removed: run.removedAt !== null,
  };
}

export type ShownRun = ReturnType<typeof shownRun>;

export const hasFile = (run: Pick<ExportRun, 'state' | 'bytes' | 'removedAt'>) =>
  run.state === 'DONE' && run.bytes !== null && run.removedAt === null;

/** The exports of a project, for the Export tab. */
export async function listExports(project: Pick<Project, 'id'>) {
  const schedules = await prisma.exportSchedule.findMany({
    where: { projectId: project.id },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: { runs: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 } },
  });
  return schedules.map((schedule) => ({
    id: schedule.id,
    name: schedule.name,
    enabled: schedule.enabled,
    nextAt: schedule.nextAt,
    times: timesOf(schedule),
    content: readExportSettings(schedule.settings)?.content ?? null,
    format: findExportFormat(readExportSettings(schedule.settings)?.format ?? '')?.label ?? null,
    lastRun: schedule.runs[0] ? shownRun(schedule.runs[0]) : null,
  }));
}

export type ListedExport = Awaited<ReturnType<typeof listExports>>[number];

export async function requireExport(
  project: Pick<Project, 'id'>,
  scheduleId: string,
): Promise<ExportSchedule> {
  const schedule = await prisma.exportSchedule.findFirst({
    where: { id: scheduleId, projectId: project.id },
  });
  if (!schedule) throw notFound('Scheduled export not found');
  return schedule;
}

/** Everything the page of one export shows. */
export async function exportPage(
  project: Project,
  schedule: ExportSchedule,
  url: URL,
  now = new Date(),
) {
  const where = { scheduleId: schedule.id };
  const total = await prisma.exportRun.count({ where });
  const page = paginate(total, readPage(url));
  const [runs, underway] = await Promise.all([
    prisma.exportRun.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: page.skip,
      take: page.take,
    }),
    prisma.exportRun.count({ where: { ...where, state: { in: ['WAITING', 'RUNNING'] } } }),
  ]);
  const input = inputOf(schedule);
  return {
    id: schedule.id,
    name: schedule.name,
    enabled: schedule.enabled,
    /** null when the settings can no longer be read */
    input,
    version: versionOf(schedule),
    sentence: input ? await exportSentence(project, input) : null,
    madeBy: schedule.createdByName,
    madeAt: schedule.createdAt,
    failures: schedule.failures,
    next: schedule.nextAt
      ? [schedule.nextAt, ...nextTimes(timesOf(schedule), later(schedule.nextAt, now), 2)]
      : [],
    folder: storageKey
      .export({ projectId: project.id, scheduleId: schedule.id, name: 'x' })
      .slice(0, -1),
    underway: underway > 0,
    runs: runs.map(shownRun),
    page,
  };
}

const later = (a: Date, b: Date) => (a > b ? a : b);

/** Whether files can be written at all. */
export const canStoreExports = () => fileStorage() !== null;

/** Both objects a run can have. */
export const keysOf = (run: Pick<ExportRun, 'key'>) => [run.key, takenBackKey(run.key)];
