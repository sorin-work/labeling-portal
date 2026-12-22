import { beforeEach, describe, expect, it } from 'vitest';

import type { ReviewStage } from '~/domain/review-stages';
import { openDispute, resolveDispute } from '~/models/disputes.server';
import { adjudicateTask } from '~/models/adjudication.server';
import { decideOnBatch, keepRest, settleReturn } from '~/models/client-batches.server';
import { clientBatch } from '~/models/client-events.server';
import { closePayRun } from '~/models/pay-runs.server';
import { payoutReport } from '~/models/payouts.server';
import { takeBackSubmission } from '~/models/queue.server';
import { recordReview } from '~/models/reviews.server';
import { moveTasks, planMove } from '~/models/task-bulk.server';
import { action as batchAction, loader as batchLoader } from '~/routes/client-batch';
import { loader as projectLoader } from '~/routes/client-project';
import { loader as projectsLoader } from '~/routes/client-projects';
import { action as returnAction, loader as returnLoader } from '~/routes/client-return';
import { action as returnsAction, loader as returnsLoader } from '~/routes/client-returns';
import { action as taskAction, loader as taskLoader } from '~/routes/client-task';
import { loader as staffBatchLoader } from '~/routes/batch-detail';
import { loader as layoutLoader } from '~/routes/project-layout';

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

const label = (l: string) => ({ labels: [l] });
const day = (n: number) => new Date(Date.UTC(2026, 9, n, 12));
const OCTOBER = { from: '2026-10-01', to: '2026-10-31' };

/** A project with a client and `done` of its three tasks finished by Ann and approved by Rita. */
async function setup({ done = 3, stages = null as ReviewStage[] | null } = {}) {
  const org = await createOrg();
  const created = await createTestProject(org.id);
  const project = await prisma.project.update({
    where: { id: created.id },
    data: { rateCents: 10, ...(stages ? { reviewStages: stages } : {}) },
  });
  const tasks = await createTasks(project.id, [
    { text: 'one' },
    { text: 'two' },
    { text: 'three' },
  ]);
  const ann = await createMember(org.id, 'ANNOTATOR', { name: 'Ann' });
  const rita = await createMember(org.id, 'REVIEWER', { name: 'Rita' });
  const sam = await createMember(org.id, 'REVIEWER', { name: 'Sam' });
  const pm = await createMember(org.id, 'PROJECT_MANAGER', { name: 'Priya' });
  const client = await createMember(org.id, 'CLIENT', { name: 'Clio' });
  await addToProject(project.id, ann, rita, sam);
  await prisma.projectClient.create({ data: { projectId: project.id, userId: client.id } });
  const w = { org, project, tasks, batchId: tasks[0].batchId, ann, rita, sam, pm, client };
  const work: string[] = [];
  for (let i = 0; i < done; i++) work.push(await finish(w, i + 1));
  return { ...w, work };
}

type World = Omit<Awaited<ReturnType<typeof setup>>, 'work'>;

/** Ann answers the next task and it is approved, by Rita and with stages by Sam after her. */
async function finish(w: World, on = 1) {
  const { id } = await submitWork(w.project, w.ann.id, label('positive'), { now: day(on) });
  for (const reviewer of w.project.reviewStages ? [w.rita, w.sam] : [w.rita]) {
    const done = await recordReview(
      id,
      reviewer.id,
      { decision: 'APPROVE', qaScore: 4, feedback: '' },
      day(on + 1),
    );
    if (!done.ok) throw new Error(done.error);
  }
  return id;
}

const batchOf = async (w: World) => (await clientBatch(w.project.id, w.batchId))!;
const reviewer = (user: { id: string }) => ({ userId: user.id, role: 'REVIEWER' as const });
const manager = (user: { id: string }) => ({ userId: user.id, role: 'PROJECT_MANAGER' as const });

/** What a form of the batch page does, as the client. */
async function decide(w: World, form: Record<string, string>, round?: number) {
  return run(
    batchAction,
    makeRequest(`/client/projects/${w.project.id}/batches/${w.batchId}`, {
      cookie: await cookieFor(w.client, w.org.id),
      form: { round: String(round ?? (await batchOf(w)).round), ...form },
    }),
    { projectId: w.project.id, batchId: w.batchId },
  );
}

async function mark(w: World, taskId: string, note = 'Not positive.', intent = 'mark') {
  return run(
    taskAction,
    makeRequest('/', { cookie: await cookieFor(w.client, w.org.id), form: { intent, note } }),
    { projectId: w.project.id, taskId },
  );
}

const sendAll = (w: World) =>
  decide(w, { intent: 'send-back', which: 'all', comment: 'Look at these again.' });

const returnsOf = (w: World) =>
  prisma.clientReturn.findMany({
    where: { projectId: w.project.id },
    orderBy: { task: { position: 'asc' } },
  });
const kindsOf = async (userId: string) =>
  (await prisma.notification.findMany({ where: { userId } })).map((n) => n.kind).sort();
const submissions = (w: World) =>
  prisma.assignment.findMany({
    where: { projectId: w.project.id },
    orderBy: { id: 'asc' },
    include: { reviews: true },
  });

beforeEach(resetDb);

describe('which projects a client gets to', () => {
  it('only those they are on, while they run, in their organisation', async () => {
    const w = await setup({ done: 0 });
    const open = async (user = w.client, orgId = w.org.id) =>
      statusOf(
        await run(projectLoader, makeRequest('/', { cookie: await cookieFor(user, orgId) }), {
          projectId: w.project.id,
        }),
      );
    expect(await open()).toBe(200);
    for (const status of ['DRAFT', 'ARCHIVED'] as const) {
      await prisma.project.update({ where: { id: w.project.id }, data: { status } });
      expect(await open()).toBe(404);
    }
    await prisma.project.update({ where: { id: w.project.id }, data: { status: 'PAUSED' } });
    expect(await open()).toBe(200);

    expect(await open(await createMember(w.org.id, 'CLIENT'))).toBe(404);
    const other = await createOrg();
    const stranger = await createMember(other.id, 'CLIENT');
    // even with a row that should not be there
    await prisma.projectClient.create({ data: { projectId: w.project.id, userId: stranger.id } });
    expect(await open(stranger, other.id)).toBe(404);
    // the pages of clients are for clients; a manager has their own
    expect(await open(w.pm)).toBe(404);

    await prisma.projectClient.deleteMany({ where: { userId: w.client.id } });
    expect(await open()).toBe(404);
  });

  it('lists them with how far they are, without gold tasks in the numbers', async () => {
    const w = await setup({ done: 2 });
    await prisma.task.createMany({
      data: [1, 2].map((n) => ({
        projectId: w.project.id,
        batchId: w.batchId,
        position: 50 + n,
        data: { text: `gold ${n}` },
        isGold: true,
        status: 'COMPLETE' as const,
      })),
    });
    const list = payload<{ projects: Array<{ finished: number; total: number; ready: number }> }>(
      await run(
        projectsLoader,
        makeRequest('/client', { cookie: await cookieFor(w.client, w.org.id) }),
      ),
    );
    expect(list.projects).toMatchObject([{ finished: 2, total: 3, ready: 0 }]);
  });

  it('shows a gold task as one that does not exist', async () => {
    const w = await setup();
    await prisma.task.update({ where: { id: w.tasks[0].id }, data: { isGold: true } });
    const get = async (taskId: string) =>
      statusOf(
        await run(taskLoader, makeRequest('/', { cookie: await cookieFor(w.client, w.org.id) }), {
          projectId: w.project.id,
          taskId,
        }),
      );
    expect(await get(w.tasks[0].id)).toBe(404);
    expect(await get('no-such-task')).toBe(404);
    expect(await get(w.tasks[1].id)).toBe(200);
    expect(statusOf(await mark(w, w.tasks[0].id))).toBe(404);
  });
});

describe('accepting a batch', () => {
  it('waits for the last task, and tells the clients once when it is there', async () => {
    const w = await setup({ done: 2 });
    expect(statusOf(await decide(w, { intent: 'accept' }))).toBe(409);
    expect(await kindsOf(w.client.id)).toEqual([]);
    await finish(w);
    expect(await kindsOf(w.client.id)).toEqual(['client.batch_ready']);

    expect(statusOf(await decide(w, { intent: 'accept', comment: 'Good work.' }))).toBe(302);
    expect(await batchOf(w)).toMatchObject({ decision: 'ACCEPTED', round: 1, changed: 0 });
    expect(await kindsOf(w.pm.id)).toContain('client.accepted');
    expect(await kindsOf(w.ann.id)).not.toContain('client.accepted');
    const log = await prisma.activity.findFirst({ where: { action: 'client.accepted' } });
    expect(log).toMatchObject({ actorId: w.client.id, projectId: w.project.id });
  });

  it('counts for the page it was decided on: a second post changes nothing', async () => {
    const w = await setup();
    const both = await Promise.all([
      decide(w, { intent: 'accept' }, 0),
      decide(w, { intent: 'send-back', which: 'all', comment: 'No.' }, 0),
    ]);
    expect(both.map(statusOf).sort()).toEqual([302, 409]);
    expect(await prisma.clientVerdict.count()).toBe(1);
    expect(statusOf(await decide(w, { intent: 'accept' }, 0))).toBe(409);
  });

  it('refuses while tasks are marked', async () => {
    const w = await setup();
    await mark(w, w.tasks[1].id);
    expect(statusOf(await decide(w, { intent: 'accept' }))).toBe(409);
    await mark(w, w.tasks[1].id, '', 'unmark');
    expect(statusOf(await decide(w, { intent: 'accept' }))).toBe(302);
  });

  it('does not lock the results: a change is noted, told once, and forgotten when undone', async () => {
    const w = await setup();
    // two disputes are open when the client accepts
    const reviewIds: string[] = [];
    for (const id of w.work.slice(0, 2)) {
      const review = await prisma.review.findFirstOrThrow({ where: { assignmentId: id } });
      reviewIds.push(review.id);
    }
    await prisma.review.updateMany({
      where: { id: { in: reviewIds } },
      data: { decision: 'FIX', correctedAnswer: label('negative') },
    });
    await prisma.assignment.updateMany({
      where: { id: { in: w.work.slice(0, 2) } },
      data: { reviewStatus: 'FIXED' },
    });
    await prisma.task.updateMany({
      where: { id: { in: [w.tasks[0].id, w.tasks[1].id] } },
      data: { consensus: label('negative') },
    });
    const disputes = [];
    for (const id of w.work.slice(0, 2)) {
      const opened = await openDispute(id, w.ann.id, 'It is positive.', day(5));
      if (!opened.ok) throw new Error(opened.error);
      disputes.push(opened.dispute.id);
    }
    await decide(w, { intent: 'accept' });

    // both are settled for the annotator, so both results are what she said
    for (const id of disputes) {
      const settled = await resolveDispute(id, w.sam.id, {
        outcome: 'OVERTURNED',
        resolution: 'You were right.',
      });
      expect(settled.ok).toBe(true);
    }
    expect(await batchOf(w)).toMatchObject({ decision: 'ACCEPTED', changed: 2 });
    expect((await kindsOf(w.client.id)).filter((k) => k === 'client.batch_changed')).toHaveLength(
      1,
    );
    expect((await kindsOf(w.pm.id)).filter((k) => k === 'client.batch_changed')).toHaveLength(1);

    // the client reads what it was and what it is
    const page = payload<{ task: { result: object; acceptedAs: object } }>(
      await run(taskLoader, makeRequest('/', { cookie: await cookieFor(w.client, w.org.id) }), {
        projectId: w.project.id,
        taskId: w.tasks[0].id,
      }),
    );
    expect(page.task.result).toEqual(label('positive'));
    expect(page.task.acceptedAs).toEqual({ answer: label('negative') });
    const list = payload<{ tasks: Array<{ id: string }> }>(
      await run(
        batchLoader,
        makeRequest('/?show=changed', { cookie: await cookieFor(w.client, w.org.id) }),
        { projectId: w.project.id, batchId: w.batchId },
      ),
    );
    expect(list.tasks.map((t) => t.id)).toEqual([w.tasks[0].id, w.tasks[1].id]);

    // and can accept it as it is now
    expect(statusOf(await decide(w, { intent: 'accept' }))).toBe(302);
    expect(await batchOf(w)).toMatchObject({ decision: 'ACCEPTED', round: 2, changed: 0 });
  });

  it('forgets a change when the result comes back to what was accepted', async () => {
    const w = await setup();
    await decide(w, { intent: 'accept' });
    const taken = await prisma.assignment.findUniqueOrThrow({ where: { id: w.work[0] } });
    const { taskChanged } = await import('~/models/task-events.server');
    const change = (to: string | null) =>
      prisma.$transaction(async (tx) => {
        const before = await tx.task.findUniqueOrThrow({ where: { id: taken.taskId } });
        const after = await tx.task.update({
          where: { id: taken.taskId },
          data: to
            ? { consensus: label(to), status: 'COMPLETE' }
            : { status: 'OPEN', completedAt: null },
        });
        await taskChanged(tx, before, after, new Date());
      });
    await change('negative');
    expect((await batchOf(w)).changed).toBe(1);
    await change(null);
    expect(await batchOf(w)).toMatchObject({ changed: 1, finished: 2 });
    expect(statusOf(await decide(w, { intent: 'accept' }))).toBe(409);
    await change('positive');
    expect(await batchOf(w)).toMatchObject({ changed: 0, finished: 3 });
  });

  it('waits for a result that is just changing, so that it is part of what is accepted', async () => {
    const w = await setup();
    const { taskChanged } = await import('~/models/task-events.server');
    let release = () => {};
    let ready = () => {};
    const written = new Promise<void>((resolve) => (ready = resolve));
    const changing = prisma.$transaction(
      async (tx) => {
        const before = await tx.task.findUniqueOrThrow({ where: { id: w.tasks[0].id } });
        const after = await tx.task.update({
          where: { id: before.id },
          data: { consensus: label('negative') },
        });
        await taskChanged(tx, before, after, new Date());
        ready();
        await new Promise<void>((resolve) => (release = resolve));
      },
      { timeout: 30_000 },
    );
    await written;
    let decided = false;
    const accepting = decide(w, { intent: 'accept' }, 0).then((result) => {
      decided = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(decided).toBe(false);
    release();
    await changing;
    expect(statusOf(await accepting)).toBe(302);
    // it was there before the decision, so it is no change after it
    expect(await batchOf(w)).toMatchObject({ decision: 'ACCEPTED', changed: 0 });
  });

  it('keeps tasks from being moved into the batch and out of it', async () => {
    const w = await setup();
    const more = await createTasks(w.project.id, [{ text: 'four' }]);
    await decide(w, { intent: 'accept' });
    const pick = (id: string) => ({ kind: 'picked' as const, ids: [id] });
    const into = await planMove(w.project, pick(more[0].id), w.batchId);
    expect(into).toMatchObject({ ok: false });
    const out = await planMove(w.project, pick(w.tasks[0].id), more[0].batchId);
    expect(JSON.stringify(out)).toContain('in a batch the client has decided on');
    if (out.ok) {
      await moveTasks(w.project, pick(w.tasks[0].id), more[0].batchId, out.plan.digest, w.pm.id);
    }
    expect((await prisma.task.findUniqueOrThrow({ where: { id: w.tasks[0].id } })).batchId).toBe(
      w.batchId,
    );
  });
});

describe('sending back', () => {
  it('takes the marked tasks, asks why, and shows them to the reviewers only then', async () => {
    const w = await setup();
    await mark(w, w.tasks[1].id, 'This is sarcasm.');
    const queue = async () =>
      payload<{ tasks: Array<{ note: string }> }>(
        await run(returnsLoader, makeRequest('/', { cookie: await cookieFor(w.rita, w.org.id) }), {
          projectId: w.project.id,
        }),
      ).tasks;
    expect(await queue()).toEqual([]);
    const none = await decide(w, { intent: 'send-back', which: 'marked' });
    expect(statusOf(none)).toBe(400);

    const sent = await decide(w, {
      intent: 'send-back',
      which: 'marked',
      comment: 'See the note.',
    });
    expect(statusOf(sent)).toBe(302);
    expect(await queue()).toMatchObject([{ note: 'This is sarcasm.' }]);
    expect(await batchOf(w)).toMatchObject({ decision: 'SENT_BACK', open: 1, marks: 0 });
    expect(await kindsOf(w.pm.id)).toContain('client.sent_back');
    // nothing more to decide until the reviewers are through
    expect(statusOf(await decide(w, { intent: 'accept' }))).toBe(409);
    expect(statusOf(await sendAll(w))).toBe(409);
    expect(statusOf(await mark(w, w.tasks[0].id))).toBe(409);
    // a reviewer sees the number on the Review tab
    const layout = payload<{ fromClient?: number }>(
      await run(layoutLoader, makeRequest('/', { cookie: await cookieFor(w.rita, w.org.id) }), {
        projectId: w.project.id,
      }),
    );
    expect(layout.fromClient).toBe(1);
  });

  it('sends back all of it, never a gold task', async () => {
    const w = await setup();
    await prisma.task.create({
      data: {
        projectId: w.project.id,
        batchId: w.batchId,
        position: 60,
        data: { text: 'gold' },
        isGold: true,
        status: 'COMPLETE',
      },
    });
    await mark(w, w.tasks[2].id, 'Mine first.');
    await sendAll(w);
    const rows = await returnsOf(w);
    expect(rows.map((r) => r.taskId)).toEqual(w.tasks.map((t) => t.id));
    expect(rows.map((r) => r.note)).toEqual(['', '', 'Mine first.']);
    expect(await prisma.clientVerdict.findFirst()).toMatchObject({ tasks: 3 });
  });

  it('touches no submission, no pay and no annotator, also after the work was paid', async () => {
    const w = await setup();
    const paid = await closePayRun(w.org.id, w.pm.id, OCTOBER, '', new Date('2026-11-02'));
    if (!paid.ok) throw new Error(JSON.stringify(paid));
    const before = await submissions(w);
    const report = await payoutReport(w.org.id, OCTOBER);
    const told = await kindsOf(w.ann.id);

    await sendAll(w);
    const [first, second] = await returnsOf(w);
    const person = reviewer(w.rita);
    expect(
      await settleReturn(w.project, first.id, person, {
        outcome: 'CORRECTED',
        answer: label('negative'),
        reply: 'You are right.',
      }),
    ).toEqual({ ok: true, left: 2 });
    expect(
      await settleReturn(w.project, second.id, person, { outcome: 'KEPT', reply: 'It is.' }),
    ).toEqual({ ok: true, left: 1 });

    expect(await submissions(w)).toEqual(before);
    expect(await payoutReport(w.org.id, OCTOBER)).toEqual(report);
    expect(await kindsOf(w.ann.id)).toEqual(told);
    const task = await prisma.task.findUniqueOrThrow({ where: { id: w.tasks[0].id } });
    expect(task).toMatchObject({
      status: 'COMPLETE',
      consensus: label('negative'),
      adjudicatedById: w.rita.id,
    });
  });

  it('gives the batch back to the client when the last one is settled', async () => {
    const w = await setup();
    await sendAll(w);
    const rows = await returnsOf(w);
    for (const [i, row] of rows.entries()) {
      expect((await batchOf(w)).decision).toBe('SENT_BACK');
      await settleReturn(w.project, row.id, reviewer(w.rita), {
        outcome: 'KEPT',
        reply: `Looked, ${i}.`,
      });
    }
    expect(await batchOf(w)).toMatchObject({ decision: null, round: 1, open: 0 });
    expect((await kindsOf(w.client.id)).filter((k) => k === 'client.batch_ready')).toHaveLength(2);
    // and a task can come back a second time
    await mark(w, w.tasks[0].id, 'Still wrong.');
    await decide(w, { intent: 'send-back', which: 'marked', comment: 'Once more.' });
    expect(await batchOf(w)).toMatchObject({ decision: 'SENT_BACK', round: 2, open: 1 });
  });

  it('lets one reviewer settle a task when two do at once', async () => {
    const w = await setup();
    await sendAll(w);
    const [row] = await returnsOf(w);
    const both = await Promise.all([
      settleReturn(w.project, row.id, reviewer(w.rita), { outcome: 'KEPT', reply: 'Kept.' }),
      settleReturn(w.project, row.id, reviewer(w.sam), {
        outcome: 'CORRECTED',
        answer: label('negative'),
        reply: 'Corrected.',
      }),
    ]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    const stored = await prisma.clientReturn.findUniqueOrThrow({ where: { id: row.id } });
    const task = await prisma.task.findUniqueOrThrow({ where: { id: row.taskId } });
    expect(task.consensus).toEqual(label(stored.outcome === 'KEPT' ? 'positive' : 'negative'));
  });

  it('is settled on the page: with a reply, by someone else than the annotator', async () => {
    const w = await setup();
    await sendAll(w);
    const [row] = await returnsOf(w);
    const params = { projectId: w.project.id, returnId: row.id };
    const post = async (user: { id: string }, form: Record<string, string>) =>
      run(
        returnAction,
        makeRequest('/', { cookie: await cookieFor(user, w.org.id), form }),
        params,
      );
    expect(statusOf(await post(w.rita, { intent: 'keep' }))).toBe(400);
    const same = { intent: 'correct', reply: 'So.', answer: JSON.stringify(label('positive')) };
    expect(statusOf(await post(w.rita, same))).toBe(400);
    expect(statusOf(await post(w.rita, { ...same, answer: '{"labels":["other"]}' }))).toBe(400);
    expect(statusOf(await post(w.ann, { intent: 'keep', reply: 'Mine.' }))).toBe(403);
    const outsider = await createMember(w.org.id, 'REVIEWER');
    expect(statusOf(await post(outsider, { intent: 'keep', reply: 'x' }))).toBe(404);

    // someone who labeled it and is a reviewer now
    await prisma.membership.updateMany({
      where: { userId: w.ann.id },
      data: { role: 'REVIEWER' },
    });
    expect(statusOf(await post(w.ann, { intent: 'keep', reply: 'Mine.' }))).toBe(403);
    const seen = payload<{ refusal: string | null }>(
      await run(
        returnLoader,
        makeRequest('/', { cookie: await cookieFor(w.ann, w.org.id) }),
        params,
      ),
    );
    expect(seen.refusal).toContain('You labeled this task');

    expect(statusOf(await post(w.rita, { intent: 'keep', reply: 'It is positive.' }))).toBe(302);
    expect(statusOf(await post(w.sam, { intent: 'keep', reply: 'Late.' }))).toBe(409);
  });

  it('keeps a corrected result when the annotator’s work is counted again', async () => {
    const w = await setup();
    await sendAll(w);
    const [row] = await returnsOf(w);
    await settleReturn(w.project, row.id, reviewer(w.rita), {
      outcome: 'CORRECTED',
      answer: label('negative'),
      reply: 'Right.',
    });
    // accepted work cannot be taken back, so what is left is another review of it
    expect((await takeBackSubmission(w.work[0], w.ann.id)).ok).toBe(false);
    const { refreshTaskStatus } = await import('~/models/tasks.server');
    await prisma.$transaction((tx) => refreshTaskStatus(w.tasks[0].id, tx));
    const task = await prisma.task.findUniqueOrThrow({ where: { id: w.tasks[0].id } });
    expect(task.consensus).toEqual(label('negative'));
    // and nobody can adjudicate a finished task over it
    const again = await adjudicateTask(
      w.project,
      w.tasks[0].id,
      w.sam.id,
      { kind: 'consensus' },
      'x',
    );
    expect(again.ok).toBe(false);
  });

  it('works on a batch that was accepted before', async () => {
    const w = await setup();
    await decide(w, { intent: 'accept' });
    await mark(w, w.tasks[0].id);
    expect(
      statusOf(await decide(w, { intent: 'send-back', which: 'marked', comment: 'Found one.' })),
    ).toBe(302);
    expect(await batchOf(w)).toMatchObject({ decision: 'SENT_BACK', round: 2 });
    // a correction the client asked for is no change behind their back
    const [row] = await returnsOf(w);
    await settleReturn(w.project, row.id, reviewer(w.rita), {
      outcome: 'CORRECTED',
      answer: label('negative'),
      reply: 'Right.',
    });
    expect(await prisma.clientChange.count()).toBe(0);
    expect(await batchOf(w)).toMatchObject({ decision: null, changed: 0 });
  });

  it('lets a manager keep the rest with one answer', async () => {
    const w = await setup();
    await sendAll(w);
    const post = async (user: { id: string }, reply = 'The guideline says so.') =>
      run(
        returnsAction,
        makeRequest('/', {
          cookie: await cookieFor(user, w.org.id),
          form: { intent: 'keep-rest', batchId: w.batchId, reply },
        }),
        { projectId: w.project.id },
      );
    expect(statusOf(await post(w.rita))).toBe(403);
    expect(statusOf(await post(w.pm, ''))).toBe(400);
    expect(statusOf(await post(w.pm))).toBe(302);
    expect((await returnsOf(w)).map((r) => [r.outcome, r.reply])).toEqual(
      Array(3).fill(['KEPT', 'The guideline says so.']),
    );
    expect((await batchOf(w)).decision).toBeNull();
    expect(statusOf(await post(w.pm))).toBe(409);

    // the managers read what happened on the page of the batch
    const page = payload<{ client: { verdicts: Array<{ by: string }> } }>(
      await run(staffBatchLoader, makeRequest('/', { cookie: await cookieFor(w.pm, w.org.id) }), {
        projectId: w.project.id,
        batchId: w.batchId,
      }),
    );
    expect(page.client.verdicts).toMatchObject([{ by: 'Clio' }]);
  });
});

describe('with review stages', () => {
  const stage = (key: string, more: Partial<ReviewStage> = {}): ReviewStage => ({
    key,
    name: key,
    who: { kind: 'reviewers' },
    share: 100,
    sendBack: 'annotator',
    ...more,
  });
  const keep = { outcome: 'KEPT' as const, reply: 'It stands.' };

  it('goes to the last stage, and not to who decided in an earlier one', async () => {
    const w = await setup({ stages: [stage('first'), stage('expert')] });
    await sendAll(w);
    const [row] = await returnsOf(w);
    // Rita approved it in the first stage, Sam in the last
    expect(await settleReturn(w.project, row.id, reviewer(w.rita), keep)).toEqual({
      ok: false,
      error: 'four_eyes',
    });
    expect((await settleReturn(w.project, row.id, reviewer(w.sam), keep)).ok).toBe(true);
    // no submission went anywhere
    for (const s of await submissions(w)) expect(s.reviewStatus).toBe('APPROVED');
  });

  it('is only for the people of that stage and for managers', async () => {
    const w = await setup({ stages: [stage('first'), stage('expert')] });
    await prisma.project.update({
      where: { id: w.project.id },
      data: {
        reviewStages: [
          stage('first'),
          stage('expert', { who: { kind: 'people', userIds: [w.sam.id] } }),
        ] as object[],
      },
    });
    const project = await prisma.project.findUniqueOrThrow({ where: { id: w.project.id } });
    const nina = await createMember(w.org.id, 'REVIEWER', { name: 'Nina' });
    await addToProject(w.project.id, nina);
    await sendAll(w);
    const [first, second] = await returnsOf(w);
    expect(await settleReturn(project, first.id, reviewer(nina), keep)).toEqual({
      ok: false,
      error: 'other_stage',
    });
    expect((await settleReturn(project, first.id, reviewer(w.sam), keep)).ok).toBe(true);
    expect((await settleReturn(project, second.id, manager(w.pm), keep)).ok).toBe(true);
  });

  it('leaves out of "keep the rest" what the manager decided on in an earlier stage', async () => {
    const w = await setup({ done: 2, stages: [stage('first'), stage('expert')] });
    // the manager did the first stage of the last task
    const { id } = await submitWork(w.project, w.ann.id, label('positive'), { now: day(3) });
    for (const who of [w.pm, w.sam]) {
      const done = await recordReview(id, who.id, {
        decision: 'APPROVE',
        qaScore: 4,
        feedback: '',
      });
      if (!done.ok) throw new Error(done.error);
    }
    await sendAll(w);
    expect(await keepRest(w.project, w.batchId, manager(w.pm), 'It stands.')).toEqual({
      kept: 2,
      left: 1,
    });
    expect((await batchOf(w)).decision).toBe('SENT_BACK');
  });
});

it('refuses a decision on a batch of another project', async () => {
  const w = await setup();
  const other = await createTestProject(w.org.id, { name: 'Other' });
  const rows = await createTasks(other.id, [{ text: 'x' }]);
  expect(
    await decideOnBatch(w.project, rows[0].batchId, w.client, {
      round: 0,
      comment: '',
      decision: 'ACCEPTED',
    }),
  ).toEqual({ ok: false, error: 'not_found' });
});
