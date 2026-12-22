import { Prisma, type LlmSuggester, type Project } from '@prisma/client';

import type { Answer } from '~/domain/answers';
import { startOfUtcDay } from '~/domain/daily-limit';
import type { LlmErrorCode } from '~/domain/llm-check';
import { wasNotRun } from '~/domain/llm-check';
import { tokenCost } from '~/domain/llm-prices';
import {
  afterError,
  estimateRun,
  LLM_SOURCE,
  MAX_FRUITLESS,
  NO_SUGGESTER,
  readSuggestion,
  RUN_STOPS,
  runStopText,
  stopState,
  SUGGEST_SYSTEM,
  suggestChanges,
  suggestContent,
  suggesterFor,
  suggestPrompt,
  TASK_TOOL,
  taskErrorText,
  taskTooLarge,
  type Estimate,
  type RunStop,
  type Suggester,
  type SuggestionGroup,
  type SuggestSettings,
} from '~/domain/llm-suggest';
import { withoutModels } from '~/domain/model-columns';
import { parseTaskSchema, type TaskSchema } from '~/domain/task-schema';
import { prisma, retryOnLockConflict } from '~/lib/db.server';
import { enqueueJob, type JobHandler, type JobRun } from '~/lib/jobs.server';
import { llmProvider, type LlmProvider, type LlmUsage } from '~/lib/llm.server';

import { logActivity } from './activity.server';
import { recordUsage, reserveCall } from './llm-check.server';
import { queueSecretFor } from './queue.server';

/**
 * A language model suggests answers for the tasks of a batch
 * (docs/architecture.md, "Suggestions from a language model").
 *
 * A manager starts a run, after an estimate. The run is a row, and one
 * background job at a time works on it for a short while, writes what it did
 * task by task, and adds the next job in the transaction that ends its own
 * part. So a restart loses at most the calls that were under way, other jobs
 * get their turn, and a run can be stopped and go on.
 *
 * It writes suggestions and nothing else: never an answer, a gold answer, a
 * review or anything about pay.
 */

type Db = Prisma.TransactionClient | typeof prisma;

export const LLM_SUGGEST_JOB = 'llm-suggest';
const MAX_ATTEMPTS = 5;
/** Requests of one run that are under way at the same time. */
const LANES = 4;
/** A job starts no more requests after this long, and hands over to the next one. */
const SLICE_MS = 15_000;
/** Tasks read at once; those drawn to get no suggestion are written off together. */
const PAGE = 40;
/** How long the next job waits when the service was busy. */
const BUSY_WAIT_MS = 30_000;
/** How often a task is asked about when the reply did not come or had the wrong form. */
const TRIES = 2;
/** Earlier replies the expected size of the next ones is taken from, and how many it needs. */
const MEASURED_OVER = 500;
const MEASURED_FROM = 10;

// ---------- settings ----------

function readSettings(row: LlmSuggester | null): SuggestSettings {
  if (!row) return NO_SUGGESTER;
  const { enabled, guidance, model, holdoutPercent, dailyLimit } = row;
  return { enabled, guidance, model, holdoutPercent, dailyLimit };
}

export async function suggestSettings(
  projectId: string,
  db: Db = prisma,
): Promise<SuggestSettings> {
  return readSettings(await db.llmSuggester.findUnique({ where: { projectId } }));
}

/** Saves the settings with what changed in the audit trail. No change, no entry. */
export async function saveSuggestSettings(
  project: Pick<Project, 'id' | 'orgId'>,
  value: SuggestSettings,
  actorId: string,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${project.id} FOR NO KEY UPDATE`;
    const changes = suggestChanges(await suggestSettings(project.id, tx), value);
    if (Object.keys(changes).length === 0) return;
    await tx.llmSuggester.upsert({
      where: { projectId: project.id },
      create: { projectId: project.id, ...value },
      update: value,
    });
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'project.llm_suggest',
      detail: { changes: changes as Prisma.InputJsonObject },
    });
  });
}

/** A new project made from a template gets the settings, switched off as in a copy. */
export async function addSuggestSettings(
  tx: Prisma.TransactionClient,
  projectId: string,
  settings: Omit<SuggestSettings, 'enabled'>,
): Promise<void> {
  await tx.llmSuggester.create({ data: { ...settings, enabled: false, projectId } });
}

/** A copied project gets the settings, switched off: sending data out is decided per project. */
export async function copySuggestSettings(
  tx: Prisma.TransactionClient,
  fromProjectId: string,
  toProjectId: string,
): Promise<void> {
  const row = await tx.llmSuggester.findUnique({ where: { projectId: fromProjectId } });
  if (!row) return;
  await tx.llmSuggester.create({
    data: { ...readSettings(row), enabled: false, projectId: toProjectId },
  });
}

// ---------- which tasks ----------

/**
 * Whether a task is drawn to get no suggestion: a number from an HMAC of its
 * id with the project's queue secret, which no page shows. So the draw is the
 * same in every run, a larger share only adds tasks, and nobody can work out
 * from what they see why a task has none.
 */
function drawnOut(secret: string, percent: number): Prisma.Sql {
  return Prisma.sql`(('x' || substr(encode(hmac('suggestion:' || t.id, ${secret}::text, 'sha256'), 'hex'), 1, 8))::bit(32)::bigint
    < ${percent}::float8 / 100 * 4294967296)`;
}

const NOBODY_HAS_IT = Prisma.sql`NOT EXISTS (SELECT 1 FROM "Assignment" a WHERE a."taskId" = t.id)`;

/**
 * The tasks a run may deal with: no suggestion yet, not from a file, not set
 * aside by an earlier run, and nobody was ever handed them. Gold tasks are
 * among them like all others and nothing here or later tells them apart.
 */
const OPEN_FOR_IT = Prisma.sql`t."isQualification" = false AND t.status = 'OPEN'
  AND t."goldRetiredAt" IS NULL
  AND t.suggestion IS NULL AND t."suggestionSource" IS DISTINCT FROM 'file'
  AND t."suggestionHeldOut" IS DISTINCT FROM true
  AND ${NOBODY_HAS_IT}`;

/** What an earlier run left and a new one may take back: nobody was handed it. */
const TAKES_BACK = Prisma.sql`t."suggestionSource" = ${LLM_SOURCE} AND ${NOBODY_HAS_IT}`;

/** Gold that annotators have been handed without a suggestion, which nothing can give it any more. */
export function goldLeftOut(batchId: string): Prisma.TaskWhereInput {
  return {
    batchId,
    isGold: true,
    goldRetiredAt: null,
    suggestion: { equals: Prisma.DbNull },
    suggestionHeldOut: null,
    assignments: { some: {} },
  };
}

/**
 * How many of a batch's gold tasks have no suggestion although its other
 * tasks were run through the model, and not because of the draw. Annotators
 * could tell them apart, however they came to be there.
 */
export async function goldWithoutSuggestion(batchId: string): Promise<number> {
  if ((await prisma.task.count({ where: { batchId, suggestionHeldOut: { not: null } } })) === 0) {
    return 0;
  }
  return prisma.task.count({
    where: {
      batchId,
      isGold: true,
      goldRetiredAt: null,
      suggestion: { equals: Prisma.DbNull },
      suggestionHeldOut: null,
    },
  });
}

/** The mean size of a reply of this model in this project, once there are enough to go by. */
async function measuredOutput(projectId: string, model: string): Promise<number | null> {
  const [row] = await prisma.$queryRaw<Array<{ n: number; mean: number | null }>>`
    SELECT count(*)::int AS n, avg("outputTokens")::float8 AS mean FROM (
      SELECT s."outputTokens" FROM "LlmSuggestionResult" s
      JOIN "LlmSuggestionRun" r ON r.id = s."runId"
      WHERE r."projectId" = ${projectId} AND r.model = ${model} AND s."outputTokens" > 0
      ORDER BY s."createdAt" DESC LIMIT ${MEASURED_OVER}
    ) last`;
  return row.n >= MEASURED_FROM ? row.mean : null;
}

// ---------- before a run ----------

const bytes = (value: string) => Buffer.byteLength(value);

/** The part of a request that is the same for every task. */
function promptBytes(suggester: Suggester, prompt: string): number {
  return bytes(SUGGEST_SYSTEM) + bytes(prompt) + bytes(JSON.stringify(suggester.reply));
}

export type RunPlan = {
  /** tasks the run deals with: those it asks about and those it sets aside */
  tasks: number;
  heldOut: number;
  estimate: Estimate;
  /** US dollars, or null when there is no price for the model */
  cost: number | null;
  /** the size of a reply is the average of earlier runs, not an assumption */
  measured: boolean;
  /** tasks that keep what they have: someone was handed them, or a file or a rule suggested */
  leftOut: { handedOut: number; suggested: number };
  /** requests the daily limit still allows today */
  leftToday: number;
};

/**
 * What a run would do and use. Nothing is sent for it. `again` plans for
 * asking a second time about what an earlier run suggested and nobody was
 * handed; `runId` for going on with a run, which skips what it has done.
 */
export async function planRun(
  project: Pick<Project, 'id' | 'instructions'>,
  schema: TaskSchema,
  batchId: string,
  settings: SuggestSettings,
  options: { again?: boolean; runId?: string } = {},
  now = new Date(),
): Promise<RunPlan | null> {
  const how = suggesterFor(schema);
  if (!how.ok) return null;
  const secret = await queueSecretFor(prisma, project.id);
  const wanted = options.again ? Prisma.sql`((${OPEN_FOR_IT}) OR (${TAKES_BACK}))` : OPEN_FOR_IT;
  const held = drawnOut(secret, settings.holdoutPercent);
  const [[row], measured, day] = await Promise.all([
    prisma.$queryRaw<
      Array<{ tasks: number; held: number; size: number; handed: number; suggested: number }>
    >`
      SELECT count(*) FILTER (WHERE wanted)::int AS tasks,
        count(*) FILTER (WHERE wanted AND held)::int AS held,
        COALESCE(sum(size) FILTER (WHERE wanted AND NOT held), 0)::float8 AS size,
        count(*) FILTER (WHERE NOT wanted AND handed)::int AS handed,
        count(*) FILTER (WHERE NOT wanted AND NOT handed AND suggested)::int AS suggested
      FROM (
        SELECT octet_length(t.data::text) AS size, t.suggestion IS NOT NULL AS suggested,
          NOT (${NOBODY_HAS_IT}) AS handed, ${held} AS held,
          (${wanted}) ${
            options.runId
              ? Prisma.sql`AND NOT EXISTS (SELECT 1 FROM "LlmSuggestionResult" s
                  WHERE s."runId" = ${options.runId} AND s."taskId" = t.id)`
              : Prisma.empty
          } AS wanted
        FROM "Task" t
        WHERE t."batchId" = ${batchId} AND NOT t."isQualification"
      ) each_task`,
    measuredOutput(project.id, settings.model),
    prisma.llmUsageDay.findUnique({
      where: { projectId_day: { projectId: project.id, day: startOfUtcDay(now) } },
      select: { suggestCalls: true },
    }),
  ]);
  const prompt = suggestPrompt(how.suggester, project.instructions, settings.guidance);
  const estimate = estimateRun({
    requests: row.tasks - row.held,
    taskBytes: row.size,
    promptBytes: promptBytes(how.suggester, prompt),
    outputPerRequest: measured ?? how.suggester.usualOutput,
  });
  return {
    tasks: row.tasks,
    heldOut: row.held,
    estimate,
    cost: tokenCost(settings.model, estimate.inputTokens, estimate.outputTokens),
    measured: measured !== null,
    leftOut: { handedOut: row.handed, suggested: row.suggested },
    leftToday: Math.max(0, settings.dailyLimit - (day?.suggestCalls ?? 0)),
  };
}

export const RUN_REFUSED = {
  off: 'Suggestions from a language model are switched off for this project.',
  no_key: 'This server has no key for the service, so nothing can be suggested.',
  kind: 'A language model cannot suggest answers for this kind of project.',
  archived: 'The project is archived.',
  not_found: 'That batch or run is not there any more.',
  qualification: 'This batch is the qualification test, and its questions never get a suggestion.',
  rule_running: 'The suggestion rule is still running over this batch. Try again when it is done.',
  running: 'A run over this batch is going already.',
  gold: 'Gold tasks of this batch have been handed out without a suggestion, and they cannot get one any more. Next to tasks with one, annotators could tell them apart. Retire those gold tasks or move them to another batch first.',
  nothing: 'No task of this batch is waiting for a suggestion.',
  grown:
    'More tasks are waiting now than the estimate was for. Look at the new estimate and start again.',
} as const;

export type RunRefusal = keyof typeof RUN_REFUSED;
export type StartRunResult = { ok: true; runId: string } | { ok: false; error: RunRefusal };

/**
 * Why a run over the batch cannot start or go on now, or null. Asked for the
 * page, and again with the batch locked when somebody starts one.
 */
export async function runRefusal(
  project: Pick<Project, 'id'>,
  batchId: string,
  tx: Db = prisma,
): Promise<RunRefusal | null> {
  const batch = await tx.batch.findFirst({
    where: { id: batchId, projectId: project.id },
    include: { project: { select: { schema: true, status: true } } },
  });
  if (!batch) return 'not_found';
  if (batch.project.status === 'ARCHIVED') return 'archived';
  const settings = await suggestSettings(project.id, tx);
  if (!settings.enabled) return 'off';
  if (!llmProvider()) return 'no_key';
  const schema = parseTaskSchema(batch.project.schema);
  if (!schema.ok || !suggesterFor(schema.schema).ok) return 'kind';
  if ((await tx.task.count({ where: { batchId, isQualification: true } })) > 0) {
    return 'qualification';
  }
  if (batch.prelabelState === 'PENDING') return 'rule_running';
  if ((await tx.llmSuggestionRun.count({ where: { batchId, state: 'RUNNING' } })) > 0) {
    return 'running';
  }
  if ((await tx.task.count({ where: goldLeftOut(batchId) })) > 0) return 'gold';
  return null;
}

/** `runRefusal` under the batch's lock: two managers who start at once wait here for each other. */
async function lockedRefusal(
  tx: Prisma.TransactionClient,
  project: Pick<Project, 'id'>,
  batchId: string,
): Promise<RunRefusal | null> {
  await tx.$queryRaw`
    SELECT id FROM "Batch" WHERE id = ${batchId} AND "projectId" = ${project.id} FOR UPDATE`;
  return runRefusal(project, batchId, tx);
}

/**
 * Pauses the batch for the run, unless it is paused already. While a run
 * goes, some tasks have their suggestion and others not yet; handing them out
 * then would put gold and other tasks into annotators' hands without one, for
 * good. Returns the pause that the run may lift, or null for somebody else's.
 */
async function holdBatch(
  tx: Prisma.TransactionClient,
  batchId: string,
  now: Date,
): Promise<Date | null> {
  const paused = await tx.batch.updateMany({
    where: { id: batchId, pausedAt: null },
    data: { pausedAt: now },
  });
  return paused.count > 0 ? now : null;
}

async function addSlice(
  tx: Prisma.TransactionClient,
  runId: string,
  slice: number,
  runAt?: Date,
): Promise<void> {
  await enqueueJob(tx, {
    kind: LLM_SUGGEST_JOB,
    payload: { runId, slice },
    maxAttempts: MAX_ATTEMPTS,
    runAt,
  });
}

/**
 * Starts a run over a batch with the project's settings as they are now. The
 * manager confirmed `tasks` tasks; if more are waiting by now the run does
 * not start. With `again`, what earlier runs suggested on tasks nobody was
 * handed is taken back first, in the same transaction.
 */
export async function startRun(
  project: Pick<Project, 'id' | 'orgId' | 'instructions'>,
  schema: TaskSchema,
  batchId: string,
  input: { tokenLimit: number; tasks: number; again?: boolean },
  actorId: string,
  now = new Date(),
): Promise<StartRunResult> {
  const settings = await suggestSettings(project.id);
  const plan = await planRun(project, schema, batchId, settings, { again: input.again }, now);
  return retryOnLockConflict(() =>
    prisma.$transaction(async (tx): Promise<StartRunResult> => {
      const refused = await lockedRefusal(tx, project, batchId);
      if (refused) return { ok: false, error: refused };
      if (!plan) return { ok: false, error: 'kind' };
      if (plan.tasks === 0) return { ok: false, error: 'nothing' };
      if (plan.tasks > input.tasks) return { ok: false, error: 'grown' };
      let reset = 0;
      if (input.again) {
        await tx.$queryRaw`
          SELECT t.id FROM "Task" t WHERE t."batchId" = ${batchId} AND ${TAKES_BACK}
          ORDER BY t.id FOR UPDATE`;
        reset = await tx.$executeRaw`
          UPDATE "Task" t
          SET suggestion = NULL, "suggestionSource" = NULL, "suggestionHeldOut" = NULL
          WHERE t."batchId" = ${batchId} AND ${TAKES_BACK}`;
      }
      const current = await suggestSettings(project.id, tx);
      const pausedAt = await holdBatch(tx, batchId, now);
      const run = await tx.llmSuggestionRun.create({
        data: {
          projectId: project.id,
          batchId,
          model: current.model,
          guidance: current.guidance,
          holdoutPercent: current.holdoutPercent,
          tokenLimit: input.tokenLimit,
          pausedAt,
          startedById: actorId,
          createdAt: now,
        },
        include: { batch: { select: { name: true } } },
      });
      await addSlice(tx, run.id, run.slice);
      await logActivity(tx, {
        orgId: project.orgId,
        projectId: project.id,
        actorId,
        action: 'batch.llm_suggest',
        detail: {
          what: 'started',
          batchId,
          name: run.batch.name,
          model: run.model,
          tasks: plan.estimate.requests,
          tokenLimit: run.tokenLimit,
          reset,
        },
        createdAt: now,
      });
      return { ok: true, runId: run.id };
    }),
  );
}

/**
 * Lets the batch's last run go on where it stopped, with the settings it
 * began with and a limit that counts from its beginning. If a job of it is
 * still finishing its calls, that job goes on and no second one is added.
 */
export async function continueRun(
  project: Pick<Project, 'id' | 'orgId'>,
  batchId: string,
  runId: string,
  tokenLimit: number,
  actorId: string,
  now = new Date(),
): Promise<StartRunResult> {
  return retryOnLockConflict(() =>
    prisma.$transaction(async (tx): Promise<StartRunResult> => {
      const refused = await lockedRefusal(tx, project, batchId);
      if (refused) return { ok: false, error: refused };
      const last = await tx.llmSuggestionRun.findFirst({
        where: { batchId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: { batch: { select: { name: true } } },
      });
      if (!last || last.id !== runId) return { ok: false, error: 'not_found' };
      const ownPause = await holdBatch(tx, batchId, now);
      // the condition is read again under the row's lock, which a job that is
      // just ending its part holds too
      const [run] = await tx.llmSuggestionRun.updateManyAndReturn({
        where: { id: runId, state: { in: ['STOPPED', 'FAILED'] } },
        data: {
          state: 'RUNNING',
          stopReason: null,
          finishedAt: null,
          fruitless: 0,
          tokenLimit,
          ...(ownPause ? { pausedAt: ownPause } : {}),
        },
      });
      if (!run) return { ok: false, error: 'nothing' };
      if (!run.working) {
        const { slice } = await tx.llmSuggestionRun.update({
          where: { id: runId },
          data: { working: true, slice: { increment: 1 } },
          select: { slice: true },
        });
        await addSlice(tx, runId, slice);
      }
      await logActivity(tx, {
        orgId: project.orgId,
        projectId: project.id,
        actorId,
        action: 'batch.llm_suggest',
        detail: { what: 'continued', batchId, name: last.batch.name, tokenLimit },
        createdAt: now,
      });
      return { ok: true, runId };
    }),
  );
}

/** Stops a run. Calls under way finish and count; no new one starts. The batch stays paused. */
export async function stopRun(
  project: Pick<Project, 'id' | 'orgId'>,
  batchId: string,
  runId: string,
  actorId: string,
  now = new Date(),
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const [run] = await tx.llmSuggestionRun.updateManyAndReturn({
      where: { id: runId, batchId, projectId: project.id, state: 'RUNNING' },
      data: { state: 'STOPPED', stopReason: 'person' satisfies RunStop, finishedAt: now },
      include: { batch: { select: { name: true } } },
    });
    if (!run) return false;
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'batch.llm_suggest',
      detail: { what: 'stopped', batchId, name: run.batch.name },
      createdAt: now,
    });
    return true;
  });
}

// ---------- the job ----------

type Work = {
  jobRun: JobRun;
  runId: string;
  slice: number;
  projectId: string;
  batchId: string;
  model: string;
  secret: string;
  holdoutPercent: number;
  schema: TaskSchema;
  /** the columns that name the models, which are not sent */
  modelColumns: unknown;
  prompt: string;
  /** what is the same in every request, in bytes, and what a reply is expected to take */
  fixedBytes: number;
  outputPerRequest: number;
  reply: Suggester['reply'];
  provider: LlmProvider;
};

type OpenTask = { id: string; data: Record<string, unknown>; held: boolean };

/** Why a lane takes no more tasks: a stop of the run, a busy service, or a job that is not ours any more. */
type Halt = { stop: RunStop } | { wait: LlmErrorCode } | { lost: true };

/** The next tasks of the batch that this run has not dealt with. */
async function nextTasks(work: Work): Promise<OpenTask[]> {
  const tasks = await prisma.$queryRaw<OpenTask[]>`
    SELECT t.id, t.data, ${drawnOut(work.secret, work.holdoutPercent)} AS held
    FROM "Task" t
    WHERE t."batchId" = ${work.batchId} AND ${OPEN_FOR_IT}
      AND NOT EXISTS (
        SELECT 1 FROM "LlmSuggestionResult" s
        WHERE s."runId" = ${work.runId} AND s."taskId" = t.id)
    ORDER BY t.position, t.id
    LIMIT ${PAGE}`;
  // a suggestion is shown to annotators, and must not name a model
  return tasks.map((task) => ({ ...task, data: withoutModels(work, task.data) }));
}

/**
 * Notes that tasks were drawn to get no suggestion. Same locks and the same
 * condition as for a suggestion: a task somebody holds by now is in neither
 * group.
 */
async function setAside(work: Work, ids: string[]): Promise<boolean> {
  if (ids.length === 0) return true;
  return retryOnLockConflict(() =>
    prisma.$transaction(async (tx) => {
      if (!(await work.jobRun.holds(tx))) return false;
      // one that was deleted meanwhile is not among these
      const there = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "Task" WHERE id = ANY(${ids}::text[]) ORDER BY id FOR UPDATE`;
      const done = await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE "Task" t SET "suggestionSource" = ${LLM_SOURCE}, "suggestionHeldOut" = true
        WHERE t.id = ANY(${ids}::text[]) AND ${OPEN_FOR_IT}
        RETURNING t.id`;
      const set = new Set(done.map((t) => t.id));
      await tx.llmSuggestionResult.createMany({
        data: there.map(({ id: taskId }) => ({
          runId: work.runId,
          taskId,
          state: set.has(taskId) ? ('HELD_OUT' as const) : ('DROPPED' as const),
        })),
        skipDuplicates: true,
      });
      return true;
    }),
  );
}

type Outcome =
  { state: 'SUGGESTED'; answer: Answer } | { state: 'REJECTED' | 'FAILED'; reason: string };

/**
 * Stores how one task ended, together with what its last call used. Lock
 * order: the job, the task, the run, the day. The suggestion is written only
 * while the task is still one nobody was handed and that has none, checked
 * under the task's lock. A run that lost its job writes only the tokens.
 */
async function store(
  work: Work,
  taskId: string,
  outcome: Outcome | null,
  call: { at: Date; usage: LlmUsage; giveBack: boolean } | null,
  before: LlmUsage,
): Promise<boolean> {
  return retryOnLockConflict(() =>
    prisma.$transaction(async (tx) => {
      const held = await work.jobRun.holds(tx);
      let useful = false;
      const there = await tx.$queryRaw<unknown[]>`
        SELECT id FROM "Task" WHERE id = ${taskId} FOR UPDATE`;
      if (held && outcome && there.length > 0) {
        const json = outcome.state === 'SUGGESTED' ? JSON.stringify(outcome.answer) : null;
        const written = await tx.$executeRaw`
          UPDATE "Task" t
          SET suggestion = ${json}::jsonb, "suggestionSource" = ${LLM_SOURCE},
            "suggestionHeldOut" = false
          WHERE t.id = ${taskId} AND ${OPEN_FOR_IT}`;
        useful = written === 0 || outcome.state === 'SUGGESTED';
        await tx.llmSuggestionResult.createMany({
          data: [
            {
              runId: work.runId,
              taskId,
              state: written === 0 ? 'DROPPED' : outcome.state,
              reason: written > 0 && 'reason' in outcome ? outcome.reason : null,
              inputTokens: before.inputTokens + (call?.usage.inputTokens ?? 0),
              outputTokens: before.outputTokens + (call?.usage.outputTokens ?? 0),
            },
          ],
          skipDuplicates: true,
        });
      }
      // spent is spent, also when a newer job owns the run
      await tx.llmSuggestionRun.updateMany({
        where: { id: work.runId },
        data: {
          ...(call
            ? {
                inputTokens: { increment: call.usage.inputTokens },
                outputTokens: { increment: call.usage.outputTokens },
                ...(call.giveBack ? {} : { calls: { increment: 1 } }),
              }
            : {}),
          ...(held && outcome ? { fruitless: useful ? 0 : { increment: 1 } } : {}),
        },
      });
      if (held && outcome) {
        // it is not waiting any more; why somebody stopped it meanwhile stays
        await tx.llmSuggestionRun.updateMany({
          where: { id: work.runId, state: 'RUNNING', stopReason: { not: null } },
          data: { stopReason: null },
        });
      }
      if (call) {
        await recordUsage(tx, work.projectId, call.at, call.usage, call.giveBack, 'suggest');
      }
      return held;
    }),
  );
}

/**
 * Whether the run may make another call, asked before each one, so a stop,
 * a limit or a switch counts from the next call on.
 */
async function mayCall(work: Work, underWay: number, expected: number): Promise<Halt | null> {
  const run = await prisma.llmSuggestionRun.findUnique({
    where: { id: work.runId },
    select: {
      state: true,
      slice: true,
      fruitless: true,
      inputTokens: true,
      outputTokens: true,
      tokenLimit: true,
      batch: { select: { pausedAt: true } },
      project: { select: { status: true, llmSuggester: true } },
    },
  });
  if (!run || run.slice !== work.slice) return { lost: true };
  if (run.state !== 'RUNNING') return { stop: 'person' };
  const settings = readSettings(run.project.llmSuggester);
  if (!settings.enabled) return { stop: 'switched_off' };
  if (run.project.status === 'ARCHIVED') return { stop: 'archived' };
  if (run.batch.pausedAt === null) return { stop: 'resumed' };
  if (run.fruitless >= MAX_FRUITLESS) return { stop: 'fruitless' };
  if (run.inputTokens + run.outputTokens + underWay + expected > run.tokenLimit) {
    return { stop: 'tokens' };
  }
  const reserved = await retryOnLockConflict(() =>
    prisma.$transaction(async (tx) => {
      if (!(await work.jobRun.holds(tx))) return null;
      return reserveCall(tx, work.projectId, settings.dailyLimit, new Date(), 'suggest');
    }),
  );
  if (reserved === null) return { lost: true };
  return reserved ? null : { stop: 'daily' };
}

const NOTHING_USED: LlmUsage = { inputTokens: 0, outputTokens: 0 };

/** Asks about one task until it is settled. Returns why to take no more tasks, if so. */
async function askAbout(
  work: Work,
  task: OpenTask,
  load: { expected: number },
): Promise<Halt | null> {
  if (taskTooLarge(work.prompt, task.data)) {
    const outcome: Outcome = { state: 'FAILED', reason: taskErrorText('too_large') };
    return (await store(work, task.id, outcome, null, NOTHING_USED)) ? null : { lost: true };
  }
  const expected = estimateRun({
    requests: 1,
    taskBytes: bytes(JSON.stringify(task.data)),
    promptBytes: work.fixedBytes,
    outputPerRequest: work.outputPerRequest,
  }).perRequest;
  let used = NOTHING_USED;
  for (let attempt = 1; ; attempt += 1) {
    const underWay = load.expected;
    load.expected += expected;
    try {
      const halt = await mayCall(work, underWay, expected);
      if (halt) return halt;
      const at = new Date();
      const reply = await work.provider.complete({
        model: work.model,
        system: SUGGEST_SYSTEM,
        prompt: work.prompt,
        data: { ...TASK_TOOL, content: suggestContent(task.data) },
        schema: work.reply,
      });
      const { usage } = reply;
      if (reply.ok) {
        const read = readSuggestion(work.schema, task.data, reply.value);
        const outcome: Outcome = read.ok
          ? { state: 'SUGGESTED', answer: read.answer }
          : { state: 'REJECTED', reason: read.reason };
        const kept = await store(work, task.id, outcome, { at, usage, giveBack: false }, used);
        return kept ? null : { lost: true };
      }
      const { error } = reply;
      const call = { at, usage, giveBack: wasNotRun(error) };
      const then = afterError(error);
      const again = (error === 'timeout' || error === 'malformed') && attempt < TRIES;
      // A request the service rejects as such would be rejected again: the
      // run stops, and when it goes on it does not begin with this task.
      const settled = (then === 'task' && !again) || error === 'bad_request';
      const outcome: Outcome | null = settled
        ? { state: 'FAILED', reason: taskErrorText(error) }
        : null;
      if (!(await store(work, task.id, outcome, call, used))) return { lost: true };
      if (then === 'wait') return { wait: error };
      if (then === 'run') {
        return { stop: Object.hasOwn(RUN_STOPS, error) ? (error as RunStop) : 'failed' };
      }
      if (settled) return null;
      used = {
        inputTokens: used.inputTokens + usage.inputTokens,
        outputTokens: used.outputTokens + usage.outputTokens,
      };
    } finally {
      load.expected -= expected;
    }
  }
}

/** Works through the batch until time is up, the run has to stop or nothing is left. */
async function workThrough(
  work: Work,
  deadline: number,
  clock: () => number,
): Promise<{ halt: Halt | null; done: boolean; settled: number }> {
  let halt: Halt | null = null;
  let settled = 0;
  const load = { expected: 0 };
  const over = () => halt !== null || clock() >= deadline;
  while (!over()) {
    const page = await nextTasks(work);
    if (page.length === 0) return { halt, done: true, settled };
    const held = page.filter((t) => t.held).map((t) => t.id);
    if (!(await setAside(work, held))) return { halt: { lost: true }, done: false, settled };
    settled += held.length;
    const waiting = page.filter((t) => !t.held);
    const lane = async () => {
      while (!over()) {
        const task = waiting.shift();
        if (!task) return;
        const stopped = await askAbout(work, task, load);
        if (stopped) halt ??= stopped;
        else settled += 1;
      }
    };
    // all of them settle before the job ends, also when one throws
    const ends = await Promise.allSettled(Array.from({ length: LANES }, lane));
    const broken = ends.find((end) => end.status === 'rejected');
    if (broken) throw broken.reason;
  }
  return { halt, done: false, settled };
}

/** Removes the finished jobs of a run, of which a large batch leaves hundreds. */
async function forgetSlices(tx: Prisma.TransactionClient, runId: string): Promise<void> {
  await tx.job.deleteMany({
    where: {
      kind: LLM_SUGGEST_JOB,
      doneAt: { not: null },
      payload: { path: ['runId'], equals: runId },
    },
  });
}

/**
 * Ends this job's part of the run: adds the next job, or writes how the run
 * ended. One transaction that holds the job and then the run, so whoever
 * stops the run or lets it go on comes before or after it, never between.
 */
async function endSlice(
  work: Pick<Work, 'jobRun' | 'runId' | 'slice' | 'batchId'>,
  end: { stop: RunStop } | { done: true } | { next: Date | undefined; busy?: LlmErrorCode },
): Promise<void> {
  await retryOnLockConflict(() =>
    prisma.$transaction(async (tx) => {
      if (!(await work.jobRun.holds(tx))) return;
      await tx.$queryRaw`SELECT id FROM "LlmSuggestionRun" WHERE id = ${work.runId} FOR UPDATE`;
      const run = await tx.llmSuggestionRun.findUnique({ where: { id: work.runId } });
      if (!run || run.slice !== work.slice) return;
      const now = new Date();
      const write = (data: Prisma.LlmSuggestionRunUncheckedUpdateInput) =>
        tx.llmSuggestionRun.update({ where: { id: run.id }, data });
      if (run.state !== 'RUNNING') {
        await write({ working: false });
        await forgetSlices(tx, run.id);
        return;
      }
      // stopped by a person and let go on again while this job was finishing
      const goesOn = 'stop' in end && end.stop === 'person';
      if ('next' in end || goesOn) {
        await write({
          slice: { increment: 1 },
          stopReason: 'next' in end ? (end.busy ?? null) : null,
        });
        await addSlice(tx, run.id, run.slice + 1, 'next' in end ? end.next : undefined);
        return;
      }
      if ('stop' in end) {
        await write({
          state: stopState(end.stop),
          stopReason: end.stop,
          working: false,
          finishedAt: now,
        });
        await forgetSlices(tx, run.id);
        return;
      }
      await forgetSlices(tx, run.id);
      await write({ state: 'DONE', stopReason: null, working: false, finishedAt: now });
      // the pause this run made, and no other
      if (run.pausedAt) {
        await tx.batch.updateMany({
          where: { id: work.batchId, pausedAt: run.pausedAt },
          data: { pausedAt: null },
        });
      }
    }),
  );
}

function readPayload(payload: unknown): { runId: string; slice: number } {
  const { runId, slice } = (payload ?? {}) as { runId?: unknown; slice?: unknown };
  if (typeof runId !== 'string' || typeof slice !== 'number') {
    throw new Error('A suggestion job needs a runId and a slice.');
  }
  return { runId, slice };
}

/**
 * One part of a run. Safe to run twice: a task with a result in this run is
 * not asked about again, a job whose number is not the run's does nothing,
 * and everything is written only while the job is held. What a job that died
 * can cost is the calls that were under way, which are made again and counted
 * again.
 */
export async function runSlice(
  payload: unknown,
  jobRun: JobRun,
  options: { sliceMs?: number; clock?: () => number } = {},
): Promise<void> {
  const clock = options.clock ?? Date.now;
  const deadline = clock() + (options.sliceMs ?? SLICE_MS);
  const { runId, slice } = readPayload(payload);
  const run = await prisma.llmSuggestionRun.findUnique({
    where: { id: runId },
    include: { project: { select: { schema: true, instructions: true, modelColumns: true } } },
  });
  if (!run || !run.working || run.slice !== slice) return;
  const base = { jobRun, runId, slice, batchId: run.batchId };
  if (run.state !== 'RUNNING') return endSlice(base, { stop: 'person' });
  const provider = llmProvider();
  if (!provider) return endSlice(base, { stop: 'no_key' });
  const parsed = parseTaskSchema(run.project.schema);
  if (!parsed.ok) throw new Error('The stored project schema is invalid.');
  const how = suggesterFor(parsed.schema);
  if (!how.ok) return endSlice(base, { stop: 'not_possible' });

  const prompt = suggestPrompt(how.suggester, run.project.instructions, run.guidance);
  const work: Work = {
    ...base,
    projectId: run.projectId,
    model: run.model,
    secret: await queueSecretFor(prisma, run.projectId),
    holdoutPercent: run.holdoutPercent,
    schema: parsed.schema,
    modelColumns: run.project.modelColumns,
    prompt,
    fixedBytes: promptBytes(how.suggester, prompt),
    outputPerRequest: (await measuredOutput(run.projectId, run.model)) ?? how.suggester.usualOutput,
    reply: how.suggester.reply,
    provider,
  };
  const { halt, done, settled } = await workThrough(work, deadline, clock);
  if (halt && 'lost' in halt) return;
  if (halt && 'stop' in halt) return endSlice(work, halt);
  if (halt && 'wait' in halt) {
    if (settled > 0) {
      const next = new Date(Date.now() + BUSY_WAIT_MS);
      return endSlice(work, { next, busy: halt.wait });
    }
    // Nothing got done: the job goes back with a growing wait, and after its
    // last attempt the run says why it failed.
    await prisma.llmSuggestionRun.updateMany({
      where: { id: runId, slice, state: 'RUNNING' },
      data: { stopReason: halt.wait },
    });
    throw new Error(runStopText(halt.wait));
  }
  return endSlice(work, done ? { done: true } : { next: undefined });
}

export const llmSuggestJob: JobHandler = {
  // it waits for another service nearly all the time
  beside: true,
  run: (payload, jobRun) => runSlice(payload, jobRun),
  /** The last attempt died or threw: the run says so, and can go on. */
  async giveUp(payload) {
    const { runId, slice } = readPayload(payload);
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "LlmSuggestionRun" WHERE id = ${runId} FOR UPDATE`;
      const run = await tx.llmSuggestionRun.findUnique({ where: { id: runId } });
      if (!run || run.slice !== slice) return;
      await tx.llmSuggestionRun.update({
        where: { id: runId },
        data: {
          working: false,
          ...(run.state === 'RUNNING'
            ? {
                state: 'FAILED',
                stopReason: run.stopReason ?? ('failed' satisfies RunStop),
                finishedAt: new Date(),
              }
            : {}),
        },
      });
    });
  },
};

// ---------- what the pages show ----------

const REASONS_SHOWN = 12;
const RUNS_SHOWN = 5;

/** The last runs over a batch, the newest with how its tasks ended and why. */
export async function batchRuns(batchId: string) {
  const runs = await prisma.llmSuggestionRun.findMany({
    where: { batchId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: RUNS_SHOWN,
    include: { startedBy: { select: { name: true } } },
  });
  const [counts, reasons] = runs.length
    ? await Promise.all([
        prisma.llmSuggestionResult.groupBy({
          by: ['runId', 'state'],
          where: { runId: { in: runs.map((r) => r.id) } },
          _count: { _all: true },
        }),
        prisma.$queryRaw<
          Array<{ reason: string; count: number; taskId: string; position: number }>
        >`
          SELECT s.reason, count(*)::int AS count,
            (array_agg(t.id ORDER BY t.position, t.id))[1] AS "taskId",
            min(t.position)::int AS position
          FROM "LlmSuggestionResult" s JOIN "Task" t ON t.id = s."taskId"
          WHERE s."runId" = ${runs[0].id} AND s.reason IS NOT NULL
          GROUP BY s.reason ORDER BY count DESC, s.reason LIMIT ${REASONS_SHOWN}`,
      ])
    : [[], []];
  return {
    runs: runs.map((run) => {
      const of = (state: (typeof counts)[number]['state']) =>
        counts.find((c) => c.runId === run.id && c.state === state)?._count._all ?? 0;
      return {
        id: run.id,
        state: run.state,
        holdoutPercent: run.holdoutPercent,
        /** a job of it is still at work, also right after a stop */
        working: run.working,
        // while it runs, a reason is why it waits
        note: run.stopReason === null ? null : runStopText(run.stopReason),
        model: run.model,
        startedBy: run.startedBy?.name ?? null,
        createdAt: run.createdAt,
        finishedAt: run.finishedAt,
        tokenLimit: run.tokenLimit,
        inputTokens: run.inputTokens,
        outputTokens: run.outputTokens,
        calls: run.calls,
        cost: tokenCost(run.model, run.inputTokens, run.outputTokens),
        suggested: of('SUGGESTED'),
        heldOut: of('HELD_OUT'),
        rejected: of('REJECTED'),
        failed: of('FAILED'),
        dropped: of('DROPPED'),
      };
    }),
    reasons,
  };
}

/** The settings a run began with, for going on with it. */
export async function runSettings(runId: string): Promise<SuggestSettings | null> {
  const run = await prisma.llmSuggestionRun.findUnique({ where: { id: runId } });
  if (!run) return null;
  const { enabled, dailyLimit } = await suggestSettings(run.projectId);
  const { guidance, model, holdoutPercent } = run;
  return { enabled, guidance, model, holdoutPercent, dailyLimit };
}

/** Requests and tokens of a project's runs: today and since the start. */
export async function suggestUsage(projectId: string, now = new Date()) {
  const sum = async (since?: Date) => {
    const { _sum } = await prisma.llmUsageDay.aggregate({
      where: { projectId, ...(since ? { day: { gte: since } } : {}) },
      _sum: { suggestCalls: true, suggestInputTokens: true, suggestOutputTokens: true },
    });
    return {
      calls: _sum.suggestCalls ?? 0,
      inputTokens: _sum.suggestInputTokens ?? 0,
      outputTokens: _sum.suggestOutputTokens ?? 0,
    };
  };
  const [today, total] = await Promise.all([sum(startOfUtcDay(now)), sum()]);
  return { today, total };
}

/** The batches of a project a run can be prepared for, newest first, each with its last run. */
export async function suggestBatches(projectId: string, take = 20) {
  const batches = await prisma.batch.findMany({
    where: { projectId, tasks: { some: { isQualification: false } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take,
    select: {
      id: true,
      name: true,
      suggestionRuns: {
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 1,
        select: { state: true },
      },
    },
  });
  return batches.map((b) => ({
    id: b.id,
    name: b.name,
    lastRun: b.suggestionRuns.at(0)?.state ?? null,
  }));
}

/**
 * What came of the tasks the model was asked about and of those drawn to get
 * no suggestion, or null when no run has dealt with a task. A task for which
 * the model gave nothing usable stays in the first group: such tasks may be
 * the hard ones, and the second group has its share of them too.
 */
export async function suggestionGroups(
  projectId: string,
): Promise<{ withOne: SuggestionGroup; without: SuggestionGroup } | null> {
  const some = await prisma.task.findFirst({
    where: { projectId, suggestionHeldOut: { not: null } },
    select: { id: true },
  });
  if (!some) return null;
  const [tasks, work] = await Promise.all([
    prisma.$queryRaw<
      Array<{ held: boolean; tasks: number; agreed: number; agreement: number | null }>
    >`
      SELECT t."suggestionHeldOut" AS held, count(*)::int AS tasks,
        count(*) FILTER (WHERE comparable)::int AS agreed,
        (avg(t.agreement) FILTER (WHERE comparable))::float8 AS agreement
      FROM (
        SELECT *, status IN ('COMPLETE', 'ADJUDICATION') AND NOT "isGold"
          AND agreement IS NOT NULL AND "takenSlots" >= 2 AS comparable
        FROM "Task" WHERE "projectId" = ${projectId} AND "suggestionHeldOut" IS NOT NULL
      ) t
      GROUP BY 1`,
    prisma.$queryRaw<
      Array<{
        held: boolean;
        submissions: number;
        seconds: number | null;
        golds: number;
        gold: number | null;
        reviewed: number;
        corrected: number;
      }>
    >`
      SELECT t."suggestionHeldOut" AS held, count(*)::int AS submissions,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY a."activeSeconds")::float8 AS seconds,
        count(a."goldScore") FILTER (WHERE t."isGold" AND t."goldRetiredAt" IS NULL)::int AS golds,
        (avg(a."goldScore") FILTER (WHERE t."isGold" AND t."goldRetiredAt" IS NULL))::float8 AS gold,
        count(*) FILTER (WHERE r.decided)::int AS reviewed,
        count(*) FILTER (WHERE r.corrected)::int AS corrected
      FROM "Assignment" a
      JOIN "Task" t ON t.id = a."taskId"
      LEFT JOIN LATERAL (
        SELECT count(*) > 0 AS decided, COALESCE(bool_or(v.decision <> 'APPROVE'), false) AS corrected
        FROM "Review" v
        WHERE v."assignmentId" = a.id AND NOT v."spotCheck" AND v."overturnedAt" IS NULL
      ) r ON true
      WHERE a."projectId" = ${projectId} AND a.status = 'SUBMITTED'
        AND t."suggestionHeldOut" IS NOT NULL
      GROUP BY 1`,
  ]);
  const group = (held: boolean): SuggestionGroup => {
    const t = tasks.find((row) => row.held === held);
    const w = work.find((row) => row.held === held);
    return {
      tasks: t?.tasks ?? 0,
      submissions: w?.submissions ?? 0,
      agreement: { value: t?.agreement ?? null, of: t?.agreed ?? 0 },
      gold: { value: w?.gold ?? null, of: w?.golds ?? 0 },
      seconds: { value: w?.seconds ?? null, of: w?.submissions ?? 0 },
      corrected: {
        value: w && w.reviewed > 0 ? w.corrected / w.reviewed : null,
        of: w?.reviewed ?? 0,
      },
    };
  };
  return { withOne: group(false), without: group(true) };
}

/** What the batch page says about the model, or null when it has nothing to do with the batch. */
export async function batchSuggestState(projectId: string, batchId: string) {
  const [settings, run, standsOut, question] = await Promise.all([
    suggestSettings(projectId),
    prisma.llmSuggestionRun.findFirst({
      where: { batchId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { state: true, stopReason: true },
    }),
    goldWithoutSuggestion(batchId),
    prisma.task.findFirst({ where: { batchId, isQualification: true }, select: { id: true } }),
  ]);
  if (question || (!settings.enabled && !run && standsOut === 0)) return null;
  return {
    state: run?.state ?? null,
    note: run?.stopReason && run.state !== 'RUNNING' ? runStopText(run.stopReason) : null,
    goldStandsOut: standsOut,
  };
}
