import type { AssignmentStatus, Prisma, ReviewStatus, TaskStatus } from '@prisma/client';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { isAccepted } from '~/domain/outcome';
import { readTaskView, writeTaskView } from '~/domain/task-filters';
import { STAGE_KEYS, taskStage, type TaskStage } from '~/domain/task-stage';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';
import { countTasks, taskRows, taskWhere } from '~/models/task-query.server';
import { stageSql, taskBoard } from '~/models/task-stage.server';
import { action, loader } from '~/routes/project-tasks';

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

type Page = Awaited<ReturnType<typeof loader>>;

const filterOf = (query: string) => readTaskView(new URLSearchParams(query)).filter;
const NOW = new Date('2026-06-15T12:00:00Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3600_000);

/** Everything a claim on a task can be, a claim that ran out unnoticed included. */
const STATES: Array<{
  status: AssignmentStatus;
  reviewStatus?: ReviewStatus;
  live?: boolean;
}> = [
  { status: 'SUBMITTED', reviewStatus: 'PENDING' },
  { status: 'SUBMITTED', reviewStatus: 'APPROVED' },
  { status: 'SUBMITTED', reviewStatus: 'FIXED' },
  { status: 'SUBMITTED', reviewStatus: 'NOT_REQUIRED' },
  { status: 'SUBMITTED', reviewStatus: 'SENT_BACK' },
  { status: 'ACTIVE', live: true },
  { status: 'ACTIVE', live: false },
  { status: 'SKIPPED' },
  { status: 'EXPIRED' },
  { status: 'RELEASED' },
];

/** Every choice of up to `max` states, in any number of each. */
function choices(max: number, from = 0): number[][] {
  if (max === 0) return [[]];
  const more = STATES.slice(from).flatMap((_, i) =>
    choices(max - 1, from + i).map((rest) => [from + i, ...rest]),
  );
  return [[], ...more];
}

describe('the stage in SQL and in the domain', () => {
  beforeAll(resetDb);

  it('is the same for every state a task can be in, and so are filter, board and rows', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id, { overlap: 2 });
    const people: Array<{ id: string }> = [];
    for (let i = 0; i < 3; i++) people.push(await createMember(org.id, 'ANNOTATOR'));
    const batch = await prisma.batch.create({
      data: { projectId: project.id, name: 'all of them', format: 'JSONL' },
    });
    const tasks: Prisma.TaskCreateManyInput[] = [];
    const claims: Prisma.AssignmentCreateManyInput[] = [];
    const expected = new Map<string, TaskStage | null>();
    const statuses: TaskStatus[] = ['OPEN', 'ADJUDICATION', 'COMPLETE'];
    for (const states of choices(3)) {
      for (const status of statuses) {
        for (const [i, special] of [
          {},
          { extraSlots: 1 },
          { isGold: true },
          { isQualification: true },
        ].entries()) {
          const id = `${states.join('-')}/${status}/${i}`;
          tasks.push({
            id,
            projectId: project.id,
            batchId: batch.id,
            position: tasks.length + 1,
            data: { text: id },
            status,
            createdAt: hoursAgo(100),
            ...special,
          });
          states.forEach((state, person) => {
            const { live, ...rest } = STATES[state];
            const paid = rest.reviewStatus && isAccepted(rest.reviewStatus);
            claims.push({
              ...rest,
              ...(rest.reviewStatus && {
                answer: { labels: ['positive'] },
                submittedAt: hoursAgo(2),
                rateCents: 5,
                payMode: 'PER_TASK' as const,
                payableAt: paid ? hoursAgo(2) : null,
              }),
              projectId: project.id,
              taskId: id,
              userId: people[person].id,
              claimedAt: hoursAgo(3),
              expiresAt: hoursAgo(live ? -1 : 2),
            });
          });
          const regular = !('isGold' in special) && !('isQualification' in special);
          expected.set(
            id,
            taskStage({
              status,
              needed: regular ? 2 + (special.extraSlots ?? 0) : null,
              answers: states
                .map((state) => STATES[state])
                .filter((s) => s.live !== false)
                .map((s) => ({ status: s.status, reviewStatus: s.reviewStatus ?? null })),
            }),
          );
        }
      }
    }
    await prisma.task.createMany({ data: tasks });
    await prisma.assignment.createMany({ data: claims });

    const found = await prisma.$queryRaw<Array<{ id: string; stage: TaskStage | null }>>`
      SELECT t.id, ${stageSql(project, NOW)} AS stage FROM "Task" t`;
    expect(found).toHaveLength(tasks.length);
    expect(found.filter((row) => row.stage !== expected.get(row.id))).toEqual([]);
    // and the series did reach every stage
    expect(new Set(expected.values())).toEqual(new Set([...STAGE_KEYS, null]));

    const rows = await taskRows(
      project,
      tasks.map((t) => t.id!),
      [],
      NOW,
    );
    expect(rows.filter((row) => row.stage !== expected.get(row.id))).toEqual([]);

    const board = await taskBoard(project, taskWhere(project, filterOf(''), NOW), 3, NOW);
    const count = (...stages: Array<TaskStage | null>) =>
      [...expected.values()].filter((stage) => stages.includes(stage)).length;
    expect(board.columns.map((c) => c.stage)).toEqual(STAGE_KEYS);
    expect(board.unstaged).toBe(count(null));
    expect(board.count + board.unstaged).toBe(tasks.length);
    for (const column of board.columns) {
      expect(column.count, column.stage).toBe(count(column.stage));
      expect(column.first).toHaveLength(3);
      const where = taskWhere(project, filterOf(`stage=${column.stage}`), NOW);
      expect((await countTasks(where)).count, column.stage).toBe(column.count);
    }
    const two = taskWhere(project, filterOf('stage=complete&stage=sent_back'), NOW);
    expect((await countTasks(two)).count).toBe(count('complete', 'sent_back'));
  });
});

describe('the board', () => {
  beforeEach(resetDb);

  async function setUp(overlap = 1) {
    const org = await createOrg();
    const project = await createTestProject(org.id, { overlap });
    const pm = await createMember(org.id, 'PROJECT_MANAGER');
    const reviewer = await createMember(org.id, 'REVIEWER');
    const ana = await createMember(org.id, 'ANNOTATOR', { name: 'Ana' });
    await addToProject(project.id, pm, reviewer, ana);
    const claim = (
      taskId: string,
      data: Partial<Prisma.AssignmentUncheckedCreateInput>,
      userId = ana.id,
    ) =>
      prisma.assignment.create({
        data: {
          taskId,
          projectId: project.id,
          userId,
          status: 'SUBMITTED',
          expiresAt: NOW,
          answer: { labels: ['positive'] },
          rateCents: 5,
          payMode: 'PER_TASK',
          ...data,
        },
      });
    return { org, project, pm, reviewer, ana, claim };
  }

  it('puts the longest wait on top, counted from when the wait began', async () => {
    const { project, claim } = await setUp();
    const tasks = await createTasks(
      project.id,
      Array.from({ length: 11 }, (_, i) => ({ text: `t${i + 1}` })),
    );
    for (const [i, task] of tasks.entries()) {
      await prisma.task.update({
        where: { id: task.id },
        data: { createdAt: hoursAgo(1000 - i) },
      });
    }
    const [, , r1, r2, b1, b2, w1, a1, c1, c2] = tasks;
    // handed in for the second time an hour ago, so it waits for an hour
    await claim(r1.id, {
      reviewStatus: 'PENDING',
      claimedAt: hoursAgo(90),
      submittedAt: hoursAgo(1),
    });
    await claim(r2.id, {
      reviewStatus: 'PENDING',
      claimedAt: hoursAgo(9),
      submittedAt: hoursAgo(8),
    });
    await claim(b1.id, {
      reviewStatus: 'SENT_BACK',
      submittedAt: hoursAgo(80),
      reviewedAt: hoursAgo(2),
    });
    // taken back by the annotator, so no reviewer sent it back
    await claim(b2.id, {
      reviewStatus: 'SENT_BACK',
      submittedAt: hoursAgo(5),
      takenBackAt: hoursAgo(4),
    });
    await claim(w1.id, { status: 'ACTIVE', claimedAt: hoursAgo(0.25), expiresAt: hoursAgo(-1) });
    await prisma.task.update({
      where: { id: a1.id },
      data: { status: 'ADJUDICATION', escalatedAt: hoursAgo(30) },
    });
    for (const [task, hours] of [[c1, 50] as const, [c2, 20] as const]) {
      await prisma.task.update({
        where: { id: task.id },
        data: { status: 'COMPLETE', completedAt: hoursAgo(hours) },
      });
    }
    const board = await taskBoard(project, taskWhere(project, filterOf(''), NOW), 2, NOW);
    const position = new Map(tasks.map((t) => [t.id, t.position]));
    expect(
      board.columns.map((c) => [
        c.stage,
        c.count,
        c.first.map((f) => [
          position.get(f.id),
          (NOW.getTime() - new Date(f.since).getTime()) / 3600_000,
        ]),
      ]),
    ).toEqual([
      [
        'open',
        3,
        [
          [1, 1000],
          [2, 999],
        ],
      ],
      ['in_progress', 1, [[7, 0.25]]],
      [
        'in_review',
        2,
        [
          [4, 8],
          [3, 1],
        ],
      ],
      [
        'sent_back',
        2,
        [
          [6, 4],
          [5, 2],
        ],
      ],
      ['adjudication', 1, [[8, 30]]],
      // done is done: the latest one first
      [
        'complete',
        2,
        [
          [10, 20],
          [9, 50],
        ],
      ],
    ]);
  });

  it('reads the filters of the table, and leaves gold out with its number', async () => {
    const { org, project, pm, reviewer, ana, claim } = await setUp(2);
    const [t1, t2, gold] = await createTasks(project.id, [
      { text: 'red one', lang: 'en' },
      { text: 'blue one', lang: 'pt' },
      { text: 'red gold', lang: 'en' },
    ]);
    await prisma.task.update({
      where: { id: gold.id },
      data: { isGold: true, goldAnswer: { labels: ['negative'] } },
    });
    await claim(t1.id, { reviewStatus: 'PENDING', submittedAt: new Date() });
    const ben = await createMember(org.id, 'ANNOTATOR', { name: 'Ben' });
    await claim(t1.id, { reviewStatus: 'SENT_BACK', submittedAt: new Date() }, ben.id);

    const open = async (user: { id: string; email: string }, query: string) =>
      run(
        loader,
        makeRequest(`/projects/${project.id}/tasks${query}`, {
          cookie: await cookieFor(user, org.id),
        }),
        { projectId: project.id },
      );
    const columns = (page: Page) =>
      Object.fromEntries(
        page.board!.columns.flatMap((c) => (c.count ? [[c.stage, c.first[0].row.position]] : [])),
      );

    for (const user of [pm, reviewer]) {
      const page = payload<Page>(await open(user, '?show=board'));
      expect(columns(page)).toEqual({ sent_back: t1.position, open: t2.position });
      expect(page.count).toEqual({ count: 2, more: false });
      expect(page.board!.unstaged).toBe(1);
      expect(page.rows).toEqual([]);
      expect(page.displays).toEqual(['table', 'board']);
      const card = page.board!.columns.find((c) => c.stage === 'sent_back')!.first[0].row;
      expect(card.rest).toEqual([{ stage: 'in_review', count: 1 }]);
      expect(JSON.stringify(page.board)).not.toContain('negative');
    }
    const some = payload<Page>(await open(pm, '?show=board&field=lang&op=is&value=pt'));
    expect(columns(some)).toEqual({ open: t2.position });
    expect(some.board!.unstaged).toBe(0);
    expect(statusOf(await open(ana, '?show=board'))).toBe(403);

    const theirs = await setUp();
    const cookie = await cookieFor(theirs.pm, theirs.org.id);
    const path = `/projects/${project.id}/tasks?show=board`;
    const other = await run(loader, makeRequest(path, { cookie }), { projectId: project.id });
    expect(statusOf(other)).toBe(404);

    // a saved view remembers that it was a board
    const form = { intent: 'view-create', name: 'Board', query: 'show=board&stage=open' };
    await run(
      action,
      makeRequest(`/projects/${project.id}/tasks`, {
        method: 'POST',
        form,
        cookie: await cookieFor(reviewer, org.id),
      }),
      { projectId: project.id },
    );
    const { query } = await prisma.taskView.findFirstOrThrow({ where: { name: 'Board' } });
    expect(readTaskView(new URLSearchParams(query))).toMatchObject({
      show: 'board',
      filter: { stages: ['open'] },
    });
    expect(writeTaskView(readTaskView(new URLSearchParams(query))).toString()).toBe(query);
  });
});

describe('the gallery', () => {
  beforeEach(resetDb);

  it('has whole addresses and the boxes of the result, and is not there without pictures', async () => {
    const org = await createOrg();
    const pm = await createMember(org.id, 'PROJECT_MANAGER');
    const cookie = await cookieFor(pm, org.id);
    const open = async (projectId: string) =>
      payload<Page>(
        await run(loader, makeRequest(`/projects/${projectId}/tasks?show=gallery`, { cookie }), {
          projectId,
        }),
      );
    const project = await createTestProject(org.id, { schema: SCHEMA_TEMPLATES.bbox });
    const long = `https://pictures.example/${'x'.repeat(400)}.jpg`;
    const rows = await createTasks(
      project.id,
      Array.from({ length: 30 }, () => ({ image_url: long })),
    );
    const boxes = [{ x: 1, y: 2, w: 30, h: 40, label: 'car' }];
    await prisma.task.update({
      where: { id: rows[0].id },
      data: { status: 'COMPLETE', consensus: { boxes, imageWidth: 640, imageHeight: 400 } },
    });
    // the expected answer of a gold task is not a result
    await prisma.task.update({
      where: { id: rows[1].id },
      data: { isGold: true, goldAnswer: { boxes, imageWidth: 640, imageHeight: 400 } },
    });
    const page = await open(project.id);
    expect(page.view.show).toBe('gallery');
    expect(page.rows).toHaveLength(24);
    expect(page.next).not.toBeNull();
    const { pictures, captions } = page.gallery!;
    expect(captions).toBe(false);
    expect(pictures[rows[0].id]).toEqual({
      src: long,
      more: 0,
      boxes: { list: boxes, width: 640, height: 400 },
    });
    expect(pictures[rows[1].id].boxes).toBeNull();

    const texts = await createTestProject(org.id);
    await createTasks(texts.id, [{ text: 'a' }]);
    const table = await open(texts.id);
    expect(table.view.show).toBe('table');
    expect(table.gallery).toBeNull();
    expect(table.rows).toHaveLength(1);
  });
});
