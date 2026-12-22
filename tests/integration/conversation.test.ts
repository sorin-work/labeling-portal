import { beforeEach, describe, expect, it } from 'vitest';

import type { ConversationAnswer, ConversationSchema } from '~/domain/conversation-schema';
import { promoteToGold } from '~/models/gold.server';
import { schemaUsage } from '~/models/projects.server';
import { action as importAction } from '~/routes/batch-new';
import { loader as batchLoader } from '~/routes/batch-detail';
import { loader as downloadLoader } from '~/routes/project-download';
import { loader as qualityLoader } from '~/routes/project-quality';
import { loader as tasksLoader } from '~/routes/project-tasks';
import { action as settingsAction } from '~/routes/project-settings';
import { action as claimAction } from '~/routes/project-work';
import { action as reviewAction, loader as reviewLoader } from '~/routes/review';
import { action as taskAction } from '~/routes/task-detail';
import { action as workAction, loader as workLoader } from '~/routes/work';
import { action as draftAction } from '~/routes/work-draft';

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
  submitWork,
} from './helpers';

const schema: ConversationSchema = {
  kind: 'conversation',
  turnsField: 'chat',
  scale: 5,
  dimensions: [{ key: 'help', label: 'Helpfulness' }],
  tags: ['made up', 'rude'],
  markWrongTurn: true,
  rewrite: true,
  overall: [{ key: 'all', label: 'Overall' }],
};
const chat = (about: string) => [
  { role: 'user', text: `Tell me about ${about}` },
  { role: 'assistant', text: `${about} is **nice**.` },
  { role: 'user', text: 'More' },
  { role: 'assistant', text: 'No.' },
];
const rated = (
  a: number,
  b: number,
  more: { tags?: string[]; wrongTurn?: number | null; rewrite?: string } = {},
): ConversationAnswer => ({
  turns: [
    { turn: 2, ratings: { help: a }, tags: [] },
    {
      turn: 4,
      ratings: { help: b },
      tags: more.tags ?? [],
      ...(more.rewrite ? { rewrite: more.rewrite } : {}),
    },
  ],
  wrongTurn: more.wrongTurn ?? null,
  overall: { all: 3 },
});

async function world(overlap = 2) {
  const org = await createOrg();
  const pm = await createMember(org.id, 'PROJECT_MANAGER');
  const ann = await createMember(org.id, 'ANNOTATOR', { name: 'Ann' });
  const ben = await createMember(org.id, 'ANNOTATOR', { name: 'Ben' });
  const project = await createTestProject(org.id, {
    name: 'Chats',
    schema,
    overlap,
    reviewRequired: false,
  });
  await addToProject(project.id, ann, ben);
  const managerCookie = await cookieFor(pm, org.id);
  const params = { projectId: project.id };
  const upload = (text: string, name = 'chats.jsonl') =>
    run(
      importAction,
      makeRequest(`/projects/${project.id}/batches/new`, {
        cookie: managerCookie,
        form: { file: new File([text], name), name: 'Chats' },
      }),
      params,
    );
  const get = (loader: Parameters<typeof run>[0], path: string, more = {}) =>
    run(loader, makeRequest(`/projects/${project.id}/${path}`, { cookie: managerCookie }), {
      ...params,
      ...more,
    });
  return { org, pm, ann, ben, project, managerCookie, upload, get };
}

const claim = async (projectId: string, cookie: string) =>
  locationOf(
    await run(claimAction, makeRequest(`/projects/${projectId}/work`, { cookie, form: {} }), {
      projectId,
    }),
  )!
    .split('/')
    .pop()!;

const submit = (id: string, cookie: string, answer: object) =>
  run(
    workAction,
    makeRequest(`/work/${id}`, {
      cookie,
      form: { intent: 'submit', answer: JSON.stringify(answer) },
    }),
    { assignmentId: id },
  );

describe('a conversation project', () => {
  beforeEach(resetDb);

  it('goes from import to export and back in', async () => {
    const { org, ann, ben, project, upload, get } = await world();
    const refused = await upload(
      [{ chat: chat('tea') }, { chat: [{ role: 'user', text: 'Hi' }] }]
        .map((r) => JSON.stringify(r))
        .join('\n'),
    );
    expect(payload<{ errors: unknown[] }>(refused).errors).toEqual([
      { line: 2, message: expect.stringContaining('no turn of the assistant') },
    ]);
    expect(await prisma.task.count()).toBe(0);
    const cell = `"${JSON.stringify(chat('tea')).replaceAll('"', '""')}"`;
    expect(locationOf(await upload(`id,chat\na,${cell}`, 'chats.csv'))).toMatch(/\/batches\//);

    const people = [
      { user: ann, answer: rated(4, 1, { tags: ['rude'], wrongTurn: 4, rewrite: 'It is green.' }) },
      { user: ben, answer: rated(5, 1, { tags: ['rude'], wrongTurn: 4 }) },
    ];
    for (const { user, answer } of people) {
      const cookie = await cookieFor(user, org.id);
      const id = await claim(project.id, cookie);
      const early = await submit(id, cookie, { ...answer, turns: answer.turns.slice(0, 1) });
      expect(statusOf(early)).toBe(400);
      expect(JSON.stringify(payload(early))).toContain('Still to rate: turn 4');
      await submit(id, cookie, answer);
    }

    const task = await prisma.task.findFirstOrThrow();
    expect(task.data).toMatchObject({ chat: chat('tea') });
    expect(task.status).toBe('COMPLETE');
    const merged = rated(4, 1, { tags: ['rude'], wrongTurn: 4 });
    expect(task.consensus).toEqual(merged);

    const csv = await (
      (await get(downloadLoader, 'download?format=csv&scope=all')) as Response
    ).text();
    expect(csv.split('\r\n')[0]).toContain(
      'turn_help,turn_tags,rewritten_turns,wrong_turn,overall_all',
    );
    expect(csv).toContain('2=4; 4=1,4=rude,4,4,3');
    const jsonl = await (
      (await get(downloadLoader, 'download?format=jsonl&scope=all')) as Response
    ).text();
    for (const [text, name] of [
      [jsonl, 'back.jsonl'],
      [csv, 'back.csv'],
    ]) {
      await prisma.task.deleteMany({ where: { isGold: true } });
      expect(locationOf(await upload(text, name)), name).toMatch(/\/batches\//);
      const again = await prisma.task.findFirstOrThrow({ where: { isGold: true } });
      expect(again.goldAnswer).toEqual(merged);
      expect(again.data).toMatchObject({ chat: chat('tea') });
    }
  });

  it('keeps an unfinished answer as a draft', async () => {
    const { org, ann, project } = await world();
    await createTasks(project.id, [{ chat: chat('tea') }]);
    const cookie = await cookieFor(ann, org.id);
    const id = await claim(project.id, cookie);
    const draft = {
      turns: [{ turn: 4, ratings: {}, tags: ['rude'] }],
      overall: {},
      wrongTurn: null,
    };
    await run(
      draftAction,
      makeRequest(`/work/${id}/draft`, {
        cookie,
        form: { draft: JSON.stringify(draft), seconds: '3' },
      }),
      { assignmentId: id },
    );
    const page = payload<{ assignment: object }>(
      await run(workLoader, makeRequest(`/work/${id}`, { cookie }), { assignmentId: id }),
    );
    expect(page.assignment).toMatchObject({ draft, draftNote: null });
  });

  it('scores gold tasks, and makes them from a consensus with something to score', async () => {
    const { ann, pm, project } = await world(1);
    const [first] = await createTasks(project.id, [
      { chat: chat('tea') },
      { chat: chat('rice') },
      { chat: chat('salt') },
      { chat: chat('milk') },
    ]);
    const goldAnswer = { turns: [{ turn: 4, ratings: { help: 2 } }], overall: {} };
    await prisma.task.update({ where: { id: first.id }, data: { isGold: true, goldAnswer } });
    const scored = await submitWork(project, ann.id, rated(5, 1));
    expect(scored.taskId).toBe(first.id);
    const stored = await prisma.assignment.findUniqueOrThrow({ where: { id: scored.id } });
    expect(stored.goldScore).toBe(0.5);

    const work = await submitWork(project, ann.id, rated(2, 2, { rewrite: 'Yes.' }));
    const other = await submitWork(project, ann.id, rated(2, 2));
    await prisma.task.update({
      where: { id: other.taskId },
      data: { consensus: { turns: [{ turn: 2, ratings: {}, rewrite: 'Yes.' }], overall: {} } },
    });
    const outcome = await promoteToGold(project, [work.taskId, other.taskId], pm.id);
    expect(outcome.created).toHaveLength(1);
    expect(JSON.stringify(outcome.skipped)).toContain('nothing in its consensus can be scored');
  });

  it('is found by its text, its tags and by how it went', async () => {
    const { ann, project, get } = await world(1);
    const tasks = await createTasks(project.id, [
      { chat: chat('tea') },
      { chat: chat('rice') },
      { chat: chat('salt') },
    ]);
    const first = await submitWork(project, ann.id, rated(4, 1, { tags: ['rude'], wrongTurn: 4 }));
    const second = await submitWork(project, ann.id, rated(4, 4));
    const found = async (query: string) =>
      payload<{ rows: Array<{ id: string }> }>(await get(tasksLoader, `tasks?${query}`)).rows.map(
        (t) => t.id,
      );
    expect(await found('q=about+RICE')).toEqual([tasks[1].id]);
    // the name of a key is not what somebody said
    expect(await found('q=assistant')).toEqual([]);
    expect(await found('label=rude')).toEqual([first.taskId]);
    expect(await found('label=Went+wrong')).toEqual([first.taskId]);
    expect(await found('label=Did+not+go+wrong')).toEqual([second.taskId]);

    const batch = payload<{ tasks: Array<{ id: string; preview: string }> }>(
      await get(batchLoader, `batches/${tasks[0].batchId}?q=salt`, { batchId: tasks[0].batchId }),
    );
    expect(batch.tasks).toMatchObject([{ id: tasks[2].id, preview: 'Tell me about salt' }]);
  });

  it('gets kappa from whether it went wrong, and says why there is none without', async () => {
    const { ann, ben, project, get } = await world();
    await createTasks(
      project.id,
      ['a', 'b', 'c', 'd'].map((n) => ({ chat: chat(n) })),
    );
    const wrong: Array<[number | null, number | null]> = [
      [null, null],
      // both say it went wrong, each at another turn
      [2, 4],
      [null, null],
      [4, null],
    ];
    const start = Date.now() - 60 * 60_000;
    for (const [i, [a, b]] of wrong.entries()) {
      const now = new Date(start + i * 10 * 60_000);
      await submitWork(project, ann.id, rated(3, 3, { wrongTurn: a }), { now });
      await submitWork(project, ben.id, rated(3, 3, { wrongTurn: b }), { now });
    }
    const quality = async () =>
      payload<{
        agreement: { pairs: unknown[]; categorical: boolean; words: { meanHint: string } };
      }>(await get(qualityLoader, 'quality')).agreement;
    expect((await quality()).pairs).toEqual([expect.objectContaining({ kappa: 0.5 })]);
    await prisma.project.update({
      where: { id: project.id },
      data: { schema: { ...schema, markWrongTurn: false } },
    });
    const without = await quality();
    expect(without).toMatchObject({ categorical: false, pairs: [] });
    expect(without.words.meanHint).toContain('Kappa needs one category');
  });

  it('counts what stored answers use, and refuses the edit that would break them', async () => {
    const { ann, project, managerCookie } = await world(1);
    await createTasks(project.id, [{ chat: chat('tea') }, { chat: chat('rice') }]);
    await submitWork(project, ann.id, rated(5, 1, { tags: ['rude'], rewrite: 'Yes.' }));
    await submitWork(project, ann.id, rated(5, 5));

    const usage = await schemaUsage(project.id);
    const each = (n: number) => ({ submission: n, consensus: n });
    expect(usage.names).toEqual(new Map([['rude', each(1)]]));
    expect(usage.inputs).toEqual(
      new Map([
        ['turn:help', each(2)],
        ['overall:all', each(2)],
        ['wrongTurn', each(2)],
        ['rewrite', each(1)],
      ]),
    );
    expect(usage.options).toEqual(
      new Map([
        ['rating:5', each(2)],
        ['rating:1', each(1)],
        ['rating:3', each(2)],
      ]),
    );

    const save = (next: ConversationSchema) =>
      run(
        settingsAction,
        makeRequest(`/projects/${project.id}/settings`, {
          cookie: managerCookie,
          form: {
            intent: 'save',
            name: project.name,
            description: '',
            instructions: '',
            schema: JSON.stringify(next),
            overlap: '1',
            timeLimitMinutes: '30',
            reviewSamplePercent: '100',
            payMode: 'PER_TASK',
            rate: '0',
          },
        }),
        { projectId: project.id },
      );
    const refused = await save({ ...schema, scale: 4 });
    expect(statusOf(refused)).toBe(400);
    expect(JSON.stringify(payload(refused))).toContain('highest rating cannot go down to 4');
    expect(payload(await save({ ...schema, tags: ['rude', 'vague'] }))).toMatchObject({
      saved: true,
    });
  });

  it('takes a correction from a reviewer, and refuses one that leaves a turn open', async () => {
    const { org, ann, project } = await world(1);
    await prisma.project.update({ where: { id: project.id }, data: { reviewRequired: true } });
    const reviewer = await createMember(org.id, 'REVIEWER');
    await addToProject(project.id, reviewer);
    await createTasks(project.id, [{ chat: chat('tea') }]);
    const work = await submitWork(project, ann.id, rated(5, 5));
    expect(work.reviewStatus).toBe('PENDING');
    const cookie = await cookieFor(reviewer, org.id);
    const params = { assignmentId: work.id };
    const fix = (corrected: object) =>
      run(
        reviewAction,
        makeRequest(`/review/${work.id}`, {
          cookie,
          form: { intent: 'fix', corrected: JSON.stringify(corrected), qaScore: '3' },
        }),
        params,
      );
    await run(reviewLoader, makeRequest(`/review/${work.id}`, { cookie }), params);
    const right = rated(5, 1, { tags: ['made up'], wrongTurn: 4 });
    expect(statusOf(await fix({ ...right, turns: right.turns.slice(0, 1) }))).toBe(400);
    expect(statusOf(await fix(right))).toBe(302);
    const task = await prisma.task.findUniqueOrThrow({ where: { id: work.taskId } });
    expect(task).toMatchObject({ status: 'COMPLETE', consensus: right });
  });

  it('goes to adjudication when people disagree, and is settled there', async () => {
    const { org, ann, ben, project } = await world();
    await prisma.project.update({
      where: { id: project.id },
      data: { agreementThreshold: 0.9, maxExtraAnnotators: 0 },
    });
    const reviewer = await createMember(org.id, 'REVIEWER');
    await addToProject(project.id, reviewer);
    const [task] = await createTasks(project.id, [{ chat: chat('tea') }]);
    await submitWork(project, ann.id, rated(5, 5));
    await submitWork(project, ben.id, rated(5, 1, { wrongTurn: 4 }));
    const state = () => prisma.task.findUniqueOrThrow({ where: { id: task.id } });
    // turn 4 and where it went wrong pull it under the threshold
    expect(await state()).toMatchObject({ status: 'ADJUDICATION', consensus: null });

    const cookie = await cookieFor(reviewer, org.id);
    const settled = rated(5, 2, { wrongTurn: 4 });
    const done = await run(
      taskAction,
      makeRequest(`/projects/${project.id}/tasks/${task.id}`, {
        cookie,
        form: {
          intent: 'adjudicate',
          kind: 'own',
          answer: JSON.stringify(settled),
          note: 'The last answer is no answer.',
        },
      }),
      { projectId: project.id, taskId: task.id },
    );
    expect(statusOf(done)).toBe(302);
    expect(await state()).toMatchObject({ status: 'COMPLETE', consensus: settled });
  });
});
