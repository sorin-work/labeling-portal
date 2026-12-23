import { Prisma } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { parseTaskSchema } from '~/domain/task-schema';
import { schemaUsage, schemaUsageSql } from '~/models/projects.server';
import { projectQuality } from '~/models/quality.server';
import {
  claimNextTask,
  countAvailable,
  nextTaskSql,
  queueSecretFor,
  releaseAssignment,
  releaseExpiredClaims,
  skipAssignment,
  submitAssignment,
} from '~/models/queue.server';
import { projectForecast, projectMoney } from '~/models/forecast.server';
import { payoutReport } from '~/models/payouts.server';
import { openDispute, resolveDispute } from '~/models/disputes.server';
import { recordReview } from '~/models/reviews.server';
import { taskPage, taskPageSql, taskWhere } from '~/models/task-query.server';
import { lookForSigns } from '~/models/work-signs.server';
import { boardSql, taskBoard } from '~/models/task-stage.server';
import { readTaskView } from '~/domain/task-filters';

import {
  addToProject,
  createMember,
  createOrg,
  createTasks,
  createTestProject,
  prisma,
  resetDb,
} from './helpers';
import { createLargeProject, type LargeFixture } from './large-fixture';

type PlanNode = {
  'Node Type': string;
  'Relation Name'?: string;
  'Function Name'?: string;
  'Actual Rows': number;
  'Actual Loops': number;
  'Total Cost': number;
  'Rows Removed by Filter'?: number;
  Plans?: PlanNode[];
};

function nodes(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(nodes)];
}

/** The plan of a statement as PostgreSQL ran it. */
async function plan(sql: Prisma.Sql): Promise<PlanNode[]> {
  const rows = await prisma.$transaction((tx) =>
    tx.$queryRaw<Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>>(
      Prisma.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`,
    ),
  );
  return nodes(rows[0]['QUERY PLAN'][0].Plan);
}

/** Rows a plan read from one table: returned plus filtered out, over every loop. */
function rowsRead(all: PlanNode[], relation: string): number {
  return all
    .filter((n) => n['Relation Name'] === relation)
    .reduce(
      (sum, n) => sum + (n['Actual Rows'] + (n['Rows Removed by Filter'] ?? 0)) * n['Actual Loops'],
      0,
    );
}

/** A small PRNG so the random series is the same on every run. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    return state / 2 ** 31;
  };
}

describe('the slot counter', () => {
  beforeEach(resetDb);

  it('matches a fresh count after a random series of everything that writes assignments', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id, { overlap: 2, reviewRequired: true });
    // splits get an extra annotator, so extra slots are in play
    await prisma.project.update({
      where: { id: project.id },
      data: { agreementThreshold: 0.9, maxExtraAnnotators: 1, disputeWindowDays: 30 },
    });
    const fresh = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    const tasks = await createTasks(
      project.id,
      Array.from({ length: 12 }, (_, i) => ({ text: `item ${i}` })),
    );
    // two of them gold, outside the slot count
    await prisma.task.updateMany({
      where: { id: { in: [tasks[3].id, tasks[8].id] } },
      data: { isGold: true, goldAnswer: { labels: ['positive'] } },
    });
    // a second batch that is deleted at the end, assignments and all
    const doomed = await createTasks(project.id, [{ text: 'gone 1' }, { text: 'gone 2' }]);
    const people = [];
    for (let i = 0; i < 6; i++) people.push(await createMember(org.id, 'ANNOTATOR'));
    await addToProject(project.id, ...people);
    const reviewer = await createMember(org.id, 'REVIEWER');
    const arbiter = await createMember(org.id, 'PROJECT_MANAGER');
    const random = seeded(17);
    let now = new Date(Date.now() - 24 * 3600_000);
    const label = () => ({ labels: [random() < 0.5 ? 'positive' : 'negative'] });
    const submit = (id: string, userId: string, at: Date) =>
      submitAssignment(
        id,
        userId,
        { answer: label(), activeSeconds: 1, reviewRequired: true },
        new Date(at.getTime() + 60_000),
      );
    const seen = new Set<string>();

    for (let step = 0; step < 400; step++) {
      now = new Date(now.getTime() + Math.floor(random() * 20) * 60_000);
      const user = people[Math.floor(random() * people.length)];
      const roll = random();
      if (roll < 0.08) {
        // the clock jumps past every time limit; expired claims are marked at the next claim
        now = new Date(now.getTime() + 2 * 3600_000);
        seen.add('expiry');
        continue;
      }
      if (roll < 0.2) {
        const pending = await prisma.assignment.findFirst({
          where: { projectId: project.id, status: 'SUBMITTED', reviewStatus: 'PENDING' },
          orderBy: { submittedAt: 'asc' },
        });
        if (pending) {
          await recordReview(
            pending.id,
            reviewer.id,
            { decision: random() < 0.6 ? 'APPROVE' : 'SEND_BACK', qaScore: null, feedback: 'ok' },
            now,
          );
          seen.add('review');
        }
        continue;
      }
      if (roll < 0.26) {
        // a send-back is disputed and overturned
        const sent = await prisma.assignment.findFirst({
          where: { projectId: project.id, status: 'SUBMITTED', reviewStatus: 'SENT_BACK' },
        });
        if (sent) {
          const opened = await openDispute(sent.id, sent.userId, 'It was right', now);
          if (opened.ok) {
            const settled = await resolveDispute(
              opened.dispute.id,
              arbiter.id,
              { outcome: 'OVERTURNED', resolution: 'Agreed' },
              now,
            );
            if (settled.ok) seen.add('overturn');
          }
        }
        continue;
      }
      if (roll < 0.3) {
        // a row removed outright, as a cascade or a cleanup would
        const victim = await prisma.assignment.findFirst({
          where: { projectId: project.id, status: { in: ['ACTIVE', 'SKIPPED'] } },
          orderBy: { claimedAt: 'desc' },
        });
        if (victim) {
          await prisma.assignment.delete({ where: { id: victim.id } });
          seen.add('delete');
        }
        continue;
      }
      if (roll < 0.38) {
        // two at once: two people claim, then one skips while the clock runs out
        const other = people[(people.indexOf(user) + 1) % people.length];
        const [a, b] = await Promise.all([
          claimNextTask(fresh, user.id, now),
          claimNextTask(fresh, other.id, now),
        ]);
        const later = new Date(now.getTime() + 3 * 3600_000);
        await Promise.all([
          a.ok ? skipAssignment(a.assignment.id, user.id, 'Other: test') : null,
          b.ok ? releaseExpiredClaims(project.id, later) : null,
        ]);
        seen.add('concurrent');
        continue;
      }
      const claim = await claimNextTask(fresh, user.id, now);
      if (!claim.ok) continue;
      const what = random();
      const id = claim.assignment.id;
      if (what < 0.2) await skipAssignment(id, user.id, 'Other: test');
      else if (what < 0.35) await releaseAssignment(id, user.id);
      else if (what < 0.5)
        continue; // left open; it runs out or is handed back later
      else {
        await submit(id, user.id, now);
        seen.add('submit');
      }
    }
    await releaseExpiredClaims(project.id, new Date(now.getTime() + 24 * 3600_000));

    const counted = () =>
      prisma.$queryRaw<Array<{ id: string; taken: number; fresh: number; extra: number }>>`
        SELECT t.id, t."takenSlots" AS taken, t."extraSlots" AS extra,
               (SELECT count(*)::int FROM "Assignment" a
                WHERE a."taskId" = t.id AND a.status IN ('ACTIVE', 'SUBMITTED')) AS fresh
        FROM "Task" t WHERE t."projectId" = ${project.id}`;
    const before = await counted();
    expect(before).toHaveLength(tasks.length + doomed.length);
    for (const row of before) expect(row.taken).toBe(row.fresh);

    // deleting a batch removes its assignments through the cascade without an error
    await prisma.task.deleteMany({ where: { batchId: doomed[0].batchId } });
    const after = await counted();
    expect(after).toHaveLength(tasks.length);
    for (const row of after) expect(row.taken).toBe(row.fresh);

    // and the series did exercise what it claims to
    expect(after.some((row) => row.taken > 0)).toBe(true);
    expect(after.some((row) => row.extra > 0)).toBe(true);
    expect([...seen].sort()).toEqual(
      ['concurrent', 'delete', 'expiry', 'overturn', 'review', 'submit'].sort(),
    );
    expect(
      await prisma.assignment.count({ where: { task: { isGold: true }, status: 'SUBMITTED' } }),
    ).toBeGreaterThan(0);
  });

  it('counts a claim past its limit as free in the dashboard count and in the claim', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id, { overlap: 1 });
    const [task] = await createTasks(project.id, [{ text: 'only one' }]);
    const [ann, ben] = [
      await createMember(org.id, 'ANNOTATOR'),
      await createMember(org.id, 'ANNOTATOR'),
    ];
    const t0 = new Date(Date.now() - 3600_000);
    expect((await claimNextTask(project, ann.id, t0)).ok).toBe(true);
    expect((await countAvailable([project.id], ben.id, t0)).get(project.id) ?? 0).toBe(0);
    // 31 minutes later the claim has run out, and nothing has marked it yet
    const later = new Date(t0.getTime() + 31 * 60_000);
    expect((await countAvailable([project.id], ben.id, later)).get(project.id)).toBe(1);
    const claim = await claimNextTask(project, ben.id, later);
    expect(claim.ok && claim.assignment.taskId).toBe(task.id);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).takenSlots).toBe(1);
  });
});

describe('a project with 20,000 tasks', () => {
  let fx: LargeFixture;

  beforeAll(async () => {
    await resetDb();
    fx = await createLargeProject(20_000);
  }, 120_000);
  afterAll(resetDb);

  it('claims past 8,000 tasks waiting for review without a query per task', async () => {
    // no gold in front, so the first candidates are the tasks waiting for review
    await prisma.task.updateMany({
      where: { projectId: fx.project.id, isGold: true },
      data: { goldRetiredAt: new Date() },
    });
    const secret = await prisma.$transaction((tx) => queueSecretFor(tx, fx.project.id));
    const userId = fx.users[0];
    const all = await plan(nextTaskSql({ project: fx.project, userId, now: new Date(), secret }));
    // before the counter, every one of those tasks counted its assignments:
    // about 16,000 assignment rows; now only the free candidates are checked
    expect(rowsRead(all, 'Assignment')).toBeLessThan(500);
    expect(all.some((n) => n['Node Type'] === 'Aggregate')).toBe(false);

    const claim = await claimNextTask(fx.project, userId);
    const task = await prisma.task.findUniqueOrThrow({
      where: { id: claim.ok ? claim.assignment.taskId : '' },
    });
    expect(task.position).toBeGreaterThan(18_000);
    await prisma.task.updateMany({
      where: { projectId: fx.project.id, isGold: true },
      data: { goldRetiredAt: null },
    });
  });

  it('passes over batches for other people as a whole, not task by task', async () => {
    const mine = `${fx.project.id}-b10`;
    await prisma.batch.updateMany({
      where: { projectId: fx.project.id, id: { not: mine } },
      data: { audience: 'CHOSEN' },
    });
    const secret = await prisma.$transaction((tx) => queueSecretFor(tx, fx.project.id));
    const userId = fx.users[1];
    const all = await plan(nextTaskSql({ project: fx.project, userId, now: new Date(), secret }));
    // 18,000 tasks are in the nine others; only the batch that is left is looked into
    expect(rowsRead(all, 'Task')).toBeLessThan(2_100);
    const claim = await claimNextTask(fx.project, userId);
    expect(claim.ok).toBe(true);
    const task = await prisma.task.findUniqueOrThrow({
      where: { id: claim.ok ? claim.assignment.taskId : '' },
    });
    expect(task.batchId).toBe(mine);
    if (claim.ok) await releaseAssignment(claim.assignment.id, userId);
    await prisma.batch.updateMany({
      where: { projectId: fx.project.id },
      data: { audience: 'EVERYONE' },
    });
  });

  it('takes apart each different answer once when it counts what the schema uses', async () => {
    const all = await plan(schemaUsageSql(fx.project.id));
    const unnested = all
      .filter((n) => n['Function Name'] === 'jsonb_array_elements')
      .reduce((sum, n) => sum + n['Actual Loops'], 0);
    // a handful of different answers, against some 37,000 stored ones
    expect(unnested).toBeLessThan(100);
    // from a cost of 100,000 on PostgreSQL compiles a statement first, which
    // takes seconds here; counting attributes must not bring it there
    const street = parseTaskSchema({
      kind: 'bbox',
      imageField: 'image',
      labels: ['car', 'person'],
      attributes: {
        car: ['a', 'b', 'c'].map((key) => ({ key, label: key, type: 'yes_no' })),
        person: ['a', 'b', 'c'].map((key) => ({ key, label: key, type: 'short_text' })),
      },
    });
    if (!street.ok) throw new Error(street.errors.join());
    const [asked] = await plan(schemaUsageSql(fx.project.id, street.schema));
    expect(asked['Total Cost']).toBeLessThan(50_000);

    const usage = await schemaUsage(fx.project.id);
    const submissions = await prisma.assignment.count({
      where: { projectId: fx.project.id, answer: { not: Prisma.DbNull } },
    });
    expect(usage.answers.submission).toBe(submissions);
    expect(usage.tasks).toBe(20_000);
    const positive = usage.names.get('positive');
    const negative = usage.names.get('negative');
    expect((positive?.submission ?? 0) + (negative?.submission ?? 0)).toBe(submissions);
  });

  it('counts the progress page in the database, and its cost is the pay report', async () => {
    const findMany = vi.spyOn(prisma.assignment, 'findMany');
    const base = await projectForecast(fx.project);
    const money = await projectMoney(fx.project, base);
    // 36,000 submissions, and none of them is loaded
    expect(findMany).not.toHaveBeenCalled();
    findMany.mockRestore();

    const range = { from: '2000-01-01', to: '2100-01-01' };
    const report = await payoutReport(fx.org.id, range, fx.project.id);
    expect(money.soFarCents).toBe(report.totalCents);
    // 400 gold tasks; half of the rest is complete, and two answers each wait
    // for review on the next 40%, one each on a third of the last 10%
    expect(base.backlog).toMatchObject({
      tasks: 19_600,
      complete: 9_800,
      pendingReview: 2 * 7_840 + 653,
    });
    expect(base.left.toAccept - base.left.toHandIn).toBe(
      base.backlog.pendingReview + base.backlog.sentBack,
    );
  });

  it('reads the quality page in two statements, not per relation', async () => {
    const findMany = vi.spyOn(prisma.assignment, 'findMany');
    const raw = vi.spyOn(prisma, '$queryRaw');
    const quality = await projectQuality(fx.project);
    expect(findMany).not.toHaveBeenCalled();
    expect(raw.mock.calls.length).toBeLessThanOrEqual(2);
    findMany.mockRestore();
    raw.mockRestore();

    // the numbers follow from how the fixture is built
    const submitted = await prisma.assignment.count({
      where: { projectId: fx.project.id, status: 'SUBMITTED' },
    });
    const skipped = await prisma.assignment.count({
      where: { projectId: fx.project.id, status: 'SKIPPED' },
    });
    expect(quality.annotators.reduce((s, a) => s + a.submitted, 0)).toBe(submitted);
    expect(quality.annotators.reduce((s, a) => s + a.skipped, 0)).toBe(skipped);
    expect(quality.annotators).toHaveLength(20);
    expect(quality.agreement.fleiss).not.toBeNull();
  });

  it('reads one page of the task table from the index, the last as well as the first', async () => {
    const where = taskWhere(fx.project, readTaskView(new URLSearchParams()).filter);
    const sort = { key: 'position' as const, desc: false };
    const end = await taskPage(where, { ...sort, desc: true }, {}, 60);
    for (const after of [null, end.next]) {
      const all = await plan(taskPageSql(where, sort, { after }, 50));
      expect(rowsRead(all, 'Task')).toBeLessThan(200);
    }
  });

  it('counts the board in one statement that reads the answers of open tasks only', async () => {
    const where = (query: string) =>
      taskWhere(fx.project, readTaskView(new URLSearchParams(query)).filter);
    const all = await plan(boardSql(fx.project, where(''), 5, new Date()));
    expect(rowsRead(all, 'Task')).toBeLessThanOrEqual(20_000);
    // 37,000 answers and skips, of which about 20,000 are on open tasks (gold is always open)
    expect(rowsRead(all, 'Assignment')).toBeLessThan(22_000);

    const board = await taskBoard(fx.project, where(''), 5);
    expect(board.columns.map((c) => c.count)).toEqual([1_960, 0, 7_840, 0, 0, 9_800]);
    expect(board.unstaged).toBe(400);
    expect(board.columns.map((c) => c.first.length)).toEqual([5, 0, 5, 0, 0, 5]);

    // the table behind "Show all" may look at every open task (how many it
    // needs for a page is a guess of the planner), but never at the finished half
    const sort = { key: 'position' as const, desc: false };
    const page = await plan(taskPageSql(where('stage=in_review'), sort, {}, 50));
    expect(rowsRead(page, 'Task')).toBeLessThanOrEqual(20_000 - 9_800);
    expect(rowsRead(page, 'Assignment')).toBeLessThan(22_000);
  });

  it('looks for signs of careless work in the last tasks of each person, some hundreds at a time', async () => {
    const findMany = vi.spyOn(prisma.assignment, 'findMany');
    const raw = vi.spyOn(prisma, '$queryRaw');
    const { comparisons } = await lookForSigns(fx.project.id);
    // 20 people with 400 tasks each, two of them on a task: 4,000 to 8,000 tasks
    expect(raw.mock.calls.length).toBeLessThanOrEqual(33);
    expect(findMany.mock.calls.length).toBeLessThanOrEqual(20 + 2 * 33);
    findMany.mockRestore();
    raw.mockRestore();
    expect(comparisons).toBeGreaterThan(20);
    // people who say what everybody says to the same tasks
    expect(await prisma.workSign.count()).toBe(0);
  });
});
