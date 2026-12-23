import { readFileSync } from 'node:fs';

import type { ApiScope, Role } from '@prisma/client';
import { beforeEach, describe, expect, it } from 'vitest';

import { describeActivity } from '~/domain/activity';
import { ENDPOINTS, type Endpoint } from '~/domain/api-endpoints';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';
import { createApiToken, revokeApiToken } from '~/models/api-tokens.server';
import { claimNextTask } from '~/models/queue.server';
import { action as settingsAction, loader as settingsLoader } from '~/routes/project-settings';
import { loader as qualityLoader } from '~/routes/project-quality';

import { callApi, description, seen, type CallName, type CallOptions } from './api-client';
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

const NAMES = Object.keys(ENDPOINTS) as CallName[];
const entry = (name: CallName): Endpoint => ENDPOINTS[name];
const WRITES = NAMES.filter((name) => entry(name).method !== 'GET');
/** what there was before there were scopes */
const OLD: CallName[] = ['listProjects', 'getProject', 'importBatch', 'exportLabels', 'findTasks'];

/** Newer, and open to `READ`: it could download the labels in them before. */
const VERSIONS: CallName[] = ['listVersions', 'getVersion', 'exportVersion'];

/** Newer too: it could count the tasks in an export of the batch by their status before. */
const PROGRESS: CallName[] = ['getBatch'];

const SCHEMA = {
  kind: 'text_classification',
  textField: 'text',
  labels: ['positive', 'negative'],
  multiple: false,
} as const;

async function tokenFor(orgId: string, userId: string, scopes: ApiScope[], name = 'pipeline') {
  return createApiToken(orgId, userId, { name, scopes, expiresInDays: null });
}

async function setup(role: Role = 'PROJECT_MANAGER') {
  const org = await createOrg();
  const person = await createMember(org.id, role, { name: 'Pat' });
  const ann = await createMember(org.id, 'ANNOTATOR', { name: 'Ann' });
  const project = await createTestProject(org.id, { name: 'Sentiment', schema: SCHEMA });
  await addToProject(project.id, person, ann);
  const tasks = await createTasks(project.id, [{ text: 'a' }, { text: 'b' }, { text: 'c' }]);
  // an empty one is enough: the files have their own tests
  await prisma.datasetVersion.create({
    data: {
      projectId: project.id,
      number: 1,
      name: 'First',
      projectName: project.name,
      schema: SCHEMA,
      shares: { train: 80, validation: 10, test: 10 },
      state: 'READY',
      takenAt: new Date(),
      requestKey: 'first',
      createdById: person.id,
      createdByName: 'Pat',
    },
  });
  const { token, id } = await tokenFor(org.id, person.id, ['READ', 'IMPORT', 'MANAGE']);
  return { org, person, ann, project, tasks, batchId: tasks[0].batchId, token, tokenId: id };
}
type Setup = Awaited<ReturnType<typeof setup>>;

async function etagOf(s: Setup): Promise<string> {
  const read = await callApi('getSettings', {
    token: s.token,
    params: { projectId: s.project.id },
  });
  return read.headers.get('ETag') ?? '';
}

/** One request per call that works. A new call does not compile until it has one. */
const WORKING: Record<CallName, (s: Setup, etag: string) => CallOptions> = {
  listProjects: () => ({}),
  projectNumbers: () => ({}),
  createProject: () => ({ body: { name: 'From a script', schema: SCHEMA } }),
  getProject: (s) => ({ params: { projectId: s.project.id } }),
  getSettings: (s) => ({ params: { projectId: s.project.id } }),
  changeSettings: (s, etag) => ({
    params: { projectId: s.project.id },
    body: { overlap: 3 },
    headers: { 'If-Match': etag },
  }),
  setStatus: (s) => ({ params: { projectId: s.project.id }, body: { status: 'PAUSED' } }),
  listPeople: (s) => ({ params: { projectId: s.project.id } }),
  listBatches: (s) => ({ params: { projectId: s.project.id } }),
  importBatch: (s) => ({
    params: { projectId: s.project.id },
    body: 'text\nhello\n',
    headers: { 'Content-Type': 'text/csv' },
  }),
  getBatch: (s) => ({ params: { projectId: s.project.id, batchId: s.batchId } }),
  changeBatch: (s) => ({
    params: { projectId: s.project.id, batchId: s.batchId },
    body: { priority: 5, paused: true },
  }),
  listUnsuggested: (s) => ({ params: { projectId: s.project.id, batchId: s.batchId } }),
  handInSuggestions: (s) => ({
    params: { projectId: s.project.id, batchId: s.batchId },
    body: { suggestions: [{ id: s.tasks[1].id, answer: 'negative' }] },
  }),
  setGold: (s) => ({
    params: { projectId: s.project.id },
    body: { reason: 'checked twice', answers: [{ externalId: 't1', answer: 'positive' }] },
  }),
  exportLabels: (s) => ({ params: { projectId: s.project.id }, query: '?scope=all' }),
  listVersions: (s) => ({ params: { projectId: s.project.id } }),
  getVersion: (s) => ({ params: { projectId: s.project.id, number: '1' } }),
  exportVersion: (s) => ({ params: { projectId: s.project.id, number: '1' } }),
  findTasks: (s) => ({ params: { projectId: s.project.id }, query: '?externalId=t1' }),
};

/** Everything a call could change, to show that a refused one changed nothing. */
async function standing() {
  const [projects, batches, tasks, activity, answers] = await Promise.all([
    prisma.project.findMany({ orderBy: { id: 'asc' } }),
    prisma.batch.findMany({ orderBy: { id: 'asc' } }),
    prisma.task.findMany({ orderBy: { id: 'asc' } }),
    prisma.activity.count(),
    prisma.apiAnswer.count(),
  ]);
  return JSON.stringify({ projects, batches, tasks, activity, answers });
}

describe('who may call what', () => {
  beforeEach(resetDb);

  it.each(NAMES)(
    '%s answers a token with its scope and refuses one with the others',
    async (name) => {
      const s = await setup();
      const etag = await etagOf(s);
      const { scope } = entry(name);
      const others = (['READ', 'IMPORT', 'MANAGE'] as const).filter((other) => other !== scope);
      const wrong = await tokenFor(s.org.id, s.person.id, others);
      const right = await tokenFor(s.org.id, s.person.id, [scope]);
      const before = await standing();
      const refused = await callApi(name, { ...WORKING[name](s, etag), token: wrong.token });
      expect(refused.status).toBe(403);
      expect(refused.json.error).toContain('This call needs the scope');
      expect(await standing()).toBe(before);

      const done = await callApi(name, { ...WORKING[name](s, etag), token: right.token });
      expect(done.status).toBe(entry(name).creates ? 201 : 200);
    },
  );

  it('gives tokens from before there were scopes no call they did not have', () => {
    const known = [...OLD, ...VERSIONS, ...PROGRESS];
    for (const name of NAMES) {
      expect(entry(name).scope === 'MANAGE', name).toBe(!known.includes(name));
    }
  });

  it('left tokens from before as they were: reading, and the import where they could write', async () => {
    const org = await createOrg();
    const person = await createMember(org.id, 'ADMIN');
    for (const readOnly of [true, false]) {
      const { id } = await tokenFor(org.id, person.id, ['READ'], String(readOnly));
      await prisma.apiToken.update({ where: { id }, data: { readOnly } });
    }
    const migration = new URL(
      '../../prisma/migrations/20261223000072_api_write/migration.sql',
      import.meta.url,
    );
    const [backfill] = /^UPDATE "ApiToken" [^;]+/m.exec(readFileSync(migration, 'utf8'))!;
    await prisma.$executeRawUnsafe(backfill);
    const stored = await prisma.apiToken.findMany({ select: { name: true, scopes: true } });
    expect(stored).toHaveLength(2);
    expect(stored).toContainEqual({ name: 'true', scopes: ['READ'] });
    expect(stored).toContainEqual({ name: 'false', scopes: ['READ', 'IMPORT'] });
  });

  it.each(NAMES)('%s gives a token of another organisation nothing of this one', async (name) => {
    const s = await setup();
    const etag = await etagOf(s);
    const elsewhere = await createOrg('Elsewhere');
    const boss = await createMember(elsewhere.id, 'ADMIN');
    const theirs = await tokenFor(elsewhere.id, boss.id, ['READ', 'IMPORT', 'MANAGE']);
    const before = await standing();
    const result = await callApi(name, { ...WORKING[name](s, etag), token: theirs.token });
    if (name === 'listProjects' || name === 'projectNumbers') {
      expect(result.json).toEqual({ projects: [] });
    } else if (name === 'createProject') {
      const { id } = result.json.project as { id: string };
      const made = await prisma.project.findUniqueOrThrow({ where: { id } });
      expect(made.orgId).toBe(elsewhere.id);
    } else {
      expect(result).toMatchObject({ status: 404, json: { error: 'Project not found' } });
      expect(await standing()).toBe(before);
    }
  });

  it.each(NAMES)('%s refuses a revoked token', async (name) => {
    const s = await setup();
    const etag = await etagOf(s);
    await revokeApiToken(s.org.id, s.person.id, s.tokenId);
    const before = await standing();
    const result = await callApi(name, { ...WORKING[name](s, etag), token: s.token });
    expect(result.status).toBe(401);
    expect(await standing()).toBe(before);
  });

  // what the pages show the lower role, and nothing it could do before
  it.each(NAMES)('%s goes by the role as it is now', async (name) => {
    const s = await setup();
    const etag = await etagOf(s);
    const stillThere: CallName[] = ['listProjects', 'getProject'];
    for (const role of ['REVIEWER', 'ANNOTATOR'] as const) {
      await prisma.membership.updateMany({ where: { userId: s.person.id }, data: { role } });
      const before = await standing();
      const result = await callApi(name, { ...WORKING[name](s, etag), token: s.token });
      const allowed = stillThere.includes(name) || (name === 'findTasks' && role === 'REVIEWER');
      expect(result.status, role).toBe(allowed ? 200 : 403);
      expect(await standing()).toBe(before);
    }
  });

  it('gives no earlier answer out once the role was lowered', async () => {
    const s = await setup();
    const headers = { 'Idempotency-Key': 'k' };
    const body = { name: 'Secret plans', schema: SCHEMA };
    expect((await callApi('createProject', { token: s.token, body, headers })).status).toBe(201);
    await prisma.membership.updateMany({
      where: { userId: s.person.id },
      data: { role: 'ANNOTATOR' },
    });
    const again = await callApi('createProject', { token: s.token, body, headers });
    expect(again.status).toBe(403);
    expect(again.text).not.toContain('Secret plans');
  });

  it('counts every call of a token together', async () => {
    const s = await setup();
    const params = { projectId: s.project.id };
    for (let i = 0; i < 120; i++) {
      await callApi('listBatches', { token: s.token, params, method: 'GET' });
    }
    const over = await callApi('setStatus', { token: s.token, params, body: { status: 'PAUSED' } });
    expect(over.status).toBe(429);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } })).status).toBe(
      'ACTIVE',
    );
  });
});

describe('writes', () => {
  beforeEach(resetDb);

  it.each(WRITES)('%s names the token in the audit trail', async (name) => {
    const s = await setup();
    const etag = await etagOf(s);
    const before = new Set((await prisma.activity.findMany()).map((a) => a.id));
    await callApi(name, { ...WORKING[name](s, etag), token: s.token });
    const entries = (await prisma.activity.findMany()).filter((a) => !before.has(a.id));
    expect(entries.length).toBeGreaterThan(0);
    for (const { action, detail, actorId } of entries) {
      expect(actorId).toBe(s.person.id);
      expect(detail).toMatchObject({ apiToken: { id: s.tokenId, name: 'pipeline' } });
      const said = describeActivity(action, detail);
      expect(said).toMatch(/through the API with the token “pipeline”$/);
      expect(said.match(/through the API/g)).toHaveLength(1);
      expect(said).not.toContain('undefined');
    }
  });

  it.each(WRITES)('%s is done once for one Idempotency-Key', async (name) => {
    const s = await setup();
    const etag = await etagOf(s);
    const working = WORKING[name](s, etag);
    const send = (body = working.body) =>
      callApi(name, {
        ...working,
        body,
        token: s.token,
        headers: { ...working.headers, 'Idempotency-Key': 'monday' },
      });
    const [a, b] = await Promise.all([send(), send()]);
    const after = await standing();
    const third = await send();
    // two at once, or one after the other: one change, one answer
    expect([a.json.repeated, b.json.repeated].sort()).toEqual([false, true]);
    expect(third).toMatchObject({ status: 200, json: { repeated: true } });
    const { repeated: _, ...said } = (a.json.repeated ? b : a).json;
    expect(third.json).toEqual({ ...said, repeated: true });
    expect(third.headers.get('ETag')).toBe((a.json.repeated ? b : a).headers.get('ETag'));
    expect(await standing()).toBe(after);

    const other = name === 'importBatch' ? 'text\nother\n' : { ...(working.body as object) };
    if (typeof other !== 'string') {
      Object.assign(other, name === 'setStatus' ? { status: 'ARCHIVED' } : {});
      if (name === 'createProject' || name === 'changeSettings') {
        Object.assign(other, { name: 'Another name' });
      }
      if (name === 'changeBatch') Object.assign(other, { priority: 6 });
      if (name === 'setGold') Object.assign(other, { reason: 'another' });
      if (name === 'handInSuggestions') {
        Object.assign(other, { suggestions: [{ id: s.tasks[2].id, answer: 'negative' }] });
      }
    }
    expect((await send(other)).status).toBe(422);
    expect(await standing()).toBe(after);
  });

  it('keep a key free when the request is refused, and tokens apart', async () => {
    const s = await setup();
    const headers = { 'Idempotency-Key': 'k' };
    const send = (token: string, name: string) =>
      callApi('createProject', { token, headers, body: { name, schema: SCHEMA } });
    expect((await send(s.token, 'no')).status).toBe(400);
    expect((await send(s.token, 'Right now')).status).toBe(201);
    const second = await tokenFor(s.org.id, s.person.id, ['MANAGE'], 'another');
    expect((await send(second.token, 'Its own')).status).toBe(201);
    for (const bad of [' ', 'x'.repeat(201)]) {
      const options = { token: s.token, body: { name: 'Name', schema: SCHEMA } };
      const refused = await callApi('createProject', {
        ...options,
        headers: { 'Idempotency-Key': bad },
      });
      expect(refused.status).toBe(400);
    }
  });

  it('forget answers after thirty days', async () => {
    const s = await setup();
    const send = () =>
      callApi('createProject', {
        token: s.token,
        headers: { 'Idempotency-Key': 'k' },
        body: { name: 'Monthly', schema: SCHEMA },
      });
    await send();
    await prisma.apiAnswer.updateMany({
      data: { createdAt: new Date(Date.now() - 31 * 24 * 60 * 60_000) },
    });
    // still known until another write clears it away, and then a new request
    expect((await send()).json.repeated).toBe(true);
    await callApi('createProject', {
      token: s.token,
      headers: { 'Idempotency-Key': 'other' },
      body: { name: 'Something', schema: SCHEMA },
    });
    expect((await send()).json.repeated).toBe(false);
  });

  it.each(WRITES.filter((name) => name !== 'importBatch'))(
    '%s refuses a body that is not JSON, holds something unknown or is too large',
    async (name) => {
      const s = await setup();
      const etag = await etagOf(s);
      const working = WORKING[name](s, etag);
      const send = (body: unknown) => callApi(name, { ...working, body, token: s.token });
      const before = await standing();
      expect((await send('{"name":')).status).toBe(400);
      expect((await send('null')).status).toBe(400);
      expect((await send({})).status).toBe(name === 'changeSettings' ? 200 : 400);
      const unknown = await send({ ...(working.body as object), overlaps: 2 });
      expect(unknown.status).toBe(400);
      expect(unknown.json.error).toContain('overlaps');
      expect((await send(`"${'x'.repeat(5 * 1024 * 1024)}"`)).status).toBe(413);
      if (name !== 'changeSettings') expect(await standing()).toBe(before);
    },
  );
});

describe('projects', () => {
  beforeEach(resetDb);

  it('are made as an empty form makes them, and then launched', async () => {
    const s = await setup();
    const made = await callApi('createProject', {
      token: s.token,
      body: { name: 'From a script', schema: SCHEMA, rateCents: 12, instructions: 'Read it.' },
    });
    const { id } = made.json.project as { id: string };
    expect(made.headers.get('Location')).toBe(`/api/v1/projects/${id}`);
    expect(made.json).toMatchObject({
      project: { status: 'DRAFT', kind: 'TEXT_CLASSIFICATION' },
      settings: { overlap: 1, reviewRequired: true, rateCents: 12, payMode: 'PER_TASK' },
    });
    // the first version of the instructions comes with it, as from the page
    expect(await prisma.instructionVersion.count({ where: { projectId: id } })).toBe(1);
    const params = { projectId: id };
    // the ETag it came with is the one its settings have
    expect((await callApi('getSettings', { token: s.token, params })).headers.get('ETag')).toBe(
      made.headers.get('ETag'),
    );
    const set = (status: string) =>
      callApi('setStatus', { token: s.token, params, body: { status } });
    expect((await set('PAUSED')).status).toBe(409);
    expect((await set('ACTIVE')).json).toMatchObject({ status: 'ACTIVE', changed: true });
    expect((await set('ACTIVE')).json).toMatchObject({ status: 'ACTIVE', changed: false });
    expect((await set('DRAFT')).status).toBe(400);
  });

  it('are refused with the limits of the form, and numbers have to be numbers', async () => {
    const s = await setup();
    const wrong = await callApi('createProject', {
      token: s.token,
      body: {
        name: 'ab',
        schema: { kind: 'text_classification', textField: 'text', labels: ['one'] },
        overlap: 11,
        timeLimitMinutes: '30',
        agreementThreshold: 0.755,
        reviewSamplePercent: null,
      },
    });
    expect(wrong.status).toBe(400);
    const paths = (wrong.json.errors as Array<{ path: string }>).map((e) => e.path).sort();
    expect(paths).toEqual([
      'agreementThreshold',
      'name',
      'overlap',
      'reviewSamplePercent',
      'schema.labels',
      'timeLimitMinutes',
    ]);
    expect(await prisma.project.count()).toBe(1);
  });

  it('are changed only where the request says so, from the settings it read', async () => {
    const s = await setup();
    const params = { projectId: s.project.id };
    const etag = await etagOf(s);
    const change = (body: object, match: string | null) =>
      callApi('changeSettings', {
        token: s.token,
        params,
        body,
        headers: match === null ? {} : { 'If-Match': match },
      });
    expect((await change({ overlap: 2 }, null)).status).toBe(428);
    const first = await change({ overlap: 2, instructions: 'New text' }, etag);
    expect(first.json).toMatchObject({
      settings: { overlap: 2, instructions: 'New text', name: 'Sentiment', timeLimitMinutes: 30 },
      changed: ['overlap', 'instructions'],
      warnings: [],
    });
    // what it read is not there any more
    const late = await change({ overlap: 5 }, etag);
    expect(late.status).toBe(412);
    // and with what is there now, as a proxy may have rewritten it
    const next = first.headers.get('ETag')!;
    expect((await change({ overlap: 5 }, `W/${next}`)).status).toBe(200);
    expect(await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } })).toMatchObject({
      overlap: 5,
      instructions: 'New text',
    });
  });

  it('let one of two changes at once through', async () => {
    const s = await setup();
    const etag = await etagOf(s);
    const change = (body: object) =>
      callApi('changeSettings', {
        token: s.token,
        params: { projectId: s.project.id },
        body,
        headers: { 'If-Match': etag },
      });
    const both = await Promise.all([change({ overlap: 4 }), change({ timeLimitMinutes: 99 })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 412]);
    const stored = await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } });
    expect([stored.overlap === 4, stored.timeLimitMinutes === 99].filter(Boolean)).toHaveLength(1);
  });

  it('do not overwrite the page, nor the page them', async () => {
    const s = await setup();
    const params = { projectId: s.project.id };
    const cookie = await cookieFor(s.person, s.org.id);
    const open = async () => {
      const page = payload<{ project: Record<string, unknown>; version: string }>(
        await run(settingsLoader, makeRequest('/settings', { cookie }), params),
      );
      const { project, version } = page;
      return (over: Record<string, string>) =>
        run(
          settingsAction,
          makeRequest('/settings', {
            cookie,
            form: {
              name: String(project.name),
              instructions: String(project.instructions),
              schema: String(project.schema),
              overlap: String(project.overlap),
              timeLimitMinutes: String(project.timeLimitMinutes),
              reviewRequired: 'on',
              reviewSamplePercent: String(project.reviewSamplePercent),
              disputeWindowDays: String(project.disputeWindowDays),
              goldFeedback: 'on',
              qualificationPassPercent: String(project.qualificationPassPercent),
              maxExtraAnnotators: String(project.maxExtraAnnotators),
              rate: String(project.rate),
              version,
              ...over,
            },
          }),
          params,
        );
    };
    const etag = await etagOf(s);
    const save = await open();
    expect(payload(await save({ name: 'By the page' }))).toMatchObject({ saved: true });
    const change = { token: s.token, params, body: { overlap: 2 } };
    expect(
      (await callApi('changeSettings', { ...change, headers: { 'If-Match': etag } })).status,
    ).toBe(412);

    // the other way round: the page was open while the API saved
    const stale = await open();
    const fresh = await etagOf(s);
    await callApi('changeSettings', { ...change, headers: { 'If-Match': fresh } });
    const refused = await stale({ name: 'Old page' });
    expect(statusOf(refused)).toBe(409);
    const now = async () => prisma.project.findUniqueOrThrow({ where: { id: s.project.id } });
    expect(await now()).toMatchObject({ name: 'By the page', overlap: 2 });
    // it was said; a second press means it
    const { changedTo } = payload<{ changedTo: string }>(refused);
    expect(payload(await stale({ name: 'Old page', version: changedTo }))).toMatchObject({
      saved: true,
    });
    expect(await now()).toMatchObject({ name: 'Old page', overlap: 1 });
  });

  it('keep a schema that stored work needs, as the form does', async () => {
    const s = await setup();
    await submitWork(s.project, s.ann.id, { labels: ['positive'] });
    const change = async (labels: string[]) =>
      callApi('changeSettings', {
        token: s.token,
        params: { projectId: s.project.id },
        body: { schema: { ...SCHEMA, labels }, overlap: 2 },
        headers: { 'If-Match': await etagOf(s) },
      });
    const refused = await change(['negative', 'neutral']);
    expect(refused.status).toBe(409);
    expect(refused.json.error).toContain('positive');
    const kept = await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } });
    expect(kept).toMatchObject({ overlap: 1, schema: SCHEMA });

    const added = await change(['positive', 'negative', 'neutral']);
    expect(added.json).toMatchObject({ changed: ['overlap', 'schema'] });
    expect(added.json.warnings).toEqual([]);
  });

  it('say what a change leaves behind, as the form does', async () => {
    const s = await setup();
    const rubric = SCHEMA_TEMPLATES.pairwise;
    if (rubric.kind !== 'pairwise') throw new Error('not a rubric');
    const compared = await createTestProject(s.org.id, { name: 'Compared', schema: rubric });
    await createTasks(compared.id, [{ prompt: 'p', response_a: 'a', response_b: 'b' }]);
    await addToProject(compared.id, s.ann);
    const scores = Object.fromEntries(rubric.dimensions.map((d) => [d.key, 3]));
    await submitWork(compared, s.ann.id, {
      preference: 'A',
      scores: { a: scores, b: scores },
      rationale: 'A is clearer and more complete.',
    });
    const params = { projectId: compared.id };
    const read = await callApi('getSettings', { token: s.token, params });
    const removed = await callApi('changeSettings', {
      token: s.token,
      params,
      body: { schema: { ...rubric, dimensions: rubric.dimensions.slice(0, -1) } },
      headers: { 'If-Match': read.headers.get('ETag') ?? '' },
    });
    expect(removed.json).toMatchObject({
      changed: ['schema'],
      warnings: [expect.stringContaining('leaves its scores')],
    });
  });

  it('tell people about new instructions, and make them confirm when asked', async () => {
    const s = await setup();
    await callApi('changeSettings', {
      token: s.token,
      params: { projectId: s.project.id },
      body: {
        instructions: 'All different now',
        instructionsNote: 'Sarcasm is negative',
        instructionsConfirm: true,
      },
      headers: { 'If-Match': await etagOf(s) },
    });
    const version = await prisma.instructionVersion.findFirstOrThrow({
      where: { projectId: s.project.id },
      orderBy: { number: 'desc' },
    });
    expect(version).toMatchObject({ note: 'Sarcasm is negative', mustConfirm: true });
    expect(await prisma.notification.count({ where: { userId: s.ann.id } })).toBe(1);
    const claim = await claimNextTask(
      await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } }),
      s.ann.id,
    );
    expect(claim).toMatchObject({ ok: false, reason: 'instructions' });
  });
});

describe('batches', () => {
  beforeEach(resetDb);

  it('are listed, paused, resumed and prioritised', async () => {
    const s = await setup();
    const params = { projectId: s.project.id, batchId: s.batchId };
    const change = (body: object) => callApi('changeBatch', { token: s.token, params, body });
    const both = await change({ priority: 7, paused: true });
    expect(both.json).toMatchObject({ batch: { priority: 7 }, changed: true });
    expect((both.json.batch as { pausedAt: string }).pausedAt).not.toBeNull();
    expect((await claimNextTask(s.project, s.ann.id)).ok).toBe(false);
    expect((await change({ priority: 7 })).json).toMatchObject({ changed: false });
    const list = await callApi('listBatches', { token: s.token, params });
    expect(list.json.batches).toMatchObject([{ id: s.batchId, priority: 7, tasks: 3, gold: 0 }]);
    expect((await change({ paused: false })).json).toMatchObject({
      batch: { pausedAt: null, priority: 7 },
      changed: true,
    });
    expect((await claimNextTask(s.project, s.ann.id)).ok).toBe(true);
    const actions = await prisma.activity.findMany({ where: { projectId: s.project.id } });
    expect(actions.map((a) => a.action).sort()).toEqual([
      'batch.paused',
      'batch.priority',
      'batch.resumed',
    ]);
    expect((await change({ priority: 101 })).status).toBe(400);
  });

  it('say how far they are without the gold tasks in them', async () => {
    const s = await setup();
    const params = { projectId: s.project.id, batchId: s.batchId };
    const read = async () => (await callApi('getBatch', { token: s.token, params })).json;
    const change = (id: string, data: object) => prisma.task.update({ where: { id }, data });
    expect(await read()).toEqual({
      batch: { id: s.batchId, name: expect.any(String), tasks: 3, complete: 0, adjudication: 0 },
    });
    await change(s.tasks[0].id, { isGold: true, goldAnswer: { labels: ['positive'] } });
    await change(s.tasks[1].id, { status: 'COMPLETE' });
    await change(s.tasks[2].id, { status: 'ADJUDICATION' });
    expect(await read()).toMatchObject({ batch: { tasks: 2, complete: 1, adjudication: 1 } });
  });

  it('of another project are not there', async () => {
    const s = await setup();
    const other = await createTestProject(s.org.id, { name: 'Other' });
    const [task] = await createTasks(other.id, [{ text: 'x' }]);
    const params = { projectId: s.project.id, batchId: task.batchId };
    const call = (name: CallName, body?: object) => callApi(name, { token: s.token, params, body });
    expect((await call('changeBatch', { paused: true })).status).toBe(404);
    expect((await call('listUnsuggested')).status).toBe(404);
    expect((await call('getBatch')).status).toBe(404);
    const suggestions = [{ id: task.id, answer: 'positive' }];
    expect((await call('handInSuggestions', { suggestions })).status).toBe(404);
    // nor a task of it, in a batch of this one
    const mixed = await callApi('handInSuggestions', {
      token: s.token,
      params: { projectId: s.project.id, batchId: s.batchId },
      body: { suggestions },
    });
    expect(mixed).toMatchObject({ status: 400, json: { errors: [{ path: 'suggestions.0' }] } });
    const gold = await callApi('setGold', {
      token: s.token,
      params,
      body: { reason: 'r', answers: suggestions },
    });
    expect(gold.status).toBe(400);
  });
});

describe('gold answers', () => {
  beforeEach(resetDb);

  const setGold = (s: Setup, answers: object[], reason = 'checked twice') =>
    callApi('setGold', {
      token: s.token,
      params: { projectId: s.project.id },
      body: { reason, answers },
    });
  const task = (id: string) => prisma.task.findUniqueOrThrow({ where: { id } });

  it('make a gold task of a task nobody was given, with its history', async () => {
    const s = await setup();
    const made = await setGold(s, [{ externalId: 't1', answer: 'positive' }]);
    const [one] = s.tasks;
    expect(made.json.tasks).toEqual([
      { id: one.id, externalId: 't1', outcome: 'made', answersToRescore: 0 },
    ]);
    expect(await task(one.id)).toMatchObject({
      isGold: true,
      goldAnswer: { labels: ['positive'] },
      batchId: one.batchId,
      position: one.position,
    });
    expect(await prisma.goldRevision.findMany()).toMatchObject([
      { taskId: one.id, change: 'CREATED', reason: 'checked twice', changedById: s.person.id },
    ]);
    // the same again is no change, and leaves no trace
    const entries = await prisma.activity.count();
    const again = await setGold(s, [{ id: one.id, answer: { labels: ['positive'] } }]);
    expect(again.json.tasks).toMatchObject([{ outcome: 'unchanged' }]);
    expect(await prisma.activity.count()).toBe(entries);
  });

  it('change a gold task by the rules of its page, and leave its scores', async () => {
    const s = await setup();
    await setGold(s, [{ id: s.tasks[0].id, answer: 'positive' }]);
    const work = await submitWork(s.project, s.ann.id, { labels: ['positive'] });
    expect(work).toMatchObject({ taskId: s.tasks[0].id, goldScore: 1 });
    const edited = await setGold(s, [{ externalId: 't1', answer: 'negative' }], 'it was wrong');
    expect(edited.json.tasks).toMatchObject([{ outcome: 'edited', answersToRescore: 1 }]);
    expect(await prisma.goldRevision.count({ where: { change: 'EDITED' } })).toBe(1);
    expect(await prisma.assignment.findUniqueOrThrow({ where: { id: work.id } })).toMatchObject({
      goldScore: 1,
    });
  });

  it('never make a gold task of one that somebody was given, whatever became of it', async () => {
    const s = await setup();
    const claim = await claimNextTask(s.project, s.ann.id);
    if (!claim.ok) throw new Error('nothing to claim');
    const given = claim.assignment.taskId;
    for (const status of ['ACTIVE', 'SKIPPED', 'EXPIRED', 'RELEASED', 'SUBMITTED'] as const) {
      await prisma.assignment.update({
        where: { id: claim.assignment.id },
        data: { status, rateCents: 0, payMode: 'PER_TASK' },
      });
      const refused = await setGold(s, [
        { id: s.tasks[2].id, answer: 'positive' },
        { id: given, answer: 'positive' },
      ]);
      expect(refused, status).toMatchObject({
        status: 409,
        json: { errors: [{ path: 'answers.1' }] },
      });
      // all or nothing
      expect((await task(s.tasks[2].id)).isGold).toBe(false);
    }
  });

  it('wait for a claim that is on its way, and lose to it', async () => {
    const s = await setup();
    const [claim, gold] = await Promise.all([
      claimNextTask(s.project, s.ann.id),
      setGold(s, [{ id: s.tasks[0].id, answer: 'positive' }]),
    ]);
    if (!claim.ok) throw new Error('nothing to claim');
    // either it was gold when it was given, or it stayed a regular task
    const { isGold } = await task(s.tasks[0].id);
    expect(gold.status).toBe(isGold ? 200 : 409);
  });

  it('are refused where a gold task would stand out', async () => {
    const s = await setup();
    const all = s.tasks.map((t) => ({ id: t.id, answer: 'positive' }));
    const left = await setGold(s, all);
    expect(left.status).toBe(409);
    expect(left.json.error).toContain('no other open task');
    expect(await prisma.task.count({ where: { isGold: true } })).toBe(0);

    await prisma.task.update({
      where: { id: s.tasks[1].id },
      data: { suggestion: { labels: ['positive'] }, suggestionSource: 'file' },
    });
    const bare = await setGold(s, [all[0]]);
    expect(bare.status).toBe(409);
    expect(bare.json.error).toContain('suggested answer');
    // one that has a suggestion too looks like the others, and so does one the
    // draw of a language model run left without
    expect((await setGold(s, [all[1]])).status).toBe(200);
    await prisma.task.update({
      where: { id: s.tasks[2].id },
      data: {
        suggestion: { labels: ['positive'] },
        suggestionSource: 'llm',
        suggestionHeldOut: false,
      },
    });
    await prisma.task.update({
      where: { id: s.tasks[0].id },
      data: { suggestionSource: 'llm', suggestionHeldOut: true },
    });
    expect((await setGold(s, [all[0]])).status).toBe(200);
  });

  it('are checked against the schema, and every task is named once and well', async () => {
    const s = await setup();
    const invalid = await setGold(s, [
      { id: s.tasks[0].id, answer: 'positive' },
      { id: s.tasks[1].id, answer: 'lovely' },
    ]);
    expect(invalid).toMatchObject({
      status: 400,
      json: { errors: [{ path: 'answers.1.answer' }] },
    });
    expect(await prisma.task.count({ where: { isGold: true } })).toBe(0);
    await createTasks(s.project.id, [{ text: 'again' }]);
    await prisma.task.updateMany({ where: { externalId: 't4' }, data: { externalId: 't1' } });
    const named = await setGold(s, [
      { externalId: 't1', answer: 'positive' },
      { externalId: 'nobody', answer: 'positive' },
      { id: s.tasks[1].id, answer: 'positive' },
      { externalId: 't2', answer: 'positive' },
    ]);
    expect(named.status).toBe(400);
    expect((named.json.errors as Array<{ path: string }>).map((e) => e.path)).toEqual([
      'answers.0',
      'answers.1',
      'answers.3',
    ]);
    for (const answers of [
      [{ answer: 'positive' }],
      [{ id: 'a', externalId: 'b', answer: 'x' }],
      [],
    ]) {
      expect((await setGold(s, answers)).status).toBe(400);
    }
  });

  it('change a qualification question, and add nothing to an archived project', async () => {
    const s = await setup();
    await prisma.task.update({
      where: { id: s.tasks[0].id },
      data: { isQualification: true, goldAnswer: { labels: ['positive'] } },
    });
    await prisma.project.update({ where: { id: s.project.id }, data: { status: 'ARCHIVED' } });
    const edited = await setGold(s, [{ id: s.tasks[0].id, answer: 'negative' }]);
    expect(edited.json.tasks).toMatchObject([{ outcome: 'edited', answersToRescore: 0 }]);
    expect((await setGold(s, [{ id: s.tasks[1].id, answer: 'negative' }])).status).toBe(409);
  });
});

describe('suggestions', () => {
  beforeEach(resetDb);

  const at = (s: Setup) => ({
    token: s.token,
    params: { projectId: s.project.id, batchId: s.batchId },
  });
  const suggest = (s: Setup, suggestions: object[]) =>
    callApi('handInSuggestions', { ...at(s), body: { suggestions } });
  const waiting = async (s: Setup, query = '') => callApi('listUnsuggested', { ...at(s), query });
  const task = (id: string) => prisma.task.findUniqueOrThrow({ where: { id } });

  it('are stored like the predictions of a file, and replaced while nobody saw them', async () => {
    const s = await setup();
    const [a, b] = s.tasks;
    const first = await suggest(s, [
      { externalId: 't1', answer: 'negative' },
      { id: b.id, answer: { labels: ['positive'] } },
    ]);
    expect(first.json).toEqual({ written: 2, skipped: [], goldWithout: 0, repeated: false });
    expect(await task(a.id)).toMatchObject({
      suggestion: { labels: ['negative'] },
      suggestionSource: 'file',
      suggestionHeldOut: null,
      goldAnswer: null,
    });
    await suggest(s, [{ id: a.id, answer: 'positive' }]);
    expect((await task(a.id)).suggestion).toEqual({ labels: ['positive'] });
    expect((await waiting(s)).json.tasks).toMatchObject([{ id: s.tasks[2].id }]);
  });

  it('pass over a task that somebody was given, also one given back', async () => {
    const s = await setup();
    const claim = await claimNextTask(s.project, s.ann.id);
    if (!claim.ok) throw new Error('nothing to claim');
    const { taskId, id } = claim.assignment;
    for (const status of ['ACTIVE', 'SKIPPED', 'EXPIRED', 'SUBMITTED'] as const) {
      await prisma.assignment.update({
        where: { id },
        data: { status, rateCents: 0, payMode: 'PER_TASK' },
      });
      const result = await suggest(
        s,
        s.tasks.map((t) => ({ id: t.id, answer: 'negative' })),
      );
      expect(result.json).toMatchObject({ written: 2, skipped: [{ id: taskId }] });
      expect((await task(taskId)).suggestion).toBeNull();
      const listed = (await waiting(s)).json.tasks as Array<{ id: string }>;
      expect(listed.map((t) => t.id)).not.toContain(taskId);
    }
    // nothing could be written, so nothing is said to have been
    const entries = await prisma.activity.count();
    expect((await suggest(s, [{ id: taskId, answer: 'negative' }])).json.written).toBe(0);
    expect(await prisma.activity.count()).toBe(entries);
  });

  it('are all refused when one is not valid', async () => {
    const s = await setup();
    const result = await suggest(s, [
      { id: s.tasks[0].id, answer: 'negative' },
      { id: s.tasks[1].id, answer: 'lovely' },
    ]);
    expect(result).toMatchObject({
      status: 400,
      json: { errors: [{ path: 'suggestions.1.answer' }] },
    });
    expect(await prisma.task.count({ where: { suggestionSource: { not: null } } })).toBe(0);
  });

  it('stay out of a batch a language model left a share of without one', async () => {
    const s = await setup();
    await prisma.task.update({
      where: { id: s.tasks[0].id },
      data: { suggestionSource: 'llm', suggestionHeldOut: true },
    });
    const rest = [{ id: s.tasks[1].id, answer: 'negative' }];
    expect((await suggest(s, rest)).status).toBe(409);
    expect((await waiting(s)).status).toBe(409);
    // also while a run has not drawn anything yet
    await prisma.task.updateMany({ data: { suggestionSource: null, suggestionHeldOut: null } });
    await prisma.llmSuggestionRun.create({
      data: {
        projectId: s.project.id,
        batchId: s.batchId,
        model: 'm',
        guidance: '',
        holdoutPercent: 20,
        tokenLimit: 1000,
        startedById: s.person.id,
      },
    });
    expect((await suggest(s, rest)).status).toBe(409);
    expect((await task(s.tasks[1].id)).suggestion).toBeNull();
  });

  it('reach gold tasks too, which are among the others and not marked', async () => {
    const s = await setup();
    await prisma.task.update({
      where: { id: s.tasks[1].id },
      data: { isGold: true, goldAnswer: { labels: ['positive'] } },
    });
    const listed = (await waiting(s)).json.tasks as Array<Record<string, unknown>>;
    expect(listed).toHaveLength(3);
    expect(new Set(listed.map((t) => Object.keys(t).join()))).toEqual(
      new Set(['id,externalId,data']),
    );
    // while the batch hands out tasks, some with one and gold without would tell
    const some = [{ id: s.tasks[0].id, answer: 'negative' }];
    const refused = await suggest(s, some);
    expect(refused.status).toBe(409);
    expect(refused.json.error).toContain('Pause the batch');
    expect((await task(s.tasks[0].id)).suggestion).toBeNull();
    // all of them in one request are fine, and so are parts while it is paused
    const pause = (paused: boolean) => callApi('changeBatch', { ...at(s), body: { paused } });
    await pause(true);
    expect((await suggest(s, some)).json).toMatchObject({ written: 1, goldWithout: 1 });
    await pause(false);
    const all = await suggest(
      s,
      s.tasks.map((t) => ({ id: t.id, answer: 'negative' })),
    );
    expect(all.json).toMatchObject({ written: 3, goldWithout: 0 });
    // a wrong one stays: whether people fall for it is what gold shows
    expect(await task(s.tasks[1].id)).toMatchObject({
      suggestion: { labels: ['negative'] },
      goldAnswer: { labels: ['positive'] },
    });
  });

  it('are refused once gold was handed out without one', async () => {
    const s = await setup();
    await prisma.task.update({
      where: { id: s.tasks[0].id },
      data: { isGold: true, goldAnswer: { labels: ['positive'] } },
    });
    await claimNextTask(s.project, s.ann.id);
    const refused = await suggest(s, [{ id: s.tasks[1].id, answer: 'negative' }]);
    expect(refused.status).toBe(409);
    expect(refused.json.error).toContain('handed out without a suggestion');
  });

  it('leave the qualification test alone', async () => {
    const s = await setup();
    await prisma.task.updateMany({
      data: { isQualification: true, goldAnswer: { labels: ['positive'] } },
    });
    expect((await suggest(s, [{ id: s.tasks[0].id, answer: 'negative' }])).status).toBe(409);
    expect((await waiting(s)).status).toBe(409);
  });

  it('are asked for in pages', async () => {
    const s = await setup();
    const first = (await waiting(s, '?limit=2')).json as { tasks: unknown[]; next: string };
    expect(first.tasks).toHaveLength(2);
    const second = await waiting(s, `?limit=2&after=${first.next}`);
    expect(second.json).toMatchObject({ next: null });
    expect(second.json.tasks).toHaveLength(1);
    for (const query of ['?limit=0', '?limit=501', '?limit=two']) {
      expect((await waiting(s, query)).status).toBe(400);
    }
  });
});

describe('people', () => {
  beforeEach(resetDb);

  it('come with the numbers of the quality page, and reading them is recorded', async () => {
    const s = await setup();
    await submitWork(s.project, s.ann.id, { labels: ['positive'] });
    const gone = await createMember(s.org.id, 'ANNOTATOR', { name: 'Zoe' });
    await addToProject(s.project.id, gone);
    await submitWork(s.project, gone.id, { labels: ['negative'] });
    await prisma.projectMember.deleteMany({ where: { userId: gone.id } });
    await prisma.membership.deleteMany({ where: { userId: gone.id } });

    const params = { projectId: s.project.id };
    const { json, text } = await callApi('listPeople', { token: s.token, params });
    const people = json.people as Array<{ userId: string; numbers: Record<string, unknown> }>;
    expect(people).toMatchObject([
      { name: 'Ann', role: 'ANNOTATOR', member: true, numbers: { submitted: 1 } },
      { name: 'Pat', role: 'PROJECT_MANAGER', member: true, numbers: null },
      { name: 'Zoe', role: null, member: false, numbers: { submitted: 1 } },
    ]);
    const page = payload<{ annotators: Array<Record<string, unknown>> }>(
      await run(
        qualityLoader,
        makeRequest('/quality', { cookie: await cookieFor(s.person, s.org.id) }),
        params,
      ),
    );
    for (const { userId, numbers } of people) {
      if (numbers) expect(page.annotators.find((a) => a.userId === userId)).toMatchObject(numbers);
    }
    // an address is personal, and no script needs it to read numbers
    expect(text).not.toContain('@');
    const recorded = () => prisma.activity.count({ where: { action: 'export.quality' } });
    expect(await recorded()).toBe(1);
    await callApi('listPeople', { token: s.token, params, method: 'HEAD' });
    expect(await recorded()).toBe(1);
  });
});

describe('the description', () => {
  it('was compared with a success of every call, by the tests above', () => {
    const wanted = NAMES.flatMap((name) => {
      const operation = description.paths[entry(name).path][entry(name).method.toLowerCase()];
      return Object.keys(operation.responses as object)
        .filter((status) => status.startsWith('2'))
        .map((status) => `${name} ${status}`);
    });
    expect(wanted.filter((one) => !seen.has(one))).toEqual([]);
    for (const status of [400, 401, 403, 404, 409, 412, 413, 422, 428, 429]) {
      expect(
        [...seen].some((one) => one.endsWith(` ${status}`)),
        `${status}`,
      ).toBe(true);
    }
  });
});
