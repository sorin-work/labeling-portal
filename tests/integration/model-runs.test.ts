import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { describeActivity } from '~/domain/activity';
import { writeRunFilter, writeSlice, type RunSlice } from '~/domain/model-run-slices';
import { readTaskView } from '~/domain/task-filters';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';
import { setLlmProvider, type LlmRequest } from '~/lib/llm.server';
import { deleteBatch } from '~/models/batches.server';
import { createVersion, deleteVersion, sweepDatasets } from '~/models/dataset-versions.server';
import { runDueJobs } from '~/models/jobs.server';
import { saveCheckSettings } from '~/models/llm-check.server';
import { catchUp, INLINE_LIMIT, modelRunJob, requireRun } from '~/models/model-runs.server';
import { claimNextTask } from '~/models/queue.server';
import { loader as compareLoader } from '~/routes/model-run-compare';
import { action as newAction, loader as newLoader } from '~/routes/model-run-new';
import { action as runAction, loader as runLoader } from '~/routes/model-run';
import { loader as tasksLoader } from '~/routes/model-run-tasks';
import { loader as listLoader } from '~/routes/model-runs';
import { loader as downloadLoader } from '~/routes/project-download';
import { action as tableAction, loader as tableLoader } from '~/routes/project-tasks';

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

type RunData = Extract<Awaited<ReturnType<typeof runLoader>>, object>;
type TasksData = Awaited<ReturnType<typeof tasksLoader>>;
type CompareData = Awaited<ReturnType<typeof compareLoader>>['data'];
type TableData = Awaited<ReturnType<typeof tableLoader>>;

/** The clock of a virtual machine can be set back a few seconds after a job was added. */
const runJobs = () => runDueJobs(new Date(Date.now() + 60_000));
const lines = (...rows: object[]) => rows.map((row) => JSON.stringify(row)).join('\n');

/** A project of finished tasks and the requests a manager makes. */
async function world(results: Array<string | null> = [], schema?: object) {
  const org = await createOrg();
  const pm = await createMember(org.id, 'PROJECT_MANAGER', { name: 'Pia' });
  const cookie = await cookieFor(pm, org.id);
  const project = await createTestProject(org.id, {
    schema: schema ?? SCHEMA_TEMPLATES.text_classification,
    reviewRequired: false,
  });
  const tasks = await createTasks(
    project.id,
    results.map((_, i) => ({ text: `text ${i + 1}` })),
  );
  for (const [i, label] of results.entries()) {
    if (label !== null) await finish(tasks[i].id, label);
  }
  const base = `/projects/${project.id}/quality/runs`;
  const params = { projectId: project.id };
  let forms = 0;

  const post = (content: string, form: Record<string, string> = {}, as = cookie) => {
    const body = new FormData();
    const fields = {
      name: `model-${++forms}`,
      target: 'project',
      requestKey: `k${forms}`,
      ...form,
    };
    for (const [key, value] of Object.entries(fields)) body.append(key, value);
    body.append('file', new File([content], 'answers.jsonl'));
    const headers = { Cookie: as };
    const request = new Request(`http://localhost${base}/new`, { method: 'POST', headers, body });
    return run(newAction, request, params);
  };
  /** Uploads and compares, and returns the id of the run. */
  const upload = async (content: string, form: Record<string, string> = {}) => {
    const result = await post(content, form);
    const id = locationOf(result)?.split('/').pop();
    if (!id) throw new Error(JSON.stringify(payload(result)));
    await runJobs();
    return id;
  };
  const open = async (id: string) =>
    payload<RunData>(
      await run(runLoader, makeRequest(`${base}/${id}`, { cookie }), { ...params, modelRunId: id }),
    );
  const tasksOf = async (id: string, slice: RunSlice) =>
    payload<TasksData>(
      await run(
        tasksLoader,
        makeRequest(`${base}/${id}/tasks?${new URLSearchParams({ of: writeSlice(slice) })}`, {
          cookie,
        }),
        { ...params, modelRunId: id },
      ),
    );
  /** The numbers of the tasks of a slice. */
  const numbers = async (id: string, slice: RunSlice) =>
    (await tasksOf(id, slice)).rows.map((row) => row.number);
  const change = (id: string, form: Record<string, string>, as = cookie) =>
    run(runAction, makeRequest(`${base}/${id}`, { cookie: as, form }), {
      ...params,
      modelRunId: id,
    });
  const compare = async (...ids: string[]) =>
    payload<CompareData>(
      await run(
        compareLoader,
        makeRequest(`${base}/compare?${ids.map((id) => `run=${id}`).join('&')}`, { cookie }),
        params,
      ),
    );
  const table = async (query: string, as = cookie) =>
    payload<TableData>(
      await run(
        tableLoader,
        makeRequest(`/projects/${project.id}/tasks?${query}`, { cookie: as }),
        params,
      ),
    );
  const onTable = (form: Record<string, string>) =>
    run(tableAction, makeRequest(`/projects/${project.id}/tasks`, { cookie, form }), params);
  return {
    org,
    pm,
    cookie,
    project,
    tasks,
    base,
    params,
    post,
    upload,
    open,
    tasksOf,
    numbers,
    change,
    compare,
    table,
    onTable,
  };
}
type World = Awaited<ReturnType<typeof world>>;

/** A result as the app stores it, from `people` who agreed so much. */
const finish = (id: string, label: string, agreement = 1) =>
  prisma.task.update({
    where: { id },
    data: { status: 'COMPLETE', consensus: { labels: [label] }, agreement },
  });

/** What a model says about the tasks in order; null leaves one out. */
const answers = (w: World, ...labels: Array<string | null>) =>
  lines(
    ...labels.flatMap((prediction, i) =>
      prediction === null ? [] : [{ id: w.tasks[i].externalId, prediction }],
    ),
  );

beforeEach(resetDb);

describe('reading a file', () => {
  it('finds tasks by both ids, and says why a line was left out', async () => {
    const w = await world(['positive', 'neutral', 'negative', 'positive', 'positive']);
    const [a, b, c, gold, question] = w.tasks;
    await prisma.task.update({
      where: { id: gold.id },
      data: { isGold: true, goldAnswer: { labels: ['positive'] } },
    });
    await prisma.task.update({ where: { id: question.id }, data: { isQualification: true } });
    const same = await createTasks(w.project.id, [{ text: 'one' }, { text: 'two' }]);
    await prisma.task.updateMany({
      where: { id: { in: same.map((t) => t.id) } },
      data: { externalId: 'same' },
    });
    const other = await world(['positive']);

    const id = await w.upload(
      [
        lines(
          { external_id: a.externalId, prediction: 'positive' },
          { task_id: b.id, _prediction: { labels: ['positive'] } },
          // an export calls it by its own id, and a file may name it as id
          { id: c.id, prediction: 'negative' },
          { id: 'nothing', prediction: 'positive' },
          { id: 'same', prediction: 'positive' },
          { id: a.externalId, prediction: 'negative' },
          { id: gold.externalId, prediction: 'positive' },
          { id: question.id, prediction: 'positive' },
          { task_id: other.tasks[0].id, prediction: 'positive' },
          { task_id: same[0].id, prediction: 'fantastic' },
          { task_id: same[1].id },
          { prediction: 'positive' },
        ),
        'oops',
      ].join('\n'),
    );
    const { run: shown, results } = await w.open(id);
    expect(shown).toMatchObject({ state: 'READY', lines: 13, done: 13, taken: 3 });
    expect(shown.refused).toEqual({
      unknown: 2,
      several: 1,
      twice: 1,
      special: 2,
      invalid: 1,
      no_answer: 1,
      no_id: 1,
      json: 1,
    });
    expect(shown.problems.map((p) => p.line)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    // nothing is told about the task of the other organisation
    expect(shown.problems[5]).toEqual({ line: 9, kind: 'unknown', detail: other.tasks[0].id });
    expect(shown.problems[6].detail).toContain('fantastic');
    expect(results).toMatchObject({ answers: 3, judged: 3, right: 2 });
    // the file is not kept once it was read
    expect(await prisma.modelRunFile.count()).toBe(0);
  });

  it('takes only the tasks of the batch it is about', async () => {
    const w = await world(['positive', 'neutral']);
    const [late] = await createTasks(w.project.id, [{ text: 'late' }]);
    await finish(late.id, 'positive');
    const id = await w.upload(
      lines(
        { task_id: late.id, prediction: 'positive' },
        { task_id: w.tasks[0].id, prediction: 'positive' },
      ),
      { target: `batch:${late.batchId}` },
    );
    const { run: shown, truth, results } = await w.open(id);
    expect(shown.refused).toEqual({ outside: 1 });
    expect(results).toMatchObject({ judged: 1, missing: 0 });
    expect(truth).toMatchObject({ scope: 'BATCH', batch: { id: late.batchId, name: 'batch' } });
  });

  it('refuses what is no upload, and says so at once', async () => {
    const w = await world(['positive']);
    const refused = async (result: Promise<unknown>) => {
      const got = await result;
      return [statusOf(got), payload<{ error: string }>(got).error] as const;
    };
    expect(await refused(w.post('text only'))).toEqual([400, expect.stringMatching(/read/)]);
    expect(await refused(w.post(''))).toEqual([400, expect.stringMatching(/Choose/)]);
    expect(await refused(w.post('{}', { name: ' ' }))).toEqual([
      400,
      expect.stringMatching(/name/),
    ]);
    expect(await refused(w.post('{}', { target: 'batch:' }))).toEqual([
      400,
      expect.stringMatching(/compare/),
    ]);
    const elsewhere = await world(['positive']);
    const batch = `batch:${elsewhere.tasks[0].batchId}`;
    expect(await refused(w.post(answers(w, 'positive'), { target: batch }))).toEqual([
      409,
      expect.stringMatching(/not there/),
    ]);
    expect(await prisma.modelRun.count()).toBe(0);
  });

  it('makes one run of a form that is sent twice, and one of each name', async () => {
    const w = await world(['positive']);
    const form = { name: 'cedar', requestKey: 'same' };
    const sent = await Promise.all([
      w.post(answers(w, 'positive'), form),
      w.post(answers(w, 'positive'), form),
    ]);
    expect(new Set(sent.map(locationOf)).size).toBe(1);
    expect(await prisma.modelRun.count()).toBe(1);
    expect(await prisma.activity.count({ where: { action: 'model_run.created' } })).toBe(1);
    const again = await w.post(answers(w, 'positive'), { name: 'cedar' });
    expect(statusOf(again)).toBe(409);
  });

  it('gives up with a reason, and can be tried again', async () => {
    const w = await world(['positive']);
    const id = locationOf(await w.post(answers(w, 'positive')))!
      .split('/')
      .pop()!;
    await modelRunJob.giveUp!({ runId: id }, 'The database was away.');
    expect((await w.open(id)).run).toMatchObject({
      state: 'FAILED',
      error: 'The database was away.',
    });
    expect((await w.open(id)).results).toBeNull();
    await prisma.job.deleteMany();
    await w.change(id, { intent: 'retry' });
    await runJobs();
    expect((await w.open(id)).run.state).toBe('READY');
    expect(statusOf(await w.change(id, { intent: 'retry' }))).toBe(409);
  });

  it('starts over when an attempt is lost in the middle, without counting twice', async () => {
    const w = await world(['positive', 'neutral']);
    const id = locationOf(await w.post(answers(w, 'positive', 'neutral')))!
      .split('/')
      .pop()!;
    let left = 2;
    const job = { id: 'x', attempts: 1, maxAttempts: 5 };
    // another process took the job over after the second write
    const holds = async () => left-- > 0;
    await modelRunJob.run({ runId: id }, { job, now: () => new Date(), holds });
    expect((await prisma.modelRun.findUniqueOrThrow({ where: { id } })).state).toBe('READING');
    await runJobs();
    expect((await w.open(id)).run).toMatchObject({ state: 'READY', taken: 2, done: 2 });
  });
});

describe('the numbers', () => {
  it('are counted from the results, and each leads to its tasks', async () => {
    const w = await world(['positive', 'positive', 'positive', 'negative', null, 'neutral']);
    const id = await w.upload(
      answers(w, 'positive', 'positive', 'neutral', 'neutral', 'positive', null),
    );
    const { results } = await w.open(id);
    expect(results).toMatchObject({ answers: 5, judged: 4, right: 2, missing: 1, agreed: 0 });
    const [part] = results!.parts;
    expect(part.labels.map((l) => [l.value, l.found, l.missed, l.extra])).toEqual([
      ['positive', 2, 1, 0],
      ['neutral', 0, 0, 2],
      ['negative', 0, 1, 0],
    ]);
    const label = { part: 'label', value: 'positive' };
    expect(await w.numbers(id, { of: 'right' })).toEqual([1, 2]);
    expect(await w.numbers(id, { of: 'wrong' })).toEqual([3, 4]);
    expect(await w.numbers(id, { of: 'open' })).toEqual([5]);
    expect(await w.numbers(id, { of: 'missing' })).toEqual([6]);
    expect(await w.numbers(id, { of: 'found', ...label })).toEqual([1, 2]);
    expect(await w.numbers(id, { of: 'missed', ...label })).toEqual([3]);
    expect(await w.numbers(id, { of: 'extra', part: 'label', value: 'neutral' })).toEqual([3, 4]);
    expect(
      await w.numbers(id, { of: 'cell', part: 'label', truth: 'negative', model: 'neutral' }),
    ).toEqual([4]);
    const wrong = await w.tasksOf(id, { of: 'wrong' });
    expect(wrong.words).toBe('the model got wrong');
    expect(wrong.rows[0]).toMatchObject({ right: false, preview: 'text 3' });
    expect(JSON.stringify(wrong.rows[0].diff)).toContain('neutral');
    // the task table finds the same tasks
    expect((await w.table(wrong.filter)).rows.map((row) => row.position)).toEqual([3, 4]);
  });

  it('put things in the place they are in: other edges, missed and made up', async () => {
    const schema = SCHEMA_TEMPLATES.ner;
    const w = await world([null], schema);
    const span = (start: number, end: number, label: string) => ({ start, end, label });
    await prisma.task.update({
      where: { id: w.tasks[0].id },
      data: {
        data: { text: 'Ada Lovelace works for Analytical Engines in London.' },
        status: 'COMPLETE',
        consensus: { spans: [span(0, 12, 'PERSON'), span(23, 41, 'ORG')] },
      },
    });
    const id = await w.upload(
      lines({
        id: w.tasks[0].externalId,
        prediction: { spans: [span(0, 12, 'PERSON'), span(23, 33, 'ORG'), span(45, 51, 'PERSON')] },
      }),
    );
    const [part] = (await w.open(id)).results!.parts;
    expect(part).toMatchObject({ items: 2, said: 3, found: 1, off: [{ value: 'ORG', n: 1 }] });
    for (const [slice, tasks] of [
      [{ of: 'off', part: 'entity', value: 'ORG' }, [1]],
      [{ of: 'missed', part: 'entity', value: 'ORG' }, [1]],
      [{ of: 'found', part: 'entity', value: 'ORG' }, []],
      [{ of: 'extra', part: 'entity', value: 'PERSON' }, [1]],
      [{ of: 'cell', part: 'entity', truth: null, model: 'PERSON' }, [1]],
      [{ of: 'cell', part: 'entity', truth: 'ORG', model: 'ORG' }, []],
    ] as Array<[RunSlice, number[]]>) {
      expect(await w.numbers(id, slice), JSON.stringify(slice)).toEqual(tasks);
    }
    const [row] = (await w.tasksOf(id, { of: 'wrong' })).rows;
    expect(row.diff?.data).toHaveProperty('text');
  });

  it('say where several people agreed and the model did not', async () => {
    const w = await world([null, null]);
    await prisma.project.update({ where: { id: w.project.id }, data: { overlap: 2 } });
    const [ann, ben] = [
      await createMember(w.org.id, 'ANNOTATOR'),
      await createMember(w.org.id, 'ANNOTATOR'),
    ];
    await addToProject(w.project.id, ann, ben);
    for (const person of [ann, ben]) {
      await submitWork(w.project, person.id, { labels: ['positive'] });
      await submitWork(w.project, person.id, { labels: ['positive'] });
    }
    // the second one was settled by a third person after two disagreed
    await prisma.task.update({ where: { id: w.tasks[1].id }, data: { agreement: 0.5 } });
    const id = await w.upload(answers(w, 'negative', 'negative'));
    expect((await w.open(id)).results).toMatchObject({ judged: 2, right: 0, agreed: 1 });
    const { rows } = await w.tasksOf(id, { of: 'agreed' });
    expect(rows).toMatchObject([{ number: 1, agreed: true, people: 2 }]);
  });

  it('follow the results of a project, and stay as they are for a version', async () => {
    const w = await world(['positive', 'negative', null]);
    const version = await createVersion(w.project, w.pm, {
      name: 'June',
      note: '',
      filter: readTaskView(new URLSearchParams()).filter,
      shares: null,
      requestKey: 'v1',
    });
    if (!version.ok) throw new Error(version.error);
    await runJobs();
    const { id: versionId } = await prisma.datasetVersion.findFirstOrThrow();
    const file = answers(w, 'positive', 'neutral', 'positive');
    const live = await w.upload(file);
    const fixed = await w.upload(file, { target: `version:${versionId}` });
    expect((await w.open(live)).results).toMatchObject({ judged: 2, right: 1 });
    expect((await w.open(fixed)).results).toMatchObject({ judged: 2, right: 1 });
    // the third task is not in the version
    expect((await w.open(fixed)).run.refused).toEqual({ outside: 1 });

    await finish(w.tasks[1].id, 'neutral');
    await finish(w.tasks[2].id, 'positive');
    await prisma.task.update({ where: { id: w.tasks[0].id }, data: { status: 'OPEN' } });
    expect((await w.open(live)).results).toMatchObject({ judged: 2, right: 2, answers: 3 });
    expect((await w.open(fixed)).results).toMatchObject({ judged: 2, right: 1 });
    // side by side only what both met the same result for counts
    const { compared } = await w.compare(live, fixed);
    expect(compared).toMatchObject({ tasks: 0, differing: 1 });

    const kept = await prisma.datasetVersion.findUniqueOrThrow({ where: { id: versionId } });
    await deleteVersion(w.project, kept, w.pm.id);
    await sweepDatasets(w.project.id);
    const after = await w.open(fixed);
    expect(after.results).toMatchObject({ judged: 2, right: 1, missing: null });
    expect(after.truth.version).toMatchObject({ deleted: true });
    // the result is gone with the version, and the list says what the model said
    expect((await w.tasksOf(fixed, { of: 'wrong' })).rows).toMatchObject([
      { number: 2, diff: null, model: 'neutral' },
    ]);
  });

  it('take the only accepted answer where there is no consensus, and see it corrected', async () => {
    const w = await world([null], {
      kind: 'form',
      components: [
        { type: 'field', id: 'text', field: 'text', label: 'Text' },
        { type: 'rating', id: 'mood', label: 'Mood', required: true, max: 5 },
        { type: 'long_text', id: 'why', label: 'Why', required: false },
      ],
    });
    const ann = await createMember(w.org.id, 'ANNOTATOR');
    await addToProject(w.project.id, ann);
    const done = await submitWork(w.project, ann.id, { values: { mood: 4 } });
    const id = await w.upload(
      lines({ id: w.tasks[0].externalId, prediction: { values: { mood: 4 } } }),
    );
    expect((await w.open(id)).results).toMatchObject({ judged: 1, right: 1 });
    await prisma.task.update({
      where: { id: w.tasks[0].id },
      data: { consensus: { values: { mood: 2 } } },
    });
    const { results } = await w.open(id);
    expect(results).toMatchObject({ judged: 1, right: 0 });
    expect(results!.parts[0]).toMatchObject({ distance: 2, withinOne: 0 });
    // no longer accepted: there is no result until somebody hands in another one
    await prisma.assignment.update({
      where: { id: done.id },
      data: { reviewStatus: 'SENT_BACK', payableAt: null },
    });
    await prisma.task.update({
      where: { id: w.tasks[0].id },
      data: { status: 'OPEN' },
    });
    expect((await w.open(id)).results).toMatchObject({ judged: 0, right: 0, score: null });
  });
});

describe('several runs', () => {
  it('are compared on the tasks all of them have, with what one got right and the other did not', async () => {
    const w = await world(['positive', 'positive', 'negative', 'negative', 'neutral']);
    const a = await w.upload(answers(w, 'positive', 'positive', 'positive', 'neutral', 'neutral'));
    const b = await w.upload(answers(w, 'positive', 'negative', 'negative', 'neutral', null));
    const { compared } = await w.compare(a, b);
    expect(compared).toMatchObject({
      tasks: 4,
      differing: 0,
      allRight: 1,
      allWrong: 1,
      beats: [
        [0, 1],
        [1, 0],
      ],
      runs: [
        { id: a, right: 2, judged: 5, score: 0.5 },
        { id: b, right: 2, judged: 4, score: 0.5 },
      ],
    });
    // the part counts the shared tasks alone: the neutral one is not in it
    expect(compared!.runs[0].parts[0].items).toBe(4);
    const among = [a, b];
    expect(await w.numbers(a, { of: 'than', other: b, among })).toEqual([2]);
    expect(await w.numbers(b, { of: 'than', other: a, among })).toEqual([3]);
    expect(await w.numbers(a, { of: 'all', right: false, among })).toEqual([4]);
    expect(await w.numbers(a, { of: 'all', right: true, among })).toEqual([1]);
    const { rows, words } = await w.tasksOf(a, { of: 'than', other: b, among });
    expect(words).toBe('the model got right and “model-2” got wrong');
    expect(rows[0].others).toEqual([{ id: b, name: 'model-2', right: false, text: 'negative' }]);
  });

  it('need two that are ready, of this project', async () => {
    const w = await world(['positive']);
    const other = await world(['positive']);
    const mine = await w.upload(answers(w, 'positive'));
    const theirs = await other.upload(answers(other, 'positive'));
    expect((await w.compare(mine, theirs)).compared).toBeNull();
    expect((await w.compare(mine, mine)).compared).toBeNull();
  });
});

describe('from a number to work', () => {
  it('moves its tasks to a new batch, once', async () => {
    const w = await world(['positive', 'negative', 'neutral']);
    const id = await w.upload(answers(w, 'positive', 'positive', 'positive'));
    const filter = { run: writeRunFilter({ run: id, slice: { of: 'wrong' } }) };
    const form = { select: 'filter', ...filter, target: 'new', newBatch: 'Model was wrong' };
    const plan = payload<{ plan: { tasks: number; digest: string } }>(
      await w.onTable({ intent: 'plan-move', ...form }),
    );
    expect(plan.plan).toMatchObject({ tasks: 2 });
    const { digest } = plan.plan;
    const [one, two] = await Promise.all([
      w.onTable({ intent: 'move', ...form, digest }),
      w.onTable({ intent: 'move', ...form, digest }),
    ]);
    expect([statusOf(one), statusOf(two)].sort()).toEqual([200, 409]);
    const made = await prisma.batch.findMany({ where: { name: 'Model was wrong' } });
    expect(made).toHaveLength(1);
    expect(made[0].format).toBe('TASKS');
    expect(await prisma.task.count({ where: { batchId: made[0].id } })).toBe(2);
    const entry = await prisma.activity.findFirstOrThrow({ where: { action: 'task.moved' } });
    expect(describeActivity(entry.action, entry.detail as never)).toContain(
      'moved 2 tasks to the new batch “Model was wrong”',
    );
    // and without a name nothing is made
    const unnamed = await w.onTable({ intent: 'plan-move', ...form, newBatch: ' ' });
    expect(statusOf(unnamed)).toBe(409);
    // the run is about the project, so its numbers are the same
    expect((await w.open(id)).results).toMatchObject({ judged: 3, right: 1 });
  });

  it('gives the task table a filter it can say in words', async () => {
    const w = await world(['positive', 'negative']);
    const id = await w.upload(answers(w, 'positive', 'positive'), { name: 'cedar' });
    const query = new URLSearchParams({
      run: writeRunFilter({ run: id, slice: { of: 'wrong' } }),
    }).toString();
    const table = await w.table(query);
    expect(table.run).toBe('Model run “cedar”: tasks the model got wrong');
    expect(table.rows.map((row) => row.position)).toEqual([2]);
    // the table looks at the results of now, like the page of the run
    await finish(w.tasks[1].id, 'positive');
    expect((await w.table(query)).rows).toEqual([]);
    // a run of another project finds nothing here
    const other = await world(['positive']);
    expect((await other.table(query)).rows).toEqual([]);
  });
});

describe('changing and deleting', () => {
  it('renames and deletes a run, and writes both down', async () => {
    const w = await world(['positive']);
    const id = await w.upload(answers(w, 'positive'), { name: 'cedar' });
    await w.upload(answers(w, 'positive'), { name: 'birch' });
    expect(statusOf(await w.change(id, { intent: 'rename', name: 'birch' }))).toBe(409);
    await w.change(id, { intent: 'rename', name: 'oak', note: 'Better.' });
    expect((await w.open(id)).run).toMatchObject({ name: 'oak', note: 'Better.' });
    expect(locationOf(await w.change(id, { intent: 'delete' }))).toBe(w.base);
    expect(await prisma.modelRun.count()).toBe(1);
    expect(await prisma.modelAnswer.count({ where: { runId: id } })).toBe(0);
    expect(await prisma.task.count()).toBe(1);
    const said = (await prisma.activity.findMany({ orderBy: { id: 'asc' } }))
      .filter((entry) => entry.action.startsWith('model_run'))
      .map((entry) => describeActivity(entry.action, entry.detail as never));
    expect(said).toEqual(
      expect.arrayContaining([
        'uploaded the model run “cedar”, 1 line, to compare it with the finished tasks',
        'renamed the model run “cedar” to “oak”',
        'deleted the model run “oak” with 1 answer',
      ]),
    );
    expect(statusOf(await w.change(id, { intent: 'delete' }))).toBe(404);
  });

  it('stops reading a run that is deleted meanwhile', async () => {
    const w = await world(['positive']);
    const id = locationOf(await w.post(answers(w, 'positive')))!
      .split('/')
      .pop()!;
    await w.change(id, { intent: 'delete' });
    const { taken, done } = await runJobs();
    expect(done).toBe(taken);
    expect(await prisma.modelAnswer.count()).toBe(0);
    expect(await prisma.modelRunFile.count()).toBe(0);
  });

  it('keeps the run when its batch goes, and says that its tasks did', async () => {
    const w = await world(['positive', 'neutral']);
    const [late] = await createTasks(w.project.id, [{ text: 'late' }]);
    await finish(late.id, 'positive');
    const batchRun = await w.upload(lines({ task_id: late.id, prediction: 'positive' }), {
      target: `batch:${late.batchId}`,
    });
    const whole = await w.upload(
      lines(
        { task_id: late.id, prediction: 'positive' },
        { task_id: w.tasks[0].id, prediction: 'positive' },
      ),
    );
    const gone = await deleteBatch(w.project.id, late.batchId, w.pm.id);
    if (!gone.ok) throw new Error(gone.error);
    const about = await w.open(batchRun);
    expect(about.truth.batch).toEqual({ id: null, name: 'batch' });
    expect(about.results).toMatchObject({ answers: 0, judged: 0 });
    const rest = await w.open(whole);
    expect(rest.run.taken).toBe(2);
    expect(rest.results).toMatchObject({ answers: 1, judged: 1, right: 1 });
  });
});

describe('who sees a run', () => {
  const pages = (w: World, id: string) =>
    [
      [listLoader, w.base, {}],
      [newLoader, `${w.base}/new`, {}],
      [compareLoader, `${w.base}/compare?run=${id}&run=${id}`, {}],
      [runLoader, `${w.base}/${id}`, { modelRunId: id }],
      [tasksLoader, `${w.base}/${id}/tasks`, { modelRunId: id }],
    ] as const;

  it('is a manager, and no reviewer, annotator, client or other organisation', async () => {
    const w = await world(['positive']);
    const id = await w.upload(answers(w, 'positive'));
    const others = await world(['positive']);
    const cookies: string[] = [others.cookie];
    for (const role of ['REVIEWER', 'ANNOTATOR', 'CLIENT'] as const) {
      const person = await createMember(w.org.id, role);
      if (role !== 'CLIENT') await addToProject(w.project.id, person);
      else
        await prisma.projectClient.create({ data: { projectId: w.project.id, userId: person.id } });
      cookies.push(await cookieFor(person, w.org.id));
    }
    for (const cookie of cookies) {
      for (const [loader, path, more] of pages(w, id)) {
        const got = await run(loader, makeRequest(path, { cookie }), { ...w.params, ...more });
        expect([403, 404], path).toContain(statusOf(got));
      }
      expect([403, 404]).toContain(statusOf(await w.post(answers(w, 'positive'), {}, cookie)));
      expect([403, 404]).toContain(statusOf(await w.change(id, { intent: 'delete' }, cookie)));
    }
    expect(await prisma.modelRun.count()).toBe(1);
    // through a project of one's own the run is not there either
    const mixed = await run(runLoader, makeRequest('/', { cookie: others.cookie }), {
      ...others.params,
      modelRunId: id,
    });
    expect(statusOf(mixed)).toBe(404);
  });

  it('never tells a reviewer through the task table', async () => {
    const w = await world(['positive', 'negative']);
    const id = await w.upload(answers(w, 'positive', 'positive'), { name: 'secret-model' });
    const query = new URLSearchParams({
      run: writeRunFilter({ run: id, slice: { of: 'wrong' } }),
    }).toString();
    await prisma.taskView.create({
      data: {
        projectId: w.project.id,
        ownerId: w.pm.id,
        name: 'Second look',
        query,
        shared: true,
      },
    });
    const reviewer = await createMember(w.org.id, 'REVIEWER');
    await addToProject(w.project.id, reviewer);
    const seen = await w.table(query, await cookieFor(reviewer, w.org.id));
    // all tasks, as if nothing had been asked for
    expect(seen.rows).toHaveLength(2);
    expect(seen.view.filter.run).toBeNull();
    expect(seen.run).toBeNull();
    expect(JSON.stringify(seen)).not.toMatch(/secret-model|wrong/);
  });
});

describe('what a model said', () => {
  afterEach(() => setLlmProvider(undefined));

  it('is no suggestion, and not in what a language model is asked', async () => {
    const w = await world([null, null]);
    const ann = await createMember(w.org.id, 'ANNOTATOR');
    await addToProject(w.project.id, ann);
    await w.upload(answers(w, 'negative', 'negative'), { name: 'secret-model' });

    const claim = await claimNextTask(
      await prisma.project.findUniqueOrThrow({ where: { id: w.project.id } }),
      ann.id,
    );
    if (!claim.ok) throw new Error('no claim');
    expect(claim.assignment.draft).toBeNull();
    const tasks = await prisma.task.findMany({ where: { projectId: w.project.id } });
    expect(tasks.map((task) => task.suggestion)).toEqual([null, null]);

    const asked: LlmRequest[] = [];
    setLlmProvider({
      async complete(request) {
        asked.push(request);
        return {
          ok: false,
          error: 'refused',
          model: null,
          usage: { inputTokens: 0, outputTokens: 0 },
        };
      },
    });
    await saveCheckSettings(
      w.project,
      {
        enabled: true,
        rules: ['The label fits the text'],
        model: 'claude-opus-5-6',
        samplePercent: 100,
        onFail: 'SHOW',
        dailyLimit: 200,
      },
      w.pm.id,
    );
    await submitWork(w.project, ann.id, { labels: ['positive'] });
    await runJobs();
    expect(asked.length).toBeGreaterThan(0);
    expect(JSON.stringify(asked)).not.toMatch(/\["negative"\]|secret-model/);
  });

  it('is not in an export', async () => {
    const w = await world(['positive']);
    const id = await w.upload(answers(w, 'negative'), { name: 'secret-model' });
    const file = (await run(
      downloadLoader,
      makeRequest(
        `/projects/${w.project.id}/download?${new URLSearchParams({
          select: 'filter',
          run: writeRunFilter({ run: id, slice: { of: 'wrong' } }),
          format: 'jsonl',
          expect: '1',
        })}`,
        { cookie: w.cookie },
      ),
      w.params,
    )) as Response;
    const text = await file.text();
    expect(text).toContain('text 1');
    expect(text).not.toMatch(/negative|secret-model/);
  });

  it('is read by nothing but the pages of runs', () => {
    const root = join(import.meta.dirname, '../../app');
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file))
      .filter((file) =>
        /\bmodelAnswers?\b|"ModelAnswer"|\bmodelRunFile\b|answersTo\(/.test(
          readFileSync(join(root, file), 'utf8'),
        ),
      )
      .map((file) => relative(root, join(root, file)))
      .sort();
    expect(files).toEqual([
      'models/model-run-query.server.ts',
      'models/model-runs.server.ts',
      'routes/model-run-tasks.tsx',
    ]);
  });
});

describe('20,000 answers', () => {
  it('are read by the job, and compared again by it when many results change', async () => {
    const w = await world([]);
    const [{ batchId }] = await createTasks(w.project.id, [{ text: 'first' }]);
    const n = 20_000;
    await prisma.$executeRaw`
      INSERT INTO "Task" (id, "projectId", "batchId", position, "externalId", data, status, consensus, agreement)
      SELECT 'big' || i, ${w.project.id}, ${batchId}, i + 1, 'x' || i,
             jsonb_build_object('text', 'text ' || i), 'COMPLETE',
             jsonb_build_object('labels', jsonb_build_array('positive')), 1
      FROM generate_series(1, ${n}::int) i`;
    const file = lines(
      ...Array.from({ length: n }, (_, i) => ({
        id: `x${i + 1}`,
        prediction: i % 4 === 0 ? 'negative' : 'positive',
      })),
    );
    const id = await w.upload(file);
    const first = await w.open(id);
    expect(first.run).toMatchObject({ state: 'READY', taken: n });
    expect(first.results).toMatchObject({ judged: n, right: 15_000 });
    expect((await w.tasksOf(id, { of: 'wrong' })).rows).toHaveLength(20);

    // every result changed: a page does a part and leaves the rest to the job
    await prisma.$executeRaw`
      UPDATE "Task" SET consensus = '{"labels":["negative"]}' WHERE id LIKE 'big%'`;
    const project = await prisma.project.findUniqueOrThrow({ where: { id: w.project.id } });
    const current = await requireRun(project.id, id);
    expect(await catchUp(current, project)).toEqual({ left: true, compared: INLINE_LIMIT });
    const [{ again }] = await prisma.$queryRaw<Array<{ again: number }>>`
      SELECT count(*)::int AS again FROM "ModelAnswer" WHERE cells @> '[{"t":"negative"}]'`;
    expect(again).toBe(INLINE_LIMIT);
    await runJobs();
    const after = await w.open(id);
    expect(after.behind).toBe(false);
    expect(after.results).toMatchObject({ judged: n, right: 5000 });
  }, 120_000);
});
