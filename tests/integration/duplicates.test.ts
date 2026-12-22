import { beforeEach, describe, expect, it } from 'vitest';

import { contentHasher } from '~/domain/content-hash';
import type { DuplicateReport } from '~/domain/duplicates';
import { SCHEMA_TEMPLATES, type FormSchema } from '~/domain/task-schema';
import { createApiToken } from '~/models/api-tokens.server';
import { createBatch, type CreateBatchResult } from '~/models/batches.server';
import { hashSlice, startTaskHashes } from '~/models/duplicates.server';
import { runDueJobs } from '~/models/jobs.server';
import { projectSchema, updateProject } from '~/models/projects.server';
import { action as batchesApi } from '~/routes/api-v1-batches';
import { loader as batchPage } from '~/routes/batch-detail';
import { action as importAction, loader as importLoader } from '~/routes/batch-new';

import {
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

async function setup(schema?: object) {
  const org = await createOrg();
  const pm = await createMember(org.id, 'PROJECT_MANAGER');
  const project = await createTestProject(org.id, { schema });
  const cookie = await cookieFor(pm, org.id);
  const { token } = await createApiToken(org.id, pm.id, {
    name: 'script',
    scopes: ['IMPORT'],
    expiresInDays: null,
  });
  /** what the import page does with a file, and with the answer to its question */
  const post = (text: string, form: Record<string, string> = {}, name = 'rows.jsonl') =>
    run(
      importAction,
      makeRequest(`/projects/${project.id}/batches/new`, {
        cookie,
        form: { file: new File([text], name), ...form },
      }),
      { projectId: project.id },
    );
  const send = async (body: string, query = '', headers: Record<string, string> = {}) => {
    const result = (await run(
      batchesApi,
      makeRequest(`/api/v1/projects/${project.id}/batches${query}`, {
        body,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/x-ndjson',
          ...headers,
        },
      }),
      { projectId: project.id },
    )) as Response;
    return { status: result.status, json: (await result.json()) as Record<string, unknown> };
  };
  const page = async () =>
    payload<{ compared: { done: number; tasks: number } | null }>(
      await run(importLoader, makeRequest(`/projects/${project.id}/batches/new`, { cookie }), {
        projectId: project.id,
      }),
    ).compared;
  return { org, pm, project, cookie, post, send, page };
}

const lines = (...rows: object[]) => rows.map((row) => JSON.stringify(row)).join('\n');
const texts = (...list: string[]) => lines(...list.map((text) => ({ text })));
const stored = async (projectId: string) =>
  (await prisma.task.findMany({ where: { projectId }, orderBy: { position: 'asc' } })).map(
    (task) => (task.data as { text: string }).text,
  );
const question = (result: unknown) => {
  expect(statusOf(result)).toBe(409);
  return payload<{ duplicates: DuplicateReport }>(result).duplicates;
};

describe('importing rows that are there already', () => {
  beforeEach(resetDb);

  it('asks nothing when there are none', async () => {
    const { project, post } = await setup();
    expect(locationOf(await post(texts('one', 'two')))).toContain('/batches/');
    expect(locationOf(await post(texts('three')))).toContain('/batches/');
    expect(await stored(project.id)).toEqual(['one', 'two', 'three']);
  });

  it('stops once, with the counts and examples, and imports nothing', async () => {
    const { project, post } = await setup();
    await post(texts('One', 'two'), { name: 'May' });
    const [first] = await prisma.task.findMany({ orderBy: { position: 'asc' } });

    const report = question(await post(texts('new', ' one ', 'NEW', 'one', 'other')));
    expect(report).toEqual({
      rows: 5,
      inProject: 2,
      inFile: 1,
      leftOut: 0,
      complete: true,
      unit: 'line',
      examples: [
        { line: 2, preview: 'one', task: { id: first.id, position: 1, batch: 'May' } },
        { line: 4, preview: 'one', task: { id: first.id, position: 1, batch: 'May' } },
        { line: 3, preview: 'NEW', sameAsLine: 1 },
      ],
    });
    expect(await prisma.batch.count()).toBe(1);
    expect(await prisma.task.count()).toBe(2);
    expect(await prisma.activity.count({ where: { action: 'batch.imported' } })).toBe(1);
    expect(await stored(project.id)).toEqual(['One', 'two']);
  });

  it('leaves them out', async () => {
    const { project, post, cookie } = await setup();
    await post(texts('one', 'two'));
    const result = await post(texts('one', 'three', 'three', 'four'), { duplicates: 'skip' });
    expect(locationOf(result)).toContain('/batches/');
    expect(await stored(project.id)).toEqual(['one', 'two', 'three', 'four']);
    const positions = await prisma.task.findMany({ orderBy: { position: 'asc' } });
    expect(positions.map((task) => task.position)).toEqual([1, 2, 3, 4]);

    const entry = await prisma.activity.findFirstOrThrow({
      where: { detail: { path: ['leftOut'], equals: 2 } },
    });
    expect(entry.detail).toMatchObject({ tasks: 2, leftOut: 2 });
    // the batch page says it too, long after the message is gone
    const { batchId } = entry.detail as { batchId: string };
    const shown = payload<{ batch: { duplicates: string } }>(
      await run(batchPage, makeRequest('/', { cookie }), { projectId: project.id, batchId }),
    );
    expect(shown.batch.duplicates).toBe('Left out 2 rows that were there already.');
  });

  it('takes them in', async () => {
    const { project, post } = await setup();
    await post(texts('one'));
    await post(texts('one', 'two', 'two'), { duplicates: 'import' });
    expect(await stored(project.id)).toEqual(['one', 'one', 'two', 'two']);
  });

  it('writes no empty batch when every row is there', async () => {
    const { post } = await setup();
    await post(texts('one'));
    const result = await post(texts('one', 'ONE'), { duplicates: 'skip' });
    expect(question(result)).toMatchObject({ rows: 2, inProject: 2, leftOut: 2 });
    expect(await prisma.batch.count()).toBe(1);
  });

  it('asks again when the answer cannot be read', async () => {
    const { post } = await setup();
    await post(texts('one'));
    question(await post(texts('one'), { duplicates: 'yes please' }));
  });

  it('compares a project with itself only', async () => {
    const one = await setup();
    const other = await setup();
    await one.post(texts('one'));
    expect(locationOf(await other.post(texts('one')))).toContain('/batches/');
  });

  it('two at once do not both take in the same row', async () => {
    const { project, post } = await setup();
    const many = (from: number) =>
      texts(...Array.from({ length: 300 }, (_, i) => `row ${from + i}`));
    // each has rows that no other one has, so there is something left for the last
    const results = await Promise.all([
      post(many(0), { duplicates: 'skip' }),
      post(many(200), { duplicates: 'skip' }),
      post(many(400), { duplicates: 'skip' }),
    ]);
    for (const result of results) expect(locationOf(result)).toContain('/batches/');
    const all = await stored(project.id);
    expect(all).toHaveLength(700);
    expect(new Set(all).size).toBe(700);
    // one after the other, so no two tasks share a place in the queue either
    const places = await prisma.task.findMany({ select: { position: true } });
    expect(new Set(places.map((task) => task.position)).size).toBe(700);
  });

  it('of two of the same file at once, one is imported and the other asks', async () => {
    const { project, post } = await setup();
    const results = await Promise.all([post(texts('a', 'b')), post(texts('a', 'b'))]);
    expect(results.map(statusOf).sort()).toEqual([302, 409]);
    expect(await stored(project.id)).toEqual(['a', 'b']);
  });

  it('also waits for one that takes everything in', async () => {
    const { project, post } = await setup();
    const file = texts(...Array.from({ length: 200 }, (_, i) => `row ${i}`));
    await Promise.all([
      post(file, { duplicates: 'import' }),
      post(`${file}\n${texts('new')}`, { duplicates: 'skip' }),
    ]);
    const all = await stored(project.id);
    expect(new Set(all).size).toBe(201);
    // the one that leaves out was second, or there was nothing yet to leave out
    // and the other took everything in, as it was told
    expect([201, 401]).toContain(all.length);
  });

  it('knows a task by what its kind shows', async () => {
    const turns = [
      { role: 'user', text: 'Hello?' },
      { role: 'assistant', text: 'Hi.', tool: { b: 1, a: 2 } },
    ];
    const form: FormSchema = {
      kind: 'form',
      components: [
        { id: 'q', type: 'field', field: 'question', format: 'text' },
        { id: 'a', type: 'field', field: 'answer', format: 'markdown' },
        { id: 'ok', type: 'yes_no', label: 'OK?', required: true },
      ],
    };
    const cases: Array<[object, object, object, object]> = [
      [
        SCHEMA_TEMPLATES.conversation,
        { conversation: turns, source: 'a' },
        {
          conversation: [
            { role: 'human', content: 'hello?' },
            { ...turns[1], tool: { a: 2, b: 1 } },
          ],
        },
        { conversation: [turns[0], { ...turns[1], text: 'Hi!' }] },
      ],
      [
        form,
        { question: 'Why?', answer: 'So.' },
        { question: 'why?', answer: 'so. ', note: 'n' },
        { question: 'Why?', answer: 'No.' },
      ],
      [
        SCHEMA_TEMPLATES.pairwise,
        { prompt: 'p', response_a: 'a', response_b: 'b' },
        { prompt: 'P', response_a: 'A', response_b: 'B', model_a: 'm' },
        { prompt: 'p', response_a: 'b', response_b: 'a' },
      ],
      [
        SCHEMA_TEMPLATES.bbox,
        { image_url: '/a.png' },
        { image_url: '/a.png', width: 10 },
        { image_url: '/A.png' },
      ],
    ];
    for (const [schema, row, again, other] of cases) {
      const { post, project } = await setup(schema);
      await post(lines(row));
      expect(question(await post(lines(again)))).toMatchObject({ inProject: 1, inFile: 0 });
      expect(locationOf(await post(lines(other)))).toContain('/batches/');
      expect(await prisma.task.count({ where: { projectId: project.id } })).toBe(2);
    }
  });
});

describe('gold tasks and test questions', () => {
  beforeEach(resetDb);

  it('are not compared, whichever side they are on, and nothing says so', async () => {
    const { project, post } = await setup();
    await post(
      lines({ text: 'gold one', _gold: 'positive' }, { text: 'plain' }, { text: 'plain too' }),
    );
    // a gold copy of a task repeats it on purpose
    const plain = await prisma.task.findFirstOrThrow({ where: { position: 2 } });
    await prisma.task.create({
      data: {
        projectId: project.id,
        batchId: plain.batchId,
        position: 1,
        data: { text: 'plain' },
        contentHash: plain.contentHash,
        isGold: true,
        goldAnswer: { labels: ['positive'] },
        goldSourceId: plain.id,
      },
    });
    // the same text as a gold task: taken in, without a word
    expect(locationOf(await post(texts('gold one')))).toContain('/batches/');
    // a gold row that repeats a task: that is what gold rows do
    const gold = lines({ text: 'plain', _gold: 'negative' }, { text: 'plain', _gold: 'negative' });
    expect(locationOf(await post(gold))).toContain('/batches/');

    const report = question(await post(texts('plain', 'fresh')));
    // counted once, and what it points at is the task and not its gold copy
    expect(report).toMatchObject({ inProject: 1, inFile: 0, complete: true });
    expect(report.examples).toEqual([
      expect.objectContaining({ task: expect.objectContaining({ id: plain.id }) }),
    ]);
    expect(JSON.stringify(report)).not.toMatch(/gold/i);
  });

  it('leave a test alone, and the tasks alone when a test has the same text', async () => {
    const { project, post } = await setup();
    await post(texts('one'));
    const test = lines({ text: 'one', _gold: 'positive' }, { text: 'two', _gold: 'positive' });
    expect(locationOf(await post(test, { qualification: 'on' }))).toContain('/batches/');
    expect(locationOf(await post(test, { qualification: 'on' }))).toContain('/batches/');
    expect(locationOf(await post(texts('two')))).toContain('/batches/');
    expect(await prisma.task.count({ where: { projectId: project.id } })).toBe(6);
    const hashed = await prisma.task.findMany({ where: { contentHash: { not: null } } });
    expect(hashed.map((task) => task.isQualification)).toEqual([false, false]);
  });
});

describe('tasks from before', () => {
  beforeEach(resetDb);
  const job = { kind: 'task-hashes' };

  it('are gone through by a job, and until then the page knows a part', async () => {
    const { project, post, page } = await setup();
    await createTasks(project.id, [{ text: 'old one' }, { text: 'old two' }]);
    await createTasks(project.id, [{ text: 'old gold' }]);
    await prisma.task.updateMany({
      where: { position: 3 },
      data: { isGold: true, goldAnswer: { labels: ['positive'] } },
    });
    // goes in: nothing says it is there; but the message says it only knows a part
    const result = (await post(texts('old one', 'new'))) as Response;
    expect(locationOf(result)).toContain('/batches/');
    expect(await prisma.batch.findFirstOrThrow({ where: { name: 'rows' } })).toMatchObject({
      duplicates: { inProject: 0, inFile: 0, leftOut: 0, complete: false },
    });
    // the gold task is not in these numbers
    expect(await page()).toEqual({ done: 2, tasks: 4 });
    expect(question(await post(texts('new')))).toMatchObject({ inProject: 1, complete: false });
    // looking again and again leaves one job
    expect(await prisma.job.count({ where: job })).toBe(1);

    await runDueJobs(new Date());
    expect(await page()).toBeNull();
    expect(await prisma.job.count({ where: { ...job, doneAt: { not: null } } })).toBe(1);
    expect(question(await post(texts('OLD two')))).toMatchObject({ inProject: 1, complete: true });
    const gold = await prisma.task.findFirstOrThrow({ where: { isGold: true } });
    expect(gold.contentHash).toBeNull();
  });

  it('are found in every project by the job of the migration', async () => {
    const one = await setup();
    const two = await setup(SCHEMA_TEMPLATES.bbox);
    const empty = await setup();
    await createTasks(one.project.id, [{ text: 'a' }]);
    await createTasks(two.project.id, [{ image_url: '/a.png' }]);
    await prisma.job.create({
      data: { ...job, payload: {}, key: 'task-hashes', runAt: new Date() },
    });
    await runDueJobs(new Date());
    expect(await prisma.job.count({ where: job })).toBe(3);
    await runDueJobs(new Date());
    expect(await prisma.task.count({ where: { contentHash: null } })).toBe(0);
    for (const { page } of [one, two, empty]) expect(await page()).toBeNull();
  });

  it('go in slices that end, also when tasks share a place in the queue', async () => {
    const { project } = await setup();
    await createTasks(
      project.id,
      Array.from({ length: 7 }, (_, i) => ({ text: `t${i}` })),
    );
    await prisma.task.updateMany({ data: { position: 1 } });
    const { prefix } = contentHasher(projectSchema(project))!;
    let after: { position: number; id: string } | null = { position: -1, id: '' };
    let slices = 0;
    while (after && slices < 10) {
      after = await hashSlice(project.id, prefix, after, 3);
      slices += 1;
    }
    expect(slices).toBe(4);
    expect(await prisma.task.count({ where: { contentHash: null } })).toBe(0);
  });

  it('get a new hash when the schema shows other fields, and keep it otherwise', async () => {
    const form = (...fields: string[]): FormSchema => ({
      kind: 'form',
      components: [
        ...fields.map((field) => ({
          id: field,
          type: 'field' as const,
          field,
          format: 'text' as const,
        })),
        { id: 'ok', type: 'yes_no', label: 'OK?', required: true },
      ],
    });
    const { project, pm, post, page } = await setup(form('question', 'answer'));
    await post(lines({ question: 'q', answer: '1' }, { question: 'q2', answer: '2' }));
    const save = async (schema: FormSchema) => {
      const now = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
      const { description, instructions, name } = now;
      const saved = await updateProject(
        project.id,
        { ...now, name, description, instructions, schema } as never,
        pm.id,
      );
      expect(saved.ok).toBe(true);
    };
    // the same fields the other way round: nothing to do
    await save(form('answer', 'question'));
    expect(await prisma.job.count({ where: job })).toBe(0);
    expect(await page()).toBeNull();

    // the answer is not shown any more: what differed only there is the same now
    await save(form('question'));
    expect(await prisma.job.count({ where: job })).toBe(1);
    expect(await page()).toEqual({ done: 0, tasks: 2 });
    // a hash of the schema before is not taken for one of now
    const row = lines({ question: 'q', answer: '1' });
    expect(locationOf(await post(row))).toContain('/batches/');
    await runDueJobs(new Date());
    expect(await page()).toBeNull();
    expect(question(await post(lines({ question: 'Q' })))).toMatchObject({ inProject: 1 });

    // a job for a schema that is no longer the project's leaves the tasks alone
    const before = await prisma.task.findMany({ select: { id: true, contentHash: true } });
    const old = contentHasher(form('question', 'answer'))!.prefix;
    expect(await hashSlice(project.id, old, { position: -1, id: '' })).toBeNull();
    expect(await prisma.task.findMany({ select: { id: true, contentHash: true } })).toEqual(before);
  });

  it('cannot be compared when the form shows nothing of the row, and then nothing is said', async () => {
    const { project, post, page } = await setup({
      kind: 'form',
      components: [{ id: 'ok', type: 'yes_no', label: 'OK?', required: true }],
    });
    await post(lines({ note: 'a' }, { note: 'a' }));
    expect(await page()).toBeNull();
    expect(await startTaskHashes(prisma, project.id, projectSchema(project))).toBe(false);
    expect(await prisma.task.count()).toBe(2);
  });
});

describe('the api', () => {
  beforeEach(resetDb);

  it('takes them in when nothing is said, as it always did, and says how many', async () => {
    const { project, send } = await setup();
    await send(texts('one', 'two'));
    const again = await send(texts('one', 'three', 'three'));
    expect(again).toMatchObject({
      status: 201,
      json: {
        batch: { tasks: 3 },
        repeated: false,
        duplicates: { rows: 3, inProject: 1, inFile: 1, leftOut: 0, complete: true, unit: 'line' },
      },
    });
    expect(await stored(project.id)).toEqual(['one', 'two', 'one', 'three', 'three']);
    expect(await send(texts('one'), '?duplicates=import')).toMatchObject({ status: 201 });
  });

  it('leaves them out, or stops, when told to', async () => {
    const { project, send } = await setup();
    await send(texts('one', 'two'));
    const stopped = await send(texts('one', 'three'), '?duplicates=stop');
    expect(stopped).toMatchObject({
      status: 409,
      json: {
        error: '1 row is in the project already. Nothing was imported.',
        errors: [],
        duplicates: { inProject: 1, examples: [{ line: 1, preview: 'one' }] },
      },
    });
    expect(await prisma.batch.count()).toBe(1);
    expect(await send(texts('one', 'three'), '?duplicates=skip')).toMatchObject({
      status: 201,
      json: { batch: { tasks: 1 }, duplicates: { rows: 2, inProject: 1, leftOut: 1 } },
    });
    expect(await stored(project.id)).toEqual(['one', 'two', 'three']);
    // nothing new in the file is not a failure of the script that sent it
    expect(await send(texts('one', 'three'), '?duplicates=skip')).toMatchObject({
      status: 200,
      json: { batch: null, repeated: false, duplicates: { inProject: 2, leftOut: 2 } },
    });
    expect(await prisma.batch.count()).toBe(2);
    expect(await send(texts('four'), '?duplicates=maybe')).toMatchObject({
      status: 400,
      json: { error: 'duplicates: Use import, skip, stop' },
    });
  });

  it('answers a repeated key with the batch and counts of the first time', async () => {
    const { send } = await setup();
    await send(texts('one'));
    const upload = () => send(texts('one', 'two'), '?duplicates=skip', { 'Idempotency-Key': 'k' });
    const results = await Promise.all([upload(), upload()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
    for (const { json } of [...results, await upload()]) {
      expect(json).toMatchObject({
        batch: { tasks: 1 },
        duplicates: { rows: 2, inProject: 1, inFile: 0, leftOut: 1 },
      });
    }
    expect(await prisma.batch.count()).toBe(2);
  });

  it('compares no test', async () => {
    const { send } = await setup();
    const test = lines({ text: 'one', _gold: 'positive' });
    await send(test, '?qualification=1');
    expect(await send(test, '?qualification=1&duplicates=stop')).toMatchObject({
      status: 201,
      json: { duplicates: null },
    });
  });
});

describe('createBatch', () => {
  beforeEach(resetDb);

  it('takes duplicates in when its caller says nothing about them', async () => {
    const { project, pm } = await setup();
    const write = (): Promise<CreateBatchResult> =>
      createBatch(project.id, {
        name: 'b',
        format: 'JSONL',
        rows: [{ line: 1, externalId: null, data: { text: 'one' } }],
        schema: projectSchema(project),
        actorId: pm.id,
      });
    await write();
    expect(await write()).toMatchObject({ ok: true, tasks: 1, duplicates: { inProject: 1 } });
  });
});
