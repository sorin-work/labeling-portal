import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_MOVE_BYTES } from '~/domain/moving/common';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';
import { fileStorage, storageKey } from '~/lib/file-storage.server';
import { adjudicateTask } from '~/models/adjudication.server';
import { deleteBatch } from '~/models/batches.server';
import { decideOnBatch } from '~/models/client-batches.server';
import { exportTasks } from '~/models/export.server';
import { startUpload } from '~/models/files.server';
import { promoteToGold } from '~/models/gold.server';
import { pictureAddress, candidates } from '~/models/move.server';
import { runPrelabel } from '~/models/prelabel.server';
import { claimNextTask } from '~/models/queue.server';
import { schemaUsage } from '~/models/projects.server';
import { recordReview } from '~/models/reviews.server';
import { lookForSigns } from '~/models/work-signs.server';
import { refreshTaskStatus } from '~/models/tasks.server';
import { action, loader } from '~/routes/project-move';
import { loader as adjudicationLoader } from '~/routes/project-adjudication';
import { loader as annotatorLoader } from '~/routes/project-annotator';
import { loader as batchLoader } from '~/routes/batch-detail';
import { loader as clientTaskLoader } from '~/routes/client-task';
import { loader as clientBatchLoader } from '~/routes/client-batch';
import { loader as costLoader } from '~/routes/payouts';
import { loader as dashboardLoader } from '~/routes/dashboard';
import { loader as earningsLoader } from '~/routes/earnings';
import { loader as linesLoader } from '~/routes/pay-lines';
import { loader as membersLoader } from '~/routes/project-members';
import { loader as myWorkLoader } from '~/routes/my-work';
import { loader as overviewLoader } from '~/routes/project-overview';
import { loader as progressLoader } from '~/routes/project-progress';
import { loader as qualityLoader } from '~/routes/project-quality';
import { loader as reviewLoader } from '~/routes/project-review';
import { loader as auditsLoader } from '~/routes/quality-audits';
import { loader as taskLoader } from '~/routes/task-detail';

import { bytes, fixture, zipOf } from '../unit/moving/helpers';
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
import { createRun, runNumbers } from '~/models/model-runs.server';
import { runDueJobs } from '~/models/jobs.server';

type Shown = {
  error?: string;
  asks?: string[];
  changed?: boolean;
  created?: { id: string };
  duplicates?: { inProject: number; inFile: number };
  preview?: {
    tool: string;
    answered: number;
    open: number;
    leftOut: number;
    missingPictures: number;
    labels: Array<{ label: string; count: number }>;
    problems: Array<{ line: number; message: string }>;
    seen: string;
  };
};

type Form = Record<string, string>;

async function office() {
  const org = await createOrg();
  const pm = await createMember(org.id, 'PROJECT_MANAGER');
  const cookie = await cookieFor(pm, org.id);
  const send = async (content: Uint8Array, name: string, form: Form) => {
    const file = new File([content as BlobPart], name);
    return run(
      action,
      makeRequest('/projects/move', {
        cookie,
        form: { once: 'press-1', projectName: 'Moved over', ...form, file },
      }),
    );
  };
  const look = async (content: Uint8Array, name: string, form: Form = {}) =>
    payload<Shown>(await send(content, name, { ...form, intent: 'move-read' }));
  /** Looks at the file and then does what it showed, as the page does. */
  const move = async (content: Uint8Array, name: string, form: Form = {}) => {
    const { preview, error } = await look(content, name, form);
    if (!preview) throw new Error(error);
    const result = await send(content, name, { ...form, intent: 'move', seen: preview.seen });
    const at = /\/projects\/([^/]+)\/batches\/([^/]+)$/.exec(locationOf(result) ?? '');
    if (!at) throw new Error(JSON.stringify(payload<Shown>(result)));
    return { projectId: at[1], batchId: at[2] };
  };
  const tasksOf = (projectId: string) =>
    prisma.task.findMany({ where: { projectId }, orderBy: { position: 'asc' } });
  return { org, pm, cookie, send, look, move, tasksOf };
}

const texts = (rows: Array<[string, string]>) =>
  bytes(rows.map(([text, label]) => JSON.stringify({ text, label })).join('\n'));

beforeEach(resetDb);
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('moving work over', () => {
  it('shows the file first and creates nothing', async () => {
    const w = await office();
    const { preview } = await w.look(fixture('label-studio-entities.json'), 'ls.json');
    expect(preview).toMatchObject({
      tool: 'label_studio',
      answered: 2,
      open: 2,
      labels: [
        { label: 'Person', count: 1 },
        { label: 'Place', count: 1 },
      ],
    });
    expect(await prisma.project.count()).toBe(0);
    expect(await prisma.batch.count()).toBe(0);
    expect(await prisma.activity.count()).toBe(0);
  });

  it('makes a project whose finished tasks nobody here did', async () => {
    const w = await office();
    const { projectId, batchId } = await w.move(fixture('label-studio-entities.json'), 'ls.json');
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    expect(project).toMatchObject({ name: 'Moved over', kind: 'NER', status: 'DRAFT' });
    const tasks = await w.tasksOf(projectId);
    expect(tasks.map((t) => [t.externalId, t.status, t.importedFrom, t.takenSlots])).toEqual([
      ['11', 'COMPLETE', 'label_studio', 0],
      ['12', 'COMPLETE', 'label_studio', 0],
      ['13', 'OPEN', null, 0],
      ['14', 'OPEN', null, 0],
    ]);
    expect(tasks[0].consensus).toMatchObject({ spans: [{ label: 'Person' }, { label: 'Place' }] });
    expect(tasks[0].completedAt).not.toBeNull();
    expect(await prisma.assignment.count()).toBe(0);
    // the project, its first instructions and the batch, each once
    const actions = (await prisma.activity.findMany()).map((entry) => entry.action);
    expect(actions.sort()).toEqual(['batch.imported', 'project.created']);
    // the page of the batch still says what did not come over
    const page = payload<{ moved: { tool: string; report: { problems: unknown[] } } }>(
      await run(batchLoader, makeRequest('/x', { cookie: w.cookie }), { projectId, batchId }),
    );
    expect(page.moved).toMatchObject({ tool: 'label_studio', report: { answered: 2, open: 2 } });
    expect(page.moved.report.problems).toHaveLength(2);
  });

  it('does only what was shown', async () => {
    const w = await office();
    const file = texts([
      ['a b', 'x'],
      ['c d', 'y'],
    ]);
    const { preview } = await w.look(file, 'x.jsonl');
    const other = await w.send(file, 'x.jsonl', {
      intent: 'move',
      seen: preview!.seen,
      as: 'gold',
    });
    expect(statusOf(other)).toBe(409);
    expect(payload<Shown>(other)).toMatchObject({ changed: true });
    expect(await prisma.project.count()).toBe(0);
  });

  it('notices when the same labels would go to other tasks', async () => {
    const w = await office();
    const project = await createTestProject(w.org.id);
    const file = bytes('{"text":"good","label":1}\n{"text":"bad","label":0}');
    const into = { project: project.id, labelNames: 'negative\npositive' };
    const { preview } = await w.look(file, 'x.jsonl', into);
    const swapped = await w.send(file, 'x.jsonl', {
      ...into,
      labelNames: 'positive\nnegative',
      intent: 'move',
      seen: preview!.seen,
    });
    // as many tasks, answers and labels as before, and every one of them wrong
    expect(statusOf(swapped)).toBe(409);
    expect(await prisma.task.count()).toBe(0);
  });

  it('makes one project when the button is pressed twice', async () => {
    const w = await office();
    const file = texts([
      ['a b', 'x'],
      ['c d', 'y'],
    ]);
    const { preview } = await w.look(file, 'x.jsonl');
    const press = () => w.send(file, 'x.jsonl', { intent: 'move', seen: preview!.seen });
    const both = await Promise.all([press(), press()]);
    expect(locationOf(both[0])).toMatch(/^\/projects\//);
    expect(locationOf(both[1])).toBe(locationOf(both[0]));
    expect(await prisma.project.count()).toBe(1);
    expect(await prisma.task.count()).toBe(2);
  });

  it('asks about rows that are there already, and leaves no empty project behind', async () => {
    const w = await office();
    const twice = texts([
      ['a b', 'x'],
      ['A  B', 'y'],
    ]);
    const { preview } = await w.look(twice, 'x.jsonl');
    const asked = await w.send(twice, 'x.jsonl', { intent: 'move', seen: preview!.seen });
    expect(statusOf(asked)).toBe(409);
    expect(payload<Shown>(asked).duplicates).toMatchObject({ inFile: 1 });
    expect(await prisma.project.count()).toBe(0);

    const { projectId } = await w.move(twice, 'x.jsonl', { duplicates: 'skip' });
    expect(await prisma.task.count({ where: { projectId } })).toBe(1);
    const again = await w.look(twice, 'x.jsonl', { project: projectId });
    const inProject = await w.send(twice, 'x.jsonl', {
      intent: 'move',
      project: projectId,
      once: 'press-2',
      seen: again.preview!.seen,
    });
    expect(payload<Shown>(inProject).duplicates).toMatchObject({ inProject: 2 });
  });

  it('compares a model with answers from elsewhere, on which nobody here agreed', async () => {
    const w = await office();
    const file = texts([
      ['a b', 'x'],
      ['c d', 'y'],
    ]);
    const { projectId } = await w.move(file, 'x.jsonl');
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const answers = (await w.tasksOf(projectId)).map((task) =>
      JSON.stringify({ task_id: task.id, prediction: 'x' }),
    );
    const made = await createRun(project, w.pm, {
      name: 'always x',
      note: '',
      target: { scope: 'PROJECT' },
      bytes: new TextEncoder().encode(answers.join('\n')),
      fileName: 'run.jsonl',
      requestKey: 'run-1',
    });
    if (!made.ok) throw new Error(made.error);
    await runDueJobs(new Date(Date.now() + 60_000));
    expect((await runNumbers([made.id])).get(made.id)).toMatchObject({
      judged: 2,
      right: 1,
      agreed: 0,
    });
  });

  it('brings answers as suggestions or as gold', async () => {
    const w = await office();
    const file = texts([
      ['a b', 'x'],
      ['c d', 'y'],
    ]);
    const first = await w.move(file, 'x.jsonl', { as: 'suggestion' });
    for (const task of await w.tasksOf(first.projectId)) {
      expect(task).toMatchObject({ status: 'OPEN', suggestionSource: 'file', importedFrom: null });
    }
    const second = await w.move(file, 'x.jsonl', { as: 'gold', once: 'press-2' });
    for (const task of await w.tasksOf(second.projectId)) {
      expect(task).toMatchObject({ status: 'OPEN', isGold: true, consensus: null });
      expect(task.goldAnswer).not.toBeNull();
    }
  });

  it('lets a reviewer settle each answer first when that is wanted', async () => {
    const w = await office();
    const file = texts([
      ['a b', 'x'],
      ['c d', 'y'],
    ]);
    const { projectId, batchId } = await w.move(file, 'x.jsonl', { review: 'on' });
    const rita = await createMember(w.org.id, 'REVIEWER');
    await addToProject(projectId, rita);
    // a draft is there for managers only
    await prisma.project.update({ where: { id: projectId }, data: { status: 'ACTIVE' } });
    const [task, other] = await w.tasksOf(projectId);
    expect(task).toMatchObject({ status: 'ADJUDICATION', consensus: null });
    expect(task.majority).toEqual({ labels: ['x'] });
    const cookie = await cookieFor(rita, w.org.id);
    const list = payload<{ tasks: Array<{ importedFrom: string }>; waiting: number }>(
      await run(adjudicationLoader, makeRequest('/x', { cookie }), { projectId }),
    );
    expect(list).toMatchObject({ waiting: 2, tasks: [{ importedFrom: 'hugging_face' }, {}] });
    // its labels cannot be taken out of the schema while they wait
    const usage = await schemaUsage(projectId);
    expect(usage.names.get('x')).toMatchObject({ consensus: 1 });

    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    await adjudicateTask(project, task.id, rita.id, { kind: 'consensus' }, 'Fits');
    await adjudicateTask(
      project,
      other.id,
      rita.id,
      { kind: 'own', answer: { labels: ['x'] } },
      'It is x',
    );
    const settled = await w.tasksOf(projectId);
    expect(settled.map((t) => [t.status, t.consensus])).toEqual([
      ['COMPLETE', { labels: ['x'] }],
      ['COMPLETE', { labels: ['x'] }],
    ]);
    expect(await deleteBatch(projectId, batchId, w.pm.id)).toMatchObject({ ok: false });
    // her decisions are no reviews: nothing is paid for them and no number of hers moves
    expect(await prisma.review.count()).toBe(0);
  });

  it('keeps to the kind and the labels of a project that is there', async () => {
    const w = await office();
    const project = await createTestProject(w.org.id, { schema: SCHEMA_TEMPLATES.ner });
    const wrong = await w.look(texts([['a b', 'x']]), 'x.jsonl', { project: project.id });
    expect(wrong.error).toContain('Choose another project');
    const sentiment = await createTestProject(w.org.id);
    const file = texts([
      ['good', 'Positive'],
      ['so so', 'mixed'],
    ]);
    await w.move(file, 'x.jsonl', { project: sentiment.id, open: 'leave' });
    const tasks = await w.tasksOf(sentiment.id);
    expect(tasks.map((task) => task.consensus)).toEqual([{ labels: ['positive'] }]);
  });

  it('is for managers, and only for projects of their own organisation', async () => {
    const w = await office();
    const file = texts([['a b', 'x']]);
    const other = await createOrg();
    const foreign = await createTestProject(other.id);
    expect(statusOf(await w.send(file, 'x.jsonl', { intent: 'move', project: foreign.id }))).toBe(
      404,
    );
    const link = makeRequest(`/projects/move?project=${foreign.id}`, { cookie: w.cookie });
    expect(statusOf(await run(loader, link))).toBe(404);
    for (const role of ['ANNOTATOR', 'REVIEWER', 'CLIENT'] as const) {
      const cookie = await cookieFor(await createMember(w.org.id, role), w.org.id);
      expect(statusOf(await run(loader, makeRequest('/projects/move', { cookie })))).toBe(403);
      const form = { intent: 'move', file: new File([file as BlobPart], 'x.jsonl') };
      const sent = await run(action, makeRequest('/projects/move', { cookie, form }));
      expect(statusOf(sent)).toBe(403);
    }
    const archived = await createTestProject(w.org.id, { status: 'ARCHIVED' });
    expect((await w.look(file, 'x.jsonl', { project: archived.id })).error).toContain('Archived');
  });

  it('refuses files that are too large, before and after reading them', async () => {
    const w = await office();
    const over = await w.send(new Uint8Array(MAX_MOVE_BYTES + 200_000), 'x.json', {
      intent: 'move-read',
    });
    expect(statusOf(over)).toBe(413);
  });
});

describe('pictures', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'lp-move-'));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));
  afterAll(() => vi.unstubAllEnvs());

  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );
  const yolo = (names: string[]) =>
    zipOf({
      'classes.txt': 'car\nbus\n',
      ...Object.fromEntries(names.map((name) => [`labels/${name}.txt`, '0 0.5 0.5 1 1\n'])),
    });

  it('puts names into the address that is given, and asks for one without', async () => {
    expect(pictureAddress('https://p.example.com/{file}', '/data/upload/1/1a2b3c4d-a b.jpg')).toBe(
      'https://p.example.com/a%20b.jpg',
    );
    expect(pictureAddress('https://p.example.com/x/', 'train/a.jpg')).toBe(
      'https://p.example.com/x/train/a.jpg',
    );
    expect(pictureAddress('https://p.example.com/{name}.png', 'a.jpg')).toBe(
      'https://p.example.com/a.png',
    );
    expect(candidates('/home/me/set/a.jpg')).toEqual([
      'home/me/set/a.jpg',
      'me/set/a.jpg',
      'set/a.jpg',
      'a.jpg',
    ]);

    const w = await office();
    const file = fixture('label-studio-boxes.json');
    const without = await w.look(file, 'ls.json');
    // a path of the other server is no path of this one
    expect(without.preview).toMatchObject({ missingPictures: 1, leftOut: 1 });
    const { projectId } = await w.move(file, 'ls.json', {
      pictures: 'https://p.example.com/{file}',
    });
    const tasks = await w.tasksOf(projectId);
    expect(tasks.map((task) => (task.data as { image: string }).image)).toEqual([
      'https://pictures.example.com/street-1.jpg',
      'https://p.example.com/street-2.jpg',
      'https://pictures.example.com/street-3.jpg',
    ]);
    const inside = await w.look(file, 'ls.json', { pictures: 'http://10.0.0.7/{file}' });
    expect(inside.preview?.problems).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining('not a public web address') }),
    );
  });

  it('goes through the storage, which also says how large the pictures are', async () => {
    vi.stubEnv('FILES_DIR', dir);
    const w = await office();
    const file = yolo(['a', 'b']);
    // with the size known the project can be made before its pictures are there
    const form = { width: '100', height: '100' };
    const made = payload<Shown>(await w.send(file, 'set.zip', { ...form, intent: 'move-project' }));
    const project = made.created!.id;
    expect(await prisma.task.count({ where: { projectId: project } })).toBe(0);

    const target = await prisma.project.findUniqueOrThrow({ where: { id: project } });
    const size = PNG.length;
    const started = await startUpload(w.pm.id, target, { name: 'a.png', bytes: size });
    if (!started.ok) throw new Error(started.error);
    await fileStorage()!.write(storageKey.upload(started), PNG, 'image/png');
    const { preview } = await w.look(file, 'set.zip', { project, uploads: started.id });
    // b.png was not sent
    expect(preview).toMatchObject({ leftOut: 1, missingPictures: 1 });
    await w.move(file, 'set.zip', { project, uploads: started.id });
    const [task, ...more] = await w.tasksOf(project);
    expect(more).toEqual([]);
    expect(task.data).toMatchObject({ image_url: 'a.png' });
    expect(await prisma.storedFile.count({ where: { projectId: project } })).toBe(1);
  });
});

describe('what counts submissions', () => {
  /** Two annotators, a reviewer, gold, money, an open claim, something waiting and an extra annotator. */
  async function busyProject() {
    const org = await createOrg();
    const created = await createTestProject(org.id, { overlap: 2, reviewSamplePercent: 100 });
    const [admin, pm, rita, ann, ben, client] = [
      await createMember(org.id, 'ADMIN'),
      await createMember(org.id, 'PROJECT_MANAGER'),
      await createMember(org.id, 'REVIEWER'),
      await createMember(org.id, 'ANNOTATOR'),
      await createMember(org.id, 'ANNOTATOR'),
      await createMember(org.id, 'CLIENT'),
    ];
    const project = await prisma.project.update({
      where: { id: created.id },
      data: {
        rateCents: 25,
        reviewRateCents: 5,
        budgetCents: 100_000,
        agreementThreshold: 0.9,
        maxExtraAnnotators: 1,
        dailyTaskLimit: 50,
      },
    });
    await addToProject(project.id, rita, ann, ben);
    await prisma.projectClient.create({ data: { projectId: project.id, userId: client.id } });
    const tasks = await createTasks(
      project.id,
      Array.from({ length: 12 }, (_, i) => ({ text: `text number ${i}` })),
    );
    await prisma.task.update({
      where: { id: tasks[0].id },
      data: { isGold: true, goldAnswer: { labels: ['positive'] } },
    });
    const done: string[] = [];
    for (let i = 0; i < 9; i++) {
      for (const [who, label] of [
        [ann, 'positive'],
        [ben, i % 4 ? 'positive' : 'negative'],
      ] as const) {
        const work = await submitWork(project, who.id, { labels: [label] });
        done.push(work.id);
      }
    }
    // answers to gold tasks need no review; three of the others stay waiting
    const waiting = await prisma.assignment.findMany({
      where: { id: { in: done }, reviewStatus: 'PENDING' },
      orderBy: { id: 'asc' },
    });
    expect(waiting.length).toBeGreaterThan(5);
    for (const { id } of waiting.slice(0, -3)) {
      const review = await recordReview(id, rita.id, {
        decision: 'APPROVE',
        qaScore: 4,
        feedback: '',
      });
      if (!review.ok) throw new Error(review.error);
    }
    // the work of two weeks, so that there is a pace, a forecast and pay that is due
    for (const [i, id] of done.entries()) {
      const back = `${(i % 14) + 1} days`;
      await prisma.$executeRaw`
        UPDATE "Assignment" SET "claimedAt" = "claimedAt" - ${back}::interval,
          "submittedAt" = "submittedAt" - ${back}::interval,
          "reviewedAt" = "reviewedAt" - ${back}::interval,
          "payableAt" = "payableAt" - ${back}::interval, "activeSeconds" = ${30 + i}
        WHERE id = ${id}`;
      await prisma.$executeRaw`
        UPDATE "Review" SET "createdAt" = "createdAt" - ${back}::interval
        WHERE "assignmentId" = ${id}`;
    }
    // and somebody is in the middle of a task
    expect((await claimNextTask(project, ann.id)).ok).toBe(true);
    return { org, project, admin, pm, rita, ann, ben, client };
  }

  /** Every page that shows a number about people, work, time or money, for who sees it. */
  async function numbers(w: Awaited<ReturnType<typeof busyProject>>) {
    const id = { projectId: w.project.id };
    const pages: Array<[string, unknown]> = [];
    const open = async (
      name: string,
      who: { id: string },
      page: Parameters<typeof run>[0],
      params: Record<string, string> = {},
    ) => {
      const cookie = await cookieFor(who, w.org.id);
      const result = await run(page, makeRequest('/x', { cookie }), params);
      expect(statusOf(result), name).toBe(200);
      pages.push([name, JSON.parse(JSON.stringify(payload(result)))]);
    };
    await open('dashboard, admin', w.admin, dashboardLoader);
    await open('dashboard, manager', w.pm, dashboardLoader);
    await open('dashboard, reviewer', w.rita, dashboardLoader);
    await open('dashboard, annotator', w.ann, dashboardLoader);
    await open('payouts', w.admin, costLoader);
    await open('pay lines', w.admin, linesLoader);
    await open('earnings', w.ann, earningsLoader);
    await open('earnings, reviewer', w.rita, earningsLoader);
    await open('my work', w.ann, myWorkLoader);
    await open('overview', w.pm, overviewLoader, id);
    await open('progress, admin', w.admin, progressLoader, id);
    await open('quality', w.pm, qualityLoader, id);
    await open('members', w.pm, membersLoader, id);
    await open('review', w.rita, reviewLoader, id);
    await open('audits', w.pm, auditsLoader, id);
    await open('annotator', w.pm, annotatorLoader, { ...id, userId: w.ann.id });
    await open('annotator, second', w.pm, annotatorLoader, { ...id, userId: w.ben.id });
    return Object.fromEntries(pages);
  }

  /** The places at which two values differ, as paths. */
  function differences(a: unknown, b: unknown, at = ''): string[] {
    if (Object.is(a, b)) return [];
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return [at];
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].flatMap((key) =>
      differences(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
        at ? `${at}.${key}` : key,
      ),
    );
  }

  /** Every row of every table, as one hash per table. */
  async function fingerprint() {
    const tables = await prisma.$queryRaw<Array<{ name: string }>>`
      SELECT tablename AS name FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY 1`;
    const prints: Record<string, string> = {};
    for (const { name } of tables) {
      const [row] = await prisma.$queryRawUnsafe<Array<{ hash: string }>>(
        `SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS hash FROM "${name}" t`,
      );
      prints[name] = row.hash;
    }
    return prints;
  }

  it('does not see answers that were given elsewhere', async () => {
    const w = await busyProject();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60 * 60_000 });
    const cookie = await cookieFor(w.pm, w.org.id);
    const before = await numbers(w);
    expect(before['progress, admin']).toMatchObject({ forecast: { kind: 'range' } });
    const tables = await fingerprint();

    const file = texts(
      Array.from({ length: 40 }, (_, i) => [
        `from elsewhere ${i}`,
        i % 3 ? 'positive' : 'negative',
      ]),
    );
    const send = (form: Form) =>
      run(
        action,
        makeRequest('/projects/move', {
          cookie,
          form: {
            project: w.project.id,
            once: 'p',
            ...form,
            file: new File([file as BlobPart], 'x.jsonl'),
          },
        }),
      );
    const { preview } = payload<Shown>(await send({ intent: 'move-read' }));
    expect(locationOf(await send({ intent: 'move', seen: preview!.seen }))).toContain('/batches/');
    expect(await prisma.task.count({ where: { importedFrom: { not: null } } })).toBe(40);

    // nobody is given work, a review, money, a mark or a message
    const now = await fingerprint();
    expect(Object.keys(now).filter((name) => now[name] !== tables[name])).toEqual([
      'Activity',
      'Batch',
      'Job',
      'Task',
    ]);
    // the job writes the hashes that the tasks of this test were made without
    expect(await prisma.job.findMany({ distinct: ['kind'], select: { kind: true } })).toEqual([
      { kind: 'task-hashes' },
    ]);

    const after = await numbers(w);
    const moved = Object.keys(before).flatMap((page) =>
      differences(before[page], after[page])
        // a form has a new key each time it is opened
        .filter((place) => place !== 'form.requestKey')
        .map((place) => `${page}: ${place}`),
    );
    // only how many tasks there are and how many of them are finished
    expect(moved.sort()).toMatchInlineSnapshot(`
      [
        "overview: progress.complete",
        "overview: progress.tasks",
        "progress, admin: backlog.complete",
        "progress, admin: backlog.tasks",
        "progress, admin: left.tasks",
        "quality: agreement.completedTasks",
        "quality: agreement.importedTasks",
      ]
    `);

    // looking for careless work finds what it found before
    await lookForSigns(w.project.id, new Date());
    const signs = JSON.stringify(await prisma.workSign.findMany());
    expect(signs).not.toContain('elsewhere');
  }, 240_000);
});

describe('a task that was answered elsewhere', () => {
  async function moved() {
    const w = await office();
    const file = texts([
      ['a b', 'x'],
      ['c d', 'y'],
    ]);
    const at = await w.move(file, 'x.jsonl');
    const project = await prisma.project.findUniqueOrThrow({ where: { id: at.projectId } });
    const tasks = await w.tasksOf(at.projectId);
    return { ...w, ...at, file, project, tasks };
  }

  it('stays finished when the project asks for more answers', async () => {
    const w = await moved();
    await prisma.project.update({ where: { id: w.projectId }, data: { overlap: 3 } });
    await prisma.$transaction((tx) => refreshTaskStatus(w.tasks[0].id, tx));
    expect(await prisma.task.findUnique({ where: { id: w.tasks[0].id } })).toMatchObject({
      status: 'COMPLETE',
      consensus: { labels: ['x'] },
    });
  });

  it('is in the export with where it came from, and comes back the same', async () => {
    const w = await moved();
    const tasks = [];
    for await (const task of exportTasks(w.project, { needs: 'annotations' } as never)) {
      tasks.push(task);
    }
    expect(tasks.map((task) => [task.consensusSource, task.annotations.length])).toEqual([
      ['imported', 0],
      ['imported', 0],
    ]);
    const { toJsonl } = await import('~/domain/export');
    const target = await createTestProject(w.org.id, { schema: w.project.schema as object });
    await w.move(bytes(toJsonl(w.project.schema as never, tasks)), 'again.jsonl', {
      project: target.id,
      once: 'press-3',
    });
    const again = await w.tasksOf(target.id);
    expect(again.map((task) => task.consensus)).toEqual(w.tasks.map((task) => task.consensus));
    expect(again[0].importedFrom).toBe('labeling_portal');
  });

  it('gets no suggestion from the rule and can become gold', async () => {
    const w = await moved();
    await prisma.project.update({
      where: { id: w.projectId },
      data: {
        prelabel: { rule: 'keywords', labels: { x: ['a'] } },
      },
    });
    await runPrelabel(w.batchId);
    const tasks = await w.tasksOf(w.projectId);
    expect(tasks.every((task) => task.suggestion === null)).toBe(true);

    await createTasks(w.projectId, [{ text: 'still open' }]);
    const made = await promoteToGold(w.project, [w.tasks[0].id], w.pm.id, {});
    expect(made.created).toHaveLength(1);
    const copy = await prisma.task.findUniqueOrThrow({ where: { id: made.created[0] } });
    expect(copy).toMatchObject({ goldAnswer: { labels: ['x'] }, importedFrom: null });
  });

  it('says on its page where the answer is from, and shows it to a client like any other', async () => {
    const w = await moved();
    const page = payload<{ task: { importedFrom: string; source: string } }>(
      await run(taskLoader, makeRequest('/x', { cookie: w.cookie }), {
        projectId: w.projectId,
        taskId: w.tasks[0].id,
      }),
    );
    expect(page.task).toMatchObject({ importedFrom: 'hugging_face', source: 'imported' });

    await prisma.project.update({ where: { id: w.projectId }, data: { status: 'ACTIVE' } });
    const client = await createMember(w.org.id, 'CLIENT');
    await prisma.projectClient.create({ data: { projectId: w.projectId, userId: client.id } });
    const cookie = await cookieFor(client, w.org.id);
    const params = { projectId: w.projectId, taskId: w.tasks[0].id, batchId: w.batchId };
    const seen = await run(clientTaskLoader, makeRequest('/x', { cookie }), params);
    expect(statusOf(seen)).toBe(200);
    expect(JSON.stringify(payload(seen))).toContain('"labels":["x"]' satisfies string);
    expect(JSON.stringify(payload(seen))).not.toContain('hugging_face');
    const batch = await run(clientBatchLoader, makeRequest('/x', { cookie }), params);
    expect(statusOf(batch)).toBe(200);
    expect(JSON.stringify(payload(batch))).not.toMatch(/hugging_face|importReport/);

    // a finished batch that a client accepted is not thrown away
    const accepted = await decideOnBatch(w.project, w.batchId, client, {
      decision: 'ACCEPTED',
      round: 0,
      comment: '',
    });
    expect(accepted).toEqual({ ok: true, tasks: 2 });
    expect(await deleteBatch(w.projectId, w.batchId, w.pm.id)).toMatchObject({
      ok: false,
      error: 'A client has decided on this batch already.',
    });
  });
});
