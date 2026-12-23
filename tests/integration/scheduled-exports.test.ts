import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Project } from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { describeActivity } from '~/domain/activity';
import { parseCsvRecords } from '~/domain/csv';
import { fromRuleDraft, newAction, emptyDraft } from '~/domain/automations';
import { FolderStorage, S3_PART, fileStorage, storageKey } from '~/lib/file-storage.server';
import { addDailyJobs, takeJobs } from '~/lib/jobs.server';
import { exportRunJob } from '~/models/export-files.server';
import { JOB_HANDLERS, runDueJobs } from '~/models/jobs.server';
import {
  armAll,
  startByHand,
  startOver,
  switchExport,
  type ListedExport,
} from '~/models/scheduled-exports.server';
import { loader as pictureLoader } from '~/routes/file';
import { action as automationAction } from '~/routes/project-automation-new';
import { loader as exportLoader } from '~/routes/project-export';
import { loader as fileLoader } from '~/routes/scheduled-export-file';
import { action as createAction, loader as newLoader } from '~/routes/scheduled-export-new';
import { action as pageAction, loader as pageLoader } from '~/routes/scheduled-export';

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
import { startS3 } from './s3-server';

const STORAGE_ENV = [
  'FILES_DIR',
  'S3_ENDPOINT',
  'S3_BUCKET',
  'S3_REGION',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
];

type PageData = Awaited<ReturnType<typeof pageLoader>>;
type NewData = Awaited<ReturnType<typeof newLoader>>;
type Line = { external_id: string; consensus: unknown };

let dir: string;
let s3: Awaited<ReturnType<typeof startS3>>;
let orgId: string;
let project: Project;
let manager: { id: string; cookie: string };
let annotator: { id: string; cookie: string; email: string };
let forms = 0;

function useStorage(env: Record<string, string>) {
  for (const name of STORAGE_ENV) vi.stubEnv(name, env[name] ?? '');
}

const minutes = (n: number) => n * 60_000;
/** A moment every job of now is due at, whatever the clock of the machine does. */
let clock: Date;
/** Runs what is due, with the time standing at `clock`, until nothing is left. */
async function work() {
  for (let i = 0; i < 20; i += 1) {
    const { taken } = await runDueJobs(clock, { clock: () => clock });
    if (taken === 0) return;
  }
  throw new Error('the jobs do not end');
}
/** The same with the time going on far enough for every try of a failing job. */
async function workThroughRetries() {
  for (let i = 0; i < 4; i += 1) {
    await work();
    clock = new Date(clock.getTime() + minutes(3));
  }
}

beforeAll(async () => {
  s3 = await startS3();
});
afterAll(() => s3.stop());

beforeEach(async () => {
  await resetDb();
  dir = await mkdtemp(path.join(tmpdir(), 'lp-exports-'));
  s3.objects.clear();
  s3.uploads.clear();
  s3.log.length = 0;
  useStorage({ FILES_DIR: dir });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  clock = new Date(Date.now() + minutes(1));
  orgId = (await createOrg()).id;
  const pm = await createMember(orgId, 'PROJECT_MANAGER', { name: 'Pia' });
  const ann = await createMember(orgId, 'ANNOTATOR', { email: 'ann@example.test' });
  manager = { id: pm.id, cookie: await cookieFor(pm, orgId) };
  annotator = { id: ann.id, cookie: await cookieFor(ann, orgId), email: ann.email };
  project = await createTestProject(orgId, { name: 'Street Signs!', reviewRequired: false });
  await addToProject(project.id, ann);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

/** Tasks t1, t2, ... of which the first `finished` are labeled "positive". */
async function tasks(count: number, finished = count) {
  const made = await createTasks(
    project.id,
    Array.from({ length: count }, (_, i) => ({ text: `text ${i + 1}` })),
  );
  for (let i = 0; i < finished; i += 1) {
    await submitWork(project, annotator.id, { labels: ['positive'] });
  }
  return made;
}

const base = () => `/projects/${project.id}/export`;

function postNew(fields: Record<string, string> = {}, cookie = manager.cookie) {
  return run(
    createAction,
    makeRequest(`${base()}/schedules/new`, {
      cookie,
      form: {
        requestKey: `form-${++forms}`,
        name: 'Monday file',
        format: 'jsonl',
        content: 'new',
        days: 'never',
        hour: '6',
        keepDays: '30',
        ...fields,
      },
    }),
    { projectId: project.id },
  );
}

async function schedule(fields: Record<string, string> = {}): Promise<string> {
  const made = await postNew(fields);
  const id = locationOf(made)?.split('/').pop();
  if (!id) throw new Error(JSON.stringify(payload(made)));
  return id;
}

const post = (id: string, form: Record<string, string>, cookie = manager.cookie) =>
  run(pageAction, makeRequest(`${base()}/schedules/${id}`, { cookie, form }), {
    projectId: project.id,
    scheduleId: id,
  });

const page = async (id: string, cookie = manager.cookie) =>
  payload<PageData>(
    await run(pageLoader, makeRequest(`${base()}/schedules/${id}`, { cookie }), {
      projectId: project.id,
      scheduleId: id,
    }),
  );

const download = (runId: string, query = '', cookie = manager.cookie) =>
  run(fileLoader, makeRequest(`${base()}/files/${runId}${query}`, { cookie }), {
    projectId: project.id,
    exportRunId: runId,
  });

/** Starts one by hand, a minute after the last, and lets the jobs work. */
async function write(id: string) {
  clock = new Date(clock.getTime() + minutes(1));
  await startByHand(project, manager.id, id, `write-${++forms}`, clock);
  await work();
  return prisma.exportRun.findFirstOrThrow({
    where: { scheduleId: id },
    orderBy: [{ createdAt: 'desc' }],
  });
}

/** Every file in the folder, with its path. */
async function files(): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)))
    .sort();
}

const lines = (text: string) =>
  text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Line);
const linesOf = async (key: string) => lines(await readFile(path.join(dir, key), 'utf8'));
const idsOf = async (key: string) => (await linesOf(key)).map((line) => line.external_id);
const takenBackOf = async (key: string) =>
  parseCsvRecords(await readFile(path.join(dir, `${key}.taken-back.csv`), 'utf8')).map(
    (record) => record.values,
  );

const setLabel = (id: string, label: string, db: Pick<typeof prisma, 'task'> = prisma) =>
  db.task.update({ where: { id }, data: { consensus: { labels: [label] } } });

describe('a file', () => {
  it('holds what the Export tab gives, under a name with project, date and format', async () => {
    await tasks(3, 2);
    const id = await schedule({ content: 'complete', annotators: 'email' });
    const written = await write(id);
    const date = clock.toISOString();
    expect(written).toMatchObject({ state: 'DONE', tasks: 2, takenBack: null, error: null });
    expect(await files()).toEqual([
      `exports/${project.id}/${id}/street-signs-${date.slice(0, 10)}-${date.slice(11, 16).replace(':', '')}.jsonl`,
    ]);
    const text = await readFile(path.join(dir, written.key), 'utf8');
    expect(Number(written.bytes)).toBe(Buffer.byteLength(text));
    expect(lines(text).map((l) => l.external_id)).toEqual(['t1', 't2']);
    expect(text).toContain(annotator.email);
  });

  it('names annotators by pseudonym unless asked otherwise, and can hold unfinished tasks', async () => {
    await tasks(3, 2);
    const written = await write(await schedule({ content: 'all' }));
    expect(await idsOf(written.key)).toEqual(['t1', 't2', 't3']);
    expect(await readFile(path.join(dir, written.key), 'utf8')).not.toContain(annotator.email);
  });

  it('holds what the filter of the task table finds', async () => {
    await tasks(3);
    const written = await write(await schedule({ content: 'complete', filter: 'q=text+2' }));
    expect(await idsOf(written.key)).toEqual(['t2']);
  });

  it('is the only thing in the storage with a name, and that leads nowhere else', async () => {
    const name = (text: string) =>
      storageKey.export({ projectId: 'p1', scheduleId: 's1', name: text });
    expect(name('a-b_2.jsonl.taken-back.csv')).toBe('exports/p1/s1/a-b_2.jsonl.taken-back.csv');
    for (const text of ['', '.', '..', '../x', 'a/b', '.hidden', 'a..b', 'a.', 'a b', 'a\n']) {
      expect(() => name(text), text).toThrow('Not a storage key');
    }
    expect(() => storageKey.export({ projectId: '..', scheduleId: 's1', name: 'a' })).toThrow();
    const folder = new FolderStorage(dir);
    for (const key of ['files/p1/a.png', 'exports/a.csv', 'exports/p1/a.csv', 'incoming/a.b']) {
      await expect(folder.size(key), key).rejects.toThrow('Not a storage key');
    }
  });

  it('gets a name of its own when two are written in one minute', async () => {
    await tasks(1);
    const id = await schedule({ content: 'complete' });
    await startByHand(project, manager.id, id, 'one', clock);
    await work();
    await startByHand(project, manager.id, id, 'two', clock);
    await work();
    const names = await files();
    expect(names).toHaveLength(2);
    expect(names.some((name) => /-\d{4}-2\.jsonl$/.test(name))).toBe(true);
  });

  it('goes to a bucket and comes back from it', async () => {
    useStorage(s3.env);
    await tasks(2);
    const written = await write(await schedule({ content: 'complete' }));
    expect(written).toMatchObject({ state: 'DONE', tasks: 2 });
    const object = s3.objects.get(`/pictures/${written.key}`)!;
    expect(object).toMatchObject({ bytes: { length: Number(written.bytes) } });
    const taken = (await download(written.id)) as Response;
    expect(lines(await taken.text()).map((l) => l.external_id)).toEqual(['t1', 't2']);
  });

  it('goes to a bucket in parts when it is long, and is there only once it is placed', async () => {
    useStorage(s3.env);
    const key = storageKey.export({ projectId: 'p', scheduleId: 's', name: 'a-1.csv' });
    const chunk = 'ä€'.repeat(200_000);
    const count = Math.ceil((2.5 * S3_PART) / Buffer.byteLength(chunk));
    async function* long() {
      for (let i = 0; i < count; i += 1) yield i % 2 ? chunk : Buffer.from(chunk);
    }
    const file = await fileStorage()!.prepare(key, long(), 'text/csv');
    expect(s3.objects.size).toBe(0);
    await file.place();
    const object = s3.objects.get(`/pictures/${key}`)!;
    expect(object.type).toBe('text/csv');
    expect(object.bytes.length).toBe(file.bytes);
    expect(object.bytes.equals(Buffer.from(chunk.repeat(count)))).toBe(true);
    expect(s3.log.filter((line) => line.startsWith('PUT'))).toHaveLength(3);
    expect(s3.uploads.size).toBe(0);
  });

  it('is an error when the service answers "200" and could not put it together', async () => {
    useStorage(s3.env);
    const key = storageKey.export({ projectId: 'p', scheduleId: 's', name: 'a-1.csv' });
    async function* long() {
      yield Buffer.alloc(S3_PART + 1);
    }
    const file = await fileStorage()!.prepare(key, long(), 'text/csv');
    [...s3.uploads.values()][0].parts.set(1, Buffer.from('something else'));
    await expect(file.place()).rejects.toThrow('did not put the file together (InvalidPart)');
    expect(s3.objects.size).toBe(0);
  });

  it('is not left half in a bucket when the reading breaks off', async () => {
    useStorage(s3.env);
    const key = storageKey.export({ projectId: 'p', scheduleId: 's', name: 'a-1.jsonl' });
    async function* broken() {
      yield Buffer.alloc(S3_PART + 1);
      yield Buffer.alloc(S3_PART);
      throw new Error('the database went away');
    }
    await expect(fileStorage()!.prepare(key, broken(), 'text/plain')).rejects.toThrow('went away');
    expect(s3.log.filter((line) => line.startsWith('PUT'))).toHaveLength(2);
    expect(s3.uploads.size).toBe(0);
    expect(s3.objects.size).toBe(0);
  });
});

describe('what is new', () => {
  it('is everything first, and then what was finished or changed since', async () => {
    const [t1, t2] = await tasks(4, 2);
    const id = await schedule();
    const first = await write(id);
    expect(await idsOf(first.key)).toEqual(['t1', 't2']);

    const quiet = await write(id);
    expect(quiet).toMatchObject({ state: 'DONE', tasks: 0, takenBack: 0, bytes: null });
    expect(await files()).toEqual([first.key]);

    await submitWork(project, annotator.id, { labels: ['negative'] });
    await setLabel(t2.id, 'negative');
    const second = await write(id);
    expect(second.key).toMatch(/-new\.jsonl$/);
    const told = await linesOf(second.key);
    expect(told.map((l) => l.external_id)).toEqual(['t2', 't3']);
    expect(told[0].consensus).toEqual({ labels: ['negative'] });

    // back to what an earlier file said is news too
    await setLabel(t2.id, 'positive');
    await prisma.task.update({ where: { id: t1.id }, data: { adjudicatedAt: new Date() } });
    expect(await idsOf((await write(id)).key)).toEqual(['t1', 't2']);
  });

  it('includes finished work that came over from another tool', async () => {
    const [moved] = await tasks(2, 0);
    const id = await schedule();
    expect(await write(id)).toMatchObject({ tasks: 0, bytes: null });
    await prisma.task.update({
      where: { id: moved.id },
      data: {
        status: 'COMPLETE',
        importedFrom: 'label_studio',
        consensus: { labels: ['positive'] },
        completedAt: new Date(),
      },
    });
    const told = await linesOf((await write(id)).key);
    expect(told).toMatchObject([{ external_id: 't1', consensus: { labels: ['positive'] } }]);
    expect(await write(id)).toMatchObject({ tasks: 0, bytes: null });
  });

  it('includes a review that changed an accepted answer and left the result', async () => {
    const [t1] = await tasks(2);
    const id = await schedule();
    await write(id);
    const { id: assignmentId } = await prisma.assignment.findFirstOrThrow({
      where: { taskId: t1.id },
    });
    const review = { assignmentId, reviewerId: manager.id };
    await prisma.review.create({ data: { ...review, decision: 'APPROVE', spotCheck: true } });
    // a spot check is in no export
    expect((await write(id)).tasks).toBe(0);
    await prisma.review.create({ data: { ...review, decision: 'APPROVE', qaScore: 4 } });
    expect(await idsOf((await write(id)).key)).toEqual(['t1']);
  });

  it('names tasks that were opened again, deleted or left the filter, once', async () => {
    const [t1, t2, t3, t4] = await tasks(4);
    const id = await schedule({ filter: 'batch=' + (await prisma.batch.findFirstOrThrow()).id });
    await write(id);
    const other = await prisma.batch.create({
      data: { projectId: project.id, name: 'Other', format: 'JSONL' },
    });
    await prisma.task.update({ where: { id: t1.id }, data: { status: 'OPEN' } });
    await prisma.task.delete({ where: { id: t2.id } });
    await prisma.task.update({ where: { id: t3.id }, data: { batchId: other.id } });
    const second = await write(id);
    expect(second).toMatchObject({ state: 'DONE', tasks: 0, takenBack: 3 });
    const told = await takenBackOf(second.key);
    expect(told[0]).toEqual(['task_id', 'external_id', 'reason']);
    expect(told.slice(1).sort((a, b) => (a[1] < b[1] ? -1 : 1))).toEqual([
      [t1.id, 't1', 'opened again'],
      [t2.id, 't2', 'deleted'],
      [t3.id, 't3', 'no longer in the filter'],
    ]);
    expect((await write(id)).takenBack).toBe(0);

    // finished again with the same answer, it counts again
    await prisma.task.update({ where: { id: t1.id }, data: { status: 'COMPLETE' } });
    const third = await write(id);
    expect(await idsOf(third.key)).toEqual(['t1']);
    expect(third.takenBack).toBe(0);
    expect(await prisma.exportSent.count()).toBe(2);
    expect(t4.externalId).toBe('t4');
  });

  it('neither misses nor repeats a change that commits while the file is read', async () => {
    const [t1, t2, t3] = await tasks(3);
    const id = await schedule();

    // begun before the export and stamped with a time before it, committed after
    let commit = () => {};
    const held = new Promise<void>((resolve) => (commit = resolve));
    let begun = () => {};
    const ready = new Promise<void>((resolve) => (begun = resolve));
    const late = prisma.$transaction(
      async (tx) => {
        await setLabel(t1.id, 'negative', tx);
        await tx.task.update({
          where: { id: t1.id },
          data: { completedAt: new Date(clock.getTime() - minutes(60)) },
        });
        begun();
        await held;
      },
      { timeout: 60_000 },
    );
    await ready;

    // and one that commits after the snapshot was taken and before the file is read
    const real = FolderStorage.prototype.prepare;
    const prepare = vi.spyOn(FolderStorage.prototype, 'prepare');
    prepare.mockImplementationOnce(async function (this: FolderStorage, key, chunks) {
      await setLabel(t2.id, 'negative');
      return real.call(this, key, chunks);
    });
    const first = await write(id);
    commit();
    await late;

    const label = (list: Line[], ext: string) => list.find((l) => l.external_id === ext)?.consensus;
    const before = await linesOf(first.key);
    expect(before).toHaveLength(3);
    expect(label(before, 't1')).toEqual({ labels: ['positive'] });
    expect(label(before, 't2')).toEqual({ labels: ['positive'] });

    const after = await linesOf((await write(id)).key);
    expect(after.map((l) => l.external_id)).toEqual(['t1', 't2']);
    expect(label(after, 't1')).toEqual({ labels: ['negative'] });
    expect((await write(id)).tasks).toBe(0);
    expect(t3.externalId).toBe('t3');
  });

  it('holds everything again after "start over", also when a file is being written then', async () => {
    const [t1] = await tasks(2);
    const id = await schedule();
    await write(id);
    expect(await startOver(project, manager.id, id)).toBe(true);
    expect((await write(id)).tasks).toBe(2);

    await setLabel(t1.id, 'negative');
    const real = FolderStorage.prototype.prepare;
    vi.spyOn(FolderStorage.prototype, 'prepare').mockImplementationOnce(async function (
      this: FolderStorage,
      key,
      chunks,
    ) {
      await startOver(project, manager.id, id);
      return real.call(this, key, chunks);
    });
    const written = await write(id);
    expect(written).toMatchObject({ state: 'DONE', tasks: 2 });
    expect(await idsOf(written.key)).toEqual(['t1', 't2']);
    expect((await files()).filter((name) => name.endsWith('.partial'))).toEqual([]);
  });

  it('starts anew for an export that went over to everything and came back', async () => {
    await tasks(2);
    const id = await schedule();
    await write(id);
    const save = async (content: string) => {
      const { version } = (await page(id)).schedule;
      const fields = { intent: 'save', version, name: 'Monday file', format: 'jsonl', content };
      return post(id, { ...fields, days: 'never', hour: '6', keepDays: '30' });
    };
    expect(statusOf(await save('complete'))).toBe(302);
    expect(await prisma.exportSent.count()).toBe(0);
    await save('new');
    expect((await write(id)).tasks).toBe(2);
  });
});

describe('a restart', () => {
  it('in the middle of a file leaves nothing of it, and the file is written once', async () => {
    await tasks(3);
    const id = await schedule();
    await startByHand(project, manager.id, id, 'one', clock);
    // a process takes the job, writes half a file and is gone
    const [job] = await takeJobs(clock, 'gone', { leaseMs: minutes(1) });
    const { key } = await prisma.exportRun.update({
      where: { id: (job.payload as { runId: string }).runId },
      data: { state: 'RUNNING' },
    });
    await new FolderStorage(dir).write(key, Buffer.from('x'));
    await rm(path.join(dir, key));
    await writeFile(path.join(dir, `${key}.0123456789ab.partial`), '{"external_id":"t1"');
    await work();
    expect(await files()).toEqual([`${key}.0123456789ab.partial`]);

    clock = new Date(clock.getTime() + minutes(2));
    await work();
    expect(await files()).toEqual([key]);
    expect(await idsOf(key)).toEqual(['t1', 't2', 't3']);
    expect(await prisma.exportRun.count()).toBe(1);
  });

  it('between the name and the commit has the next try replace the file and not double it', async () => {
    const [t1, t2, t3] = await tasks(3);
    const id = await schedule();
    await write(id);
    await prisma.task.update({ where: { id: t1.id }, data: { status: 'OPEN' } });
    await setLabel(t2.id, 'negative');

    const real = FolderStorage.prototype.prepare;
    let left = 2;
    const prepare = vi.spyOn(FolderStorage.prototype, 'prepare').mockImplementation(async function (
      this: FolderStorage,
      key,
      chunks,
    ) {
      const file = await real.call(this, key, chunks);
      if (left-- <= 0 || key.endsWith('.csv')) return file;
      return {
        ...file,
        place: async () => {
          await file.place();
          throw new Error('the process stopped here');
        },
      };
    });
    const half = await write(id);
    expect(half.state).toBe('RUNNING');
    // both files are there and nothing is written down about them
    expect(await idsOf(half.key)).toEqual(['t2']);
    expect(await takenBackOf(half.key)).toHaveLength(2);
    expect(await prisma.exportSent.count()).toBe(3);

    // meanwhile the task is finished again as it was, and another one changes
    await prisma.task.update({ where: { id: t1.id }, data: { status: 'COMPLETE' } });
    await setLabel(t3.id, 'negative');
    clock = new Date(clock.getTime() + minutes(1));
    prepare.mockRestore();
    await work();
    const done = await prisma.exportRun.findUniqueOrThrow({ where: { id: half.id } });
    expect(done).toMatchObject({ state: 'DONE', key: half.key, tasks: 2, takenBack: 0 });
    expect(await idsOf(done.key)).toEqual(['t2', 't3']);
    expect((await files()).filter((name) => name.startsWith(half.key))).toEqual([half.key]);
  });

  it('gives a slow try whose job was taken over no name and no say', async () => {
    await tasks(2);
    const id = await schedule();
    await startByHand(project, manager.id, id, 'one', clock);
    const [job] = await takeJobs(clock, 'slow', { leaseMs: minutes(1) });
    let checks = 0;
    await exportRunJob.run(job.payload, {
      job,
      now: () => clock,
      // it has the job at the start and has lost it at the end
      holds: async () => ++checks === 1,
    });
    expect(await files()).toEqual([]);
    expect(await prisma.exportSent.count()).toBe(0);
    expect(await prisma.exportRun.findFirstOrThrow()).toMatchObject({ state: 'RUNNING' });
  });
});

describe('a storage that refuses', () => {
  const managersTold = () => prisma.notification.findMany({ where: { kind: 'export.failed' } });

  it('is on the list in words without its address, and told to the managers the second time', async () => {
    await tasks(2);
    await createMember(orgId, 'ADMIN');
    const id = await schedule();
    await writeFile(path.join(dir, 'taken'), 'a file where the folder should be');
    useStorage({ FILES_DIR: path.join(dir, 'taken') });

    const fail = async () => {
      clock = new Date(clock.getTime() + minutes(1));
      await startByHand(project, manager.id, id, `fail-${++forms}`, clock);
      await workThroughRetries();
    };
    await fail();
    const [first] = await prisma.exportRun.findMany();
    expect(first).toMatchObject({
      state: 'FAILED',
      error: 'The folder for files could not be written to',
    });
    expect(await managersTold()).toHaveLength(0);
    await fail();
    expect(await managersTold()).toHaveLength(2);
    await fail();
    expect(await managersTold()).toHaveLength(2);
    expect((await page(id)).schedule.failures).toBe(3);
    // it stays on, and nothing of what was not written counts as told
    expect(await prisma.exportSent.count()).toBe(0);

    useStorage({ FILES_DIR: dir });
    expect(await write(id)).toMatchObject({ state: 'DONE', tasks: 2 });
    expect((await page(id)).schedule.failures).toBe(0);
    const said = JSON.stringify([
      await prisma.job.findMany(),
      await managersTold(),
      await prisma.exportRun.findMany({ select: { error: true } }),
    ]);
    expect(said).not.toContain(dir);
  });

  it('says what a bucket answered and never with which key', async () => {
    await tasks(1);
    const id = await schedule();
    useStorage({ ...s3.env, S3_SECRET_ACCESS_KEY: 'wrong-secret' });
    await write(id);
    await workThroughRetries();
    const run = await prisma.exportRun.findFirstOrThrow();
    expect(run.error).toBe('The file storage answered 403 (SignatureDoesNotMatch)');
    useStorage({ ...s3.env, S3_ENDPOINT: 'http://127.0.0.1:9' });
    await write(id);
    await workThroughRetries();
    const last = await prisma.exportRun.findFirstOrThrow({ orderBy: { createdAt: 'desc' } });
    expect(last.error).toBe('The file storage could not be reached');
    const said = JSON.stringify(await prisma.job.findMany());
    for (const secret of ['wrong-secret', 'test-key', '127.0.0.1']) {
      expect(said).not.toContain(secret);
    }
  });

  it('fails at once when there is none, and offers no new export', async () => {
    const id = await schedule();
    useStorage({});
    await startByHand(project, manager.id, id, 'one', clock);
    await work();
    expect(await prisma.exportRun.findFirstOrThrow()).toMatchObject({
      state: 'FAILED',
      error: 'No storage for files is set up on this server',
    });
    const shown = await run(newLoader, makeRequest(`${base()}/schedules/new`, manager), {
      projectId: project.id,
    });
    expect(payload<NewData>(shown).storage).toBe(false);
    expect(statusOf(await postNew())).toBe(409);
    expect(statusOf(await post(id, { intent: 'write', requestKey: 'x' }))).toBe(409);
    // turning it off works without one, turning it on does not
    expect(statusOf(await post(id, { intent: 'switch', on: 'no' }))).toBe(302);
    expect(statusOf(await post(id, { intent: 'switch', on: 'yes' }))).toBe(409);
  });
});

describe('the clock', () => {
  const runs = () => prisma.exportRun.findMany({ orderBy: { createdAt: 'asc' } });
  const at = (text: string) => new Date(`${text}Z`);

  /** An export every day at six, made on a Tuesday. */
  async function daily() {
    clock = at('2030-01-01T05:00:00');
    const id = await schedule({ days: 'every', content: 'complete' });
    // the form counts from now; the test from its own day
    await prisma.job.deleteMany();
    await switchExport(project, manager.id, id, false, clock);
    await switchExport(project, manager.id, id, true, clock);
    return id;
  }

  it('writes at the time and has the next one ready', async () => {
    await tasks(1);
    const id = await daily();
    clock = at('2030-01-01T05:59:59');
    await work();
    expect(await runs()).toHaveLength(0);
    for (const day of ['01', '02']) {
      clock = at(`2030-01-${day}T06:00:01`);
      await work();
    }
    expect((await runs()).map((r) => [r.state, r.cause, r.eventKey])).toEqual([
      ['DONE', 'time', 'time:2030-01-01T06:00:00.000Z'],
      ['DONE', 'time', 'time:2030-01-02T06:00:00.000Z'],
    ]);
    const { next } = (await page(id)).schedule;
    expect(next.map((d) => new Date(d).toISOString().slice(0, 13))).toEqual([
      '2030-01-03T06',
      '2030-01-04T06',
      '2030-01-05T06',
    ]);
  });

  it('writes one file after days without a server', async () => {
    await tasks(1);
    const id = await daily();
    clock = at('2030-01-08T09:30:00');
    await work();
    expect(await runs()).toHaveLength(1);
    const { nextAt } = await prisma.exportSchedule.findUniqueOrThrow({ where: { id } });
    expect(nextAt).toEqual(at('2030-01-09T06:00:00'));
  });

  it('goes on when the clock is set back between the job and its work', async () => {
    const id = await daily();
    const due = at('2030-01-01T06:00:00');
    await JOB_HANDLERS['export-time'].run(
      { scheduleId: id, at: due.toISOString() },
      {
        job: { id: 'x', attempts: 1, maxAttempts: 5 },
        holds: async () => true,
        now: () => new Date(due.getTime() - 4000),
      },
    );
    const { nextAt } = await prisma.exportSchedule.findUniqueOrThrow({ where: { id } });
    expect(nextAt).toEqual(at('2030-01-02T06:00:00'));
  });

  it('writes nothing while it is off, or for a project that is over', async () => {
    const id = await daily();
    await switchExport(project, manager.id, id, false, clock);
    clock = at('2030-01-02T07:00:00');
    await work();
    await switchExport(project, manager.id, id, true, clock);
    await prisma.project.update({ where: { id: project.id }, data: { status: 'ARCHIVED' } });
    clock = at('2030-01-03T07:00:00');
    await work();
    expect(await runs()).toHaveLength(0);
    // and it is there again with the project
    await prisma.project.update({ where: { id: project.id }, data: { status: 'ACTIVE' } });
    clock = at('2030-01-04T07:00:00');
    await work();
    expect(await runs()).toHaveLength(1);
  });

  it('is wound up again once a day should a job have got lost', async () => {
    const id = await daily();
    await prisma.job.deleteMany();
    await armAll(clock);
    await armAll(clock);
    expect(await prisma.job.count({ where: { kind: 'export-time' } })).toBe(1);
    clock = at('2030-01-01T06:00:00');
    await work();
    expect(await prisma.exportRun.count({ where: { scheduleId: id } })).toBe(1);
  });

  it('goes on when whoever made it is gone', async () => {
    await tasks(1);
    await daily();
    const next = await createMember(orgId, 'ADMIN');
    await prisma.membership.deleteMany({ where: { userId: manager.id } });
    clock = at('2030-01-01T06:00:00');
    await work();
    expect(await runs()).toMatchObject([{ state: 'DONE' }]);
    const entry = await prisma.activity.findFirstOrThrow({
      where: { action: 'scheduled_export.written' },
    });
    expect(entry).toMatchObject({ actorId: null, actorName: 'Scheduled export “Monday file”' });
    expect(describeActivity(entry.action, entry.detail)).toBe('wrote 1 task to the file storage');
    const [{ id }] = await prisma.exportSchedule.findMany();
    expect((await page(id, await cookieFor(next, orgId))).schedule.madeBy).toBe('Pia');
  });
});

describe('two at once', () => {
  it('one waits for the other, and a third adds nothing', async () => {
    const [t1] = await tasks(2);
    const id = await schedule();
    const start = (key: string) => startByHand(project, manager.id, id, key, clock);
    expect(await start('one')).toBe('started');
    expect(await start('one')).toBe('again');
    expect(await start('two')).toBe('waiting');
    const [first] = await prisma.exportRun.findMany();
    await prisma.exportRun.update({ where: { id: first.id }, data: { state: 'RUNNING' } });
    expect(await start('two')).toBe('started');
    await setLabel(t1.id, 'negative');
    // both jobs are taken together; the second finds the first at work or done
    await work();
    clock = new Date(clock.getTime() + minutes(1));
    await work();
    const all = await prisma.exportRun.findMany({ orderBy: { eventKey: 'asc' } });
    expect(all.map((r) => r.state)).toEqual(['DONE', 'DONE']);
    expect(all.reduce((sum, r) => sum + (r.tasks ?? 0), 0)).toBe(2);
  });

  it('a form posted twice makes one export, and an old form saves over nothing', async () => {
    const [a, b] = await Promise.all([
      postNew({ requestKey: 'same' }),
      postNew({ requestKey: 'same' }),
    ]);
    expect(locationOf(a)).toBe(locationOf(b));
    expect(await prisma.exportSchedule.count()).toBe(1);

    const id = locationOf(a)!.split('/').pop()!;
    const { version } = (await page(id)).schedule;
    const form = { intent: 'save', format: 'csv', content: 'all', days: '1', hour: '7' };
    const save = (name: string) => post(id, { ...form, name, version, keepDays: '10' });
    // a run in between does not make the form old
    await write(id);
    expect(statusOf(await save('First'))).toBe(302);
    expect(statusOf(await save('Second'))).toBe(409);
    expect((await prisma.exportSchedule.findFirstOrThrow()).name).toBe('First');
  });
});

describe('files that are over', () => {
  const day = () => addDailyJobs(JOB_HANDLERS, clock).then(work);

  it('go after the days that were set, and their line stays', async () => {
    const [t1] = await tasks(2);
    const id = await schedule({ keepDays: '2' });
    const first = await write(id);
    await prisma.task.update({ where: { id: t1.id }, data: { status: 'OPEN' } });
    clock = new Date(clock.getTime() + minutes(36 * 60));
    const second = await write(id);
    expect(await files()).toHaveLength(3);
    clock = new Date(clock.getTime() + minutes(24 * 60));
    await day();
    expect(await files()).toEqual([second.key, `${second.key}.taken-back.csv`]);
    expect(statusOf(await download(first.id))).toBe(410);
    const shown = (await page(id)).schedule.runs;
    expect(shown.map((r) => [r.file, r.removed])).toEqual([
      [second.key.split('/').pop(), false],
      [first.key.split('/').pop(), true],
    ]);
    clock = new Date(clock.getTime() + minutes(3 * 24 * 60));
    await day();
    expect(await files()).toEqual([]);
    clock = new Date(clock.getTime() + minutes(366 * 24 * 60));
    await day();
    expect(await prisma.exportRun.count()).toBe(0);
  });

  it('go with their export', async () => {
    await tasks(1);
    const id = await schedule();
    const kept = await write(await schedule({ content: 'complete' }));
    const gone = await write(id);
    expect(statusOf(await post(id, { intent: 'remove' }))).toBe(302);
    // before the job was there, nobody gets the file any more
    expect(statusOf(await download(gone.id))).toBe(404);
    await work();
    expect(await files()).toEqual([kept.key]);
    expect(await prisma.exportRun.count()).toBe(1);
  });

  it('a run whose job is gone fails, so that the next one can start', async () => {
    const id = await schedule();
    await startByHand(project, manager.id, id, 'one', clock);
    await prisma.job.deleteMany();
    clock = new Date(clock.getTime() + minutes(25 * 60));
    await day();
    expect(await prisma.exportRun.findFirstOrThrow()).toMatchObject({ state: 'FAILED' });
    expect(await write(id)).toMatchObject({ state: 'DONE' });
  });
});

describe('who gets a file', () => {
  it('is who may export labels, and it is recorded', async () => {
    await tasks(2);
    const id = await schedule();
    const written = await write(id);
    const answer = (await download(written.id)) as Response;
    expect(answer.headers.get('Content-Disposition')).toBe(
      `attachment; filename="${written.key.split('/').pop()}"`,
    );
    expect(answer.headers.get('Cache-Control')).toBe('no-store');
    expect(lines(await answer.text())).toHaveLength(2);
    const entries = await prisma.activity.findMany({ where: { action: 'export.scheduled_file' } });
    expect(entries.map((e) => [e.actorId, e.projectId])).toEqual([[manager.id, project.id]]);
    // nothing was taken back, so there is no second file
    expect(statusOf(await download(written.id, '?part=taken-back'))).toBe(404);
    expect(statusOf(await download(written.id, '?part=other'))).toBe(400);
  });

  it('is nobody else, whatever they ask for', async () => {
    await tasks(1);
    const id = await schedule();
    const written = await write(id);
    const foreignOrg = await createOrg('Other');
    const foreign = await createMember(foreignOrg.id, 'ADMIN');
    const others: Array<[string, number]> = [
      [annotator.cookie, 403],
      [await cookieFor(await createMember(orgId, 'REVIEWER'), orgId), 404],
      [await cookieFor(foreign, foreignOrg.id), 404],
    ];
    for (const [cookie, status] of others) {
      expect(statusOf(await download(written.id, '', cookie))).toBe(status);
      expect(
        statusOf(
          await run(pageLoader, makeRequest('/', { cookie }), {
            projectId: project.id,
            scheduleId: id,
          }),
        ),
      ).toBe(status);
      expect(statusOf(await postNew({}, cookie))).toBe(status);
      expect(statusOf(await post(id, { intent: 'remove' }, cookie))).toBe(status);
    }
    expect(await prisma.exportSchedule.count()).toBe(1);

    // nor through another project of the same organisation
    const other = await createTestProject(orgId, { name: 'Other' });
    const params = { projectId: other.id, exportRunId: written.id, scheduleId: id };
    const request = () => makeRequest('/', { cookie: manager.cookie });
    expect(statusOf(await run(fileLoader, request(), params))).toBe(404);
    expect(statusOf(await run(pageLoader, request(), params))).toBe(404);
  });

  it('is nobody through the route for pictures', async () => {
    await tasks(1);
    const written = await write(await schedule());
    for (const sealed of [written.key, encodeURIComponent(written.key), written.id]) {
      const answer = await run(
        pictureLoader,
        makeRequest(`/files/${sealed}`, { cookie: manager.cookie }),
        { sealed },
      );
      expect(statusOf(answer)).toBe(404);
    }
  });
});

describe('with an automation', () => {
  it('writes when a batch is done', async () => {
    await tasks(2, 1);
    const id = await schedule();
    const start = emptyDraft('batch.completed');
    const rule = {
      ...start,
      actions: [{ ...newAction('export', 'batch.completed', 'a1'), schedule: id }],
    };
    const automate = (draft: typeof rule) =>
      run(
        automationAction,
        makeRequest(`/projects/${project.id}/automations/new`, {
          cookie: manager.cookie,
          form: {
            requestKey: `rule-${++forms}`,
            name: 'Done',
            enabled: 'on',
            rule: JSON.stringify(fromRuleDraft(draft)),
          },
        }),
        { projectId: project.id },
      );
    const foreign = { ...rule, actions: [{ ...rule.actions[0], schedule: 'another' }] };
    expect(statusOf(await automate(foreign))).toBe(400);
    expect(statusOf(await automate(rule))).toBe(302);
    await submitWork(project, annotator.id, { labels: ['negative'] });
    await work();
    expect(await prisma.exportRun.findMany()).toMatchObject([
      { state: 'DONE', cause: 'automation', causeName: 'Done', tasks: 2 },
    ]);
    const entry = await prisma.activity.findFirstOrThrow({
      where: { action: 'scheduled_export.started' },
    });
    expect(describeActivity(entry.action, entry.detail)).toBe(
      'started the scheduled export “Monday file”, since the batch “batch” is done',
    );
  });
});

describe('the pages', () => {
  it('show when it is due, how it went and what it holds', async () => {
    await tasks(2);
    const id = await schedule({ filter: 'q=text', days: '1' });
    await write(id);
    const shown = (await page(id)).schedule;
    expect(shown.sentence).toBe(
      'JSON Lines with what is new since the last file (Search: “text”). Written on Mondays at 06:00 UTC, kept for 30 days.',
    );
    expect(shown.next).toHaveLength(3);
    expect(shown.runs).toMatchObject([
      { state: 'DONE', tasks: 2, cause: 'hand', causeName: 'Pia' },
    ]);
    expect(shown.folder).toBe(`exports/${project.id}/${id}/`);

    const tab = payload<{ scheduled: { exports: ListedExport[]; storage: boolean } }>(
      await run(exportLoader, makeRequest(base(), { cookie: manager.cookie }), {
        projectId: project.id,
      }),
    );
    expect(tab.scheduled).toMatchObject({
      storage: true,
      exports: [{ id, name: 'Monday file', enabled: true, lastRun: { tasks: 2 } }],
    });
  });

  it('the form counts what the filter it was given finds', async () => {
    await tasks(3, 2);
    const shown = payload<NewData>(
      await run(
        newLoader,
        makeRequest(`${base()}/schedules/new?q=text&sort=-id`, { cookie: manager.cookie }),
        { projectId: project.id },
      ),
    );
    expect(shown.form).toMatchObject({
      tasks: { finished: 2, all: 3 },
      filter: 'q=text',
      filterText: 'Search: “text”',
      batches: null,
    });
  });
});
