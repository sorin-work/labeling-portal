import { beforeEach, describe, expect, it, vi } from 'vitest';

import { describeActivity } from '~/domain/activity';
import { parseCsv } from '~/domain/csv';
import type { DatasetPart } from '~/domain/dataset-versions';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';
import { createApiToken } from '~/models/api-tokens.server';
import { deleteBatch } from '~/models/batches.server';
import {
  countDifferences,
  datasetVersionJob,
  deleteVersion,
  listDifferences,
  splitPoint,
  sweepDatasets,
  versionTasks,
} from '~/models/dataset-versions.server';
import { runDueJobs } from '~/models/jobs.server';
import { recordReview } from '~/models/reviews.server';
import { loader as apiDownload } from '~/routes/api-v1-version-export';
import { loader as apiVersion } from '~/routes/api-v1-version';
import { loader as apiVersions } from '~/routes/api-v1-versions';
import { loader as compareLoader } from '~/routes/dataset-compare';
import { loader as downloadLoader } from '~/routes/dataset-download';
import { action as versionAction, loader as versionLoader } from '~/routes/dataset-version';
import { action as newAction, loader as newLoader } from '~/routes/dataset-version-new';
import { loader as liveLoader } from '~/routes/project-download';
import { loader as exportLoader } from '~/routes/project-export';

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
  submitWork,
} from './helpers';

type NewData = Awaited<ReturnType<typeof newLoader>>;
type VersionData = Awaited<ReturnType<typeof versionLoader>>;
type CompareData = Awaited<ReturnType<typeof compareLoader>>;

/**
 * Runs what was just added. A job is due from the moment it was added, and the
 * clock of a virtual machine can be set back a few seconds right after.
 */
const runJobs = () => runDueJobs(new Date(Date.now() + 60_000));

/** A project whose tasks are finished as soon as one person answers them. */
async function world(schema: object = SCHEMA_TEMPLATES.text_classification, overlap = 1) {
  const org = await createOrg();
  const pm = await createMember(org.id, 'PROJECT_MANAGER', { name: 'Pia' });
  const admin = await createMember(org.id, 'ADMIN', { name: 'Ada' });
  const ann = await createMember(org.id, 'ANNOTATOR', { email: `ann-${org.id}@example.test` });
  const ben = await createMember(org.id, 'ANNOTATOR');
  const project = await createTestProject(org.id, {
    name: 'Streets',
    schema,
    overlap,
    reviewRequired: false,
  });
  const cookie = await cookieFor(pm, org.id);
  const base = `/projects/${project.id}/export`;
  let forms = 0;

  const post = (form: Record<string, string> = {}, as = cookie) =>
    run(
      newAction,
      makeRequest(`${base}/versions/new`, {
        cookie: as,
        form: { name: 'Labels', requestKey: `form-${++forms}`, ...form },
      }),
      { projectId: project.id },
    );
  /** makes a version and runs its job; gives its number */
  const make = async (form: Record<string, string> = {}) => {
    const result = await post(form);
    expect(statusOf(result)).toBe(302);
    const number = Number(locationOf(result)!.split('/').at(-1));
    await runJobs();
    // with what the job says, or a test fails much later for no visible reason
    const { id, state } = await version(number);
    const job = await prisma.job.findFirst({ where: { key: `dataset-version:${id}` } });
    expect({ state, error: job?.lastError ?? null }).toEqual({ state: 'READY', error: null });
    return number;
  };
  const version = (number: number) =>
    prisma.datasetVersion.findUniqueOrThrow({
      where: { projectId_number: { projectId: project.id, number } },
    });
  const download = async (number: number, query = '', as = cookie) =>
    (await run(
      downloadLoader,
      makeRequest(`${base}/versions/${number}/download?${query}`, { cookie: as }),
      { projectId: project.id, number: String(number) },
    )) as Response;
  const text = async (number: number, query = '') => {
    const response = await download(number, query);
    expect(response.status).toBe(200);
    return response.text();
  };
  const lines = async (number: number, query = '') =>
    (await text(number, query))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  const live = async (query: string) =>
    (
      (await run(liveLoader, makeRequest(`/projects/${project.id}/download?${query}`, { cookie }), {
        projectId: project.id,
      })) as Response
    ).text();
  const act = (number: number, form: Record<string, string>, as = cookie) =>
    run(versionAction, makeRequest(`${base}/versions/${number}`, { cookie: as, form }), {
      projectId: project.id,
      number: String(number),
    });
  const page = async (number: number, as = cookie) =>
    run(versionLoader, makeRequest(`${base}/versions/${number}`, { cookie: as }), {
      projectId: project.id,
      number: String(number),
    });
  return {
    org,
    pm,
    admin,
    ann,
    ben,
    project,
    cookie,
    base,
    post,
    make,
    version,
    download,
    text,
    lines,
    live,
    act,
    page,
  };
}

const label = (name: string) => ({ labels: [name] });

describe('making a version', () => {
  beforeEach(resetDb);

  it('gives the file the project gives at that moment, in every format', async () => {
    const boxes = await world({
      kind: 'bbox',
      imageField: 'image_url',
      labels: ['car', 'person'],
    });
    await createTasks(boxes.project.id, [
      { image_url: '/a/one.jpg', width: 640, height: 400 },
      { image_url: '/a/two.jpg', width: 640, height: 400 },
    ]);
    const box = (x: number) => ({
      imageWidth: 640,
      imageHeight: 400,
      boxes: [{ x, y: 20, w: 100, h: 50, label: 'person' }],
    });
    await submitWork(boxes.project, boxes.ann.id, box(10));
    await submitWork(boxes.project, boxes.ben.id, box(30));
    const at = new Date('2026-12-01T10:00:00Z');
    vi.useFakeTimers({ now: at, toFake: ['Date'] });
    try {
      const number = Number(
        locationOf(await boxes.post())!
          .split('/')
          .at(-1),
      );
      await runDueJobs(at);
      for (const format of ['jsonl', 'csv', 'coco', 'yolo', 'voc']) {
        for (const more of ['', '&versions=yes', '&annotators=email']) {
          const kept = await (await boxes.download(number, `format=${format}${more}`)).text();
          expect(kept.length).toBeGreaterThan(20);
          expect(kept, format + more).toBe(await boxes.live(`format=${format}${more}`));
        }
      }
    } finally {
      vi.useRealTimers();
    }
    // formats the kind does not have are refused as they are for the project
    expect((await boxes.download(1, 'format=conll')).status).toBe(400);
    expect((await boxes.download(1, 'format=xml')).status).toBe(400);
    expect((await boxes.download(1, 'part=dev')).status).toBe(400);
  });

  it('takes finished tasks only, without gold tasks and test questions', async () => {
    const w = await world();
    const tasks = await createTasks(w.project.id, [
      { text: 'a' },
      { text: 'b' },
      { text: 'c' },
      { text: 'open' },
    ]);
    for (const name of ['positive', 'negative', 'positive']) {
      await submitWork(w.project, w.ann.id, label(name));
    }
    await prisma.task.update({
      where: { id: tasks[0].id },
      data: { isGold: true, goldAnswer: label('positive') },
    });
    await prisma.task.update({ where: { id: tasks[1].id }, data: { isQualification: true } });
    const rows = await w.lines(await w.make());
    expect(rows.map((row) => row.data.text)).toEqual(['c']);
    expect(rows[0].status).toBe('complete');
  });

  it('shows one moment, whatever is committed while it is made', async () => {
    const w = await world();
    // several read pages and more than one written page
    const count = 1100;
    const tasks = await createTasks(
      w.project.id,
      Array.from({ length: count }, (_, i) => ({ text: `t${i}` })),
    );
    await prisma.task.updateMany({
      where: { projectId: w.project.id },
      data: { status: 'COMPLETE', consensus: label('positive'), agreement: 1 },
    });
    await w.post();
    const { id } = await w.version(1);
    let writes = 0;
    await datasetVersionJob.run(
      { versionId: id },
      {
        job: { id: 'j', attempts: 1, maxAttempts: 5 },
        now: () => new Date(),
        holds: async () => {
          writes += 1;
          // the read has begun: the third write is the first page
          if (writes === 3) {
            await prisma.task.updateMany({
              where: { projectId: w.project.id },
              data: { consensus: label('negative') },
            });
            await prisma.project.update({
              where: { id: w.project.id },
              data: {
                schema: {
                  ...SCHEMA_TEMPLATES.text_classification,
                  labels: ['positive', 'negative', 'late'],
                },
              },
            });
            await prisma.batch.updateMany({ data: { name: 'renamed' } });
            await prisma.task.delete({ where: { id: tasks[700].id } });
            // the progress is there for others to see
            expect((await w.version(1)).total).toBe(count);
          }
          if (writes === 5) expect((await w.version(1)).done).toBe(1000);
          return true;
        },
      },
    );
    const made = await w.version(1);
    expect(made).toMatchObject({ state: 'READY', total: count, done: count });
    expect(JSON.stringify(made.schema)).not.toContain('late');
    const rows = await w.lines(1);
    // the task that went away while it was written is a gap from the start
    expect(rows).toHaveLength(count - 1);
    expect(new Set(rows.map((row) => row.consensus.labels[0]))).toEqual(new Set(['positive']));
    expect(new Set(rows.map((row) => row.batch))).toEqual(new Set(['batch']));
    expect(payload<VersionData>(await w.page(1)).gaps).toEqual({ count: 1, numbers: '#701' });
  });

  it('keeps an answer once, however many tasks and versions have it', async () => {
    const w = await world();
    await createTasks(
      w.project.id,
      Array.from({ length: 6 }, (_, i) => ({ text: `t${i}` })),
    );
    for (let i = 0; i < 6; i++) {
      await submitWork(w.project, w.ann.id, label(i % 2 ? 'positive' : 'negative'));
    }
    await w.make();
    await w.make();
    expect(await prisma.datasetAnswer.count()).toBe(2);
    expect(await prisma.datasetResult.count()).toBe(6);
    expect(await prisma.datasetItem.count()).toBe(12);
  });

  it('takes the filter of the task table and keeps it in words', async () => {
    const w = await world();
    const [first] = await createTasks(w.project.id, [{ text: 'a' }, { text: 'b' }]);
    const [second] = await createTasks(w.project.id, [{ text: 'c' }]);
    await prisma.batch.update({ where: { id: second.batchId }, data: { name: 'May' } });
    for (let i = 0; i < 3; i++) await submitWork(w.project, w.ann.id, label('positive'));

    const form = (query: string) =>
      run(newLoader, makeRequest(`${w.base}/versions/new?${query}`, { cookie: w.cookie }), {
        projectId: w.project.id,
      }).then((result) => payload<NewData>(result));
    expect(await form('')).toMatchObject({ tasks: 3, filter: '' });
    expect(await form(`batch=${second.batchId}`)).toMatchObject({ tasks: 1, filter: 'Batch: May' });
    expect((await form('status=OPEN')).tasks).toBe(0);

    const number = await w.make({ batch: second.batchId });
    expect((await w.lines(number)).map((row) => row.data.text)).toEqual(['c']);
    await prisma.batch.update({ where: { id: second.batchId }, data: { name: 'June' } });
    expect((await w.version(number)).filter).toBe('Batch: May');
    expect((await w.lines(number))[0].batch).toBe('May');

    // nothing finished, or a batch of somebody else
    const other = await world();
    const [foreign] = await createTasks(other.project.id, [{ text: 'x' }]);
    const none: Array<Record<string, string>> = [
      { batch: foreign.batchId },
      { status: 'OPEN' },
      { purpose: 'gold' },
    ];
    for (const query of none) {
      expect(statusOf(await w.post(query))).toBe(400);
    }
    expect(first.batchId).not.toBe(second.batchId);
    expect(await prisma.datasetVersion.count()).toBe(1);
  });

  it('makes one version of a form posted twice, and two numbers for two people at once', async () => {
    const w = await world();
    await createTasks(w.project.id, [{ text: 'a' }]);
    await submitWork(w.project, w.ann.id, label('positive'));
    const twice = await Promise.all([
      w.post({ requestKey: 'same' }),
      w.post({ requestKey: 'same' }),
      w.post({ requestKey: 'other' }),
    ]);
    const numbers = twice.map((result) => locationOf(result)!.split('/').at(-1));
    expect(numbers[0]).toBe(numbers[1]);
    expect(new Set(numbers)).toEqual(new Set(['1', '2']));
    expect(await prisma.job.count({ where: { kind: 'dataset-version' } })).toBe(2);
    expect(await prisma.activity.count({ where: { action: 'dataset.created' } })).toBe(2);
  });

  it('starts over after an attempt that broke off, and can be made again after the last one', async () => {
    const w = await world();
    await createTasks(
      w.project.id,
      Array.from({ length: 3 }, (_, i) => ({ text: `t${i}` })),
    );
    for (let i = 0; i < 3; i++) await submitWork(w.project, w.ann.id, label('positive'));
    await w.post();
    const { id } = await w.version(1);
    const attempt = (lastWrite: number) => {
      let writes = 0;
      return datasetVersionJob.run(
        { versionId: id },
        {
          job: { id: 'j', attempts: 1, maxAttempts: 5 },
          now: () => new Date(),
          holds: async () => ++writes <= lastWrite,
        },
      );
    };
    // another attempt took the job over after the page was written: this one stops quietly
    await attempt(3);
    expect(await w.version(1)).toMatchObject({ state: 'MAKING', done: 3 });
    expect((await w.download(1)).status).toBe(409);

    await datasetVersionJob.giveUp!({ versionId: id }, 'no space left');
    expect(await w.version(1)).toMatchObject({ state: 'FAILED', error: 'no space left' });
    expect(await prisma.datasetItem.count()).toBe(0);
    expect((await w.download(1)).status).toBe(409);

    // the job of the first form is still there; it finds nothing to do
    await runJobs();
    expect((await w.version(1)).state).toBe('FAILED');
    expect(statusOf(await w.act(1, { intent: 'retry' }))).toBe(302);
    expect(statusOf(await w.act(1, { intent: 'retry' }))).toBe(409);
    await runJobs();
    expect(await w.version(1)).toMatchObject({ state: 'READY', total: 3, done: 3 });
    expect(await prisma.datasetItem.count()).toBe(3);
  });
});

describe('a version afterwards', () => {
  beforeEach(resetDb);

  it('is not changed by anything done later', async () => {
    const w = await world(SCHEMA_TEMPLATES.text_classification, 2);
    const reviewer = await createMember(w.org.id, 'REVIEWER');
    await createTasks(w.project.id, [{ text: 'a' }, { text: 'b' }, { text: 'c' }]);
    // reviewed work, so that there is a decision to change
    await prisma.project.update({ where: { id: w.project.id }, data: { reviewRequired: true } });
    const works = [];
    for (const [who, name] of [
      [w.ann, 'positive'],
      [w.ann, 'negative'],
      [w.ann, 'neutral'],
      [w.ben, 'positive'],
      [w.ben, 'positive'],
      [w.ben, 'neutral'],
    ] as const) {
      works.push(await submitWork(w.project, who.id, label(name)));
    }
    for (const work of works) {
      const result = await recordReview(work.id, reviewer.id, {
        decision: 'APPROVE',
        qaScore: 4,
        feedback: '',
      });
      expect(result).toMatchObject({ ok: true });
    }
    const number = await w.make();
    const queries = [
      'format=jsonl&versions=yes&split=yes',
      'format=csv&versions=yes',
      'format=jsonl&annotators=email',
    ];
    const before = await Promise.all(queries.map((query) => w.text(number, query)));
    expect(before[0].split('\n')).toHaveLength(4);
    const facts = payload<VersionData>(await w.page(number));

    // reviews, corrections, disputes and adjudication, on every task and answer
    await prisma.review.createMany({
      data: works.map((work) => ({
        assignmentId: work.id,
        reviewerId: reviewer.id,
        decision: 'FIX' as const,
        correctedAnswer: label('neutral'),
        qaScore: 1,
      })),
    });
    await prisma.review.updateMany({
      where: { decision: 'APPROVE' },
      data: { overturnedAt: new Date() },
    });
    await prisma.assignment.updateMany({
      where: { projectId: w.project.id },
      data: {
        answer: label('neutral'),
        reviewStatus: 'SENT_BACK',
        payableAt: null,
        activeSeconds: 1,
        submittedAt: new Date(),
        suggestionUnchanged: true,
      },
    });
    await prisma.task.updateMany({
      where: { projectId: w.project.id },
      data: {
        consensus: label('neutral'),
        agreement: 0.1,
        status: 'ADJUDICATION',
        adjudicatedAt: new Date(),
        suggestion: label('neutral'),
        suggestionSource: 'llm',
        // became gold: a version has it as what it was
        isGold: true,
        goldAnswer: label('neutral'),
      },
    });
    await prisma.batch.updateMany({ data: { name: 'renamed' } });
    await prisma.project.update({
      where: { id: w.project.id },
      data: {
        name: 'Other name',
        schema: {
          ...SCHEMA_TEMPLATES.text_classification,
          labels: ['neutral', 'positive', 'negative', 'more'],
        },
      },
    });
    // the work itself, and a person of it
    await prisma.assignment.deleteMany({ where: { userId: w.ben.id } });

    expect(await Promise.all(queries.map((query) => w.text(number, query)))).toEqual(before);
    const after = payload<VersionData>(await w.page(number));
    expect(after.version).toEqual(facts.version);
    expect(after.parts).toEqual(facts.parts);
    expect(after.schema).toBe(facts.schema);
    expect(after.schemaChanges.length).toBeGreaterThan(0);
  });

  it('refuses in the database what would change it', async () => {
    const w = await world();
    await createTasks(w.project.id, [{ text: 'a' }]);
    await submitWork(w.project, w.ann.id, label('positive'));
    const { id } = await w.version(await w.make());
    const refused = /cannot be changed/;
    await expect(
      prisma.datasetVersion.update({ where: { id }, data: { total: 5 } }),
    ).rejects.toThrow(refused);
    await expect(
      prisma.datasetVersion.update({ where: { id }, data: { schema: {} } }),
    ).rejects.toThrow(refused);
    await expect(prisma.datasetItem.updateMany({ data: { point: 1 } })).rejects.toThrow(refused);
    await expect(prisma.datasetItem.updateMany({ data: { resultId: null } })).rejects.toThrow(
      refused,
    );
    await expect(prisma.datasetResult.updateMany({ data: { batch: 'x' } })).rejects.toThrow(
      refused,
    );
    await expect(
      prisma.datasetAnswer.updateMany({ data: { answer: label('negative') } }),
    ).rejects.toThrow(refused);
  });

  it('names the tasks that were deleted, and their answers go too', async () => {
    const w = await world();
    const kept = await createTasks(w.project.id, [{ text: 'stays' }]);
    const gone = await createTasks(w.project.id, [{ text: 'goes 1' }, { text: 'goes 2' }]);
    // finished without work of anybody, so that the batch may be deleted
    for (const [i, task] of [...kept, ...gone].entries()) {
      await prisma.task.update({
        where: { id: task.id },
        data: { status: 'COMPLETE', consensus: { labels: ['positive'], secret: `said ${i}` } },
      });
    }
    const number = await w.make();
    expect(await w.lines(number)).toHaveLength(3);
    expect(await deleteBatch(w.project.id, gone[0].batchId, w.pm.id)).toMatchObject({ ok: true });

    const response = await w.download(number);
    expect(response.headers.get('X-Missing-Tasks')).toBe('2');
    const rows = (await response.text()).trimEnd().split('\n');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('stays');
    const page = payload<VersionData>(await w.page(number));
    expect(page.gaps).toEqual({ count: 2, numbers: '#2–#3' });
    expect(page.version.total).toBe(3);
    // the split still counts them where they were
    expect(page.parts.reduce((n, p) => n + p.tasks, 0)).toBe(3);
    expect(page.parts.reduce((n, p) => n + p.present, 0)).toBe(1);

    expect(await prisma.datasetResult.count()).toBe(1);
    expect(await prisma.datasetAnswer.count()).toBe(3);
    await sweepDatasets(w.project.id);
    const answers = await prisma.datasetAnswer.findMany();
    expect(JSON.stringify(answers)).toContain('said 0');
    expect(answers).toHaveLength(1);
    expect(await w.lines(number)).toHaveLength(1);
  });

  it('is renamed and deleted with an entry in the audit trail, by those who may', async () => {
    const w = await world();
    await createTasks(w.project.id, [{ text: 'a' }]);
    await submitWork(w.project, w.ann.id, label('positive'));
    await w.make({ name: 'First', note: 'for the pilot' });
    await w.make({ name: 'Second' });

    expect(statusOf(await w.act(1, { intent: 'rename', name: ' ' }))).toBe(400);
    expect(statusOf(await w.act(1, { intent: 'rename', name: 'Pilot', note: 'v1 model' }))).toBe(
      302,
    );
    await w.act(1, { intent: 'rename', name: 'Pilot', note: 'v1 model' });
    expect(await w.version(1)).toMatchObject({ name: 'Pilot', note: 'v1 model', state: 'READY' });

    // another project manager did not make it
    const other = await cookieFor(await createMember(w.org.id, 'PROJECT_MANAGER'), w.org.id);
    expect(payload<VersionData>(await w.page(1, other)).can).toEqual({
      change: true,
      delete: false,
    });
    expect(statusOf(await w.act(1, { intent: 'delete' }, other))).toBe(403);
    // an admin did not either, and may; so may the person who made it
    expect(statusOf(await w.act(2, { intent: 'delete' }, await cookieFor(w.admin, w.org.id)))).toBe(
      302,
    );
    expect(statusOf(await w.act(1, { intent: 'delete' }))).toBe(302);
    expect(statusOf(await w.act(1, { intent: 'delete' }))).toBe(410);

    expect((await w.download(1)).status).toBe(410);
    const gone = (await w.page(1)) as Response;
    expect(gone.status).toBe(410);
    expect(await gone.text()).toMatch(/^Version 1 was deleted by Pia on 20/);
    await runJobs();
    expect(await prisma.datasetItem.count()).toBe(0);
    expect(await prisma.datasetResult.count()).toBe(0);
    expect(await prisma.datasetAnswer.count()).toBe(0);
    // a number never means two things
    expect(await w.make({ name: 'Third' })).toBe(3);

    const entries = await prisma.activity.findMany({
      where: { action: { startsWith: 'dataset.' } },
    });
    const said = entries.map((e) => `${e.actorName} ${describeActivity(e.action, e.detail)}`);
    expect(said).toHaveLength(6);
    expect(said).toEqual(
      expect.arrayContaining([
        'Pia made version 1 of the dataset, “First”, from 1 finished task',
        'Pia renamed version 1 of the dataset from “First” to “Pilot”',
        'Ada deleted version 2 of the dataset, “Second”, with 1 task',
        'Pia deleted version 1 of the dataset, “Pilot”, with 1 task',
      ]),
    );
    // the export page lists what is left and names what is not
    const list = payload<Awaited<ReturnType<typeof exportLoader>>>(
      await run(exportLoader, makeRequest(w.base, { cookie: w.cookie }), {
        projectId: w.project.id,
      }),
    ).dataset;
    expect(list.versions.map((v) => [v.number, v.deleted?.by ?? null])).toEqual([
      [3, null],
      [2, 'Ada'],
      [1, 'Pia'],
    ]);
  });

  it('deleted while it is made stops the job; deleted while it is read breaks the download', async () => {
    const w = await world();
    await createTasks(
      w.project.id,
      Array.from({ length: 450 }, (_, i) => ({ text: `t${i}` })),
    );
    await prisma.task.updateMany({ data: { status: 'COMPLETE', consensus: label('positive') } });
    await w.post();
    expect(statusOf(await w.act(1, { intent: 'delete' }))).toBe(302);
    await runJobs();
    expect((await w.version(1)).state).toBe('MAKING');
    expect(await prisma.datasetItem.count()).toBe(0);

    const number = await w.make();
    const version = await w.version(number);
    const tasks = versionTasks(version, {
      part: null,
      annotator: async () => (id) => id,
      versions: false,
      split: false,
      all: 450,
    });
    await tasks.next();
    await deleteVersion(w.project, version, w.pm.id);
    await sweepDatasets(w.project.id);
    await expect(
      (async () => {
        for await (const task of tasks) expect(task.id).toBeTruthy();
      })(),
    ).rejects.toThrow(/was deleted while it was read/);
  });
});

describe('the split', () => {
  beforeEach(resetDb);

  const parts = ['train', 'validation', 'test'] as const;

  async function finished(w: Awaited<ReturnType<typeof world>>, from: number, count: number) {
    const batch = await prisma.batch.create({
      data: { projectId: w.project.id, name: `from ${from}`, format: 'JSONL' },
    });
    await prisma.task.createMany({
      data: Array.from({ length: count }, (_, i) => ({
        projectId: w.project.id,
        batchId: batch.id,
        position: from + i,
        // every fifth has no id of its own
        externalId: i % 5 === 4 ? null : `row-${from + i}`,
        data: { text: `t${from + i}` },
        status: 'COMPLETE' as const,
        consensus: label('positive'),
      })),
    });
    return batch;
  }

  it('leaves every task in its part in every version, and the parts make up the whole', async () => {
    const w = await world();
    await finished(w, 1, 300);
    await w.make({ train: '70', validation: '20', test: '10' });
    await finished(w, 301, 300);
    await prisma.task.updateMany({
      where: { position: { lt: 50 } },
      data: { consensus: label('negative') },
    });
    await w.make();

    const partIn = async (number: number) => {
      const found = new Map<string, DatasetPart>();
      for (const part of parts) {
        for (const row of await w.lines(number, `part=${part}&split=yes`)) {
          expect(found.has(row.task_id)).toBe(false);
          expect(row.split).toBe(part);
          found.set(row.task_id, part);
        }
      }
      return found;
    };
    const [first, second] = [await partIn(1), await partIn(2)];
    expect(first.size).toBe(300);
    expect(second.size).toBe(600);
    for (const [task, part] of first) expect(second.get(task)).toBe(part);
    // near the shares that were asked for
    const share = (part: DatasetPart) =>
      [...second.values()].filter((p) => p === part).length / 600;
    expect(share('train')).toBeGreaterThan(0.62);
    expect(share('train')).toBeLessThan(0.78);
    expect(share('test')).toBeGreaterThan(0.05);

    const csv = parseCsv(await w.text(2, 'format=csv&part=test&split=yes'));
    expect(csv.header.at(-1)).toBe('split');
    expect(new Set(csv.rows.map((row) => row.values.at(-1)))).toEqual(new Set(['test']));
    // without being asked for, the file is what an export is
    expect(await w.text(2)).not.toContain('"split"');
  });

  it('goes by the external id, so a task that is imported again keeps its part', async () => {
    expect(splitPoint({ id: 'x', externalId: 'row-1' })).toBe(
      splitPoint({ id: 'y', externalId: 'row-1' }),
    );
    // written down in docs/import-export.md, and fixed for good
    expect(splitPoint({ id: 'x', externalId: 'row-1' })).toBe(19);
    expect(splitPoint({ id: 'row-1', externalId: null })).toBe(19);
    expect(splitPoint({ id: 'row-1', externalId: '' })).toBe(19);

    const w = await world();
    const batch = await finished(w, 1, 100);
    await w.make();
    const before = new Map((await w.lines(1, 'split=yes')).map((r) => [r.external_id, r.split]));
    await prisma.batch.delete({ where: { id: batch.id } });
    await finished(w, 1, 100);
    await w.make();
    for (const row of await w.lines(2, 'split=yes')) {
      if (row.external_id) expect(row.split).toBe(before.get(row.external_id));
    }
  });

  it('has the same shares in every version until all of them are deleted', async () => {
    const w = await world();
    await finished(w, 1, 10);
    for (const wrong of [
      { train: '80', validation: '10', test: '9' },
      { train: '80.5', validation: '9.5', test: '10' },
      { train: '110', validation: '-20', test: '10' },
      { train: '100', validation: '', test: '0' },
      { train: '100' },
    ]) {
      expect(statusOf(await w.post(wrong as Record<string, string>))).toBe(400);
    }
    await w.make({ train: '90', validation: '0', test: '10' });
    // from a page that was opened before the first version was there
    const stale = await w.post({ train: '50', validation: '25', test: '25' });
    expect(statusOf(stale)).toBe(409);
    expect(payload<{ error: string }>(stale).error).toContain('90% train, 0% validation, 10% test');
    expect(await w.make({ train: '90', validation: '0', test: '10' })).toBe(2);
    expect(await w.make()).toBe(3);
    expect((await w.version(3)).shares).toEqual({ train: 90, validation: 0, test: 10 });
    expect(await w.lines(3, 'part=validation')).toEqual([]);

    await w.act(1, { intent: 'delete' });
    expect(statusOf(await w.post({ train: '50', validation: '25', test: '25' }))).toBe(409);
    await w.act(2, { intent: 'delete' });
    await w.act(3, { intent: 'delete' });
    expect(await w.make({ train: '50', validation: '25', test: '25' })).toBe(4);
    expect((await w.version(4)).shares).toEqual({ train: 50, validation: 25, test: 25 });
  });
});

describe('comparing two versions', () => {
  beforeEach(resetDb);

  it('finds tasks added, gone and changed, with the answers of both', async () => {
    const w = await world();
    const tasks = await createTasks(
      w.project.id,
      ['same', 'relabelled', 'details', 'reopened', 'deleted'].map((text) => ({ text })),
    );
    for (let i = 0; i < 5; i++) await submitWork(w.project, w.ann.id, label('positive'));
    await w.make({ name: 'Before' });

    await prisma.task.update({
      where: { id: tasks[1].id },
      data: { consensus: label('negative') },
    });
    await prisma.assignment.updateMany({
      where: { taskId: tasks[2].id },
      data: { reviewStatus: 'APPROVED' },
    });
    await prisma.task.update({ where: { id: tasks[3].id }, data: { status: 'OPEN' } });
    await prisma.task.delete({ where: { id: tasks[4].id } });
    const [added] = await createTasks(w.project.id, [{ text: 'added' }]);
    await prisma.task.update({
      where: { id: added.id },
      data: { status: 'COMPLETE', consensus: label('neutral') },
    });
    await w.make({ name: 'After' });

    const compare = async (query: string) =>
      payload<CompareData>(
        await run(compareLoader, makeRequest(`${w.base}/compare?${query}`, { cookie: w.cookie }), {
          projectId: w.project.id,
        }),
      );
    const all = await compare('from=1&to=2');
    expect(all.counts).toEqual({
      changes: { changed: 1, added: 1, gone: 2, details: 1 },
      same: 1,
      gaps: 0,
    });
    expect(all.show).toBe('changed');
    expect(all.rows).toMatchObject([
      {
        taskId: tasks[1].id,
        preview: 'relabelled',
        lines: [{ what: 'Label', before: 'positive', after: 'negative', same: false }],
      },
    ]);
    expect((await compare('from=1&to=2&show=added')).rows).toMatchObject([
      { preview: 'added', lines: [{ before: '', after: 'neutral' }] },
    ]);
    // the deleted one is named and has nothing left to show
    expect((await compare('from=1&to=2&show=gone')).rows).toMatchObject([
      { preview: 'reopened', lines: [{ before: 'positive', after: '' }] },
      { position: 5, preview: null, lines: [] },
    ]);
    expect((await compare('from=1&to=2&show=details')).rows).toMatchObject([
      { preview: 'details', details: ['What the reviews say'] },
    ]);
    // the other way round, added and gone change places
    expect((await compare('from=2&to=1')).counts.changes).toEqual({
      changed: 1,
      added: 2,
      gone: 1,
      details: 1,
    });
    expect((await compare('from=2&to=2')).counts).toMatchObject({
      same: 4,
      changes: { changed: 0 },
    });

    for (const query of ['from=1', 'from=1&to=9', 'from=1&to=x']) {
      const response = await run(
        compareLoader,
        makeRequest(`${w.base}/compare?${query}`, { cookie: w.cookie }),
        { projectId: w.project.id },
      );
      expect(statusOf(response)).toBe(404);
    }
  });

  it('pages through the differences without missing or repeating one', async () => {
    const w = await world();
    await createTasks(
      w.project.id,
      Array.from({ length: 60 }, (_, i) => ({ text: `t${i}` })),
    );
    await prisma.task.updateMany({ data: { status: 'COMPLETE', consensus: label('positive') } });
    await w.make();
    await prisma.task.updateMany({ data: { consensus: label('negative') } });
    await w.make();
    const [from, to] = [await w.version(1), await w.version(2)];
    expect((await countDifferences(from, to)).changes.changed).toBe(60);
    const seen: number[] = [];
    for (let skip = 0; skip < 60; skip += 25) {
      const rows = await listDifferences(from, to, 'changed', { skip, take: 25 });
      seen.push(...rows.map((row) => row.position));
    }
    expect(seen).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
  });
});

describe('who may do what with versions', () => {
  beforeEach(resetDb);

  it('is for managers of the organisation, and hides the project from others', async () => {
    const w = await world();
    await createTasks(w.project.id, [{ text: 'a' }]);
    await submitWork(w.project, w.ann.id, label('positive'));
    await w.make();
    const reviewer = await createMember(w.org.id, 'REVIEWER');
    await prisma.projectMember.createMany({
      data: [reviewer, w.ann].map((user) => ({ projectId: w.project.id, userId: user.id })),
    });
    const elsewhere = await createOrg('Elsewhere');
    const outsider = await createMember(elsewhere.id, 'ADMIN');
    for (const [cookie, status] of [
      [await cookieFor(reviewer, w.org.id), 403],
      [await cookieFor(w.ann, w.org.id), 403],
      [await cookieFor(outsider, elsewhere.id), 404],
      ['', 302],
    ] as const) {
      const results = [
        await w.post({}, cookie),
        await w.download(1, '', cookie),
        await w.page(1, cookie),
        await w.act(1, { intent: 'delete' }, cookie),
        await run(compareLoader, makeRequest(`${w.base}/compare?from=1&to=1`, { cookie }), {
          projectId: w.project.id,
        }),
        await run(newLoader, makeRequest(`${w.base}/versions/new`, { cookie }), {
          projectId: w.project.id,
        }),
      ];
      expect(results.map(statusOf)).toEqual(results.map(() => status));
    }
    // a number of one project says nothing about another
    const other = await createTestProject(w.org.id, { name: 'Other' });
    const wrong = await run(
      downloadLoader,
      makeRequest(`/projects/${other.id}/export/versions/1/download`, { cookie: w.cookie }),
      { projectId: other.id, number: '1' },
    );
    expect(statusOf(wrong)).toBe(404);
    expect((await w.version(1)).deletedAt).toBeNull();
  });

  it('answers through the API, with the same file and an entry for each download', async () => {
    const w = await world();
    await createTasks(w.project.id, [{ text: 'a' }, { text: 'b' }]);
    for (let i = 0; i < 2; i++) await submitWork(w.project, w.ann.id, label('positive'));
    await w.make({ name: 'First', note: 'a note' });
    await w.post({ name: 'Unfinished' });
    const token = async (user: { id: string }) =>
      (await createApiToken(w.org.id, user.id, { name: 't', scopes: ['READ'], expiresInDays: 30 }))
        .token;
    const pm = await token(w.pm);
    const call = async (
      fn: (args: never) => unknown,
      path: string,
      params: Record<string, string> = {},
      init: { method?: string; token?: string } = {},
    ) =>
      (await run(
        fn,
        makeRequest(`/api/v1/projects/${w.project.id}/versions${path}`, {
          method: init.method,
          headers: { Authorization: `Bearer ${init.token ?? pm}` },
        }),
        { projectId: w.project.id, ...params },
      )) as Response;

    const list = await (await call(apiVersions, '')).json();
    expect(list.versions).toMatchObject([
      { number: 2, name: 'Unfinished', state: 'MAKING', tasks: null, takenAt: null },
      {
        number: 1,
        name: 'First',
        note: 'a note',
        state: 'READY',
        tasks: 2,
        missing: 0,
        shares: { train: 80, validation: 10, test: 10 },
        createdBy: 'Pia',
        filter: null,
      },
    ]);
    const one = await (await call(apiVersion, '/1', { number: '1' })).json();
    expect(one.version).toMatchObject({
      number: 1,
      missing: [],
      schema: { kind: 'text_classification' },
    });
    expect(
      one.version.parts
        .map((p: { tasks: number }) => p.tasks)
        .reduce((a: number, b: number) => a + b),
    ).toBe(2);

    const downloads = () => prisma.activity.count({ where: { action: 'export.labels' } });
    const head = await call(apiDownload, '/1/export', { number: '1' }, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('Content-Disposition')).toContain('streets-v1.jsonl');
    expect(await downloads()).toBe(0);
    const file = await call(apiDownload, '/1/export?format=csv', { number: '1' });
    expect(await file.text()).toBe(await w.text(1, 'format=csv'));
    expect(await downloads()).toBe(2);
    const entry = await prisma.activity.findFirstOrThrow({
      where: { action: 'export.labels', detail: { path: ['via'], equals: 'api' } },
    });
    expect(describeActivity(entry.action, entry.detail)).toBe(
      'downloaded the labels “Streets” of version 1 of the dataset as csv, through the API with the token “t”',
    );

    expect((await call(apiDownload, '/2/export', { number: '2' })).status).toBe(409);
    const missing = await call(apiDownload, '/7/export', { number: '7' });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'This project has no such version.' });
    expect((await call(apiVersions, '', {}, { method: 'POST' })).status).toBe(405);
    const reviewer = await createMember(w.org.id, 'REVIEWER');
    await prisma.projectMember.create({ data: { projectId: w.project.id, userId: reviewer.id } });
    expect((await call(apiVersions, '', {}, { token: await token(reviewer) })).status).toBe(403);
    await w.act(1, { intent: 'delete' });
    expect((await call(apiDownload, '/1/export', { number: '1' })).status).toBe(410);
    expect((await (await call(apiVersions, '')).json()).versions).toHaveLength(1);
  });
});
