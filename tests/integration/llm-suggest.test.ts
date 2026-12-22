import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { LlmErrorCode } from '~/domain/llm-check';
import { NO_SUGGESTER, type SuggestSettings } from '~/domain/llm-suggest';
import { parseTaskSchema } from '~/domain/task-schema';
import { setLlmProvider, type LlmReply, type LlmRequest } from '~/lib/llm.server';
import { promoteToGold } from '~/models/gold.server';
import { runDueJobs } from '~/models/jobs.server';
import {
  batchRuns,
  batchSuggestState,
  continueRun,
  goldWithoutSuggestion,
  LLM_SUGGEST_JOB,
  llmSuggestJob,
  planRun,
  runSlice,
  saveSuggestSettings,
  startRun,
  stopRun,
  suggestionGroups,
  suggestSettings,
  suggestUsage,
} from '~/models/llm-suggest.server';
import { reserveCall } from '~/models/llm-check.server';
import { resetRuleSuggestions } from '~/models/prelabel.server';
import { duplicateProject } from '~/models/projects.server';
import { claimNextTask } from '~/models/queue.server';
import { planMove } from '~/models/task-bulk.server';
import { loader as batchLoader } from '~/routes/batch-detail';
import { action as runAction, loader as runLoader } from '~/routes/batch-suggestions';
import { action as settingsAction, loader as settingsLoader } from '~/routes/project-llm-suggest';
import { loader as qualityLoader } from '~/routes/project-quality';
import { loader as workLoader } from '~/routes/work';

import {
  addToProject,
  cookieFor,
  createMember,
  createOrg,
  createTasks,
  createTestProject,
  makeRequest,
  payload,
  prisma,
  resetDb,
  run,
  statusOf,
  submitWork,
} from './helpers';

const USAGE = { inputTokens: 100, outputTokens: 10 };
const asked: LlmRequest[] = [];

const says = (value: unknown, usage = USAGE): LlmReply => ({
  ok: true,
  model: 'claude-opus-5-6',
  usage,
  value,
});
const POSITIVE = says({ labels: ['positive'] });
const fails = (error: LlmErrorCode, usage = { inputTokens: 0, outputTokens: 0 }): LlmReply => ({
  ok: false,
  error,
  model: null,
  usage,
});

/** The fake service: every call is written down and answered with `reply`. */
function fake(
  reply: LlmReply | ((request: LlmRequest, call: number) => LlmReply | Promise<LlmReply>),
) {
  setLlmProvider({
    async complete(request) {
      asked.push(request);
      return typeof reply === 'function' ? reply(request, asked.length) : reply;
    },
  });
}

async function setup(
  options: { tasks?: number; settings?: Partial<SuggestSettings>; schema?: object } = {},
) {
  const org = await createOrg();
  const manager = await createMember(org.id, 'PROJECT_MANAGER', { name: 'Mona Manager' });
  const annotator = await createMember(org.id, 'ANNOTATOR', { name: 'Anneliese Annotator' });
  const project = await createTestProject(org.id, {
    instructions: 'Positive means the writer is happy.',
    ...(options.schema ? { schema: options.schema } : {}),
  });
  await addToProject(project.id, annotator);
  const tasks = await createTasks(
    project.id,
    Array.from({ length: options.tasks ?? 3 }, (_, i) => ({
      id: `row-${i + 1}`,
      text: `review text ${i + 1}`,
    })),
  );
  await saveSuggestSettings(
    project,
    { ...NO_SUGGESTER, enabled: true, holdoutPercent: 0, ...options.settings },
    manager.id,
  );
  const parsed = parseTaskSchema(project.schema);
  if (!parsed.ok) throw new Error('schema');
  const batchId = tasks[0].batchId;
  const start = (over: { tokenLimit?: number; tasks?: number; again?: boolean } = {}) =>
    startRun(
      project,
      parsed.schema,
      batchId,
      { tokenLimit: 1_000_000, tasks: 1000, ...over },
      manager.id,
    );
  return { org, manager, annotator, project, schema: parsed.schema, tasks, batchId, start };
}

const tasksOf = (batchId: string) =>
  prisma.task.findMany({ where: { batchId }, orderBy: [{ position: 'asc' }, { id: 'asc' }] });
const lastRun = (batchId: string) =>
  prisma.llmSuggestionRun.findFirstOrThrow({ where: { batchId }, orderBy: { createdAt: 'desc' } });
const batchOf = (id: string) => prisma.batch.findUniqueOrThrow({ where: { id } });

const OPEN_JOB = { doneAt: null, failedAt: null };

/** Runs the jobs of runs until none is left, also those that wait for later. */
async function work(times = 20) {
  for (let i = 0; i < times; i += 1) {
    await prisma.job.updateMany({
      where: { kind: LLM_SUGGEST_JOB, ...OPEN_JOB },
      data: { runAt: new Date(0) },
    });
    if ((await runDueJobs()).taken === 0) return;
  }
}

function started(result: Awaited<ReturnType<typeof startRun>>): string {
  if (!result.ok) throw new Error(result.error);
  return result.runId;
}

beforeEach(async () => {
  await resetDb();
  asked.length = 0;
  fake(POSITIVE);
});
afterEach(() => setLlmProvider(undefined));

describe('a run over a batch', () => {
  it('suggests an answer for every task and hands the batch out afterwards', async () => {
    const { batchId, project, start } = await setup();
    started(await start());
    expect(asked).toHaveLength(0);
    expect((await batchOf(batchId)).pausedAt).not.toBeNull();

    await work();
    expect(asked).toHaveLength(3);
    for (const task of await tasksOf(batchId)) {
      expect(task).toMatchObject({
        suggestion: { labels: ['positive'] },
        suggestionSource: 'llm',
        suggestionHeldOut: false,
      });
    }
    expect(await lastRun(batchId)).toMatchObject({
      state: 'DONE',
      working: false,
      inputTokens: 300,
      outputTokens: 30,
      calls: 3,
    });
    expect((await batchOf(batchId)).pausedAt).toBeNull();
    expect((await suggestUsage(project.id)).today).toEqual({
      calls: 3,
      inputTokens: 300,
      outputTokens: 30,
    });
    // nothing but suggestions
    expect(await prisma.assignment.count()).toBe(0);
    expect(await prisma.job.count({ where: { kind: LLM_SUGGEST_JOB, ...OPEN_JOB } })).toBe(0);
  });

  it('sends the row as data and nothing about people, ids or gold', async () => {
    const { batchId, tasks, project, start } = await setup({
      settings: { guidance: 'Irony is negative.' },
    });
    await prisma.task.update({
      where: { id: tasks[1].id },
      data: { isGold: true, goldAnswer: { labels: ['negative'] } },
    });
    started(await start());
    await work();
    expect(asked).toHaveLength(3);
    const contents = asked.map((r) => r.data.content);
    expect(contents).toContainEqual({ task: { text: 'review text 2' } });
    for (const request of asked) {
      expect(request.prompt).toContain('Positive means the writer is happy.');
      expect(request.prompt).toContain('Irony is negative.');
      // what the task says is data and never part of the prompt
      expect(request.prompt + request.system).not.toContain('review text');
      const sent = JSON.stringify(request);
      for (const secret of [
        'row-',
        'Anneliese',
        'Mona',
        '@',
        'goldAnswer',
        'isGold',
        project.id,
        batchId,
        ...tasks.map((t) => t.id),
      ]) {
        expect(sent).not.toContain(secret);
      }
    }
    // the gold task was asked about exactly like the others
    const gold = asked.find((r) => JSON.stringify(r.data.content).includes('text 2'))!;
    const other = asked.find((r) => JSON.stringify(r.data.content).includes('text 1'))!;
    expect({ ...gold, data: null }).toEqual({ ...other, data: null });
  });

  it('keeps an answer that does not hold out and says why', async () => {
    const { batchId, start } = await setup();
    fake((request) =>
      JSON.stringify(request.data.content).includes('text 2')
        ? says({ labels: ['happy'] })
        : POSITIVE,
    );
    started(await start());
    await work();
    const [, second] = await tasksOf(batchId);
    expect(second).toMatchObject({
      suggestion: null,
      suggestionSource: 'llm',
      suggestionHeldOut: false,
    });
    const { runs, reasons } = await batchRuns(batchId);
    expect(runs[0]).toMatchObject({ state: 'DONE', suggested: 2, rejected: 1, failed: 0 });
    expect(reasons).toMatchObject([{ count: 1, taskId: second.id }]);
    expect(reasons[0].reason).toMatch(/^The answer does not hold/);
  });

  it('leaves alone what a file suggested and what somebody was handed', async () => {
    const { batchId, project, annotator, tasks, start } = await setup({ tasks: 4 });
    await prisma.task.update({
      where: { id: tasks[3].id },
      data: { suggestion: { labels: ['negative'] }, suggestionSource: 'file' },
    });
    const claim = await claimNextTask(project, annotator.id);
    if (!claim.ok) throw new Error(claim.reason);
    started(await start());
    await work();
    expect(asked).toHaveLength(2);
    const after = await tasksOf(batchId);
    expect(after.find((t) => t.id === claim.assignment.taskId)).toMatchObject({
      suggestion: null,
      suggestionSource: null,
      suggestionHeldOut: null,
    });
    expect(after[3]).toMatchObject({
      suggestion: { labels: ['negative'] },
      suggestionSource: 'file',
    });
  });

  it('drops the suggestion when somebody was handed the task during the call', async () => {
    const { batchId, project, annotator, tasks, start } = await setup({ tasks: 1 });
    fake(async () => {
      await prisma.assignment.create({
        data: {
          taskId: tasks[0].id,
          projectId: project.id,
          userId: annotator.id,
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      return POSITIVE;
    });
    started(await start());
    await work();
    expect((await tasksOf(batchId))[0]).toMatchObject({ suggestion: null, suggestionSource: null });
    expect((await batchRuns(batchId)).runs[0]).toMatchObject({ dropped: 1, suggested: 0 });
  });

  it('keeps a pause that somebody else made', async () => {
    const { batchId, start } = await setup();
    const pausedAt = new Date('2026-12-01T10:00:00Z');
    await prisma.batch.update({ where: { id: batchId }, data: { pausedAt } });
    started(await start());
    await work();
    expect(await lastRun(batchId)).toMatchObject({ state: 'DONE' });
    expect((await batchOf(batchId)).pausedAt).toEqual(pausedAt);
  });
});

describe('restarts, stops and limits', () => {
  it('goes on after a restart without asking about a task twice', async () => {
    const { batchId, start } = await setup({ tasks: 9 });
    const runId = started(await start());
    const held = { holds: () => Promise.resolve(true) } as unknown as Parameters<
      typeof runSlice
    >[1];
    // time is up after a few looks at the clock: the job hands over to the next one
    let looks = 0;
    await runSlice({ runId, slice: 1 }, held, { sliceMs: 5, clock: () => (looks += 1) });
    const first = asked.length;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(9);
    expect(await lastRun(batchId)).toMatchObject({ state: 'RUNNING', slice: 2, working: true });
    // the same job delivered again does nothing
    await runSlice({ runId, slice: 1 }, held);
    expect(asked).toHaveLength(first);

    await work();
    expect(asked).toHaveLength(9);
    expect(new Set(asked.map((r) => JSON.stringify(r.data.content))).size).toBe(9);
    expect(await lastRun(batchId)).toMatchObject({ state: 'DONE', calls: 9 });
  });

  it('writes no suggestion for a job that lost its lease, but counts the tokens', async () => {
    const { batchId, start } = await setup({ tasks: 1 });
    const runId = started(await start());
    let mine = true;
    fake(() => {
      mine = false;
      return POSITIVE;
    });
    const lost = { holds: () => Promise.resolve(mine) } as unknown as Parameters<
      typeof runSlice
    >[1];
    await runSlice({ runId, slice: 1 }, lost);
    expect((await tasksOf(batchId))[0].suggestion).toBeNull();
    expect(await prisma.llmSuggestionResult.count()).toBe(0);
    expect(await lastRun(batchId)).toMatchObject({ state: 'RUNNING', inputTokens: 100 });
  });

  it('stops when asked, and goes on later where it was', async () => {
    const { batchId, project, manager, start } = await setup({ tasks: 12 });
    const runId = started(await start());
    fake(async (_request, call) => {
      if (call === 2) expect(await stopRun(project, batchId, runId, manager.id)).toBe(true);
      return POSITIVE;
    });
    await work();
    const before = asked.length;
    expect(before).toBeLessThan(12);
    expect(await lastRun(batchId)).toMatchObject({
      state: 'STOPPED',
      stopReason: 'person',
      working: false,
    });
    expect((await batchOf(batchId)).pausedAt).not.toBeNull();
    expect(await stopRun(project, batchId, runId, manager.id)).toBe(false);

    fake(POSITIVE);
    expect(await continueRun(project, batchId, runId, 1_000_000, manager.id)).toMatchObject({
      ok: true,
    });
    await work();
    expect(asked).toHaveLength(12);
    expect(await lastRun(batchId)).toMatchObject({ state: 'DONE' });
    // the pause was the run's own, also after the stop
    expect((await batchOf(batchId)).pausedAt).toBeNull();
  });

  it('adds no second job when it goes on while the stopped one is finishing', async () => {
    const { batchId, project, manager, start } = await setup({ tasks: 8 });
    const runId = started(await start());
    fake(async (_request, call) => {
      if (call === 1) {
        await stopRun(project, batchId, runId, manager.id);
        const goes = await continueRun(project, batchId, runId, 1_000_000, manager.id);
        expect(goes).toMatchObject({ ok: true });
        expect(await prisma.job.count({ where: { ...OPEN_JOB, lockedBy: null } })).toBe(0);
      }
      return POSITIVE;
    });
    await work();
    expect(asked).toHaveLength(8);
    expect(await lastRun(batchId)).toMatchObject({ state: 'DONE' });
  });

  it('starts no request over its token limit, and goes on with a higher one', async () => {
    const { batchId, project, manager, schema, start } = await setup({ tasks: 20 });
    const settings = await suggestSettings(project.id);
    const plan = await planRun(project, schema, batchId, settings);
    const each = plan!.estimate.perRequest;
    fake(() => says({ labels: ['positive'] }, { inputTokens: each - 10, outputTokens: 10 }));
    const tokenLimit = each * 5 + 10;
    const runId = started(await start({ tokenLimit }));
    await work();
    const halted = await lastRun(batchId);
    expect(halted).toMatchObject({ state: 'STOPPED', stopReason: 'tokens' });
    expect(halted.inputTokens + halted.outputTokens).toBeLessThanOrEqual(tokenLimit);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.length).toBeLessThanOrEqual(5);

    await continueRun(project, batchId, runId, each * 100, manager.id);
    await work();
    expect(asked).toHaveLength(20);
    expect(await lastRun(batchId)).toMatchObject({ state: 'DONE' });
  });

  it('stops at the daily limit, which checks do not share', async () => {
    const { batchId, project, start } = await setup({ tasks: 6, settings: { dailyLimit: 2 } });
    expect(await reserveCall(prisma, project.id, 1, new Date())).toBe(true);
    started(await start());
    await work();
    expect(asked).toHaveLength(2);
    expect(await lastRun(batchId)).toMatchObject({ state: 'STOPPED', stopReason: 'daily' });
    expect(await prisma.llmUsageDay.findFirst()).toMatchObject({ calls: 1, suggestCalls: 2 });
  });

  it('stops when the batch is resumed or the switch goes off', async () => {
    const { batchId, project, manager, start } = await setup({ tasks: 8 });
    const runId = started(await start());
    await prisma.batch.update({ where: { id: batchId }, data: { pausedAt: null } });
    await work();
    expect(asked).toHaveLength(0);
    expect(await lastRun(batchId)).toMatchObject({ state: 'STOPPED', stopReason: 'resumed' });

    expect(await continueRun(project, batchId, runId, 1_000_000, manager.id)).toMatchObject({
      ok: true,
    });
    await saveSuggestSettings(project, NO_SUGGESTER, manager.id);
    await work();
    expect(asked).toHaveLength(0);
    expect(await lastRun(batchId)).toMatchObject({ state: 'STOPPED', stopReason: 'switched_off' });
    expect(await continueRun(project, batchId, runId, 1_000_000, manager.id)).toEqual({
      ok: false,
      error: 'off',
    });
  });

  it('gives up after ten tasks in a row without a usable answer', async () => {
    const { batchId, start } = await setup({ tasks: 40 });
    fake(says({ labels: [] }));
    started(await start());
    await work();
    // four requests are under way at once, so a few more can end
    expect(asked.length).toBeGreaterThanOrEqual(10);
    expect(asked.length).toBeLessThanOrEqual(13);
    expect(await lastRun(batchId)).toMatchObject({ state: 'FAILED', stopReason: 'fruitless' });
  });
});

describe('errors of the service', () => {
  it('asks once more after a reply that did not come, and counts both', async () => {
    const { batchId, start } = await setup({ tasks: 1 });
    fake((_request, call) => (call === 1 ? fails('malformed', USAGE) : POSITIVE));
    started(await start());
    await work();
    expect(asked).toHaveLength(2);
    expect(await lastRun(batchId)).toMatchObject({ state: 'DONE', calls: 2, inputTokens: 200 });
    expect(await prisma.llmSuggestionResult.findFirst()).toMatchObject({
      state: 'SUGGESTED',
      inputTokens: 200,
      outputTokens: 20,
    });
  });

  it('goes on past a task the model declines', async () => {
    const { batchId, start } = await setup({ tasks: 3 });
    fake((_request, call) => (call === 1 ? fails('refused', USAGE) : POSITIVE));
    started(await start());
    await work();
    expect(asked).toHaveLength(3);
    expect((await batchRuns(batchId)).runs[0]).toMatchObject({ failed: 1, suggested: 2 });
  });

  it('waits when the service is busy, keeps the turn of the task, and gives up in the end', async () => {
    const { batchId, project, start } = await setup({ tasks: 1 });
    fake((_request, call) => (call === 1 ? fails('rate_limited') : POSITIVE));
    started(await start());
    await runDueJobs();
    expect(asked).toHaveLength(1);
    expect(await lastRun(batchId)).toMatchObject({ state: 'RUNNING', stopReason: 'rate_limited' });
    // a call the service never took is not counted
    expect((await suggestUsage(project.id)).today.calls).toBe(0);
    await work();
    expect(await lastRun(batchId)).toMatchObject({ state: 'DONE', stopReason: null, calls: 1 });
  });

  it('says why when the service stays away', async () => {
    const { batchId, project, manager, start } = await setup({ tasks: 1 });
    fake(fails('unavailable'));
    const runId = started(await start());
    await work();
    expect(await lastRun(batchId)).toMatchObject({
      state: 'FAILED',
      stopReason: 'unavailable',
      working: false,
    });
    fake(POSITIVE);
    await continueRun(project, batchId, runId, 1_000_000, manager.id);
    await work();
    expect(await lastRun(batchId)).toMatchObject({ state: 'DONE' });
  });

  it.each(['billing', 'not_authorised', 'bad_request'] as const)(
    'stops the run at once on %s',
    async (error) => {
      const { batchId, start } = await setup({ tasks: 12 });
      fake(fails(error));
      started(await start());
      await work();
      expect(asked.length).toBeLessThanOrEqual(4);
      expect(await lastRun(batchId)).toMatchObject({ state: 'FAILED', stopReason: error });
    },
  );

  it('ends as failed when the last attempt dies', async () => {
    const { batchId, start } = await setup();
    const runId = started(await start());
    await llmSuggestJob.giveUp!({ runId, slice: 7 }, 'died');
    expect(await lastRun(batchId)).toMatchObject({ state: 'RUNNING' });
    await llmSuggestJob.giveUp!({ runId, slice: 1 }, 'died');
    expect(await lastRun(batchId)).toMatchObject({ state: 'FAILED', stopReason: 'failed' });
  });
});

describe('the share without a suggestion', () => {
  it('is drawn the same way every time and grows by adding tasks', async () => {
    const { batchId, project, manager, schema, start } = await setup({
      tasks: 200,
      settings: { holdoutPercent: 20 },
    });
    const plan = await planRun(project, schema, batchId, await suggestSettings(project.id));
    expect(plan!.heldOut).toBeGreaterThan(15);
    expect(plan!.heldOut).toBeLessThan(70);
    started(await start());
    await work();
    const held = async () =>
      (await tasksOf(batchId)).filter((t) => t.suggestionHeldOut).map((t) => t.id);
    const first = await held();
    expect(first).toHaveLength(plan!.heldOut);
    expect(asked).toHaveLength(200 - first.length);
    const out = (await tasksOf(batchId)).filter((t) => t.suggestionHeldOut);
    expect(out.every((t) => t.suggestion === null && t.suggestionSource === 'llm')).toBe(true);

    // asked again: the same tasks stay without
    started(await start({ again: true }));
    await work();
    expect(await held()).toEqual(first);

    await saveSuggestSettings(
      project,
      { ...NO_SUGGESTER, enabled: true, holdoutPercent: 40 },
      manager.id,
    );
    started(await start({ again: true }));
    await work();
    const more = await held();
    expect(more.length).toBeGreaterThan(first.length);
    expect(more).toEqual(expect.arrayContaining(first));
  });

  it('is not visible to the annotator', async () => {
    const { batchId, project, org, annotator, start } = await setup({ tasks: 1 });
    started(await start());
    await work();
    await prisma.task.updateMany({
      where: { batchId },
      data: { suggestion: undefined, suggestionHeldOut: true },
    });
    await prisma.$executeRaw`UPDATE "Task" SET suggestion = NULL`;
    const claim = await claimNextTask(project, annotator.id);
    if (!claim.ok) throw new Error(claim.reason);
    const page = JSON.stringify(
      payload(
        await run(
          workLoader,
          makeRequest(`/work/${claim.assignment.id}`, {
            headers: { cookie: await cookieFor(annotator, org.id) },
          }),
          { assignmentId: claim.assignment.id },
        ),
      ),
    );
    expect(page).toContain('review text 1');
    // with its quote: the letters alone also turn up in a random id
    for (const word of ['"llm', 'eldOut', 'holdout', 'suggestionSource']) {
      expect(page).not.toContain(word);
    }
  });
});

describe('gold tasks', () => {
  it('get a suggestion or none by the same draw, and a wrong one is kept', async () => {
    const { batchId, tasks, start } = await setup();
    await prisma.task.update({
      where: { id: tasks[0].id },
      data: { isGold: true, goldAnswer: { labels: ['negative'] } },
    });
    started(await start());
    await work();
    expect((await tasksOf(batchId))[0]).toMatchObject({
      isGold: true,
      suggestion: { labels: ['positive'] },
      suggestionHeldOut: false,
    });
    expect(await goldWithoutSuggestion(batchId)).toBe(0);
  });

  it('stop a run from starting when somebody has seen one without a suggestion', async () => {
    const { batchId, project, annotator, tasks, start } = await setup({ tasks: 2 });
    await prisma.task.update({
      where: { id: tasks[0].id },
      data: { isGold: true, goldAnswer: { labels: ['positive'] } },
    });
    await prisma.assignment.create({
      data: {
        taskId: tasks[0].id,
        projectId: project.id,
        userId: annotator.id,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    expect(await start()).toEqual({ ok: false, error: 'gold' });
    await prisma.task.update({ where: { id: tasks[0].id }, data: { goldRetiredAt: new Date() } });
    started(await start());
    expect(await prisma.llmSuggestionRun.count({ where: { batchId } })).toBe(1);
  });

  it('made from a consensus look like the tasks around them', async () => {
    const { batchId, project, schema, manager, start } = await setup({ tasks: 4 });
    started(await start());
    await work();
    const [suggested, heldOut, neverAsked] = await tasksOf(batchId);
    const complete = { status: 'COMPLETE', consensus: { labels: ['positive'] } } as const;
    await prisma.task.update({ where: { id: suggested.id }, data: complete });
    await prisma.task.update({
      where: { id: heldOut.id },
      data: { ...complete, suggestionHeldOut: true },
    });
    await prisma.$executeRaw`UPDATE "Task" SET suggestion = NULL WHERE id = ${heldOut.id}`;
    await prisma.task.update({
      where: { id: neverAsked.id },
      data: { ...complete, suggestionHeldOut: null, suggestionSource: null },
    });
    await prisma.$executeRaw`UPDATE "Task" SET suggestion = NULL WHERE id = ${neverAsked.id}`;
    expect(schema.kind).toBe('text_classification');

    const outcome = await promoteToGold(
      project,
      [suggested.id, heldOut.id, neverAsked.id],
      manager.id,
      { batchId },
    );
    expect(outcome.skipped).toMatchObject([{ taskId: neverAsked.id }]);
    expect(outcome.skipped[0].why).toContain('stand out as gold');
    const copies = await prisma.task.findMany({ where: { goldSourceId: { not: null } } });
    expect(copies.find((c) => c.goldSourceId === suggested.id)).toMatchObject({
      suggestion: { labels: ['positive'] },
      suggestionSource: 'llm',
      suggestionHeldOut: false,
    });
    expect(copies.find((c) => c.goldSourceId === heldOut.id)).toMatchObject({
      suggestion: null,
      suggestionSource: 'llm',
      suggestionHeldOut: true,
    });
    expect(await goldWithoutSuggestion(batchId)).toBe(0);

    // among tasks no model has seen, a suggestion would be what stands out
    const [plain] = await createTasks(project.id, [{ text: 'another' }]);
    await prisma.task.deleteMany({ where: { goldSourceId: { not: null } } });
    await promoteToGold(project, [suggested.id], manager.id, { batchId: plain.batchId });
    expect(await prisma.task.findFirst({ where: { goldSourceId: suggested.id } })).toMatchObject({
      suggestion: null,
      suggestionSource: null,
      suggestionHeldOut: null,
    });
  });

  it('are named on the batch page when they stand out', async () => {
    const { batchId, project, org, manager, tasks, start } = await setup();
    started(await start());
    await work();
    await prisma.task.create({
      data: {
        projectId: project.id,
        batchId,
        position: tasks[0].position,
        data: { text: 'late gold' },
        isGold: true,
        goldAnswer: { labels: ['positive'] },
      },
    });
    const page = payload<{ model: Awaited<ReturnType<typeof batchSuggestState>> }>(
      await run(
        batchLoader,
        makeRequest(`/projects/${project.id}/batches/${batchId}`, {
          headers: { cookie: await cookieFor(manager, org.id) },
        }),
        { projectId: project.id, batchId },
      ),
    );
    expect(page.model).toMatchObject({ state: 'DONE', goldStandsOut: 1 });
  });
});

describe('beside the rest of the portal', () => {
  it('is not taken back by the rule, and is off in a copy of the project', async () => {
    const { batchId, project, manager, start } = await setup();
    started(await start());
    await work();
    expect(await resetRuleSuggestions(batchId)).toBe(0);
    expect((await tasksOf(batchId))[0].suggestion).not.toBeNull();

    const copy = await duplicateProject(project, manager.id);
    expect(await suggestSettings(copy.id)).toMatchObject({ enabled: false, holdoutPercent: 0 });
  });

  it('keeps tasks from moving out while it goes', async () => {
    const { project, tasks, start } = await setup();
    const [target] = await createTasks(project.id, [{ text: 'there' }]);
    started(await start());
    const selection = { kind: 'picked' as const, ids: tasks.map((t) => t.id) };
    const move = await planMove(project, selection, target.batchId);
    expect(move).toMatchObject({ ok: true, plan: { ids: [] } });
    await work();
    expect(await planMove(project, selection, target.batchId)).toMatchObject({
      ok: true,
      plan: { ids: tasks.map((t) => t.id) },
    });
  });

  it('refuses a second run, another setup, and more tasks than were agreed to', async () => {
    const { batchId, project, manager, start } = await setup();
    expect(await start({ tasks: 2 })).toEqual({ ok: false, error: 'grown' });
    const both = await Promise.all([start(), start()]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(both.find((r) => !r.ok)).toEqual({ ok: false, error: 'running' });
    await work();
    expect(asked).toHaveLength(3);
    expect(await start()).toEqual({ ok: false, error: 'nothing' });

    setLlmProvider(undefined);
    expect(await start({ again: true })).toEqual({ ok: false, error: 'no_key' });
    fake(POSITIVE);
    await prisma.batch.update({ where: { id: batchId }, data: { prelabelState: 'PENDING' } });
    expect(await start({ again: true })).toEqual({ ok: false, error: 'rule_running' });
    await prisma.batch.update({ where: { id: batchId }, data: { prelabelState: null } });
    await prisma.project.update({ where: { id: project.id }, data: { status: 'ARCHIVED' } });
    expect(await start({ again: true })).toEqual({ ok: false, error: 'archived' });
    expect(
      await prisma.activity.count({
        where: { action: 'batch.llm_suggest', actorId: manager.id },
      }),
    ).toBe(1);
  });
});

describe('the comparison', () => {
  it('counts both groups apart, each figure with its cases', async () => {
    const { project, annotator, batchId, start } = await setup({ tasks: 4 });
    expect(await suggestionGroups(project.id)).toBeNull();
    started(await start());
    await work();
    const [, , third, fourth] = await tasksOf(batchId);
    await prisma.$executeRaw`
      UPDATE "Task" SET suggestion = NULL, "suggestionHeldOut" = true
      WHERE id IN (${third.id}, ${fourth.id})`;
    for (const seconds of [20, 40, 100, 120]) {
      await submitWork(project, annotator.id, { labels: ['positive'] }, { activeSeconds: seconds });
    }
    const groups = await suggestionGroups(project.id);
    expect(groups).toMatchObject({
      withOne: { tasks: 2, submissions: 2, corrected: { value: null, of: 0 } },
      without: { tasks: 2, submissions: 2 },
    });
    const seconds = [groups!.withOne.seconds.value, groups!.without.seconds.value];
    expect(seconds.reduce<number>((a, b) => a + (b ?? 0), 0)).toBe(140);
  });
});

describe('the pages', () => {
  async function open() {
    const made = await setup();
    const { org, project, manager, annotator, batchId } = made;
    const manages = await cookieFor(manager, org.id);
    const annotates = await cookieFor(annotator, org.id);
    const params = { projectId: project.id, batchId };
    const at = `/projects/${project.id}/batches/${batchId}/suggestions`;
    const get = (cookie: string, query = '') =>
      run(runLoader, makeRequest(at + query, { headers: { cookie } }), params);
    const post = (cookie: string, fields: Record<string, string>) =>
      run(runAction, makeRequest(at, { headers: { cookie }, form: fields }), params);
    return { ...made, manages, annotates, params, get, post };
  }

  it('show an estimate, ask, start, and show what came of it', async () => {
    const { manages, get, post, batchId } = await open();
    const before = payload<{ plan: { tasks: number; cost: number }; refused: unknown }>(
      await get(manages),
    );
    expect(before).toMatchObject({ refused: null, plan: { tasks: 3, heldOut: 0 } });
    expect(before.plan.cost).toBeGreaterThan(0);
    expect(asked).toHaveLength(0);

    const wrong = await post(manages, { intent: 'start', tasks: '3', tokenLimit: 'many' });
    expect(statusOf(wrong)).toBe(400);
    expect(await prisma.llmSuggestionRun.count()).toBe(0);
    const fine = await post(manages, { intent: 'start', tasks: '3', tokenLimit: '100,000' });
    expect(statusOf(fine)).toBe(302);
    await work();
    expect(payload(await get(manages))).toMatchObject({
      last: { state: 'DONE', suggested: 3, tokenLimit: 100_000 },
      plan: { tasks: 0 },
      canRedo: 3,
    });
    expect(payload(await get(manages, '?again=yes'))).toMatchObject({ plan: { tasks: 3 } });
    expect((await tasksOf(batchId)).every((t) => t.suggestion !== null)).toBe(true);
  });

  it('are closed to annotators and to other organisations', async () => {
    const { annotates, get, post, project, params } = await open();
    expect(statusOf(await get(annotates))).toBe(403);
    expect(
      statusOf(await post(annotates, { intent: 'start', tasks: '3', tokenLimit: '5000' })),
    ).toBe(403);
    const other = await createOrg('Other');
    const stranger = await cookieFor(await createMember(other.id, 'ADMIN'), other.id);
    expect(statusOf(await get(stranger))).toBe(404);
    expect(statusOf(await post(stranger, { intent: 'stop', runId: 'x' }))).toBe(404);
    for (const cookie of [annotates, stranger]) {
      const settings = await run(
        settingsLoader,
        makeRequest(`/projects/${project.id}/llm-suggestions`, { headers: { cookie } }),
        params,
      );
      expect([403, 404]).toContain(statusOf(settings));
    }
    expect(await prisma.llmSuggestionRun.count()).toBe(0);
  });

  it('cannot be switched on without a key or for pictures', async () => {
    const { manages, project, params } = await open();
    await prisma.llmSuggester.deleteMany();
    const save = () =>
      run(
        settingsAction,
        makeRequest(`/projects/${project.id}/llm-suggestions`, {
          headers: { cookie: manages },
          form: { enabled: 'on', model: 'claude-opus-5-6' },
        }),
        params,
      );
    setLlmProvider(undefined);
    expect(statusOf(await save())).toBe(400);
    fake(POSITIVE);
    await prisma.project.update({
      where: { id: project.id },
      data: { schema: { kind: 'bbox', imageField: 'url', labels: ['car'] }, kind: 'BBOX' },
    });
    expect(statusOf(await save())).toBe(400);
    expect(await suggestSettings(project.id)).toEqual(NO_SUGGESTER);
  });

  it('compare the groups on the quality page', async () => {
    const { manages, project, params, start } = await open();
    started(await start());
    await work();
    const page = await run(
      qualityLoader,
      makeRequest(`/projects/${project.id}/quality`, { headers: { cookie: manages } }),
      params,
    );
    expect(payload(page)).toMatchObject({
      groups: { withOne: { tasks: 3 }, without: { tasks: 0 } },
    });
  });
});
