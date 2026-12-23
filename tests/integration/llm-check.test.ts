import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { LlmErrorCode } from '~/domain/llm-check';
import { setLlmProvider, type LlmReply, type LlmRequest } from '~/lib/llm.server';
import { runDueJobs } from '~/models/jobs.server';
import {
  checkUsage,
  flaggedForSpotCheck,
  LLM_CHECK_JOB,
  llmCheckJob,
  reserveCall,
  saveCheckSettings,
  startTrial,
} from '~/models/llm-check.server';
import { duplicateProject } from '~/models/projects.server';
import { resubmitAssignment, takeBackSubmission } from '~/models/queue.server';
import { recordReview, recordSpotCheck } from '~/models/reviews.server';
import { loader as myWorkLoader } from '~/routes/my-work';
import { loader as reviseLoader } from '~/routes/my-work-revise';
import { action as checkAction, loader as checkLoader } from '~/routes/project-llm-check';
import { loader as queueLoader } from '~/routes/project-review';
import { loader as reviewLoader } from '~/routes/review';
import { loader as taskLoader } from '~/routes/task-detail';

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

type Verdict = 'pass' | 'fail' | 'unclear';

function says(...verdicts: Verdict[]): LlmReply {
  return {
    ok: true,
    model: 'claude-opus-5-6',
    usage: USAGE,
    value: Object.fromEntries(
      verdicts.map((verdict, i) => [`rule_${i + 1}`, { reason: `Because ${i + 1}.`, verdict }]),
    ),
  };
}

/** The fake service: every call is written down and answered with `reply`. */
function fake(reply: LlmReply | ((request: LlmRequest, call: number) => Promise<LlmReply>)) {
  setLlmProvider({
    async complete(request) {
      asked.push(request);
      return typeof reply === 'function' ? reply(request, asked.length) : reply;
    },
  });
}

const fails = (error: LlmErrorCode, usage = { inputTokens: 0, outputTokens: 0 }): LlmReply => ({
  ok: false,
  error,
  model: null,
  usage,
});

/** A project of its own with a reviewer, an annotator and a check that is on. */
async function setup(
  options: {
    reviewRequired?: boolean;
    settings?: Partial<Parameters<typeof saveCheckSettings>[1]>;
    tasks?: number;
  } = {},
) {
  const org = await createOrg();
  const manager = await createMember(org.id, 'PROJECT_MANAGER', { name: 'Mona Manager' });
  const reviewer = await createMember(org.id, 'REVIEWER', { name: 'Rita Reviewer' });
  const annotator = await createMember(org.id, 'ANNOTATOR', {
    name: 'Anneliese Annotator',
  });
  const project = await createTestProject(org.id, {
    reviewRequired: options.reviewRequired ?? true,
    instructions: 'Positive means the writer is happy.',
  });
  await addToProject(project.id, reviewer, annotator);
  const tasks = await createTasks(
    project.id,
    Array.from({ length: options.tasks ?? 1 }, (_, i) => ({ text: `review text ${i + 1}` })),
  );
  await saveCheckSettings(
    project,
    {
      enabled: true,
      rules: ['The label fits the text'],
      model: 'claude-opus-5-6',
      samplePercent: 100,
      onFail: 'SHOW',
      dailyLimit: 200,
      ...options.settings,
    },
    manager.id,
  );
  return { org, manager, reviewer, annotator, project, tasks };
}

const results = (projectId: string) =>
  prisma.llmCheckResult.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } });

/** Everything about the work a check must leave as it is. */
async function work(projectId: string) {
  return {
    assignments: await prisma.assignment.findMany({ where: { projectId }, orderBy: { id: 'asc' } }),
    tasks: await prisma.task.findMany({ where: { projectId }, orderBy: { id: 'asc' } }),
    reviews: await prisma.review.count(),
    credited: await prisma.creditedInterval.count(),
    runs: await prisma.payRunLine.count(),
    notifications: await prisma.notification.count(),
  };
}

const POSITIVE = { labels: ['positive'] };

beforeEach(async () => {
  await resetDb();
  asked.length = 0;
  fake(says('pass'));
});
afterEach(() => setLlmProvider(undefined));

describe('a submission of a project with the check on', () => {
  it('is checked by a job, and the verdicts reach the reviewer', async () => {
    const { org, project, annotator, reviewer, tasks } = await setup();
    fake(says('fail'));
    const assignment = await submitWork(project, annotator.id, POSITIVE);
    expect(asked).toHaveLength(0);
    expect(await results(project.id)).toMatchObject([{ state: 'WAITING', error: null }]);

    await runDueJobs();
    expect(asked).toHaveLength(1);
    const [row] = await results(project.id);
    expect(row).toMatchObject({
      state: 'DONE',
      assignmentId: assignment.id,
      model: 'claude-opus-5-6',
      flagged: false,
      ...USAGE,
      verdicts: [{ rule: 'The label fits the text', verdict: 'fail', reason: 'Because 1.' }],
    });

    const cookie = await cookieFor(reviewer, org.id);
    const review = payload<{ llmCheck: unknown }>(
      await run(reviewLoader, makeRequest(`/review/${assignment.id}`, { cookie }), {
        assignmentId: assignment.id,
      }),
    );
    expect(review.llmCheck).toMatchObject({ state: 'DONE', verdicts: [{ verdict: 'fail' }] });
    const task = payload<{ assignments: unknown[] }>(
      await run(taskLoader, makeRequest('/', { cookie }), {
        projectId: project.id,
        taskId: tasks[0].id,
      }),
    );
    expect(task.assignments).toMatchObject([{ llmCheck: { state: 'DONE' } }]);
  });

  it('sends the task and the answer, and nobody’s name', async () => {
    const { project, annotator } = await setup();
    await submitWork(project, annotator.id, POSITIVE);
    await runDueJobs();
    const sent = JSON.stringify(asked[0]);
    expect(asked[0].data.content).toMatchObject({
      task: { text: 'review text 1' },
      answer: POSITIVE,
      instructions_for_the_annotator: 'Positive means the writer is happy.',
    });
    for (const secret of ['Anneliese', annotator.email, annotator.id, project.id, 'Mona']) {
      expect(sent).not.toContain(secret);
    }
    // the untrusted part is only in the data
    expect(asked[0].system + asked[0].prompt).not.toContain('review text 1');
  });

  it('does not change the work, whatever the verdict', async () => {
    for (const reviewRequired of [true, false]) {
      for (const verdict of ['pass', 'fail'] as const) {
        const { project, annotator } = await setup({
          reviewRequired,
          settings: { onFail: 'SPOT_CHECK' },
        });
        fake(says(verdict));
        await submitWork(project, annotator.id, POSITIVE);
        const before = await work(project.id);
        await runDueJobs();
        expect(await results(project.id)).toMatchObject([{ state: 'DONE' }]);
        expect(await work(project.id)).toEqual(before);
      }
    }
  });

  it('leaves the annotator’s pages without a word about it', async () => {
    const { org, project, annotator, reviewer } = await setup();
    fake(says('fail'));
    const a = await submitWork(project, annotator.id, POSITIVE);
    await runDueJobs();
    await recordReview(a.id, reviewer.id, { decision: 'SEND_BACK', qaScore: 2, feedback: 'No.' });
    const cookie = await cookieFor(annotator, org.id);
    const list = await run(myWorkLoader, makeRequest('/my-work', { cookie }));
    const one = await run(reviseLoader, makeRequest(`/my-work/${a.id}`, { cookie }), {
      assignmentId: a.id,
    });
    expect(statusOf(one)).toBe(200);
    for (const page of [list, one]) {
      expect(JSON.stringify(payload(page))).not.toMatch(/llm|verdict|Because 1/i);
    }
    // and the pages that show it are closed to them
    const params = { assignmentId: a.id, projectId: project.id, taskId: a.taskId };
    for (const loader of [reviewLoader, taskLoader, queueLoader, checkLoader]) {
      expect(statusOf(await run(loader, makeRequest('/', { cookie }), params))).toBeGreaterThan(
        399,
      );
    }
  });

  it('does not show a reviewer the check of their own work', async () => {
    const { org, project, annotator } = await setup({
      reviewRequired: false,
      settings: { onFail: 'SPOT_CHECK' },
    });
    fake(says('fail'));
    const a = await submitWork(project, annotator.id, POSITIVE);
    await runDueJobs();
    await prisma.membership.updateMany({
      where: { userId: annotator.id },
      data: { role: 'REVIEWER' },
    });
    const cookie = await cookieFor(annotator, org.id);
    const page = payload<{ llmCheck: unknown }>(
      await run(reviewLoader, makeRequest('/', { cookie }), { assignmentId: a.id }),
    );
    expect(page.llmCheck).toBeNull();
    expect((await flaggedForSpotCheck(project.id, annotator.id)).total).toBe(0);
  });
});

describe('what is not checked', () => {
  it('a project without the check, and work outside the share', async () => {
    const off = await setup({ settings: { enabled: false } });
    await submitWork(off.project, off.annotator.id, POSITIVE);
    expect(await results(off.project.id)).toEqual([]);
    expect(await prisma.job.count()).toBe(0);

    const half = await setup({ settings: { samplePercent: 50 }, tasks: 2 });
    await submitWork(half.project, half.annotator.id, POSITIVE, { random: () => 0.1 });
    const { startLlmCheck } = await import('~/models/llm-check.server');
    const a = await prisma.assignment.findFirstOrThrow({ where: { projectId: half.project.id } });
    await prisma.llmCheckResult.deleteMany();
    await prisma.$transaction((tx) => startLlmCheck(tx, a, a.submittedAt!, () => 0.6));
    expect(await results(half.project.id)).toEqual([]);
    await prisma.$transaction((tx) => startLlmCheck(tx, a, a.submittedAt!, () => 0.4));
    expect(await results(half.project.id)).toHaveLength(1);
  });

  it('gold, which would tell the model nothing and could give the task away', async () => {
    const { project, annotator, tasks } = await setup();
    await prisma.task.update({
      where: { id: tasks[0].id },
      data: { isGold: true, goldAnswer: POSITIVE },
    });
    await submitWork(project, annotator.id, POSITIVE);
    expect(await results(project.id)).toEqual([]);
    expect(await prisma.job.count({ where: { kind: LLM_CHECK_JOB } })).toBe(0);
  });

  it('says that this server has no key instead of keeping quiet', async () => {
    const { org, project, annotator, reviewer } = await setup();
    setLlmProvider(null);
    const a = await submitWork(project, annotator.id, POSITIVE);
    expect(await results(project.id)).toMatchObject([{ state: 'SKIPPED', error: 'no_key' }]);
    expect(await prisma.job.count()).toBe(0);
    const page = payload<{ llmCheck: unknown }>(
      await run(reviewLoader, makeRequest('/', { cookie: await cookieFor(reviewer, org.id) }), {
        assignmentId: a.id,
      }),
    );
    expect(page.llmCheck).toMatchObject({
      state: 'NOT_CHECKED',
      note: 'This server has no key for the service.',
    });
  });

  it('is not sent once the check is switched off, or when it is too long', async () => {
    const { project, manager, annotator, tasks } = await setup({ tasks: 2 });
    await prisma.task.update({
      where: { id: tasks[0].id },
      data: { data: { text: 'x'.repeat(120_000) } },
    });
    await submitWork(project, annotator.id, POSITIVE);
    await runDueJobs();
    await submitWork(project, annotator.id, POSITIVE);
    const { checkSettings } = await import('~/models/llm-check.server');
    const settings = await checkSettings(project.id);
    await saveCheckSettings(project, { ...settings, enabled: false }, manager.id);
    await runDueJobs();
    expect(asked).toHaveLength(0);
    expect(await results(project.id)).toMatchObject([
      { state: 'SKIPPED', error: 'too_large' },
      { state: 'SKIPPED', error: 'switched_off' },
    ]);
    expect((await checkUsage(project.id)).total.calls).toBe(0);
  });
});

describe('a reply that is no result', () => {
  it.each(['refused', 'cut_off', 'not_authorised', 'billing', 'bad_request'] as const)(
    '%s ends the check as failed after one call',
    async (error) => {
      const { project, annotator } = await setup({ settings: { onFail: 'SPOT_CHECK' } });
      fake(fails(error));
      await submitWork(project, annotator.id, POSITIVE);
      await runDueJobs();
      await runDueJobs(new Date(Date.now() + 86_400_000));
      expect(asked).toHaveLength(1);
      expect(await results(project.id)).toMatchObject([
        { state: 'FAILED', error, verdicts: null, flagged: false },
      ]);
    },
  );

  it.each([
    ['timeout', 2],
    ['malformed', 2],
    ['rate_limited', 5],
    ['unavailable', 5],
  ] as const)('%s is asked again, %i times in all, and then failed', async (error, calls) => {
    const { project, annotator } = await setup();
    fake(fails(error, USAGE));
    await submitWork(project, annotator.id, POSITIVE);
    await runDueJobs();
    expect(await results(project.id)).toMatchObject([{ state: 'WAITING', error }]);
    for (let i = 1; i <= 8; i += 1) await runDueJobs(new Date(Date.now() + i * 86_400_000));
    expect(asked).toHaveLength(calls);
    expect(await results(project.id)).toMatchObject([
      { state: 'FAILED', error, verdicts: null, inputTokens: calls * USAGE.inputTokens },
    ]);
    // calls the service never ran are given back, the others stay counted
    const kept = error === 'timeout' || error === 'malformed' ? calls : 0;
    expect((await checkUsage(project.id)).total.calls).toBe(kept);
  });

  it('with a rule left out, or a rule of its own, is malformed and not a pass', async () => {
    const { project, annotator } = await setup({ settings: { rules: ['One', 'Two'] } });
    fake((_request, call) =>
      Promise.resolve(call === 1 ? says('pass') : says('pass', 'pass', 'pass')),
    );
    await submitWork(project, annotator.id, POSITIVE);
    await runDueJobs();
    await runDueJobs(new Date(Date.now() + 86_400_000));
    expect(await results(project.id)).toMatchObject([
      { state: 'FAILED', error: 'malformed', verdicts: null },
    ]);
  });

  it('a second try can still give the verdicts', async () => {
    const { project, annotator } = await setup();
    fake((_request, call) => Promise.resolve(call === 1 ? fails('unavailable') : says('pass')));
    await submitWork(project, annotator.id, POSITIVE);
    await runDueJobs();
    await runDueJobs(new Date(Date.now() + 86_400_000));
    expect(await results(project.id)).toMatchObject([{ state: 'DONE', error: null }]);
  });

  it('a handler that breaks leaves a stated result, not a check that waits for ever', async () => {
    const { project, annotator } = await setup();
    fake(() => Promise.reject(new Error('a bug')));
    await submitWork(project, annotator.id, POSITIVE);
    for (let i = 0; i <= 6; i += 1) await runDueJobs(new Date(Date.now() + i * 86_400_000));
    expect(await results(project.id)).toMatchObject([{ state: 'FAILED', error: 'failed' }]);
  });
});

describe('an answer that changes', () => {
  it('drops the verdict on the old one and checks the new one', async () => {
    const { org, project, annotator, reviewer } = await setup();
    const a = await submitWork(project, annotator.id, POSITIVE);
    // the answer is sent back and handed in again while the service thinks
    fake(async (_request, call) => {
      if (call === 1) {
        await recordReview(a.id, reviewer.id, {
          decision: 'SEND_BACK',
          qaScore: 2,
          feedback: 'Look again.',
        });
        const again = await resubmitAssignment(a.id, annotator.id, {
          answer: { labels: ['negative'] },
          activeSeconds: 5,
        });
        expect(again.ok).toBe(true);
        return says('fail');
      }
      return says('pass');
    });
    await runDueJobs();
    await runDueJobs();
    const rows = await results(project.id);
    expect(rows.map((r) => [r.state, r.error])).toEqual([
      ['DROPPED', 'stale'],
      ['DONE', null],
    ]);
    expect(rows[0].verdicts).toBeNull();
    // the tokens were spent all the same
    expect((await checkUsage(project.id)).total).toMatchObject({ calls: 2, inputTokens: 200 });
    expect(asked[1].data.content).toMatchObject({ answer: { labels: ['negative'] } });
    const page = payload<{ llmCheck: unknown }>(
      await run(reviewLoader, makeRequest('/', { cookie: await cookieFor(reviewer, org.id) }), {
        assignmentId: a.id,
      }),
    );
    expect(page.llmCheck).toMatchObject({ state: 'DONE', verdicts: [{ verdict: 'pass' }] });
  });

  it('is not sent when it was taken back before its turn', async () => {
    const { project, annotator } = await setup();
    const a = await submitWork(project, annotator.id, POSITIVE);
    const back = await takeBackSubmission(a.id, annotator.id, a.submittedAt!);
    expect(back.ok).toBe(true);
    await runDueJobs();
    expect(asked).toHaveLength(0);
    expect(await results(project.id)).toMatchObject([{ state: 'DROPPED', error: 'stale' }]);
  });
});

describe('running twice', () => {
  it('a finished check is not run again', async () => {
    const { project, annotator } = await setup();
    await submitWork(project, annotator.id, POSITIVE);
    await runDueJobs();
    const [row] = await results(project.id);
    const job = await prisma.job.findFirstOrThrow();
    await llmCheckJob.run(
      { resultId: row.id },
      { job, holds: () => Promise.resolve(true), now: () => new Date() },
    );
    expect(asked).toHaveLength(1);
    expect(await results(project.id)).toEqual([row]);
  });

  it('a run that lost its job writes no result but its tokens count', async () => {
    const { project, annotator } = await setup();
    await submitWork(project, annotator.id, POSITIVE);
    const [row] = await results(project.id);
    const job = await prisma.job.findFirstOrThrow();
    let held = true;
    fake(() => {
      held = false;
      return Promise.resolve(says('fail'));
    });
    await llmCheckJob.run(
      { resultId: row.id },
      { job, holds: () => Promise.resolve(held), now: () => new Date() },
    );
    expect(await results(project.id)).toMatchObject([{ state: 'WAITING', verdicts: null }]);
    expect((await checkUsage(project.id)).total).toMatchObject({ calls: 1, inputTokens: 100 });
  });

  it('a slow service does not hold the checks up one after the other', async () => {
    const { project, annotator } = await setup({ tasks: 4 });
    for (let i = 0; i < 4; i += 1) await submitWork(project, annotator.id, POSITIVE);
    let open = 0;
    let most = 0;
    fake(async () => {
      open += 1;
      most = Math.max(most, open);
      await new Promise((resolve) => setTimeout(resolve, 100));
      open -= 1;
      return says('pass');
    });
    // a minute on: a job made a moment ago is due although the clock was set back
    await runDueJobs(new Date(Date.now() + 60_000));
    expect(most).toBeGreaterThan(1);
    expect((await results(project.id)).every((r) => r.state === 'DONE')).toBe(true);
  });
});

describe('the daily limit', () => {
  it('holds when many ask at once', async () => {
    const { project } = await setup();
    const now = new Date();
    const got = await Promise.all(
      Array.from({ length: 20 }, () => reserveCall(prisma, project.id, 7, now)),
    );
    expect(got.filter(Boolean)).toHaveLength(7);
    expect((await prisma.llmUsageDay.findFirstOrThrow()).calls).toBe(7);
    // a new day, a new budget
    expect(await reserveCall(prisma, project.id, 7, new Date(now.getTime() + 86_400_000))).toBe(
      true,
    );
  });

  it('holds with two workers, and the rest say why they were not checked', async () => {
    const { project, annotator } = await setup({ tasks: 6, settings: { dailyLimit: 3 } });
    for (let i = 0; i < 6; i += 1) await submitWork(project, annotator.id, POSITIVE);
    await Promise.all([runDueJobs(), runDueJobs()]);
    expect(asked).toHaveLength(3);
    const states = (await results(project.id)).map((r) => `${r.state} ${r.error}`).sort();
    expect(states).toEqual([
      ...Array<string>(3).fill('DONE null'),
      ...Array<string>(3).fill('SKIPPED limit'),
    ]);
    const usage = await checkUsage(project.id);
    expect(usage.today).toEqual({ calls: 3, inputTokens: 300, outputTokens: 30 });
    expect(usage.notChecked).toEqual([
      { why: "The project's daily limit of checks was reached.", count: 3 },
    ]);
  });

  it('is per project', async () => {
    const one = await setup({ settings: { dailyLimit: 1 } });
    const two = await setup({ settings: { dailyLimit: 1 } });
    await submitWork(one.project, one.annotator.id, POSITIVE);
    await submitWork(two.project, two.annotator.id, POSITIVE);
    await runDueJobs();
    expect(asked).toHaveLength(2);
  });
});

describe('work accepted unseen that fails a rule', () => {
  it('is listed for a spot check until somebody did one, and stays accepted', async () => {
    const { org, project, annotator, reviewer } = await setup({
      reviewRequired: false,
      settings: { onFail: 'SPOT_CHECK' },
      tasks: 2,
    });
    fake((_request, call) => Promise.resolve(says(call === 1 ? 'fail' : 'pass')));
    const a = await submitWork(project, annotator.id, POSITIVE);
    await runDueJobs();
    await submitWork(project, annotator.id, POSITIVE);
    await runDueJobs();

    const cookie = await cookieFor(reviewer, org.id);
    const page = payload<{ flagged: unknown }>(
      await run(queueLoader, makeRequest('/', { cookie }), { projectId: project.id }),
    );
    expect(page.flagged).toMatchObject({
      total: 1,
      items: [{ id: a.id, failed: ['The label fits the text'] }],
    });
    const before = await prisma.assignment.findUniqueOrThrow({ where: { id: a.id } });
    expect(before).toMatchObject({ reviewStatus: 'NOT_REQUIRED' });
    expect(before.payableAt).toEqual(before.submittedAt);

    const checked = await recordSpotCheck(a.id, reviewer.id, {
      verdict: 'SEND_BACK',
      qaScore: 2,
      feedback: 'The model was right.',
    });
    expect(checked.ok).toBe(true);
    expect((await flaggedForSpotCheck(project.id, reviewer.id)).total).toBe(0);
    const after = await prisma.assignment.findUniqueOrThrow({ where: { id: a.id } });
    expect(after).toMatchObject({ reviewStatus: 'NOT_REQUIRED', payableAt: before.payableAt });
  });

  it('is not listed when a failed rule is only shown, nor when it is up for review', async () => {
    const show = await setup({ reviewRequired: false });
    const review = await setup({ settings: { onFail: 'SPOT_CHECK' } });
    fake(says('fail'));
    for (const { project, annotator, reviewer } of [show, review]) {
      await submitWork(project, annotator.id, POSITIVE);
      await runDueJobs();
      expect(await results(project.id)).toMatchObject([{ state: 'DONE', flagged: false }]);
      expect((await flaggedForSpotCheck(project.id, reviewer.id)).total).toBe(0);
    }
  });
});

describe('the settings page', () => {
  const FORM = {
    intent: 'save',
    enabled: 'on',
    rules: 'The label fits the text\nNo sarcasm is read as praise',
    model: 'claude-sonnet-5-6',
    samplePercent: '25',
    onFail: 'SPOT_CHECK',
    dailyLimit: '40',
  };

  it('saves for a manager, with the switch in the audit trail', async () => {
    const { org, manager, project } = await setup({ settings: { enabled: false, rules: [] } });
    const cookie = await cookieFor(manager, org.id);
    const saved = await run(checkAction, makeRequest('/', { cookie, form: FORM }), {
      projectId: project.id,
    });
    expect(statusOf(saved)).toBe(200);
    expect(
      await prisma.llmCheck.findUniqueOrThrow({ where: { projectId: project.id } }),
    ).toMatchObject({ enabled: true, samplePercent: 25, onFail: 'SPOT_CHECK', dailyLimit: 40 });
    const entry = await prisma.activity.findFirstOrThrow({
      where: { action: 'project.llm_check' },
      orderBy: { createdAt: 'desc' },
    });
    expect(entry).toMatchObject({
      actorId: manager.id,
      projectId: project.id,
      detail: { changes: { enabled: [false, true], samplePercent: [100, 25] } },
    });
    // the same form again changes nothing and is no entry
    const entries = await prisma.activity.count();
    await run(checkAction, makeRequest('/', { cookie, form: FORM }), { projectId: project.id });
    expect(await prisma.activity.count()).toBe(entries);
  });

  it('is for managers of the organisation only', async () => {
    const { org, project, reviewer, annotator } = await setup();
    const other = await setup();
    const before = await prisma.llmCheck.findUniqueOrThrow({ where: { projectId: project.id } });
    for (const [user, orgId] of [
      [reviewer, org.id],
      [annotator, org.id],
      [other.manager, other.org.id],
    ] as const) {
      const cookie = await cookieFor(user, orgId);
      const params = { projectId: project.id };
      for (const intent of ['save', 'try']) {
        const post = await run(
          checkAction,
          makeRequest('/', { cookie, form: { ...FORM, intent } }),
          params,
        );
        expect([403, 404]).toContain(statusOf(post));
      }
      expect([403, 404]).toContain(
        statusOf(await run(checkLoader, makeRequest('/', { cookie }), params)),
      );
    }
    expect(await prisma.llmCheck.findUniqueOrThrow({ where: { projectId: project.id } })).toEqual(
      before,
    );
    expect(await prisma.llmTrial.count()).toBe(0);
  });

  it('keeps what was typed when it cannot be saved, and never shows the key', async () => {
    const { org, manager, project } = await setup({ settings: { enabled: false } });
    setLlmProvider(null);
    const cookie = await cookieFor(manager, org.id);
    const refused = await run(checkAction, makeRequest('/', { cookie, form: FORM }), {
      projectId: project.id,
    });
    expect(statusOf(refused)).toBe(400);
    expect(payload(refused)).toMatchObject({
      errors: { enabled: expect.any(String) as string },
      values: { rules: FORM.rules.replace('\n', '\r\n'), dailyLimit: '40' },
    });
    const page = payload<{ hasKey: boolean }>(
      await run(checkLoader, makeRequest('/', { cookie }), { projectId: project.id }),
    );
    expect(page.hasKey).toBe(false);
    expect((await prisma.llmCheck.findFirstOrThrow()).enabled).toBe(false);
  });

  it('is copied switched off with a copied project', async () => {
    const { manager, project } = await setup();
    const copy = await duplicateProject(project, manager.id);
    expect(
      await prisma.llmCheck.findUniqueOrThrow({ where: { projectId: copy.id } }),
    ).toMatchObject({
      enabled: false,
      rules: ['The label fits the text'],
    });
  });
});

describe('trying the rules on reviewed work', () => {
  async function reviewed(count: number) {
    const all = await setup({ settings: { enabled: false }, tasks: count + 1 });
    const { project, annotator, reviewer } = all;
    for (let i = 0; i < count; i += 1) {
      const a = await submitWork(project, annotator.id, POSITIVE);
      const decision = i % 3 === 0 ? 'SEND_BACK' : 'APPROVE';
      const stored = await recordReview(a.id, reviewer.id, {
        decision,
        qaScore: decision === 'APPROVE' ? 5 : 2,
        feedback: decision === 'APPROVE' ? '' : 'Wrong label.',
      });
      expect(stored.ok).toBe(true);
    }
    // one that nobody decided on
    await submitWork(project, annotator.id, POSITIVE);
    return all;
  }

  it('runs typed rules over at most ten, beside the decisions, and saves nothing', async () => {
    const { org, project, manager } = await reviewed(13);
    fake(says('fail', 'pass'));
    const before = await work(project.id);
    const cookie = await cookieFor(manager, org.id);
    const params = { projectId: project.id };
    const started = await run(
      checkAction,
      makeRequest('/', { cookie, form: { intent: 'try', rules: 'One\nTwo', enabled: 'on' } }),
      params,
    );
    expect(statusOf(started)).toBe(200);
    // a second try waits for the first
    const second = await run(
      checkAction,
      makeRequest('/', { cookie, form: { intent: 'try', rules: 'One' } }),
      params,
    );
    expect(statusOf(second)).toBe(409);

    await runDueJobs();
    expect(asked).toHaveLength(10);
    const page = payload<{
      enabled: boolean;
      trial: { running: boolean; rules: string[]; rows: Array<{ reviewer: string }> };
    }>(await run(checkLoader, makeRequest('/', { cookie }), params));
    expect(page.enabled).toBe(false);
    expect(page.trial).toMatchObject({ running: false, rules: ['One', 'Two'] });
    expect(page.trial.rows).toHaveLength(10);
    expect(page.trial.rows.filter((r) => r.reviewer === 'SEND_BACK')).toHaveLength(5);
    expect(await work(project.id)).toEqual(before);
    expect((await prisma.llmCheck.findFirstOrThrow()).rules).toEqual(['The label fits the text']);
    expect(
      await prisma.activity.findFirst({ where: { action: 'project.llm_trial' } }),
    ).toMatchObject({ actorId: manager.id, detail: { submissions: 10 } });
  });

  it('shows on the settings page only, and the next try replaces it', async () => {
    const { org, project, manager, reviewer } = await reviewed(2);
    fake(says('fail'));
    const input = { rules: ['One'], model: 'claude-opus-5-6' };
    expect(await startTrial(project, input, manager.id)).toEqual({ ok: true, size: 2 });
    await runDueJobs();
    const [row] = await results(project.id);
    const page = payload<{ llmCheck: unknown }>(
      await run(reviewLoader, makeRequest('/', { cookie: await cookieFor(reviewer, org.id) }), {
        assignmentId: row.assignmentId,
      }),
    );
    expect(page.llmCheck).toBeNull();
    expect((await flaggedForSpotCheck(project.id, reviewer.id)).total).toBe(0);
    expect((await checkUsage(project.id)).checked).toBe(0);
    expect(await startTrial(project, input, manager.id)).toMatchObject({ ok: true });
    expect(await prisma.llmTrial.count()).toBe(1);
    expect(await results(project.id)).toHaveLength(2);
  });

  it('two people who press at once start one', async () => {
    const { project, manager } = await reviewed(2);
    const input = { rules: ['One'], model: 'claude-opus-5-6' };
    const started = await Promise.all([
      startTrial(project, input, manager.id),
      startTrial(project, input, manager.id),
    ]);
    expect(started.filter((s) => s.ok)).toHaveLength(1);
    expect(await results(project.id)).toHaveLength(2);
  });

  it('counts against the daily limit', async () => {
    const { project, manager } = await reviewed(4);
    await prisma.llmCheck.updateMany({ data: { dailyLimit: 1 } });
    await startTrial(project, { rules: ['One'], model: 'claude-opus-5-6' }, manager.id);
    await runDueJobs();
    expect(asked).toHaveLength(1);
    expect((await results(project.id)).filter((r) => r.error === 'limit')).toHaveLength(3);
  });

  it('says why it cannot start', async () => {
    const { project, manager } = await setup();
    const input = { rules: ['One'], model: 'claude-opus-5-6' };
    expect(await startTrial(project, input, manager.id)).toEqual({ ok: false, error: 'nothing' });
    expect(await startTrial(project, { ...input, rules: [] }, manager.id)).toEqual({
      ok: false,
      error: 'no_rules',
    });
    setLlmProvider(null);
    expect(await startTrial(project, input, manager.id)).toEqual({ ok: false, error: 'no_key' });
  });
});
