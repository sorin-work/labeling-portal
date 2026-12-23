import { beforeEach, describe, expect, it } from 'vitest';

import type { Ranking, RankingAnswer, RankingSchema } from '~/domain/ranking-schema';
import { schemaUsage } from '~/models/projects.server';
import { action as importAction } from '~/routes/batch-new';
import { loader as downloadLoader } from '~/routes/project-download';
import { loader as qualityLoader } from '~/routes/project-quality';
import { loader as resultsLoader } from '~/routes/project-results';
import { loader as resultsCsvLoader } from '~/routes/project-results-export';
import { action as settingsAction } from '~/routes/project-settings';
import { action as claimAction } from '~/routes/project-work';
import { loader as reviewLoader } from '~/routes/review';
import { action as workAction, loader as workLoader } from '~/routes/work';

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

const schema: RankingSchema = {
  kind: 'ranking',
  promptField: 'prompt',
  responseFields: ['one', 'two', 'three', 'four', 'five'],
  allowTies: true,
  dimensions: [{ key: 'help', label: 'Helpfulness' }],
  minRationaleLength: 0,
};
const FIELDS = schema.responseFields;
const row = (about: string, more: object = {}) => ({
  prompt: `What is ${about}?`,
  one: `${about} one`,
  two: `${about} two`,
  three: `${about} three`,
  four: `${about} four`,
  five: `${about} five`,
  ...more,
});
const inOrder: Ranking = FIELDS.map((field) => [field]);
const ranked = (ranking: Ranking, score = 3): RankingAnswer => ({
  ranking,
  scores: Object.fromEntries(ranking.flat().map((field) => [field, { help: score }])),
  rationale: '',
});

async function world(over: Partial<RankingSchema> = {}, overlap = 2, reviewRequired = false) {
  const org = await createOrg();
  const pm = await createMember(org.id, 'PROJECT_MANAGER');
  const ann = await createMember(org.id, 'ANNOTATOR', { name: 'Ann' });
  const ben = await createMember(org.id, 'ANNOTATOR', { name: 'Ben' });
  const project = await createTestProject(org.id, {
    name: 'Orders',
    schema: { ...schema, ...over },
    overlap,
    reviewRequired,
  });
  await addToProject(project.id, ann, ben);
  const cookie = await cookieFor(pm, org.id);
  const params = { projectId: project.id };
  const get = (loader: Parameters<typeof run>[0], path: string) =>
    run(loader, makeRequest(`/projects/${project.id}/${path}`, { cookie }), params);
  const settings = (form: Record<string, string>) =>
    run(settingsAction, makeRequest(`/projects/${project.id}/settings`, { cookie, form }), params);
  const upload = (text: string, name: string) =>
    run(
      importAction,
      makeRequest(`/projects/${project.id}/batches/new`, {
        cookie,
        form: { file: new File([text], name), name: 'Upload' },
      }),
      params,
    );
  const download = async (query: string) =>
    ((await get(downloadLoader, `download?${query}`)) as Response).text();
  return { org, pm, ann, ben, project, cookie, get, settings, upload, download };
}

const claim = async (projectId: string, cookie: string) =>
  locationOf(
    await run(claimAction, makeRequest(`/projects/${projectId}/work`, { cookie, form: {} }), {
      projectId,
    }),
  )!
    .split('/')
    .pop()!;
const open = async (id: string, cookie: string) =>
  payload<{ task: { data: Record<string, unknown> } }>(
    await run(workLoader, makeRequest(`/work/${id}`, { cookie }), { assignmentId: id }),
  );
const submit = (id: string, cookie: string, answer: object) =>
  run(
    workAction,
    makeRequest(`/work/${id}`, {
      cookie,
      form: { intent: 'submit', answer: JSON.stringify(answer) },
    }),
    { assignmentId: id },
  );

describe('a ranking project', () => {
  beforeEach(resetDb);

  it('shows everybody an order of their own, the same after a reload', async () => {
    const { org, ann, ben, project } = await world({}, 2);
    await createTasks(
      project.id,
      ['a', 'b', 'c', 'd'].map((name) => row(name, name === 'd' ? { two: '' } : {})),
    );
    const orders = new Map<string, string[]>();
    for (const user of [ann, ben]) {
      const cookie = await cookieFor(user, org.id);
      for (let i = 0; i < 4; i++) {
        const id = await claim(project.id, cookie);
        const { taskId } = await prisma.assignment.findUniqueOrThrow({ where: { id } });
        const { data } = (await open(id, cookie)).task;
        const shown = data._shown as string[];
        const present = FIELDS.filter((field) => data[field] !== '');
        expect([...shown].sort()).toEqual([...present].sort());
        expect((await open(id, cookie)).task.data._shown).toEqual(shown);
        orders.set(`${user.id} ${taskId}`, shown);
        await submit(id, cookie, ranked(present.map((field) => [field])));
      }
    }
    // eight orders of four or five: that all are the same is no accident
    expect(new Set([...orders.values()].map(String)).size).toBeGreaterThan(4);
    // it is no part of the row, nor of what others read
    expect(JSON.stringify(await prisma.task.findMany())).not.toContain('_shown');
  });

  it('refuses an order that is not whole, or has a tie where none is allowed', async () => {
    const { org, ann, project } = await world({ allowTies: false }, 1);
    await createTasks(project.id, [row('tea', { five: '' })]);
    const cookie = await cookieFor(ann, org.id);
    const id = await claim(project.id, cookie);
    const refused = async (ranking: Ranking) => {
      const result = await submit(id, cookie, ranked(ranking));
      expect(statusOf(result)).toBe(400);
      expect(await prisma.assignment.count({ where: { status: 'SUBMITTED' } })).toBe(0);
    };
    await refused([]);
    await refused([['one'], ['two'], ['three']]);
    await refused([['one'], ['two'], ['three'], ['four'], ['five']]);
    await refused([['one', 'two'], ['three'], ['four']]);
    await submit(id, cookie, ranked([['two'], ['one'], ['three'], ['four']]));
    expect(await prisma.assignment.count({ where: { status: 'SUBMITTED' } })).toBe(1);
  });

  it('merges by the average place, and exports the order, the table and the pairs', async () => {
    const { ann, ben, project, upload, download } = await world({
      responseFields: ['one', 'two', 'three'],
    });
    await createTasks(project.id, [row('tea')]);
    // average places: one 1.5, two 1.5, three 3
    await submitWork(project, ann.id, ranked([['one'], ['two'], ['three']], 5));
    await submitWork(project, ben.id, ranked([['two'], ['one'], ['three']], 3));
    const task = await prisma.task.findFirstOrThrow();
    expect(task.status).toBe('COMPLETE');
    expect(task.consensus).toMatchObject({
      ranking: [['one', 'two'], ['three']],
      scores: { one: { help: 4 }, two: { help: 4 }, three: { help: 4 } },
    });
    // one pair of three is the other way round
    expect(task.agreement).toBeCloseTo(2 / 3, 3);

    const pairs = (await download('format=pairs&scope=all'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as object);
    expect(pairs).toEqual([
      expect.objectContaining({ prompt: 'What is tea?', chosen: 'tea one', rejected: 'tea three' }),
      expect.objectContaining({ prompt: 'What is tea?', chosen: 'tea two', rejected: 'tea three' }),
    ]);

    const csv = await download('format=csv&scope=all');
    expect(csv).toContain('one = two > three');
    const jsonl = await download('format=jsonl&scope=all');
    for (const [text, name] of [
      [csv, 'back.csv'],
      [jsonl, 'back.jsonl'],
    ]) {
      await prisma.task.deleteMany({ where: { isGold: true } });
      expect(locationOf(await upload(text, name)), name).toMatch(/\/batches\//);
      const again = await prisma.task.findFirstOrThrow({ where: { isGold: true } });
      expect(again.goldAnswer, name).toMatchObject({ ranking: [['one', 'two'], ['three']] });
    }
  });

  it('scores gold by the distance of the orders', async () => {
    const { ann, project } = await world({ responseFields: ['one', 'two', 'three'] }, 1);
    const [first] = await createTasks(project.id, [row('tea')]);
    await prisma.task.update({
      where: { id: first.id },
      data: { isGold: true, goldAnswer: { ranking: [['one'], ['two'], ['three']] } },
    });
    const done = await submitWork(project, ann.id, ranked([['one'], ['three'], ['two']]));
    const stored = await prisma.assignment.findUniqueOrThrow({ where: { id: done.id } });
    expect(stored.goldScore).toBeCloseTo(2 / 3, 3);
  });

  it("shows Kendall's W from ten tasks on", async () => {
    const { ann, ben, project, get } = await world({ responseFields: ['one', 'two', 'three'] });
    const order = async () =>
      payload<{ agreement: { order: object } }>(await get(qualityLoader, 'quality')).agreement
        .order;
    const start = Date.now() - 12 * 3600_000;
    const round = async (from: number, to: number) => {
      for (let i = from; i < to; i++) {
        await createTasks(project.id, [row(`t${i}`)]);
        const now = new Date(start + i * 30 * 60_000);
        await submitWork(project, ann.id, ranked([['one'], ['two'], ['three']]), { now });
        // every other time the opposite order, which gives W = 0
        const other = i % 2 ? [['three'], ['two'], ['one']] : [['one'], ['two'], ['three']];
        await submitWork(project, ben.id, ranked(other), { now });
      }
    };
    await round(0, 9);
    expect(await order()).toMatchObject({ w: null, tasks: 9 });
    await round(9, 10);
    expect(await order()).toMatchObject({
      w: 0.5,
      byChance: 0.5,
      tasks: 10,
      pairs: [expect.objectContaining({ w: 0.5 })],
    });
  });

  it('counts what stored answers use, and refuses the edit that would break them', async () => {
    const { ann, project, settings } = await world({ responseFields: ['one', 'two'] }, 1);
    await createTasks(project.id, [row('tea'), row('rice')]);
    await submitWork(project, ann.id, ranked([['one', 'two']]));
    await submitWork(project, ann.id, ranked([['one'], ['two']]));
    const usage = await schemaUsage(project.id);
    const each = (n: number) => ({ submission: n, consensus: n });
    expect(usage).toMatchObject({ tasks: 2, ties: each(1) });
    expect(usage.dimensions).toEqual(new Map([['help', each(2)]]));

    const save = async (next: Partial<RankingSchema>) => {
      const result = await settings({
        intent: 'save',
        name: project.name,
        description: '',
        instructions: '',
        schema: JSON.stringify({ ...schema, responseFields: ['one', 'two'], ...next }),
        overlap: '1',
        timeLimitMinutes: '30',
        reviewSamplePercent: '100',
        payMode: 'PER_TASK',
        rate: '0',
      });
      return statusOf(result);
    };
    expect(await save({ allowTies: false })).toBe(400);
    expect(await save({ responseFields: ['one', 'three'] })).toBe(400);
    const tone = { key: 'tone', label: 'Tone' };
    expect(await save({ dimensions: [...schema.dimensions, tone] })).toBe(400);
    const stored = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    expect(stored.schema).toMatchObject({ allowTies: true, responseFields: ['one', 'two'] });
  });

  it('gives results by model, and keeps the names from annotators and reviewers', async () => {
    const { org, ann, project, get, settings } = await world(
      { responseFields: ['one', 'two', 'three'] },
      1,
      true,
    );
    const NAMES = ['falcon-7q', 'heron-9z', 'osprey-3x'];
    const named = { by_one: NAMES[0], by_two: NAMES[1], by_three: NAMES[2] };
    await createTasks(project.id, [row('tea', named), row('rice', named), row('salt', named)]);
    const saved = await settings({
      intent: 'model-columns',
      'model.one': 'by_one',
      'model.two': 'by_two',
      'model.three': 'by_three',
    });
    expect(statusOf(saved)).toBeLessThan(400);
    const { modelColumns } = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    expect(modelColumns).toEqual({ one: 'by_one', two: 'by_two', three: 'by_three' });

    await submitWork(project, ann.id, ranked([['one'], ['two'], ['three']]));
    const second = await submitWork(project, ann.id, ranked([['two'], ['one'], ['three']]));
    await prisma.assignment.updateMany({
      where: { status: 'SUBMITTED', id: { not: second.id } },
      data: { reviewStatus: 'APPROVED', payableAt: new Date() },
    });
    const hidden = async (result: unknown) => {
      const text = JSON.stringify(payload(result));
      for (const secret of [...NAMES, ...Object.keys(named)]) expect(text).not.toContain(secret);
    };
    const annotator = await cookieFor(ann, org.id);
    const id = await claim(project.id, annotator);
    await hidden(
      await run(workLoader, makeRequest(`/work/${id}`, { cookie: annotator }), {
        assignmentId: id,
      }),
    );
    const reviewer = await createMember(org.id, 'REVIEWER');
    await addToProject(project.id, reviewer);
    await hidden(
      await run(
        reviewLoader,
        makeRequest(`/review/${second.id}`, { cookie: await cookieFor(reviewer, org.id) }),
        { assignmentId: second.id },
      ),
    );

    // only the accepted answer counts
    const page = payload<{ found: { results: { models: object[] } } }>(
      await get(resultsLoader, 'results'),
    );
    expect(page.found.results.models).toMatchObject([
      { model: NAMES[0], responses: 1, tasks: 1 },
      { model: NAMES[1], responses: 1, tasks: 1 },
      { model: NAMES[2], responses: 1, tasks: 1 },
    ]);
    const csv = await ((await get(resultsCsvLoader, 'results.csv')) as Response).text();
    expect(csv.split(/\r?\n/)[1]).toContain(NAMES[0]);
  });
});
