import { join } from 'node:path';
import { inspect } from 'node:util';

import { beforeEach, describe, expect, it } from 'vitest';

import { SCHEMA_TEMPLATES } from '~/domain/task-schema';
import { setLlmProvider, type LlmRequest } from '~/lib/llm.server';
import { openThread } from '~/models/comments.server';
import { openDispute } from '~/models/disputes.server';
import { NO_SUGGESTER } from '~/domain/llm-suggest';
import { runDueJobs } from '~/models/jobs.server';
import { saveCheckSettings } from '~/models/llm-check.server';
import { saveSuggestSettings, startRun } from '~/models/llm-suggest.server';
import { duplicateProject } from '~/models/projects.server';
import { claimNextTask } from '~/models/queue.server';
import { recordReview } from '~/models/reviews.server';
import { createTaskView } from '~/models/task-views.server';
import { action as importAction } from '~/routes/batch-new';
import { action as threadAction } from '~/routes/comment-threads';
import { loader as qualityLoader } from '~/routes/project-quality';
import { loader as resultsLoader } from '~/routes/project-results';
import { loader as exportLoader } from '~/routes/project-results-export';
import { action as settingsAction, loader as settingsLoader } from '~/routes/project-settings';
import { loader as tableLoader } from '~/routes/project-tasks';
import { loader as taskLoader } from '~/routes/task-detail';

import routes from '../../app/routes';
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

const schema = SCHEMA_TEMPLATES.pairwise;
const DIMENSIONS = schema.dimensions.map((d) => d.key);
const COLUMNS = { a: 'written_by_a', b: 'written_by_b' };

/** Names that nothing else in the app contains. */
const [FALCON, HERON, OSPREY] = ['falcon-7q', 'heron-9z', 'osprey-3x'];
/** The name of a model run (docs/architecture.md), and in its answers. */
const MODEL_RUN = 'gyrfalcon-run';
const SECRETS = [FALCON, HERON, OSPREY, COLUMNS.a, COLUMNS.b, MODEL_RUN];

const row = (a: string | null, b: string | null, more: object = {}) => ({
  [schema.promptField]: 'What is a tide?',
  [schema.responseAField]: 'The first answer.',
  [schema.responseBField]: 'The second answer.',
  ...(a === null ? {} : { [COLUMNS.a]: a }),
  ...(b === null ? {} : { [COLUMNS.b]: b }),
  ...more,
});
const answer = (preference: 'A' | 'B' | 'tie', a = 4, b = 2) => ({
  preference,
  scores: {
    a: Object.fromEntries(DIMENSIONS.map((key) => [key, a])),
    b: Object.fromEntries(DIMENSIONS.map((key) => [key, b])),
  },
  rationale: 'The first one says more.',
});

type Person = { id: string };
type Role = 'ADMIN' | 'PROJECT_MANAGER' | 'REVIEWER' | 'ANNOTATOR';

async function setup(columns: typeof COLUMNS | null = COLUMNS) {
  const org = await createOrg();
  const project = await createTestProject(org.id, { name: 'Tides', schema, overlap: 3 });
  if (columns) {
    await prisma.project.update({ where: { id: project.id }, data: { modelColumns: columns } });
  }
  const people = {} as Record<Role, Person>;
  for (const role of ['ADMIN', 'PROJECT_MANAGER', 'REVIEWER', 'ANNOTATOR'] as const) {
    people[role] = await createMember(org.id, role);
    await addToProject(project.id, people[role]);
  }
  const cookie = async (person: Person) => cookieFor(person, org.id);
  const current = async (person: Person) => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: person.id } });
    const membership = await prisma.membership.findFirstOrThrow({ where: { userId: person.id } });
    return { user, membership };
  };
  return {
    org,
    project,
    people,
    cookie,
    current,
    fresh: () => prisma.project.findUniqueOrThrow({ where: { id: project.id } }),
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;

/** An answer as it is stored after everything: no queue, no claim. */
function submission(
  projectId: string,
  taskId: string,
  userId: string,
  given: object,
  reviewStatus: 'APPROVED' | 'FIXED' | 'NOT_REQUIRED' | 'PENDING' | 'SENT_BACK' = 'APPROVED',
) {
  const at = new Date(Date.now() - 3_600_000);
  return prisma.assignment.create({
    data: {
      projectId,
      taskId,
      userId,
      status: 'SUBMITTED',
      claimedAt: at,
      expiresAt: new Date(at.getTime() + 1_800_000),
      submittedAt: at,
      answer: given,
      activeSeconds: 60,
      reviewStatus,
      rateCents: 0,
      payMode: 'PER_TASK',
      payableAt: ['PENDING', 'SENT_BACK'].includes(reviewStatus) ? null : at,
    },
  });
}

const settings = async (s: Setup, form: Record<string, string>, who: Role = 'PROJECT_MANAGER') =>
  run(
    settingsAction,
    makeRequest(`/projects/${s.project.id}/settings`, {
      cookie: await s.cookie(s.people[who]),
      form,
    }),
    { projectId: s.project.id },
  );
const name = (s: Setup, a: string, b: string, who?: Role) =>
  settings(s, { intent: 'model-columns', modelA: a, modelB: b }, who);

type Page = {
  found: {
    results: {
      answers: number;
      tasks: number;
      unnamed: number;
      pairs: unknown[];
      scores: Array<{ model: string; means: Record<string, { mean: number }> }>;
    };
  } | null;
  fields: string[];
  values: string[];
};
async function results(s: Setup, query = '', who: Role = 'PROJECT_MANAGER') {
  const result = await run(
    resultsLoader,
    makeRequest(`/projects/${s.project.id}/results${query}`, {
      cookie: await s.cookie(s.people[who]),
    }),
    { projectId: s.project.id },
  );
  return { status: statusOf(result), page: payload<Page>(result) };
}
async function csv(s: Setup, query = '', who: Role = 'PROJECT_MANAGER') {
  const result = (await run(
    exportLoader,
    makeRequest(`/projects/${s.project.id}/results.csv${query}`, {
      cookie: await s.cookie(s.people[who]),
    }),
    { projectId: s.project.id },
  )) as Response;
  return { status: result.status, lines: (await result.text()).trim().split(/\r?\n/) };
}

beforeEach(resetDb);

describe('naming the columns in the settings', () => {
  it('saves, says so in the audit trail once, and takes the names away again', async () => {
    const s = await setup(null);
    await createTasks(s.project.id, [row(FALCON, HERON, { topic: 'code' })]);
    const page = payload<{ modelColumns: object }>(
      await run(
        settingsLoader,
        makeRequest(`/projects/${s.project.id}/settings`, {
          cookie: await s.cookie(s.people.PROJECT_MANAGER),
        }),
        { projectId: s.project.id },
      ),
    );
    expect(page.modelColumns).toEqual({
      saved: null,
      fields: ['topic', COLUMNS.a, COLUMNS.b],
    });
    expect(statusOf(await name(s, COLUMNS.a, ` ${COLUMNS.b} `))).toBe(302);
    expect((await s.fresh()).modelColumns).toEqual(COLUMNS);
    await name(s, COLUMNS.a, COLUMNS.b);
    await name(s, '', '');
    expect((await s.fresh()).modelColumns).toBeNull();
    const trail = await prisma.activity.findMany({
      where: { action: 'project.model_columns' },
      orderBy: { id: 'asc' },
    });
    expect(trail.map((entry) => entry.detail)).toEqual(
      expect.arrayContaining([
        { from: null, to: COLUMNS },
        { from: COLUMNS, to: null },
      ]),
    );
    expect(trail).toHaveLength(2);
  });

  it('is for managers, and refuses a column that annotators read', async () => {
    const s = await setup(null);
    expect(statusOf(await name(s, 'x', 'y', 'REVIEWER'))).toBe(403);
    const refused = await name(s, schema.promptField, 'y');
    expect(statusOf(refused)).toBe(400);
    expect(payload(refused)).toMatchObject({ columnErrors: { a: expect.any(String) } });
    expect((await s.fresh()).modelColumns).toBeNull();
  });

  it('keeps a later schema from showing one of them', async () => {
    const s = await setup();
    const form = {
      name: 'Tides',
      description: '',
      instructions: '',
      schema: JSON.stringify({ ...schema, promptField: COLUMNS.a }),
      overlap: '3',
      timeLimitMinutes: '30',
      reviewSamplePercent: '100',
      disputeWindowDays: '7',
      queueOrder: 'IMPORT',
      maxExtraAnnotators: '1',
      qualificationPassPercent: '80',
      payMode: 'PER_TASK',
      rate: '0.00',
      workLayout: 'STANDARD',
    };
    const refused = await settings(s, form);
    expect(statusOf(refused)).toBe(400);
    expect(payload<{ errors: object }>(refused).errors).toEqual({
      schema: expect.stringContaining(COLUMNS.a),
    });
    expect((await s.fresh()).schema).toEqual(schema);
  });

  it('goes along with a copy of the project', async () => {
    const s = await setup();
    const copy = await duplicateProject(await s.fresh(), s.people.PROJECT_MANAGER.id);
    expect(copy.modelColumns).toEqual(COLUMNS);
    const bare = await setup(null);
    const other = await duplicateProject(await bare.fresh(), bare.people.PROJECT_MANAGER.id);
    expect(other.modelColumns).toBeNull();
  });
});

describe('the import', () => {
  const upload = async (s: Setup, rows: object[]) => {
    const text = rows.map((r) => JSON.stringify(r)).join('\n');
    const result = await run(
      importAction,
      makeRequest(`/projects/${s.project.id}/batches/new`, {
        cookie: await s.cookie(s.people.PROJECT_MANAGER),
        // the rows are alike, which the page asks about
        form: { file: new File([text], 'rows.jsonl'), duplicates: 'import' },
      }),
      { projectId: s.project.id },
    );
    expect(statusOf(result)).toBe(302);
    expect(locationOf(result)).toContain('/batches/');
    // the message travels in a cookie
    const flash = (result as Response).headers.get('Set-Cookie')!.split(';')[0].split('=')[1];
    return Buffer.from(decodeURIComponent(flash).split('.')[0], 'base64').toString();
  };

  it('says that the columns are hidden, and how many rows name no model', async () => {
    const s = await setup();
    expect(await upload(s, [row(FALCON, HERON)])).toContain(`do not see ${COLUMNS.a}`);
    expect(await upload(s, [row(FALCON, HERON), row(FALCON, null), row(null, null)])).toContain(
      '2 rows of the file do not say',
    );
    // everything is kept for the results and the export
    expect(
      await prisma.task.count({ where: { data: { path: [COLUMNS.a], equals: FALCON } } }),
    ).toBe(3);
  });

  it('says nothing about it in a project that names none', async () => {
    const s = await setup(null);
    expect(await upload(s, [row(FALCON, HERON)])).not.toContain(COLUMNS.a);
  });
});

describe('the results', () => {
  it('count final answers of regular tasks, once each', async () => {
    const s = await setup();
    const [plain, turned, gold, test, open, bare] = await createTasks(s.project.id, [
      row(FALCON, HERON, { topic: 'code' }),
      row(HERON, FALCON, { topic: 'code' }),
      row(FALCON, HERON),
      row(FALCON, HERON),
      row(FALCON, HERON),
      row(null, HERON, { topic: 'poems' }),
    ]);
    await prisma.task.update({ where: { id: gold.id }, data: { isGold: true } });
    await prisma.task.update({ where: { id: test.id }, data: { isQualification: true } });
    const ann = s.people.ANNOTATOR.id;
    const add = (taskId: string, ...rest: [object, ('PENDING' | 'SENT_BACK' | 'FIXED')?]) =>
      submission(s.project.id, taskId, ann, ...rest);
    await add(plain.id, answer('A'));
    await submission(s.project.id, plain.id, s.people.ADMIN.id, answer('tie'), 'NOT_REQUIRED');
    // the reviewer turned this one round: falcon won, with other scores
    const fixed = await add(turned.id, answer('A'), 'FIXED');
    await prisma.review.create({
      data: {
        assignmentId: fixed.id,
        reviewerId: s.people.REVIEWER.id,
        decision: 'FIX',
        correctedAnswer: answer('B', 1, 5),
      },
    });
    for (const task of [gold, test]) await add(task.id, answer('B'));
    await add(open.id, answer('B'), 'PENDING');
    await submission(s.project.id, open.id, s.people.ADMIN.id, answer('B'), 'SENT_BACK');
    await add(bare.id, answer('B'));

    const { page } = await results(s);
    expect(page.found!.results).toMatchObject({
      answers: 4,
      tasks: 3,
      unnamed: 1,
      pairs: [{ first: FALCON, second: HERON, wins: 2, losses: 0, ties: 1, answers: 3, tasks: 2 }],
    });
    const [first] = page.found!.results.scores;
    // 4 and 4 on side A, and 5 from the correction
    expect(first.model).toBe(FALCON);
    expect(first.means[DIMENSIONS[0]].mean).toBeCloseTo(13 / 3, 6);
    // the columns themselves are no filter
    expect(page.fields).toEqual(['topic']);

    const code = await results(s, '?field=topic&op=is&value=code');
    expect(code.page.found!.results).toMatchObject({ answers: 3, unnamed: 0 });
    expect(code.page.values).toEqual(['code', 'poems']);
    expect((await results(s, '?field=topic&op=is&value=none')).page.found!.results.answers).toBe(0);
  });

  it('are a download too, under the same filter, with an entry in the audit trail', async () => {
    const s = await setup();
    const [one, two] = await createTasks(s.project.id, [
      row('=SUM(1)', HERON, { topic: 'code' }),
      row(HERON, OSPREY, { topic: 'poems' }),
    ]);
    await submission(s.project.id, one.id, s.people.ANNOTATOR.id, answer('A'));
    await submission(s.project.id, two.id, s.people.ANNOTATOR.id, answer('A'));
    const models = await csv(s);
    expect(models.lines).toHaveLength(4);
    expect(models.lines[0]).toContain('expected_share');
    // a spreadsheet would run it
    expect(models.lines.join('\n')).toContain("'=SUM(1)");
    const pairs = await csv(s, '?field=topic&op=is&value=poems&table=pairs');
    expect(pairs.lines.slice(1)).toEqual([`${HERON},${OSPREY},1,0,0,1,1`]);
    expect((await csv(s, '?table=people')).status).toBe(400);
    const trail = await prisma.activity.findMany({ where: { action: 'export.model_results' } });
    expect(trail.map((entry) => entry.detail)).toEqual(
      expect.arrayContaining([
        { projectName: 'Tides', table: 'models' },
        { projectName: 'Tides', table: 'pairs', field: 'topic' },
      ]),
    );
  });

  it('are for those who get the exports, in a project that compares two answers', async () => {
    const s = await setup();
    for (const who of ['REVIEWER', 'ANNOTATOR'] as const) {
      expect((await results(s, '', who)).status).toBe(403);
      expect((await csv(s, '', who)).status).toBe(403);
    }
    const link = async (who: Role, projectId = s.project.id) =>
      payload<{ resultsLink: boolean }>(
        await run(
          qualityLoader,
          makeRequest(`/projects/${projectId}/quality`, { cookie: await s.cookie(s.people[who]) }),
          { projectId },
        ),
      ).resultsLink;
    expect(await link('PROJECT_MANAGER')).toBe(true);
    expect(await link('REVIEWER')).toBe(false);
    const other = await createTestProject(s.org.id);
    expect(await link('PROJECT_MANAGER', other.id)).toBe(false);
    expect((await results({ ...s, project: other })).status).toBe(404);
    // another organisation's project does not exist
    const stranger = await setup();
    expect((await results({ ...stranger, project: s.project })).status).toBe(404);
  });

  it('point to the settings while no columns are named', async () => {
    const s = await setup(null);
    expect(await results(s)).toMatchObject({ status: 200, page: { found: null } });
    expect((await csv(s)).status).toBe(404);
  });
});

// ---------- who sees the names ----------

type RouteNode = { file: string; path?: string; children?: RouteNode[] };

function everyRoute(nodes: RouteNode[], base = ''): Array<{ file: string; path: string }> {
  return nodes.flatMap(({ file, path, children = [] }) => {
    const here = path ? `${base}/${path}` : base;
    return [{ file, path: here }, ...everyRoute(children, here)];
  });
}

/** Every way to fill the params of a path in. Throws for one it has no values for. */
function addresses(path: string, values: Record<string, string[]>): Array<Record<string, string>> {
  let all: Array<Record<string, string>> = [{}];
  for (const [, param] of path.matchAll(/:(\w+)/g)) {
    if (!values[param]) throw new Error(`Say in this test what :${param} in ${path} can be`);
    all = all.flatMap((params) => values[param].map((value) => ({ ...params, [param]: value })));
  }
  return all;
}

/**
 * Runs the loader of every route there is, with every address the person
 * could try, and returns what each answered as text. A new page is covered
 * without a change here, unless it brings a new param, which then fails.
 */
async function walk(
  cookie: string,
  values: Record<string, string[]>,
  queries: { views: string[]; places: string[]; tasks: string[] },
) {
  const answers: Array<{ file: string; url: string; status: number; text: string }> = [];
  const all = [{ file: 'root.tsx', path: '' }, ...everyRoute(routes as RouteNode[])];
  for (const { file, path } of all) {
    const module = (await import(/* @vite-ignore */ join(process.cwd(), 'app', file))) as {
      loader?: (args: never) => unknown;
    };
    if (!module.loader) continue;
    // a page with ids in its path does not take them from the query as well
    const asked = path.includes(':') ? [...queries.views] : [...queries.views, ...queries.places];
    // the filters of the task table are read there alone
    if (path.endsWith('/tasks')) asked.push(...queries.tasks);
    for (const params of addresses(path, values)) {
      const filled = path.replace(/:(\w+)/g, (_, param) => params[param]).replace('*', 'x');
      for (const query of asked) {
        const url = `${filled || '/'}${query}`;
        const result = await run(module.loader, makeRequest(url, { cookie }), params);
        const text =
          result instanceof Response
            ? `${await result.text()} ${[...result.headers].join(' ')}`
            : inspect(payload(result), {
                depth: Infinity,
                maxArrayLength: Infinity,
                maxStringLength: Infinity,
              });
        answers.push({ file, url, status: statusOf(result), text });
      }
    }
  }
  return answers;
}

const leaks = (answers: Awaited<ReturnType<typeof walk>>, secrets = SECRETS) =>
  answers
    .filter(({ text }) => secrets.some((secret) => text.includes(secret)))
    .map(({ file, url }) => `${file} at ${url}`);
/** The pages that opened, so that a test can say the walk got somewhere. */
const opened = (answers: Awaited<ReturnType<typeof walk>>) =>
  new Set(answers.filter(({ status }) => status === 200).map(({ file }) => file));

/** A project in which every page that shows a task has one to show. */
async function busy() {
  const s = await setup();
  const { ANNOTATOR: ann, REVIEWER: reviewer, ADMIN: admin, PROJECT_MANAGER: pm } = s.people;
  const [claimed, returned, accepted, waiting, stuck] = await createTasks(
    s.project.id,
    Array.from({ length: 5 }, () => row(FALCON, HERON, { topic: 'code' })),
  );
  const claim = await claimNextTask(await s.fresh(), ann.id);
  if (!claim.ok || claim.assignment.taskId !== claimed.id) throw new Error('no claim');
  // somebody who manages and also labels is an annotator while they do
  const own = await claimNextTask(await s.fresh(), admin.id);
  if (!own.ok) throw new Error('no claim');

  const back = await submission(s.project.id, returned.id, ann.id, answer('A'), 'PENDING');
  const sent = await recordReview(back.id, reviewer.id, {
    decision: 'SEND_BACK',
    qaScore: 2,
    feedback: 'Look at the second one again.',
  } as never);
  if (!sent.ok) throw new Error(`not sent back: ${JSON.stringify(sent)}`);
  const second = await submission(s.project.id, waiting.id, ann.id, answer('B'), 'PENDING');
  await recordReview(second.id, reviewer.id, {
    decision: 'SEND_BACK',
    qaScore: 1,
    feedback: 'Not enough detail.',
  } as never);
  const dispute = await openDispute(second.id, ann.id, 'My answer was right.');
  if (!dispute.ok) throw new Error(dispute.error);
  const pending = await submission(s.project.id, accepted.id, ann.id, answer('A'), 'PENDING');
  const done = await submission(s.project.id, stuck.id, ann.id, answer('A'));
  await prisma.task.update({ where: { id: stuck.id }, data: { status: 'ADJUDICATION' } });

  const audit = await prisma.qualityAudit.create({
    data: {
      projectId: s.project.id,
      name: 'March',
      scope: {},
      schema,
      seed: 'seed',
      population: 1,
      requestedSize: 1,
      requestKey: 'request-1',
      createdById: pm.id,
      createdByName: 'Pat',
      auditors: { create: { userId: reviewer.id } },
      items: {
        create: {
          position: 1,
          assignmentId: done.id,
          answer: answer('A'),
          reviewStatus: 'APPROVED',
          submittedAt: done.submittedAt,
        },
      },
    },
    include: { items: true },
  });

  // from before the columns were named: a thread on one of them quotes a model
  const thread = await openThread(await s.current(ann), {
    body: 'Is this one right?',
    key: 'thread-key-0000001',
    anchor: JSON.stringify({ on: 'task' }),
    about: { assignmentId: back.id },
  });
  if (!thread.ok) throw new Error(thread.error);
  await prisma.commentThread.update({
    where: { id: thread.thread.id },
    data: { anchor: { on: 'field', field: COLUMNS.a, quote: FALCON } },
  });

  const query = new URLSearchParams([
    ['field', COLUMNS.a],
    ['op', 'is'],
    ['value', FALCON],
    ['col', `data.${COLUMNS.b}`],
  ]);
  const view = await createTaskView(await s.fresh(), await s.current(pm), {
    name: 'One model',
    query: query.toString(),
    shared: true,
  });
  if (!view.ok) throw new Error(view.error);

  const test = await createTestProject(s.org.id, { name: 'Entry test', schema });
  await prisma.project.update({
    where: { id: test.id },
    data: { modelColumns: COLUMNS, qualificationRequired: true },
  });
  await addToProject(test.id, ann, admin, reviewer);
  const [question] = await createTasks(test.id, [row(FALCON, OSPREY)]);
  await prisma.task.update({
    where: { id: question.id },
    data: { isQualification: true, goldAnswer: answer('A') },
  });

  // a finished task that a client looked at and sent back
  const client = await createMember(s.org.id, 'CLIENT');
  await prisma.projectClient.create({ data: { projectId: s.project.id, userId: client.id } });
  const [finished] = await createTasks(s.project.id, [row(FALCON, HERON)]);
  await submission(s.project.id, finished.id, ann.id, answer('A'));
  await prisma.task.update({
    where: { id: finished.id },
    data: { status: 'COMPLETE', consensus: answer('A') },
  });
  await prisma.commentThread.update({
    where: { id: thread.thread.id },
    data: { clientSeesAt: new Date() },
  });
  const verdict = await prisma.clientVerdict.create({
    data: {
      projectId: s.project.id,
      batchId: finished.batchId,
      round: 1,
      decision: 'SENT_BACK',
      tasks: 1,
      decidedById: client.id,
      returns: {
        create: { projectId: s.project.id, batchId: finished.batchId, taskId: finished.id },
      },
    },
    include: { returns: true },
  });

  // answers of a model to these tasks, which are for managers alone
  const modelRun = await prisma.modelRun.create({
    data: {
      projectId: s.project.id,
      name: MODEL_RUN,
      scope: 'PROJECT',
      state: 'READY',
      fileName: 'answers.jsonl',
      requestKey: 'model-run-1',
      createdById: pm.id,
      createdByName: 'Pat',
      answers: {
        create: [claimed, returned, accepted, waiting, stuck, finished].map((task) => ({
          taskId: task.id,
          answer: { ...answer('B'), rationale: MODEL_RUN },
        })),
      },
    },
  });

  const assignments = [claim.assignment, own.assignment, back, second, pending, done];
  const practice = await prisma.practiceTask.create({
    data: {
      projectId: s.project.id,
      position: 1,
      data: row(FALCON, HERON),
      answer: answer('A'),
      explanation: 'The first one is right.',
    },
  });
  const values: Record<string, string[]> = {
    projectId: [s.project.id, test.id],
    assignmentId: assignments.map((a) => a.id),
    taskId: [claimed, returned, waiting, stuck, finished].map((t) => t.id),
    threadId: [thread.thread.id],
    disputeId: [dispute.dispute.id],
    auditId: [audit.id],
    itemId: audit.items.map((i) => i.id),
    batchId: [claimed.batchId, finished.batchId],
    returnId: verdict.returns.map((r) => r.id),
    userId: [ann.id],
    runId: ['none'],
    modelRunId: [modelRun.id],
    templateId: ['none'],
    automationId: ['none'],
    scheduleId: ['none'],
    exportRunId: ['none'],
    webhookId: ['none'],
    number: ['1'],
    sealed: ['none'],
    uploadId: ['none'],
    practiceId: [practice.id],
  };
  const places = [
    `?threadId=${thread.thread.id}`,
    ...assignments.map((a) => `?assignmentId=${a.id}`),
    `?taskId=${returned.id}`,
  ];
  const slice = new URLSearchParams({ run: JSON.stringify([modelRun.id, ['wrong']]) });
  const queries = { views: ['', `?${query}&view=${view.id}`], places, tasks: [`?${slice}`] };
  return {
    ...s,
    client,
    thread: thread.thread,
    values,
    queries,
    claim: claim.assignment,
    own: own.assignment,
  };
}

describe('who learns which model wrote what', () => {
  it('is never an annotator, on any page or address there is', { timeout: 60_000 }, async () => {
    const s = await busy();
    const answers = await walk(await s.cookie(s.people.ANNOTATOR), s.values, s.queries);
    expect(leaks(answers)).toEqual([]);
    const pages = opened(answers);
    for (const file of [
      'work',
      'my-work',
      'my-work-revise',
      'comments',
      'comment-thread',
      'comment-threads',
      'project-qualification',
      'project-overview',
    ]) {
      expect(
        [...pages].some((page) => page.replace(/^routes\/|\.tsx?$/g, '') === file),
        `the walk never opened ${file}`,
      ).toBe(true);
    }
    // and those pages did show the task
    const shown = answers.filter(({ text }) => text.includes('The second answer.'));
    expect(new Set(shown.map(({ file }) => file))).toEqual(
      new Set([
        'routes/work.tsx',
        'routes/my-work-revise.tsx',
        'routes/project-qualification.tsx',
        'routes/practice-try.tsx',
      ]),
    );
  });

  it('is never a reviewer either', { timeout: 60_000 }, async () => {
    const s = await busy();
    const answers = await walk(await s.cookie(s.people.REVIEWER), s.values, s.queries);
    // the address they typed comes back in the redirect of a page that is not theirs at most
    expect(leaks(answers)).toEqual([]);
    const shown = answers.filter(({ text }) => text.includes('The second answer.'));
    expect([...new Set(shown.map(({ file }) => file))]).toEqual(
      expect.arrayContaining([
        'routes/review.tsx',
        'routes/project-dispute.tsx',
        'routes/quality-audit-item.tsx',
        'routes/task-detail.tsx',
        'routes/client-return.tsx',
      ]),
    );
  });

  it('is not a client on a page, though it is in the file they download', async () => {
    const s = await busy();
    await prisma.project.update({
      where: { id: s.project.id },
      data: { clientsMayExport: true },
    });
    const answers = await walk(await s.cookie(s.client), s.values, s.queries);
    const told = new Set(leaks(answers).map((where) => where.split(' at ')[0]));
    expect([...told]).toEqual(['routes/client-download.ts']);
    const pages = opened(answers);
    expect(pages).toContain('routes/client-task.tsx');
    expect(pages).toContain('routes/client-question.tsx');
  }, 60_000);

  it(
    'is a manager, but not where they judge or label themselves',
    { timeout: 60_000 },
    async () => {
      const s = await busy();
      const answers = await walk(await s.cookie(s.people.ADMIN), s.values, s.queries);
      const models = [FALCON, HERON, OSPREY];
      const toldBy = (names: string[]) =>
        new Set(leaks(answers, names).map((where) => where.split(' at ')[0]));
      const told = toldBy(models);
      const toldOfRun = toldBy([MODEL_RUN]);
      // this also shows that the walk finds a name where there is one
      expect(told).toContain('routes/task-detail.tsx');
      expect(told).toContain('routes/project-tasks.tsx');
      expect(toldOfRun).toContain('routes/model-run-tasks.tsx');
      for (const file of [
        'work.tsx',
        'my-work-revise.tsx',
        'review.tsx',
        'project-dispute.tsx',
        'quality-audit-item.tsx',
        'project-qualification.tsx',
        'practice-try.tsx',
        'comment-threads.ts',
        'comment-thread.tsx',
        'client-return.tsx',
      ]) {
        expect(told, file).not.toContain(`routes/${file}`);
        expect(toldOfRun, file).not.toContain(`routes/${file}`);
      }
      expect(answers.some((a) => a.url.includes(s.own.id) && a.file === 'routes/work.tsx')).toBe(
        true,
      );
    },
  );

  it('is not told while a task waits to be settled', async () => {
    const s = await setup();
    const [task] = await createTasks(s.project.id, [row(FALCON, HERON)]);
    const open = async () =>
      payload<{ task: { data: object } }>(
        await run(
          taskLoader,
          makeRequest(`/projects/${s.project.id}/tasks/${task.id}`, {
            cookie: await s.cookie(s.people.PROJECT_MANAGER),
          }),
          { projectId: s.project.id, taskId: task.id },
        ),
      ).task.data;
    expect(await open()).toHaveProperty(COLUMNS.a, FALCON);
    await prisma.task.update({ where: { id: task.id }, data: { status: 'ADJUDICATION' } });
    expect(await open()).not.toHaveProperty(COLUMNS.a);
  });

  it('cannot be asked for with a comment on the column', async () => {
    const s = await busy();
    const ask = async (field: string) => {
      const result = (await run(
        threadAction,
        makeRequest('/comment-threads', {
          cookie: await s.cookie(s.people.ANNOTATOR),
          form: {
            intent: 'open',
            key: `ask-${field}-0000001`,
            body: 'Which one is it?',
            assignmentId: s.claim.id,
            anchor: JSON.stringify({ on: 'field', field }),
          },
        }),
      )) as Response;
      return { status: result.status, text: await result.text() };
    };
    const hidden = await ask(COLUMNS.a);
    expect(hidden.text).not.toContain(FALCON);
    expect(hidden.status).toBe(400);
    // the same as for a column that is not there, and unlike one that is
    expect(hidden).toEqual(await ask('no_such_column'));
    expect((await ask('topic')).status).toBe(200);
  });

  it('cannot be found out by a reviewer who filters the task table', async () => {
    const s = await setup();
    await createTasks(s.project.id, [row(FALCON, HERON), row(HERON, FALCON), row(FALCON, HERON)]);
    const count = async (who: Role) => {
      const query = `?field=${COLUMNS.a}&op=is&value=${FALCON}&col=data.${COLUMNS.a}`;
      const page = payload<{ count: { count: number }; fields: string[] }>(
        await run(
          tableLoader,
          makeRequest(`/projects/${s.project.id}/tasks${query}`, {
            cookie: await s.cookie(s.people[who]),
          }),
          { projectId: s.project.id },
        ),
      );
      return [page.count.count, page.fields.includes(COLUMNS.a)];
    };
    expect(await count('PROJECT_MANAGER')).toEqual([2, true]);
    expect(await count('REVIEWER')).toEqual([3, false]);
  });
});

describe('what a language model is sent', () => {
  it('names no model, in a suggestion and in a check', async () => {
    const asked: LlmRequest[] = [];
    setLlmProvider({
      async complete(request) {
        asked.push(request);
        return {
          ok: true,
          model: 'claude-haiku-5-5',
          usage: { inputTokens: 1, outputTokens: 1 },
          value: { rule_1: { reason: 'Fine.', verdict: 'pass' } },
        };
      },
    });
    try {
      const s = await setup();
      const pm = s.people.PROJECT_MANAGER.id;
      const [task] = await createTasks(s.project.id, [row(FALCON, HERON, { topic: 'code' })]);
      await saveSuggestSettings(
        s.project,
        { ...NO_SUGGESTER, enabled: true, holdoutPercent: 0 },
        pm,
      );
      const started = await startRun(
        await s.fresh(),
        schema,
        task.batchId,
        { tokenLimit: 1_000_000, tasks: 10 },
        pm,
      );
      expect(started.ok).toBe(true);
      await runDueJobs();
      expect(asked).toHaveLength(1);

      await saveCheckSettings(
        s.project,
        {
          enabled: true,
          rules: ['The reason fits the choice'],
          model: 'claude-haiku-5-5',
          samplePercent: 100,
          onFail: 'SHOW',
          dailyLimit: 10,
        },
        pm,
      );
      const { submitWork } = await import('./helpers');
      await submitWork(s.project, s.people.ANNOTATOR.id, answer('A'));
      await runDueJobs();
      expect(asked).toHaveLength(2);
      for (const request of asked) {
        const text = JSON.stringify(request);
        expect(text).toContain('The second answer.');
        for (const secret of SECRETS) expect(text).not.toContain(secret);
      }
    } finally {
      setLlmProvider(null);
    }
  });
});
