import type { Prisma, Project } from '@prisma/client';
import { beforeEach, describe, expect, it } from 'vitest';

import { formSchema } from '~/domain/form-schema';
import {
  readTaskView,
  SORT_KEYS,
  type TaskCursor,
  type TaskSelection,
} from '~/domain/task-filters';
import { deleteBatch } from '~/models/batches.server';
import { claimNextTask, submitAssignment } from '~/models/queue.server';
import { moveTasks, planGold, planMove } from '~/models/task-bulk.server';
import { countTasks, resultLabels, taskPage, taskWhere } from '~/models/task-query.server';
import { action, loader } from '~/routes/project-tasks';
import { loader as download } from '~/routes/project-download';

import {
  addToProject,
  cookieFor,
  createMember,
  createOrg,
  createTasks,
  createTestProject,
  locationOf,
  makeRequest,
  payload,
  prisma,
  resetDb,
  run,
  statusOf,
} from './helpers';

type Row = Awaited<ReturnType<typeof createTasks>>[number];

const positions = async (project: Project, query: string) => {
  const { filter } = readTaskView(new URLSearchParams(query));
  const where = taskWhere(project, filter);
  const page = await taskPage(where, { key: 'position', desc: false }, {}, 100);
  const tasks = await prisma.task.findMany({
    where: { id: { in: page.ids } },
    orderBy: { position: 'asc' },
  });
  expect((await countTasks(where)).count).toBe(tasks.length);
  return tasks.map((t) => t.position);
};

async function setUp() {
  const org = await createOrg();
  const project = await createTestProject(org.id, { overlap: 2 });
  const admin = await createMember(org.id, 'ADMIN');
  const pm = await createMember(org.id, 'PROJECT_MANAGER');
  const reviewer = await createMember(org.id, 'REVIEWER');
  const [ana, ben] = [
    await createMember(org.id, 'ANNOTATOR', { name: 'Ana' }),
    await createMember(org.id, 'ANNOTATOR', { name: 'Ben' }),
  ];
  await addToProject(project.id, pm, reviewer, ana, ben);
  return { org, project, admin, pm, reviewer, ana, ben };
}

function answer(
  task: { id: string },
  project: { id: string },
  userId: string,
  more: Partial<Prisma.AssignmentUncheckedCreateInput> = {},
) {
  return prisma.assignment.create({
    data: {
      taskId: task.id,
      projectId: project.id,
      userId,
      status: 'SUBMITTED',
      reviewStatus: 'PENDING',
      expiresAt: new Date(),
      submittedAt: new Date(),
      answer: { labels: ['positive'] },
      rateCents: 5,
      payMode: 'PER_TASK',
      ...(more.reviewStatus === 'APPROVED' ? { payableAt: new Date() } : {}),
      ...more,
    },
  });
}

const complete = (ids: string[], agreement = 1, label: string | null = 'positive') =>
  prisma.task.updateMany({
    where: { id: { in: ids } },
    data: {
      status: 'COMPLETE',
      completedAt: new Date('2026-03-10T12:00:00Z'),
      agreement,
      ...(label ? { consensus: { labels: [label] } } : {}),
    },
  });

const picked = (...tasks: Array<{ id: string }>): TaskSelection => ({
  kind: 'picked',
  ids: tasks.map((t) => t.id),
});
const found = (query: string): TaskSelection => ({
  kind: 'filter',
  filter: readTaskView(new URLSearchParams(query)).filter,
});

describe('filters of the task table', () => {
  beforeEach(resetDb);

  it('finds tasks by each filter, and by all of them together', async () => {
    const { project, ana, ben } = await setUp();
    const [t1, t2, t3, t4] = await createTasks(project.id, [
      { text: 'The Émail broke', lang: 'en', n: 5, deep: { a: 1 } },
      { text: '100% fine_ish', lang: 'pt' },
      { text: 'plain', lang: '' },
      { text: "it's; DROP TABLE", "we'ird": 'x' },
    ]);
    const [t5, t6, t7] = await createTasks(project.id, [
      { text: 'gold' },
      { text: 'old gold' },
      { text: 'question' },
    ]);
    const gold = { isGold: true, goldAnswer: { labels: ['positive'] } };
    await prisma.task.update({ where: { id: t5.id }, data: gold });
    await prisma.task.update({
      where: { id: t6.id },
      data: { ...gold, goldRetiredAt: new Date() },
    });
    await prisma.task.update({ where: { id: t7.id }, data: { isQualification: true } });
    await complete([t1.id], 2 / 3, 'positive');
    await complete([t2.id], 0.5, null);
    const past = new Date('2026-01-05T23:30:00Z');
    const sent = await answer(t1, project, ana.id, {
      reviewStatus: 'SENT_BACK',
      submittedAt: past,
    });
    await answer(t1, project, ben.id, { reviewStatus: 'APPROVED' });
    await answer(t2, project, ben.id);
    const later = new Date(Date.now() + 60_000);
    await answer(t3, project, ana.id, {
      status: 'ACTIVE',
      reviewStatus: null,
      submittedAt: null,
      expiresAt: later,
    });
    await prisma.task.updateMany({
      where: { id: { in: [t3.id, t4.id] } },
      data: { createdAt: new Date('2026-02-01T00:00:00Z') },
    });

    const cases: Array<[string, number[]]> = [
      ['', [1, 2, 3, 4, 5, 6, 7]],
      ['q=émail', [1]],
      ['q=100%25', [2]],
      ['q=fine_', [2]],
      ['q=fine.', []],
      [`q=${encodeURIComponent("it's; DROP")}`, [4]],
      ['q=T3', [3]],
      ['q=%236', [6]],
      [`q=${sent.id.slice(-6)}`, [1]],
      [`batch=${t1.batchId}`, [1, 2, 3, 4]],
      ['batch=nope', []],
      ['status=COMPLETE', [1, 2]],
      ['status=COMPLETE&status=OPEN&purpose=regular', [1, 2, 3, 4]],
      ['purpose=gold', [5]],
      ['purpose=retired&purpose=qualification', [6, 7]],
      ['review=PENDING', [2]],
      ['review=SENT_BACK&review=PENDING', [1, 2]],
      [`annotator=${ana.id}`, [1, 3]],
      // one and the same answer: Ben's work on task 1 was approved, not sent back
      [`annotator=${ben.id}&review=SENT_BACK`, []],
      [`annotator=${ana.id}&review=SENT_BACK`, [1]],
      ['label=positive', [1]],
      ['label=negative', []],
      ['min=67', [1]],
      ['max=66', [2]],
      ['min=50&max=67', [1, 2]],
      ['date=submitted&from=2026-01-05&to=2026-01-05', [1]],
      ['date=submitted&to=2026-01-04', []],
      ['date=completed&from=2026-03-10&to=2026-03-10', [1, 2]],
      ['date=imported&to=2026-02-01', [3, 4]],
      ['date=imported&to=2026-01-31', []],
      ['to=2026-02-01', [4]],
      ['field=lang&op=is&value=pt', [2]],
      ['field=lang&op=not&value=pt&purpose=regular', [1, 3, 4]],
      ['field=lang&op=empty&value=&purpose=regular', [3, 4]],
      ['field=lang&op=filled&value=', [1, 2]],
      ['field=n&op=is&value=5', [1]],
      [`field=${encodeURIComponent("we'ird")}&op=contains&value=X`, [4]],
      ['field=lang&op=filled&value=&field=lang&op=contains&value=P', [2]],
      [`status=COMPLETE&annotator=${ben.id}&review=PENDING&max=50&field=lang&op=is&value=pt`, [2]],
    ];
    for (const [query, expected] of cases) {
      expect(await positions(project, query), query).toEqual(expected);
    }
  });

  it('walks every sort forwards and backwards without skipping or repeating a task', async () => {
    const { project, ana } = await setUp();
    const tasks = await createTasks(
      project.id,
      Array.from({ length: 11 }, (_, i) => ({ text: `item ${i}` })),
    );
    // ties and empty values in every column
    await complete(
      tasks.slice(0, 3).map((t) => t.id),
      0.5,
    );
    await complete(
      tasks.slice(3, 5).map((t) => t.id),
      1,
    );
    await prisma.task.updateMany({
      where: { id: { in: tasks.slice(6, 9).map((t) => t.id) } },
      data: { externalId: null },
    });
    await answer(tasks[7], project, ana.id, { submittedAt: new Date(Date.now() + 1000) });
    const where = taskWhere(project, readTaskView(new URLSearchParams()).filter);

    for (const key of SORT_KEYS) {
      for (const desc of [false, true]) {
        const sort = { key, desc };
        const whole = await taskPage(where, sort, {}, 100);
        expect(new Set(whole.ids).size).toBe(11);
        const forwards: string[][] = [];
        let after: TaskCursor | null = null;
        let last: TaskCursor | null = null;
        do {
          const page = await taskPage(where, sort, { after }, 3);
          forwards.push(page.ids);
          last = page.previous;
          after = page.next;
        } while (after);
        expect(forwards.flat(), `${key} ${desc}`).toEqual(whole.ids);
        const backwards = [forwards.at(-1)!];
        for (let before = last; before;) {
          const page = await taskPage(where, sort, { before }, 3);
          backwards.unshift(page.ids);
          before = page.previous;
        }
        expect(backwards.flat(), `${key} ${desc} back`).toEqual(whole.ids);
        // what has no value is at the end either way
        if (key === 'agreement' || key === 'completed') {
          expect(new Set(whole.ids.slice(0, 5))).toEqual(
            new Set(tasks.slice(0, 5).map((t) => t.id)),
          );
        }
      }
    }
  });

  it('stops counting at the limit', async () => {
    const { project } = await setUp();
    await createTasks(project.id, [{ text: 'a' }, { text: 'b' }, { text: 'c' }]);
    const where = taskWhere(project, readTaskView(new URLSearchParams()).filter);
    expect(await countTasks(where, 2)).toEqual({ count: 2, more: true });
    expect(await countTasks(where, 3)).toEqual({ count: 3, more: false });
  });
});

type Page = {
  rows: Array<Record<string, unknown> & { id: string; position: number }>;
  views: Array<{ id: string; name: string; shared: boolean; mayChange: boolean; version: string }>;
  actions: { move: unknown; gold: unknown; export: unknown };
  annotators: Array<{ name: string }>;
  batches: unknown[];
};

const open = async (user: { id: string }, orgId: string, projectId: string, query = '') =>
  run(
    loader,
    makeRequest(`/projects/${projectId}/tasks${query}`, { cookie: await cookieFor(user, orgId) }),
    { projectId },
  );

const post = async (
  user: { id: string },
  orgId: string,
  projectId: string,
  fields: Record<string, string>,
) =>
  run(
    action,
    makeRequest(`/projects/${projectId}/tasks`, {
      form: fields,
      cookie: await cookieFor(user, orgId),
    }),
    { projectId },
  );

describe('who sees the task table', () => {
  beforeEach(resetDb);

  it('is for managers and reviewers of the project, and says no more about gold than the task page', async () => {
    const { org, project, admin, pm, reviewer, ana } = await setUp();
    const [task] = await createTasks(project.id, [{ text: 'secret gold' }]);
    await prisma.task.update({
      where: { id: task.id },
      data: { isGold: true, goldAnswer: { labels: ['negative'] } },
    });
    for (const user of [admin, pm, reviewer]) {
      const result = await open(user, org.id, project.id);
      expect(statusOf(result)).toBe(200);
      const page = payload<Page>(result);
      expect(page.rows[0]).toMatchObject({ id: task.id, isGold: true, result: null });
      expect(JSON.stringify(page.rows)).not.toContain('negative');
    }
    const seen = payload<Page>(await open(reviewer, org.id, project.id));
    expect(seen.actions).toEqual({ move: null, gold: null, practice: false, export: null });
    expect(statusOf(await open(ana, org.id, project.id))).toBe(403);
    const elsewhere = await createMember(org.id, 'REVIEWER');
    expect(statusOf(await open(elsewhere, org.id, project.id))).toBe(404);
  });

  it('shows nothing of another organisation, whatever the address names', async () => {
    const mine = await setUp();
    await createTasks(mine.project.id, [{ text: 'mine' }]);
    const theirs = await setUp();
    const [task] = await createTasks(theirs.project.id, [{ text: 'theirs' }]);
    await answer(task, theirs.project, theirs.ana.id);

    expect(statusOf(await open(mine.admin, mine.org.id, theirs.project.id))).toBe(404);
    for (const query of [
      `?batch=${task.batchId}`,
      `?annotator=${theirs.ana.id}`,
      '?q=theirs',
      `?after=${encodeURIComponent(JSON.stringify(['position', 0, 1, task.id]))}&q=theirs`,
    ]) {
      const page = payload<Page>(await open(mine.admin, mine.org.id, mine.project.id, query));
      expect(page.rows, query).toEqual([]);
      expect(page.batches).toHaveLength(1);
      expect(page.annotators).toEqual([]);
    }
    const plan = await planMove(mine.project, picked(task), task.batchId);
    expect(plan).toMatchObject({ ok: false, error: 'not_found' });
    const [own] = await prisma.batch.findMany({ where: { projectId: mine.project.id } });
    const result = await planMove(mine.project, picked(task), own.id);
    expect(result.ok && result.plan.ids).toEqual([]);
  });

  it('keeps the actions to those who may do them', async () => {
    const { org, project, reviewer } = await setUp();
    const [task] = await createTasks(project.id, [{ text: 'a' }]);
    const select = { select: 'picked', task: task.id, target: task.batchId, digest: 'x' };
    for (const intent of ['plan-move', 'move', 'plan-gold', 'gold', 'plan-export']) {
      const result = await post(reviewer, org.id, project.id, { intent, ...select });
      expect(statusOf(result), intent).toBe(403);
    }
  });
});

describe('moving tasks to another batch', () => {
  beforeEach(resetDb);

  async function twoBatches() {
    const base = await setUp();
    const first = await createTasks(base.project.id, [{ text: 'a' }, { text: 'b' }, { text: 'c' }]);
    const second = await createTasks(base.project.id, [{ text: 'd' }, { text: 'e' }]);
    return { ...base, first, second, target: second[0].batchId };
  }
  const batchOf = async (task: Row) =>
    (await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).batchId;

  it('asks with the number, moves exactly those, and writes it down', async () => {
    const { org, project, pm, first, target, ana } = await twoBatches();
    const claim = await claimNextTask(project, ana.id);
    expect(claim.ok && claim.assignment.taskId).toBe(first[0].id);
    const select = { select: 'filter', q: '#1', batch: first[0].batchId, target };
    const asked = await post(pm, org.id, project.id, { intent: 'plan-move', ...select });
    const { plan } = payload<{ plan: { tasks: number; notes: string[]; digest: string } }>(asked);
    expect(plan.tasks).toBe(1);
    expect(plan.notes.join()).toContain('1 claim on these tasks goes on');

    const done = await post(pm, org.id, project.id, {
      intent: 'move',
      ...select,
      digest: plan.digest,
    });
    expect(payload(done)).toEqual({ done: 'Moved 1 task to “batch”.' });
    expect(await batchOf(first[0])).toBe(target);
    expect(await batchOf(first[1])).toBe(first[1].batchId);
    const entry = await prisma.activity.findFirstOrThrow({ where: { action: 'task.moved' } });
    expect(entry.actorId).toBe(pm.id);
    expect(entry.detail).toMatchObject({ tasks: 1, numbers: '#1', toBatchId: target });

    // the person who had it hands it in as if nothing happened, under its old number
    const handed = await submitAssignment(claim.ok ? claim.assignment.id : '', ana.id, {
      answer: { labels: ['positive'] },
      activeSeconds: 1,
      reviewRequired: true,
    });
    expect(handed.ok).toBe(true);
    const moved = await prisma.task.findUniqueOrThrow({ where: { id: first[0].id } });
    expect(moved.position).toBe(1);
  });

  it('asks again when the filter finds other tasks than were confirmed', async () => {
    const { org, project, pm, first, target } = await twoBatches();
    const select = { select: 'filter', status: 'OPEN', batch: first[0].batchId, target };
    const asked = await post(pm, org.id, project.id, { intent: 'plan-move', ...select });
    const { plan } = payload<{ plan: { tasks: number; digest: string } }>(asked);
    expect(plan.tasks).toBe(3);
    await complete([first[2].id]);

    const stale = await post(pm, org.id, project.id, {
      intent: 'move',
      ...select,
      digest: plan.digest,
    });
    expect(statusOf(stale)).toBe(409);
    const again = payload<{ changed: boolean; plan: { tasks: number; digest: string } }>(stale);
    expect(again).toMatchObject({ changed: true, plan: { tasks: 2 } });
    expect(await batchOf(first[0])).toBe(first[0].batchId);
    expect(await prisma.activity.count({ where: { action: 'task.moved' } })).toBe(0);

    // confirming the new number does it
    const done = await post(pm, org.id, project.id, {
      intent: 'move',
      ...select,
      digest: again.plan.digest,
    });
    expect(statusOf(done)).toBe(200);
    expect(await batchOf(first[2])).toBe(first[2].batchId);
    expect(await batchOf(first[1])).toBe(target);
    // a second press finds nothing left to move
    const twice = await post(pm, org.id, project.id, {
      intent: 'move',
      ...select,
      digest: again.plan.digest,
    });
    expect(statusOf(twice)).toBe(409);
    expect(await prisma.activity.count({ where: { action: 'task.moved' } })).toBe(1);
  });

  it('leaves out what has to stay and says why', async () => {
    const { project, first, second, target } = await twoBatches();
    const waiting = await createTasks(project.id, [{ text: 'rule' }]);
    await prisma.batch.update({
      where: { id: waiting[0].batchId },
      data: { prelabelState: 'PENDING' },
    });
    const [question] = await createTasks(project.id, [{ text: 'q' }]);
    await prisma.task.update({ where: { id: question.id }, data: { isQualification: true } });
    await prisma.task.update({
      where: { id: first[0].id },
      data: { isGold: true, goldAnswer: { labels: ['positive'] } },
    });
    const everything = picked(...first, ...second, ...waiting, question);
    const all = await planMove(project, everything, target);
    expect(all.ok && all.plan.ids.length).toBe(3);
    expect(all.ok && all.plan.leftOut.map((l) => l.tasks)).toEqual([2, 1, 1]);

    // gold alone does not go where it would be the only thing handed out
    await complete(second.map((t) => t.id));
    const alone = await planMove(project, picked(first[0]), target);
    expect(alone.ok && alone.plan.ids).toEqual([]);
    expect(alone.ok && alone.plan.leftOut[0].why).toContain('need open tasks around them');
    const together = await planMove(project, picked(first[0], first[1]), target);
    expect(together.ok && together.plan.ids).toHaveLength(2);
    // and is pointed out where it stays behind alone
    const behind = await planMove(project, picked(first[1], first[2]), target);
    expect(behind.ok && behind.plan.notes.join()).toContain('keeps 1 gold task');

    const refused = await planMove(project, picked(first[1]), question.batchId);
    expect(refused).toMatchObject({ ok: false, error: 'refused' });
  });

  it('says what a paused batch does, and asks again when it was paused since', async () => {
    const { project, pm, first, target } = await twoBatches();
    const before = await planMove(project, picked(first[0]), target);
    await prisma.batch.update({ where: { id: target }, data: { pausedAt: new Date() } });
    const digest = before.ok ? before.plan.digest : '';
    const result = await moveTasks(project, picked(first[0]), target, digest, pm.id);
    expect(result).toMatchObject({ ok: false, error: 'changed' });
    expect(!result.ok && 'plan' in result && result.plan.notes.join()).toContain('is paused');
  });

  it('does not let a moved task pull its new batch forward in the queue', async () => {
    const { project, pm, first, second, target, ana } = await twoBatches();
    const third = await createTasks(project.id, [{ text: 'f' }]);
    const plan = await planMove(project, picked(first[0]), third[0].batchId);
    await moveTasks(
      project,
      picked(first[0]),
      third[0].batchId,
      plan.ok ? plan.plan.digest : '',
      pm.id,
    );
    const order: string[] = [];
    for (;;) {
      const claim = await claimNextTask(project, ana.id);
      if (!claim.ok) break;
      order.push(claim.assignment.taskId);
      await prisma.assignment.update({
        where: { id: claim.assignment.id },
        data: { status: 'SKIPPED' },
      });
    }
    expect(target).toBe(second[0].batchId);
    expect(order).toEqual([first[1], first[2], ...second, first[0], ...third].map((t) => t.id));
  });

  it('waits for a writer on the task and then sees what it did', async () => {
    const { project, pm, first, target } = await twoBatches();
    const selection = found(`status=OPEN&batch=${first[0].batchId}`);
    const plan = await planMove(project, selection, target);
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const ready = new Promise<void>((resolve) => (held = resolve));
    const writer = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${first[1].id} FOR NO KEY UPDATE`;
        held();
        await released;
        await tx.task.update({ where: { id: first[1].id }, data: { status: 'COMPLETE' } });
      },
      { timeout: 20_000 },
    );
    await ready;
    let settled = false;
    const moving = moveTasks(project, selection, target, plan.ok ? plan.plan.digest : '', pm.id);
    void moving.then(() => (settled = true));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(settled).toBe(false);
    release();
    await writer;
    expect(await moving).toMatchObject({ ok: false, error: 'changed' });
    expect(await batchOf(first[0])).toBe(first[0].batchId);
  });

  it('never loses work to a batch that is deleted at the same moment', async () => {
    const { project, pm, first, ana, target } = await twoBatches();
    await answer(first[0], project, ana.id);
    const plan = await planMove(project, picked(first[0]), target);
    const digest = plan.ok ? plan.plan.digest : '';
    const [moved, deleted] = await Promise.all([
      moveTasks(project, picked(first[0]), target, digest, pm.id),
      deleteBatch(project.id, target, pm.id),
    ]);
    // one of them went first and the other noticed
    expect(moved.ok).toBe(!deleted.ok);
    expect(await prisma.task.count({ where: { id: first[0].id } })).toBe(1);
    expect(await prisma.assignment.count()).toBe(1);
  });
});

describe('using tasks as gold from the table', () => {
  beforeEach(resetDb);

  it('makes copies of the complete ones, once', async () => {
    const { org, project, pm } = await setUp();
    const tasks = await createTasks(project.id, [{ text: 'a' }, { text: 'b' }, { text: 'c' }]);
    await complete([tasks[0].id]);
    await complete([tasks[1].id], 0.5, null);
    const select = { select: 'filter', target: tasks[0].batchId };
    const asked = await post(pm, org.id, project.id, { intent: 'plan-gold', ...select });
    const { plan } = payload<{
      plan: { tasks: number; digest: string; leftOut: Array<{ tasks: number }> };
    }>(asked);
    expect(plan.tasks).toBe(1);
    expect(plan.leftOut).toEqual([{ tasks: 2, why: 'not complete, or without a consensus' }]);

    const fields = { intent: 'gold', ...select, digest: plan.digest };
    expect(statusOf(await post(pm, org.id, project.id, fields))).toBe(200);
    const copies = await prisma.task.findMany({ where: { goldSourceId: tasks[0].id } });
    expect(copies).toHaveLength(1);
    expect(copies[0].batchId).toBe(tasks[0].batchId);
    // the second press: it is gold by now, so this is not what was confirmed
    const twice = await post(pm, org.id, project.id, fields);
    expect(statusOf(twice)).toBe(409);
    expect(await prisma.task.count({ where: { goldSourceId: tasks[0].id } })).toBe(1);
  });

  it('needs an open batch to hide them in', async () => {
    const { project } = await setUp();
    const [task] = await createTasks(project.id, [{ text: 'a' }]);
    await complete([task.id]);
    expect(await planGold(project, picked(task), task.batchId)).toMatchObject({
      ok: false,
      error: 'refused',
    });
  });
});

describe('exporting a selection', () => {
  beforeEach(resetDb);

  it('holds exactly the confirmed tasks, and nothing when the number changed', async () => {
    const { org, project, pm, reviewer, ana } = await setUp();
    const tasks = await createTasks(project.id, [{ text: 'a' }, { text: 'b' }, { text: 'gold' }]);
    await prisma.task.update({
      where: { id: tasks[2].id },
      data: { isGold: true, goldAnswer: { labels: ['positive'] } },
    });
    await answer(tasks[0], project, ana.id, { reviewStatus: 'APPROVED' });
    const asked = await post(pm, org.id, project.id, { intent: 'plan-export', select: 'filter' });
    expect(payload(asked)).toMatchObject({ plan: { tasks: 2, leftOut: [{ tasks: 1 }] } });

    const get = async (user: { id: string }, query: string) =>
      (await run(
        download,
        makeRequest(`/projects/${project.id}/download?format=jsonl&${query}`, {
          cookie: await cookieFor(user, org.id),
        }),
        { projectId: project.id },
      )) as Response;
    const file = await get(pm, `select=picked&task=${tasks[1].id}&task=${tasks[2].id}&expect=1`);
    expect(file.status).toBe(200);
    const lines = (await file.text()).trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]).external_id).toBe('t2');
    const entry = await prisma.activity.findFirstOrThrow({ where: { action: 'export.labels' } });
    expect(entry.detail).toMatchObject({ tasks: 1 });

    const stale = await get(pm, 'select=filter&expect=5');
    expect(stale.status).toBe(302);
    expect(locationOf(stale)).toBe(`/projects/${project.id}/tasks`);
    // an unreadable selection is never the whole project
    expect((await get(pm, 'select=picked&expect=0')).status).toBe(302);
    expect((await get(reviewer, 'select=filter&expect=2')).status).toBe(403);
    expect(await prisma.activity.count({ where: { action: 'export.labels' } })).toBe(1);
  });
});

describe('saved views', () => {
  beforeEach(resetDb);

  const viewsOf = async (user: { id: string }, orgId: string, projectId: string) =>
    payload<Page>(await open(user, orgId, projectId)).views;

  it('keeps a private view to its owner', async () => {
    const { org, project, pm, reviewer, admin } = await setUp();
    const saved = await post(reviewer, org.id, project.id, {
      intent: 'view-create',
      name: ' Mine ',
      query: 'status=OPEN&junk=1&after=x',
    });
    const [view] = await prisma.taskView.findMany();
    expect(view).toMatchObject({ name: 'Mine', query: 'status=OPEN', shared: false });
    expect(locationOf(saved)).toBe(`/projects/${project.id}/tasks?status=OPEN&view=${view.id}`);
    expect(await viewsOf(reviewer, org.id, project.id)).toHaveLength(1);
    expect(await viewsOf(admin, org.id, project.id)).toEqual([]);
    for (const intent of ['view-delete', 'view-update', 'view-details']) {
      const result = await post(pm, org.id, project.id, {
        intent,
        viewId: view.id,
        name: 'x',
        version: view.updatedAt.toISOString(),
      });
      expect(statusOf(result), intent).toBe(404);
    }
    expect(await prisma.activity.count({ where: { action: 'view.shared' } })).toBe(0);
  });

  it('lets managers share, change and delete shared views, and nobody else', async () => {
    const { org, project, pm, admin, reviewer } = await setUp();
    const refused = await post(reviewer, org.id, project.id, {
      intent: 'view-create',
      name: 'For all',
      shared: 'on',
      query: '',
    });
    expect(statusOf(refused)).toBe(403);
    await post(pm, org.id, project.id, {
      intent: 'view-create',
      name: 'For all',
      shared: 'on',
      query: 'status=OPEN',
    });
    const [seen] = await viewsOf(reviewer, org.id, project.id);
    expect(seen).toMatchObject({ name: 'For all', shared: true, mayChange: false });
    for (const intent of ['view-delete', 'view-update', 'view-details']) {
      const fields = { intent, viewId: seen.id, version: seen.version, name: 'x', query: '' };
      expect(statusOf(await post(reviewer, org.id, project.id, fields)), intent).toBe(403);
    }

    // a second manager changes it; the owner's page is out of date by then
    const update = { intent: 'view-update', viewId: seen.id, version: seen.version };
    const first = await post(admin, org.id, project.id, { ...update, query: 'status=COMPLETE' });
    expect(statusOf(first)).toBe(302);
    const late = await post(pm, org.id, project.id, { ...update, query: 'q=late' });
    expect(statusOf(late)).toBe(409);
    expect((await prisma.taskView.findFirstOrThrow()).query).toBe('status=COMPLETE');

    await post(admin, org.id, project.id, { intent: 'view-delete', viewId: seen.id });
    expect(await prisma.taskView.count()).toBe(0);
    const entries = await prisma.activity.findMany({
      where: { action: 'view.shared' },
      orderBy: { createdAt: 'asc' },
    });
    expect(entries.map((e) => (e.detail as { change: string }).change)).toEqual([
      'shared',
      'changed',
      'deleted',
    ]);
  });

  it('is not reached from another project', async () => {
    const mine = await setUp();
    const theirs = await setUp();
    const view = await prisma.taskView.create({
      data: {
        projectId: theirs.project.id,
        ownerId: theirs.pm.id,
        name: 'Theirs',
        query: '',
        shared: true,
      },
    });
    const result = await post(mine.admin, mine.org.id, mine.project.id, {
      intent: 'view-delete',
      viewId: view.id,
    });
    expect(statusOf(result)).toBe(404);
    expect(await prisma.taskView.count()).toBe(1);
  });
});

describe('custom forms in the table', () => {
  beforeEach(resetDb);

  it('filters on the choices of the main question', async () => {
    const schema = formSchema.parse({
      kind: 'form',
      mainInput: 'ok',
      components: [
        { id: 'title', type: 'field', field: 'text' },
        { id: 'ok', type: 'yes_no', label: 'Is it right?' },
      ],
    });
    const org = await createOrg();
    const project = await createTestProject(org.id, { schema });
    const rows = await createTasks(project.id, [{ text: 'a' }, { text: 'b' }, { text: 'c' }]);
    for (const [i, ok] of [true, false].entries()) {
      await prisma.task.update({
        where: { id: rows[i].id },
        data: { status: 'COMPLETE', consensus: { values: { ok } } },
      });
    }
    expect(resultLabels(schema)).toEqual(['yes', 'no']);
    expect(await positions(project, 'label=yes')).toEqual([rows[0].position]);
    expect(await positions(project, 'label=no')).toEqual([rows[1].position]);
    expect(await positions(project, 'label=gone')).toEqual([]);
  });
});
