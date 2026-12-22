import type { AssignmentStatus, Prisma, ReviewStatus } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { addDays } from '~/domain/forecast';
import {
  addDailyJobs,
  enqueueJob,
  processDueJobs,
  startJobLoop,
  type JobHandlers,
} from '~/lib/jobs.server';
import {
  annotatorPace,
  checkAllLimits,
  checkLimits,
  FORECAST_JOB,
  projectForecast,
  projectMoney,
  reviewWait,
  setProjectLimits,
} from '~/models/forecast.server';
import { JOB_HANDLERS } from '~/models/jobs.server';
import { payoutReport, projectCost } from '~/models/payouts.server';
import { loader } from '~/routes/project-progress';
import { action as settingsAction } from '~/routes/project-settings';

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
} from './helpers';

/** A Tuesday; the last full day is Monday the 21st. */
const NOW = new Date('2026-12-22T15:00:00Z');
const EVER = { from: '2000-01-01', to: '2100-01-01' };

type Loaded = Awaited<ReturnType<typeof loader>>;

/** Writes one submission, or a claim, with the columns the database asks for. */
async function work(
  projectId: string,
  taskId: string,
  userId: string,
  day: string,
  over: Partial<Prisma.AssignmentUncheckedCreateInput> & {
    status?: AssignmentStatus;
    reviewStatus?: ReviewStatus;
  } = {},
) {
  const at = new Date(`${day}T10:00:00Z`);
  const reviewStatus = over.reviewStatus ?? 'APPROVED';
  const accepted = ['APPROVED', 'FIXED', 'NOT_REQUIRED'].includes(reviewStatus);
  return prisma.assignment.create({
    data: {
      projectId,
      taskId,
      userId,
      status: 'SUBMITTED',
      claimedAt: new Date(at.getTime() - 60_000),
      expiresAt: new Date(at.getTime() + 600_000),
      submittedAt: at,
      answer: { labels: ['positive'] },
      activeSeconds: 60,
      rateCents: 10,
      payMode: 'PER_TASK',
      reviewStatus,
      payableAt: accepted ? new Date(at.getTime() + 3600_000) : null,
      ...over,
    },
  });
}

/**
 * Overlap 1, 100 tasks. Four done on each of the last 14 days (56 in all),
 * 44 left. At 28 a week the forecast is 31 December to 4 January:
 * 44 / 4.4 = 10 days from today, 44 / 3.6 = 12.2 from tomorrow.
 */
async function steadyProject() {
  const org = await createOrg();
  const project = await createTestProject(org.id);
  await prisma.project.update({ where: { id: project.id }, data: { rateCents: 10 } });
  const ann = await createMember(org.id, 'ANNOTATOR');
  const manager = await createMember(org.id, 'PROJECT_MANAGER');
  await addToProject(project.id, ann);
  const tasks = await createTasks(
    project.id,
    Array.from({ length: 100 }, (_, i) => ({ text: `item ${i}` })),
  );
  for (let i = 0; i < 56; i++) {
    await work(project.id, tasks[i].id, ann.id, addDays('2026-12-08', Math.floor(i / 4)));
  }
  await prisma.task.updateMany({
    where: { id: { in: tasks.slice(0, 56).map((t) => t.id) } },
    data: { status: 'COMPLETE' },
  });
  const fresh = () => prisma.project.findUniqueOrThrow({ where: { id: project.id } });
  return { org, project, fresh, ann, manager, tasks };
}

beforeEach(resetDb);

describe('the forecast of a project with known numbers', () => {
  it('finds the days, what is left and the range', async () => {
    const fx = await steadyProject();
    const base = await projectForecast(await fx.fresh(), NOW);
    expect(base.days).toHaveLength(29);
    expect(base.days.at(-1)).toMatchObject({ day: '2026-12-22', handedIn: 0 });
    expect(base.days.slice(-15, -1).map((d) => [d.handedIn, d.accepted, d.seconds])).toEqual(
      Array(14).fill([4, 4, 240]),
    );
    expect(base.days.slice(0, 14).every((d) => d.handedIn === 0 && !d.paused)).toBe(true);
    expect(base.backlog).toEqual({
      tasks: 100,
      complete: 56,
      unclaimed: 44,
      inProgress: 0,
      pendingReview: 0,
      sentBack: 0,
      adjudication: 0,
    });
    expect(base.forecast).toMatchObject({
      kind: 'range',
      earliest: '2026-12-31',
      latest: '2027-01-04',
    });
    const money = await projectMoney(await fx.fresh(), base);
    expect(money).toMatchObject({
      soFarCents: 560,
      toFinish: { kind: 'range', lowCents: 440, highCents: 440 },
      budget: null,
    });
  });

  it('counts answers per task: overlap, extras, claims, send-backs and gold', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id, { overlap: 2 });
    await prisma.project.update({
      where: { id: project.id },
      data: { agreementThreshold: 0.9, maxExtraAnnotators: 1 },
    });
    const tasks = await createTasks(
      project.id,
      Array.from({ length: 8 }, (_, i) => ({ text: `item ${i}` })),
    );
    const people = [];
    for (let i = 0; i < 3; i++) people.push(await createMember(org.id, 'ANNOTATOR'));
    const [a, b, c] = people;
    const day = '2026-12-20';
    // complete; gold; an extra annotator to come; one waiting and one sent back;
    // one live claim; one claim that ran out; two untouched
    await work(project.id, tasks[0].id, a.id, day);
    await work(project.id, tasks[0].id, b.id, day);
    await prisma.task.update({ where: { id: tasks[0].id }, data: { status: 'COMPLETE' } });
    await prisma.task.update({
      where: { id: tasks[1].id },
      data: { isGold: true, goldAnswer: { labels: ['positive'] } },
    });
    await work(project.id, tasks[1].id, a.id, day, { reviewStatus: 'NOT_REQUIRED' });
    await work(project.id, tasks[2].id, a.id, day);
    await work(project.id, tasks[2].id, b.id, day);
    await prisma.task.update({ where: { id: tasks[2].id }, data: { extraSlots: 1 } });
    await work(project.id, tasks[3].id, a.id, day, { reviewStatus: 'PENDING' });
    await work(project.id, tasks[3].id, b.id, day, { reviewStatus: 'SENT_BACK' });
    const claim = {
      status: 'ACTIVE' as const,
      submittedAt: null,
      rateCents: null,
      payMode: null,
      payableAt: null,
      reviewStatus: undefined,
      answer: undefined,
    };
    const later = new Date(NOW.getTime() + 60_000);
    const bare = (over: object) => ({ ...claim, ...over });
    for (const [task, who, expiresAt] of [
      [tasks[4], a, later],
      [tasks[5], c, new Date(NOW.getTime() - 60_000)],
    ] as const) {
      await prisma.assignment.create({
        data: {
          projectId: project.id,
          taskId: task.id,
          userId: who.id,
          expiresAt,
          ...bare({}),
        } as Prisma.AssignmentUncheckedCreateInput,
      });
    }
    const fresh = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    const base = await projectForecast(fresh, NOW);
    expect(base.backlog).toEqual({
      tasks: 7,
      complete: 1,
      // the extra one, and two for each of four tasks, less the live claim
      unclaimed: 1 + 8 - 1,
      inProgress: 1,
      pendingReview: 1,
      sentBack: 1,
      adjudication: 0,
    });
    expect(base.left).toMatchObject({
      toHandIn: 9,
      toAccept: 11,
      // one extra on two tasks that had their answers: half of the five others
      expectedExtras: 3,
    });
    expect(base.days.find((d) => d.day === day)).toMatchObject({
      handedIn: 6,
      accepted: 4,
      gold: 1,
    });

    // without the rule no more extras are to be expected
    const off = await projectForecast({ ...fresh, agreementThreshold: null }, NOW);
    expect(off.left).toMatchObject({ toHandIn: 9, expectedExtras: 0 });
  });

  it('leaves out the days the project was paused, from the audit trail', async () => {
    const fx = await steadyProject();
    // the work of the 8th to the 14th, then a pause from the 15th to the 18th
    await prisma.activity.createMany({
      data: [
        ['2026-12-14T18:00:00Z', 'ACTIVE', 'PAUSED'],
        ['2026-12-18T08:00:00Z', 'PAUSED', 'ACTIVE'],
      ].map(([at, from, to]) => ({
        orgId: fx.org.id,
        projectId: fx.project.id,
        actorName: 'Pia',
        action: 'project.status',
        detail: { from, to },
        createdAt: new Date(at),
      })),
    });
    const base = await projectForecast(await fx.fresh(), NOW);
    expect(base.days.filter((d) => d.paused).map((d) => d.day)).toEqual([
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
    ]);
    expect(base.forecast).toMatchObject({ kind: 'range', days: 11 });
  });

  it('measures how long work waited for its review, and the time per task', async () => {
    const fx = await steadyProject();
    const reviewer = await createMember(fx.org.id, 'REVIEWER');
    const rows = await prisma.assignment.findMany({
      where: { projectId: fx.project.id },
      orderBy: { submittedAt: 'asc' },
      take: 5,
    });
    const hours = [1, 2, 3, 4, 10];
    for (const [i, row] of rows.entries()) {
      const at = (h: number) => new Date(row.submittedAt!.getTime() + h * 3600_000);
      const base = { assignmentId: row.id, reviewerId: reviewer.id };
      await prisma.review.createMany({
        data: [
          { ...base, decision: 'APPROVE', createdAt: at(hours[i]) },
          // neither a spot check nor a decision before the last hand-in is a wait
          { ...base, decision: 'APPROVE', spotCheck: true, createdAt: at(0.1) },
          { ...base, decision: 'SEND_BACK', createdAt: at(-20) },
        ],
      });
    }
    await work(fx.project.id, fx.tasks[60].id, fx.ann.id, '2026-12-21', {
      reviewStatus: 'PENDING',
      activeSeconds: 600,
    });
    const wait = await reviewWait(fx.project.id, NOW);
    expect(wait).toMatchObject({ decisions: 5, medianSeconds: 3 * 3600 });
    expect(wait.p90Seconds).toBeCloseTo(7.6 * 3600);
    expect(wait.oldestAt).toEqual(new Date('2026-12-21T10:00:00Z'));
    expect(await annotatorPace(fx.project.id, NOW)).toEqual({
      people: 1,
      shown: [{ userId: fx.ann.id, name: fx.ann.name, submitted: 57, medianSeconds: 60 }],
    });
  });
});

describe('the cost so far', () => {
  it('is what the pay report says: rates, hourly rounding, corrections and released claims', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id);
    const other = await createTestProject(org.id);
    const people = [
      await createMember(org.id, 'ANNOTATOR'),
      await createMember(org.id, 'ANNOTATOR'),
    ];
    const tasks = await createTasks(
      project.id,
      Array.from({ length: 24 }, (_, i) => ({ text: `item ${i}` })),
    );
    const statuses: ReviewStatus[] = ['APPROVED', 'FIXED', 'NOT_REQUIRED', 'PENDING', 'SENT_BACK'];
    for (const [i, task] of tasks.entries()) {
      const hourly = i % 3 === 0;
      await work(project.id, task.id, people[i % 2].id, addDays('2025-11-20', i * 9), {
        reviewStatus: statuses[i % 5],
        payMode: hourly ? 'HOURLY' : 'PER_TASK',
        rateCents: hourly ? 1799 + (i % 2) : 7 + (i % 4),
        activeSeconds: 31 + i * 17,
      });
    }
    // a claim a manager released on an hourly project: time, but no task
    await prisma.assignment.create({
      data: {
        projectId: project.id,
        taskId: tasks[0].id,
        userId: people[1].id,
        status: 'RELEASED',
        expiresAt: NOW,
        activeSeconds: 1234,
        rateCents: 1800,
        payMode: 'HOURLY',
        payableAt: NOW,
      },
    });
    const [elsewhere] = await createTasks(other.id, [{ text: 'other' }]);
    await work(other.id, elsewhere.id, people[0].id, '2026-12-01');

    const report = await payoutReport(org.id, EVER, project.id);
    const cost = await projectCost(project.id);
    expect(report.lines.flatMap((l) => l.projects).length).toBeGreaterThan(5);
    expect(cost.soFarCents).toBe(report.totalCents);
    expect(cost.soFarCents).toBeGreaterThan(0);

    // what waits becomes part of the report, at the same amount, once it is accepted
    await prisma.assignment.updateMany({
      where: { projectId: project.id, reviewStatus: 'PENDING', payMode: 'PER_TASK' },
      data: { reviewStatus: 'APPROVED', payableAt: NOW },
    });
    const after = await projectCost(project.id);
    expect(after.soFarCents).toBe((await payoutReport(org.id, EVER, project.id)).totalCents);
    expect(after.soFarCents).toBeGreaterThan(cost.soFarCents);
  });
});

describe('who sees the page', () => {
  it('shows a reviewer the work and no money, and annotators and other organisations nothing', async () => {
    const fx = await steadyProject();
    await setProjectLimits(
      fx.project.id,
      { dueDate: '2027-01-10', budgetCents: 123_457 },
      fx.manager.id,
    );
    const params = { projectId: fx.project.id };
    const as = async (user: { id: string }, orgId = fx.org.id) =>
      run(loader, makeRequest('/x', { cookie: await cookieFor(user, orgId) }), params);

    const forManager = payload<Loaded>(await as(fx.manager));
    expect(forManager.money).toMatchObject({ soFarCents: 560, budgetCents: 123_457 });

    const reviewer = await createMember(fx.org.id, 'REVIEWER');
    expect(statusOf(await as(reviewer))).toBe(404);
    await addToProject(fx.project.id, reviewer);
    const forReviewer = payload<Loaded>(await as(reviewer));
    expect(forReviewer.money).toBeNull();
    expect(forReviewer.dueDate).toBe('2027-01-10');
    expect(JSON.stringify(forReviewer)).not.toMatch(/Cents|123457/);

    expect(statusOf(await as(fx.ann))).toBe(403);
    const elsewhere = await createOrg();
    expect(statusOf(await as(await createMember(elsewhere.id, 'ADMIN'), elsewhere.id))).toBe(404);
  });

  it('loads for a project without tasks', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id, { status: 'DRAFT' });
    const pm = await createMember(org.id, 'PROJECT_MANAGER');
    const result = payload<Loaded>(
      await run(loader, makeRequest('/x', { cookie: await cookieFor(pm, org.id) }), {
        projectId: project.id,
      }),
    );
    expect(result.forecast).toEqual({ kind: 'none', reason: 'no-tasks' });
    expect(result.money).toMatchObject({ soFarCents: 0 });
  });
});

describe('the due date and the budget', () => {
  it('are saved from the settings page by managers, with an entry in the trail', async () => {
    const fx = await steadyProject();
    const post = async (user: { id: string }, dueDate: string, budget: string) =>
      run(
        settingsAction,
        makeRequest('/x', {
          cookie: await cookieFor(user, fx.org.id),
          form: { intent: 'limits', dueDate, budget },
        }),
        { projectId: fx.project.id },
      );
    expect(statusOf(await post(fx.manager, '2027-01-10', '20.00'))).toBe(302);
    expect(await fx.fresh()).toMatchObject({
      dueDate: new Date('2027-01-10T00:00:00Z'),
      budgetCents: 2000,
    });
    // the same again changes nothing and is not an event
    await post(fx.manager, '2027-01-10', '20');
    const entries = await prisma.activity.findMany({ where: { action: 'project.limits' } });
    expect(entries.map((e) => e.detail)).toEqual([
      { dueDate: [null, '2027-01-10'], budgetCents: [null, 2000] },
    ]);

    const refused = await post(fx.manager, 'soon', '0');
    expect(statusOf(refused)).toBe(400);
    expect(payload<{ limitErrors: object }>(refused).limitErrors).toHaveProperty('budget');
    expect(statusOf(await post(fx.ann, '', ''))).toBe(403);
    expect(await fx.fresh()).toMatchObject({ budgetCents: 2000 });

    await post(fx.manager, '', '');
    expect(await fx.fresh()).toMatchObject({ dueDate: null, budgetCents: null });
  });

  it('tells the managers once per crossing, and again only after the forecast came back', async () => {
    const fx = await steadyProject();
    await createMember(fx.org.id, 'ADMIN');
    await createMember(fx.org.id, 'REVIEWER');
    const elsewhere = await createOrg();
    await createMember(elsewhere.id, 'ADMIN');
    // the forecast is 31 December to 4 January, the cost $10.00 in all
    const set = (dueDate: string | null, budgetCents: number | null) =>
      setProjectLimits(fx.project.id, { dueDate, budgetCents }, fx.manager.id);
    const kinds = async () =>
      (await prisma.notification.findMany({ orderBy: { kind: 'asc' } })).map((n) => n.kind);

    await set('2027-01-04', 1000);
    await checkAllLimits(NOW);
    expect(await kinds()).toEqual([]);

    // two days of five after it: part of the range, no notice yet
    await set('2027-01-02', 1000);
    await checkAllLimits(NOW);
    expect(await kinds()).toEqual([]);

    await set('2027-01-01', 999);
    // two processes at once, and a second run of the job
    await Promise.all([checkLimits(fx.project.id, NOW), checkLimits(fx.project.id, NOW)]);
    await checkAllLimits(NOW);
    // the manager and the admin of this organisation, once for each limit
    expect(await kinds()).toEqual([
      'forecast.budget',
      'forecast.budget',
      'forecast.due',
      'forecast.due',
    ]);
    const [notice] = await prisma.notification.findMany();
    expect(notice).toMatchObject({
      orgId: fx.org.id,
      link: `/projects/${fx.project.id}/progress`,
    });
    // nothing about money in what is stored
    const details = await prisma.notification.findMany({ where: { kind: 'forecast.budget' } });
    expect(details.map((d) => d.detail)).toEqual(Array(2).fill({ projectName: 'Sentiment' }));

    // the work speeds up: sixteen tasks done today bring the range back inside
    const quick = fx.tasks.slice(56, 72);
    for (const task of quick) await work(fx.project.id, task.id, fx.ann.id, '2026-12-22');
    await prisma.task.updateMany({
      where: { id: { in: quick.map((t) => t.id) } },
      data: { status: 'COMPLETE' },
    });
    await checkAllLimits(NOW);
    expect((await fx.fresh()).dueNoticeAt).toBeNull();
    expect((await fx.fresh()).budgetNoticeAt).not.toBeNull();
    // and slows down again: that is a second crossing
    await createTasks(
      fx.project.id,
      Array.from({ length: 60 }, (_, i) => ({ text: `more ${i}` })),
    );
    await checkAllLimits(NOW);
    expect((await kinds()).filter((k) => k === 'forecast.due')).toHaveLength(4);
    expect((await kinds()).filter((k) => k === 'forecast.budget')).toHaveLength(2);
  });

  it('forgets a notice when its limit changes, and only that one', async () => {
    const fx = await steadyProject();
    await setProjectLimits(
      fx.project.id,
      { dueDate: '2026-12-25', budgetCents: 500 },
      fx.manager.id,
    );
    await checkAllLimits(NOW);
    expect(await prisma.notification.count()).toBe(2);
    await setProjectLimits(
      fx.project.id,
      { dueDate: '2026-12-26', budgetCents: 500 },
      fx.manager.id,
    );
    expect(await fx.fresh()).toMatchObject({ dueNoticeAt: null, budgetNoticeAt: NOW });
    await checkAllLimits(NOW);
    expect(await prisma.notification.count()).toBe(3);
  });

  it('says nothing about a draft or an archived project, and tells of a day that has passed', async () => {
    const fx = await steadyProject();
    await setProjectLimits(fx.project.id, { dueDate: '2026-12-21', budgetCents: 1 }, fx.manager.id);
    for (const status of ['DRAFT', 'ARCHIVED'] as const) {
      await prisma.project.update({ where: { id: fx.project.id }, data: { status } });
      await checkAllLimits(NOW);
      expect(await prisma.notification.count()).toBe(0);
    }
    await prisma.project.update({ where: { id: fx.project.id }, data: { status: 'PAUSED' } });
    await checkAllLimits(NOW);
    expect(await prisma.notification.count()).toBe(2);
  });

  it('checks every project although one of them fails', async () => {
    const fx = await steadyProject();
    const second = await createTestProject(fx.org.id);
    for (const id of [fx.project.id, second.id]) {
      await setProjectLimits(id, { dueDate: '2026-12-21', budgetCents: null }, fx.manager.id);
    }
    await createTasks(second.id, [{ text: 'one' }]);
    const first = [fx.project.id, second.id].sort()[0];
    const find = prisma.project.findUnique.bind(prisma.project);
    const spy = vi.spyOn(prisma.project, 'findUnique').mockImplementation(((args: {
      where: { id: string };
    }) => {
      if (args.where.id === first) throw new Error('broken');
      return find(args);
    }) as never);
    await expect(checkAllLimits(NOW)).rejects.toThrow('broken');
    spy.mockRestore();
    expect(await prisma.notification.count()).toBe(1);
    // the next try tells the one that is missing and repeats nothing
    await checkAllLimits(NOW);
    expect(await prisma.notification.count()).toBe(2);
  });
});

describe('the daily job', () => {
  const at = (text: string) => new Date(`${text}Z`);

  it('is added once a day, whichever process asks and whatever became of it', async () => {
    const runs: unknown[] = [];
    const handlers: JobHandlers = {
      each: { daily: true, run: async (payload) => void runs.push(payload) },
      other: { run: async () => {} },
    };
    const morning = at('2026-12-22T00:00:03');
    await Promise.all(Array.from({ length: 8 }, () => addDailyJobs(handlers, morning)));
    expect(await prisma.job.findMany({ select: { key: true, kind: true } })).toEqual([
      { kind: 'each', key: 'each:2026-12-22' },
    ]);
    await processDueJobs(handlers, morning);
    expect(runs).toEqual([{ day: '2026-12-22' }]);
    // a process that starts later that day finds the finished job
    await addDailyJobs(handlers, at('2026-12-22T17:00:00'));
    expect((await processDueJobs(handlers, at('2026-12-22T17:00:01'))).taken).toBe(0);
    // one that failed for good is not tried again before tomorrow
    await prisma.job.updateMany({ data: { doneAt: null, failedAt: morning } });
    await addDailyJobs(handlers, at('2026-12-22T18:00:00'));
    expect(await prisma.job.count()).toBe(1);

    // two days on, after a stop: today's, and none for the day in between
    await addDailyJobs(handlers, at('2026-12-24T09:00:00'));
    expect((await prisma.job.findMany({ orderBy: { runAt: 'asc' } })).map((j) => j.key)).toEqual([
      'each:2026-12-22',
      'each:2026-12-24',
    ]);
  });

  it('removes its own finished jobs after a month, and nobody else’s', async () => {
    const handlers: JobHandlers = { each: { daily: true, run: async () => {} } };
    const old = at('2026-11-01T00:00:00');
    await prisma.job.createMany({
      data: [
        {
          kind: 'each',
          key: 'each:2026-11-01',
          payload: {},
          runAt: old,
          createdAt: old,
          doneAt: old,
        },
        { kind: 'each', key: 'each:2026-11-02', payload: {}, runAt: old, createdAt: old },
        { kind: 'prelabel', payload: {}, runAt: old, createdAt: old, doneAt: old },
      ],
    });
    await addDailyJobs(handlers, NOW);
    expect(await prisma.job.findFirst({ where: { key: 'each:2026-11-01' } })).toBeNull();
    expect(await prisma.job.count()).toBe(3);
  });

  it('keeps a key without `once` as it was: a finished job makes room for a new one', async () => {
    const add = (once?: boolean) =>
      enqueueJob(prisma, { kind: 'x', payload: {}, key: 'k', once, runAt: NOW });
    await add();
    await prisma.job.updateMany({ data: { doneAt: NOW } });
    expect((await add(true)).added).toBe(false);
    expect((await add()).added).toBe(true);
  });

  it('is added by a loop that starts, without anybody asking for it', async () => {
    const runs: unknown[] = [];
    const handlers: JobHandlers = {
      each: { daily: true, run: async (payload) => void runs.push(payload) },
    };
    const loop = startJobLoop(handlers, 10);
    await vi.waitFor(() => expect(runs).toHaveLength(1), { timeout: 5000 });
    await loop.stop();
    // a restart on the same day finds the job done
    const again = startJobLoop(handlers, 10);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await again.stop();
    expect(runs.length).toBe(await prisma.job.count());
  });

  it('runs the check through the job handlers', async () => {
    const fx = await steadyProject();
    await setProjectLimits(
      fx.project.id,
      { dueDate: '2026-12-01', budgetCents: null },
      fx.manager.id,
    );
    expect(JOB_HANDLERS[FORECAST_JOB].daily).toBe(true);
    const now = new Date();
    await addDailyJobs(JOB_HANDLERS, now);
    // this one and the other kinds that run once a day
    const daily = Object.values(JOB_HANDLERS).filter((handler) => handler.daily).length;
    expect(await processDueJobs(JOB_HANDLERS, now)).toEqual({ taken: daily, done: daily });
    expect(await prisma.notification.findMany({ select: { userId: true, kind: true } })).toEqual([
      { userId: fx.manager.id, kind: 'forecast.due' },
    ]);
  });
});
