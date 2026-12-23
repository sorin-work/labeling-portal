import { loader as clientTaskLoader } from '~/routes/client-task';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Project } from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_OPEN_UPLOAD_BYTES, MAX_PICTURE_BYTES } from '~/domain/files';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';
import { ZipWriter } from '~/domain/zip';
import { fileStorage, FolderStorage, storageKey } from '~/lib/file-storage.server';
import { addDailyJobs } from '~/lib/jobs.server';
import { hashToken, newToken } from '~/lib/tokens.server';
import { createBatch, deleteBatch } from '~/models/batches.server';
import { startUpload } from '~/models/files.server';
import { promoteToGold } from '~/models/gold.server';
import { copyToPractice } from '~/models/practice-make.server';
import { setPracticeRemoved } from '~/models/practice.server';
import { JOB_HANDLERS, runDueJobs } from '~/models/jobs.server';
import { claimNextTask, submitAssignment } from '~/models/queue.server';
import { action as importAction, loader as importLoader } from '~/routes/batch-new';
import { action as apiImport } from '~/routes/api-v1-batches';
import { loader as fileLoader } from '~/routes/file';
import { loader as againLoader } from '~/routes/file-again';
import { loader as downloadLoader } from '~/routes/project-download';
import { loader as practiceLoader } from '~/routes/practice-try';
import { loader as qualificationLoader } from '~/routes/project-qualification';
import { loader as settingsLoader } from '~/routes/project-settings';
import { loader as tasksLoader } from '~/routes/project-tasks';
import { action as uploadsAction } from '~/routes/project-uploads';
import { loader as reviewLoader } from '~/routes/review';
import { loader as taskLoader } from '~/routes/task-detail';
import { action as uploadAction } from '~/routes/upload';
import { loader as workLoader } from '~/routes/work';

import {
  addToProject,
  cookieFor,
  createMember,
  createOrg,
  createTestProject,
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

const PNG = '\x89PNG\r\n\x1a\n';
const picture = (text: string) => Uint8Array.from(PNG + text, (ch) => ch.charCodeAt(0));
const text = (body: string) => new TextEncoder().encode(body);

function zipOf(files: Record<string, Uint8Array>): Uint8Array {
  const zip = new ZipWriter();
  return Buffer.concat([
    ...Object.entries(files).map(([name, body]) => zip.add(name, body)),
    zip.finish(),
  ]);
}

let dir: string;
let s3: Awaited<ReturnType<typeof startS3>>;

function useStorage(env: Record<string, string>) {
  for (const name of STORAGE_ENV) vi.stubEnv(name, env[name] ?? '');
}

/** Every object in the storage in use, by its key. */
async function objects(): Promise<string[]> {
  if (process.env.S3_ENDPOINT) {
    return [...s3.objects.keys()].map((key) => key.replace('/pictures/', '')).sort();
  }
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)))
    .sort();
}

type Person = { id: string; cookie: string };
let orgId: string;
let manager: Person;
let reviewer: Person;
let ann: Person;
let bob: Person;
let project: Project;

async function person(org: string, role: Parameters<typeof createMember>[1]): Promise<Person> {
  const user = await createMember(org, role);
  return { id: user.id, cookie: await cookieFor(user, org) };
}

beforeAll(async () => {
  s3 = await startS3();
});
afterAll(() => s3.stop());

beforeEach(async () => {
  await resetDb();
  dir = await mkdtemp(path.join(tmpdir(), 'lp-files-'));
  s3.objects.clear();
  useStorage({ FILES_DIR: dir });
  orgId = (await createOrg()).id;
  manager = await person(orgId, 'PROJECT_MANAGER');
  reviewer = await person(orgId, 'REVIEWER');
  ann = await person(orgId, 'ANNOTATOR');
  bob = await person(orgId, 'ANNOTATOR');
  project = await createTestProject(orgId, { schema: SCHEMA_TEMPLATES.image_classification });
  await addToProject(project.id, reviewer, ann, bob);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

/** What the browser does with a file: ask for an address, and PUT the file there. */
async function upload(
  name: string,
  body: Uint8Array,
  who = manager,
  to = project,
): Promise<string> {
  const started = await run(
    uploadsAction,
    makeRequest(`/projects/${to.id}/uploads`, {
      cookie: who.cookie,
      body: JSON.stringify({ name, bytes: body.length }),
    }),
    { projectId: to.id },
  );
  const { id, address } = (await (started as Response).json()) as { id: string; address: string };
  const sent = address.startsWith('/')
    ? await put(address, body, who)
    : await fetch(address, { method: 'PUT', body: body as BodyInit });
  expect(sent.status).toBe(200);
  return id;
}

async function put(address: string, body: Uint8Array, who: Person): Promise<Response> {
  const id = address.split(/[/?]/)[2];
  return (await run(
    uploadAction,
    makeRequest(address, { cookie: who.cookie, method: 'PUT', body }),
    {
      uploadId: id,
    },
  )) as Response;
}

type Refused = { error: string; errors?: Array<{ line: number; message: string }> };

/** Posts the import page with these rows and these uploads. */
async function importRows(
  images: string[],
  uploads: string[] = [],
  more: Record<string, string> = {},
) {
  const rows = images.map((image_url) => JSON.stringify({ image_url })).join('\n');
  return run(
    importAction,
    makeRequest(`/projects/${project.id}/batches/new`, {
      cookie: manager.cookie,
      form: {
        file: new File([rows], 'rows.jsonl'),
        uploads: uploads.join(' '),
        duplicates: 'import',
        ...more,
      },
    }),
    { projectId: project.id },
  );
}

async function importOk(...args: Parameters<typeof importRows>): Promise<string> {
  const result = await importRows(...args);
  expect(statusOf(result), JSON.stringify(payload(result))).toBe(302);
  return (result as Response).headers.get('Location')!.split('/').pop()!;
}

async function importRefused(...args: Parameters<typeof importRows>): Promise<Refused> {
  const result = await importRows(...args);
  expect(statusOf(result)).toBe(400);
  return payload<Refused>(result);
}

const sealedOf = (address: string) => address.split(/[/?]/)[2];

async function get(address: string, who: Person): Promise<Response> {
  return (await run(fileLoader, makeRequest(address, { cookie: who.cookie }), {
    sealed: sealedOf(address),
  })) as Response;
}

async function again(address: string, who: Person): Promise<Response> {
  const at = `/files/${sealedOf(address)}/again`;
  return (await run(againLoader, makeRequest(at, { cookie: who.cookie }), {
    sealed: sealedOf(address),
  })) as Response;
}

/** The address the task page gives somebody. */
async function taskAddress(taskId: string, who = manager): Promise<string> {
  const page = await run(
    taskLoader,
    makeRequest(`/projects/${project.id}/tasks/${taskId}`, { cookie: who.cookie }),
    { projectId: project.id, taskId },
  );
  return payload<{ task: { data: { image_url: string } } }>(page).task.data.image_url;
}

async function workAddress(who: Person): Promise<{ address: string; assignmentId: string }> {
  const claim = await claimNextTask(project, who.id);
  if (!claim.ok) throw new Error(claim.reason);
  const { id } = claim.assignment;
  const page = await run(workLoader, makeRequest(`/work/${id}`, { cookie: who.cookie }), {
    assignmentId: id,
  });
  const loaded = payload<{ task: { data: { image_url: string } } }>(page);
  return { address: loaded.task.data.image_url, assignmentId: id };
}

const firstTask = () => prisma.task.findFirstOrThrow({ orderBy: { position: 'asc' } });

describe.each(['folder', 's3'] as const)('files in a storage: %s', (kind) => {
  beforeEach(() => useStorage(kind === 'folder' ? { FILES_DIR: dir } : s3.env));

  it('takes pictures from a zip, shows them, and deletes them with the batch', async () => {
    const zip = await upload(
      'photos.zip',
      zipOf({
        'photos/a.png': picture('a'),
        'photos/b.png': picture('b'),
        'photos/unused.png': picture('c'),
        '__MACOSX/photos/._a.png': text('junk'),
      }),
    );
    expect(await objects()).toEqual([`incoming/${zip}`]);
    const batchId = await importOk(
      ['a.png', 'photos/b.png', 'https://cdn.example.test/c.jpg'],
      [zip],
    );

    // the task keeps the name, and the storage has only what is used, under ids
    const tasks = await prisma.task.findMany({ orderBy: { position: 'asc' } });
    expect(tasks.map((t) => (t.data as { image_url: string }).image_url)).toEqual([
      'a.png',
      'photos/b.png',
      'https://cdn.example.test/c.jpg',
    ]);
    const files = await prisma.storedFile.findMany();
    expect(files.map((f) => f.name).sort()).toEqual(['a.png', 'photos/b.png']);
    expect(await objects()).toEqual(files.map((f) => `files/${project.id}/${f.id}`).sort());
    expect(await prisma.fileUpload.count()).toBe(0);

    const response = await get(await taskAddress(tasks[0].id), manager);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(picture('a'));
    expect(await taskAddress(tasks[2].id)).toBe('https://cdn.example.test/c.jpg');

    expect(await deleteBatch(project.id, batchId, manager.id)).toMatchObject({ ok: true });
    await runDueJobs(new Date(Date.now() + 60_000));
    expect(await prisma.storedFile.count()).toBe(0);
    expect(await objects()).toEqual([]);
  });

  it('takes single pictures, and leaves nothing of an import that is refused', async () => {
    const good = await upload('a.png', picture('a'));
    const bad = await upload('b.png', text('<svg xmlns="x"><script>alert(1)</script></svg>'));
    const refused = await importRefused(['a.png', 'b.png'], [good, bad]);
    expect(refused.errors).toEqual([
      { line: 2, message: '“b.png” is an SVG, which can carry scripts. Save it as PNG' },
    ]);
    expect(await prisma.batch.count()).toBe(0);
    expect(await prisma.storedFile.count()).toBe(0);
    // the uploads are still there for another try
    expect(await objects()).toEqual([`incoming/${good}`, `incoming/${bad}`].sort());
    await importOk(['a.png'], [good]);
    expect(await prisma.storedFile.count()).toBe(1);
  });
});

describe('the bucket', () => {
  beforeEach(() => useStorage(s3.env));

  it('gets uploads straight from the browser, and only of the announced size', async () => {
    const started = await startUpload(manager.id, project, { name: 'a.png', bytes: 20 });
    if (!started.ok) throw new Error(started.error);
    expect(started.address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/pictures\/incoming\//);
    const longer = await fetch(started.address, { method: 'PUT', body: 'x'.repeat(21) });
    expect(longer.status).toBe(403);
    expect(s3.objects.size).toBe(0);
    const exact = await fetch(started.address, { method: 'PUT', body: 'x'.repeat(20) });
    expect(exact.status).toBe(200);
    // the address is for sending and nothing else
    expect((await fetch(started.address)).status).toBe(403);
  });

  it('refuses an address that ran out', async () => {
    const past = new Date(Date.now() - 16 * 60_000);
    const started = await startUpload(manager.id, project, { name: 'a.png', bytes: 1 }, past);
    if (!started.ok) throw new Error(started.error);
    expect((await fetch(started.address, { method: 'PUT', body: 'x' })).status).toBe(403);
  });

  it('says what is wrong without giving the secret away', async () => {
    useStorage({ ...s3.env, S3_SECRET_ACCESS_KEY: 'another-secret' });
    const failure = fileStorage()!.size('files/a/b');
    await expect(failure).rejects.toThrow(/^The file storage answered 403$/);
    await expect(fileStorage()!.write('files/a/b', picture('a'), 'image/png')).rejects.toThrow(
      'The file storage answered 403 (SignatureDoesNotMatch)',
    );
  });

  it('can have the bucket in the host name', () => {
    const storage = fileStorage({
      ...s3.env,
      S3_ENDPOINT: 'https://s3.example.test',
      S3_BUCKET_IN_HOST: 'true',
    } as unknown as NodeJS.ProcessEnv)!;
    expect(storage.uploadAddress({ id: 'abc', bytes: 5 }, new Date())).toMatch(
      /^https:\/\/pictures\.s3\.example\.test\/incoming\/abc\?/,
    );
  });
});

describe('the setup', () => {
  const from = (env: Record<string, string>) => fileStorage(env as unknown as NodeJS.ProcessEnv);

  it('is off without settings and refuses half of one', () => {
    expect(from({})).toBeNull();
    expect(from({ FILES_DIR: ' ' })).toBeNull();
    expect(() => from({ S3_BUCKET: 'pictures' })).toThrow(
      'needs S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY',
    );
    expect(() => from({ ...s3.env, FILES_DIR: dir })).toThrow('not both');
    expect(() => from({ ...s3.env, S3_ENDPOINT: 's3.example.test' })).toThrow('S3_ENDPOINT');
    expect(() => from({ ...s3.env, S3_BUCKET: '../x' })).toThrow('S3_BUCKET');
  });

  it('never makes a path from anything but ids', async () => {
    const folder = new FolderStorage(dir);
    for (const key of [
      '../x',
      'files/../../x',
      '/etc/passwd',
      'files/a.png',
      'files//a',
      'files',
    ]) {
      await expect(folder.size(key), key).rejects.toThrow('Not a storage key');
    }
    expect(() => storageKey.upload({ id: '../../x' })).toThrow('Not a storage key');
  });

  it('shows nothing of files while it is off', async () => {
    useStorage({});
    const page = await run(
      importLoader,
      makeRequest(`/projects/${project.id}/batches/new`, { cookie: manager.cookie }),
      { projectId: project.id },
    );
    expect(payload<{ takesFiles: boolean }>(page).takesFiles).toBe(false);
    expect((await importRefused(['a.png'])).errors![0].message).toBe(
      'image_url must be a public http(s) URL or a path starting with /',
    );
    expect(await startUpload(manager.id, project, { name: 'a.png', bytes: 1 })).toMatchObject({
      ok: false,
    });
    await addDailyJobs(JOB_HANDLERS);
    await runDueJobs(new Date(Date.now() + 60_000));
    expect(await prisma.job.count({ where: { failedAt: { not: null } } })).toBe(0);
  });

  it('is not offered to a project whose tasks show no picture', async () => {
    const texts = await createTestProject(orgId);
    expect(await startUpload(manager.id, texts, { name: 'a.png', bytes: 1 })).toMatchObject({
      ok: false,
      error: 'This project takes no files.',
    });
  });
});

describe('sending files', () => {
  const ask = (who: Person, body: object, headers: Record<string, string> = {}, to = project.id) =>
    run(
      uploadsAction,
      makeRequest(`/projects/${to}/uploads`, {
        cookie: who.cookie,
        headers,
        body: JSON.stringify(body),
      }),
      { projectId: to },
    );

  it('is for managers of the project, from a page of this site', async () => {
    const file = { name: 'a.png', bytes: 5 };
    for (const who of [ann, reviewer]) expect(statusOf(await ask(who, file))).toBe(403);
    const elsewhere = await person((await createOrg('Other')).id, 'ADMIN');
    expect(statusOf(await ask(elsewhere, file))).toBe(404);
    expect(statusOf(await ask(manager, file, { Origin: 'https://evil.example' }))).toBe(403);
    expect(await prisma.fileUpload.count()).toBe(0);
  });

  it('keeps nothing of an upload that was removed while it was coming in', async () => {
    const body = picture('slow');
    const started = (await ask(manager, { name: 'slow.png', bytes: body.length })) as Response;
    const { id, address } = (await started.json()) as { id: string; address: string };
    const slow = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          await prisma.fileUpload.delete({ where: { id } });
          controller.enqueue(body);
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const request = new Request(new URL(address, 'http://localhost'), {
      method: 'PUT',
      body: slow,
      duplex: 'half',
      headers: { Cookie: manager.cookie },
    } as RequestInit);
    expect(statusOf(await run(uploadAction, request, { uploadId: id }))).toBe(404);
    expect(await fileStorage()!.size(storageKey.upload({ id }))).toBeNull();
  });

  it('refuses names, kinds and sizes before anything is sent', async () => {
    const bad = [
      {},
      { name: 'a.svg', bytes: 5 },
      { name: 'a.html', bytes: 5 },
      { name: '../a.png', bytes: 5 },
      { name: 'a.png', bytes: 0 },
      { name: 'a.png', bytes: 1.5 },
      { name: 'a.png', bytes: '5' },
      { name: 'a.png', bytes: MAX_PICTURE_BYTES + 1 },
      { name: 'a.zip', bytes: 501 * 1024 * 1024 },
    ];
    for (const file of bad) {
      expect(statusOf(await ask(manager, file)), JSON.stringify(file)).toBe(400);
    }
    expect(await prisma.fileUpload.count()).toBe(0);
  });

  it('limits what one person has waiting, also when much is started at once', async () => {
    const bytes = MAX_OPEN_UPLOAD_BYTES / 4;
    const started = await Promise.all(
      Array.from({ length: 6 }, () => startUpload(manager.id, project, { name: 'a.zip', bytes })),
    );
    expect(started.filter((s) => s.ok)).toHaveLength(4);
  });

  it('takes in exactly the announced bytes, from the one who asked, while the address works', async () => {
    const started = await startUpload(manager.id, project, { name: 'a.png', bytes: 10 });
    if (!started.ok) throw new Error(started.error);
    const { address, id } = started;
    expect((await put(address, text('x'.repeat(11)), manager)).status).toBe(400);
    expect((await put(address, text('x'.repeat(9)), manager)).status).toBe(400);
    expect(await objects()).toEqual([]);

    const colleague = await person(orgId, 'ADMIN');
    expect((await put(address, text('x'.repeat(10)), colleague)).status).toBe(404);
    expect(
      (await put(address.replace(/sig=./, 'sig=-'), text('x'.repeat(10)), manager)).status,
    ).toBe(404);
    const later = address.replace(/until=\d+/, 'until=9999999999');
    expect((await put(later, text('x'.repeat(10)), manager)).status).toBe(404);
    const past = new Date(Date.now() - 16 * 60_000);
    const old = fileStorage()!.uploadAddress({ id, bytes: 10 }, past);
    expect((await put(old, text('x'.repeat(10)), manager)).status).toBe(410);
    expect((await put(address, text('x'.repeat(10)), manager)).status).toBe(200);
    expect(await objects()).toEqual([`incoming/${id}`]);
    // nobody else reads the folder
    expect((await stat(path.join(dir, 'incoming', id))).mode & 0o077).toBe(0);
  });

  it('removes an upload on request, only one of the person', async () => {
    const id = await upload('a.png', picture('a'));
    const remove = (who: Person) =>
      run(
        uploadsAction,
        makeRequest(`/projects/${project.id}/uploads`, {
          cookie: who.cookie,
          method: 'DELETE',
          body: JSON.stringify({ id }),
        }),
        { projectId: project.id },
      );
    await remove(await person(orgId, 'ADMIN'));
    expect(await objects()).toHaveLength(1);
    await remove(manager);
    expect(await objects()).toEqual([]);
    expect(await prisma.fileUpload.count()).toBe(0);
  });
});

describe('importing with files', () => {
  it('lists what is wrong with names, and with the files behind them', async () => {
    const zip = await upload(
      'a.zip',
      zipOf({
        'day/a.png': picture('1'),
        'night/a.png': picture('2'),
        'page.png': text('<!doctype html><script>alert(1)</script>'),
        'bomb.png': new Uint8Array(3 * 1024 * 1024),
      }),
    );
    const names = await importRefused(['a.png', 'missing.png', 'day/a.png', 'bomb.png'], [zip]);
    expect(names.errors).toEqual([
      {
        line: 1,
        message:
          'image_url names “a.png”, which fits several files of the upload. Write the folder too',
      },
      {
        line: 2,
        message:
          'image_url names “missing.png”, which is neither in the upload nor in this project',
      },
      {
        line: 4,
        message: 'image_url names “bomb.png”, which is packed too tightly to be a picture',
      },
    ]);
    const content = await importRefused(['day/a.png', 'page.png'], [zip]);
    expect(content.errors).toEqual([
      { line: 2, message: '“page.png” is a web page, not a picture' },
    ]);
    expect(await prisma.storedFile.count()).toBe(0);
  });

  it('refuses a zip with a path that climbs, one that is none, and one that is not all there', async () => {
    const zip = Buffer.from(zipOf({ 'xx/a.png': picture('a') }));
    const climbing = Buffer.from(zip.toString('latin1').replaceAll('xx/a', '../a'), 'latin1');
    expect((await importRefused(['a.png'], [await upload('a.zip', climbing)])).error).toContain(
      'a.zip: The zip has a file with an unsafe path',
    );
    expect(
      (await importRefused(['a.png'], [await upload('b.zip', text('hello'))])).error,
    ).toContain('b.zip: This is not a zip file');
    const started = await startUpload(manager.id, project, { name: 'c.zip', bytes: 100 });
    if (!started.ok) throw new Error(started.error);
    expect((await importRefused(['a.png'], [started.id])).error).toContain(
      'c.zip: did not arrive completely',
    );
  });

  it('keeps the uploads while it asks about rows that are there already', async () => {
    const zip = await upload('p.zip', zipOf({ 'a.png': picture('a'), 'b.png': picture('b') }));
    await importOk(['a.png'], [zip]);
    const second = await upload('q.zip', zipOf({ 'a.png': picture('a'), 'c.png': picture('c') }));
    const before = await objects();
    const asked = await importRows(['a.png', 'c.png'], [second], { duplicates: 'stop' });
    expect(statusOf(asked)).toBe(409);
    // nothing new is kept, and what was sent is there for the answer
    expect(await objects()).toEqual(before);
    expect(await prisma.storedFile.count()).toBe(1);
    await importOk(['a.png', 'c.png'], [second], { duplicates: 'skip' });
    expect(await prisma.task.count()).toBe(2);
    const names = await prisma.storedFile.findMany({ orderBy: { name: 'asc' } });
    expect(names.map(({ name }) => name)).toEqual(['a.png', 'c.png']);
    expect(await prisma.fileUpload.count()).toBe(0);
  });

  it('uses only uploads of the person and of the project', async () => {
    const admin = await person(orgId, 'ADMIN');
    const other = await createTestProject(orgId, { schema: SCHEMA_TEMPLATES.bbox });
    const uploads = [
      await upload('a.png', picture('a'), admin),
      await upload('a.png', picture('a'), manager, other),
      'unknown',
    ];
    for (const id of uploads) {
      expect((await importRefused(['a.png'], [id])).error).toContain('not there any more');
    }
  });

  it('uses a file of the project again, and refuses another picture under its name', async () => {
    await importOk(['a.png'], [await upload('a.png', picture('a'))]);
    await importOk(['a.png']);
    await importOk(['a.png'], [await upload('a.png', picture('a'))]);
    expect(await prisma.storedFile.count()).toBe(1);
    const refused = await importRefused(['a.png'], [await upload('a.png', picture('other'))]);
    expect(refused.errors![0].message).toContain('in this project already as another picture');
    // the name of a file in one project says nothing in another
    const other = await createTestProject(orgId, { schema: SCHEMA_TEMPLATES.bbox });
    const token = newToken();
    await prisma.apiToken.create({
      data: {
        userId: manager.id,
        orgId,
        name: 't',
        tokenHash: hashToken(token),
        prefix: 'lp_',
        scopes: ['IMPORT'],
      },
    });
    const viaApi = (id: string) =>
      run(
        apiImport,
        makeRequest(`/api/v1/projects/${id}/batches?filename=r.jsonl`, {
          headers: { Authorization: `Bearer ${token}` },
          body: '{"image_url":"a.png"}',
        }),
        { projectId: id },
      );
    expect(statusOf(await viaApi(other.id))).toBe(400);
    expect(statusOf(await viaApi(project.id))).toBe(201);
  });

  it('gives two imports with one new name at once one file, or refuses the second', async () => {
    const [first, second] = [
      await upload('a.png', picture('first')),
      await upload('a.png', picture('second')),
    ];
    const results = await Promise.all([
      importRows(['a.png'], [first]),
      importRows(['a.png'], [second]),
    ]);
    const codes = results.map(statusOf).sort();
    expect(codes[0]).toBe(302);
    expect([400, 409]).toContain(codes[1]);
    expect(await prisma.batch.count()).toBe(1);
    expect(await prisma.storedFile.count()).toBe(1);
    expect((await objects()).filter((key) => key.startsWith('files/'))).toHaveLength(1);
  });

  it('writes no batch when a file it uses again has gone in the meantime', async () => {
    await importOk(['a.png'], [await upload('a.png', picture('a'))]);
    const file = await prisma.storedFile.findFirstOrThrow();
    await prisma.storedFile.update({ where: { id: file.id }, data: { name: null } });
    const created = await createBatch(project.id, {
      name: 'late',
      format: 'JSONL',
      rows: [{ line: 1, externalId: null, data: { image_url: 'a.png' } }],
      schema: SCHEMA_TEMPLATES.image_classification,
      actorId: manager.id,
      files: [{ id: file.id, name: 'a.png', fresh: false }],
    });
    expect(created).toEqual({ ok: false, error: 'files_changed' });
    expect(await prisma.batch.count()).toBe(1);
  });
});

describe('who gets a file', () => {
  beforeEach(async () => {
    const zip = await upload('a.zip', zipOf({ 'a.png': picture('a'), 'b.png': picture('b') }));
    await importOk(['a.png', 'b.png'], [zip]);
  });

  it('sends headers that keep a browser from running it', async () => {
    const response = await get(await taskAddress((await firstTask()).id), manager);
    const headers = Object.fromEntries(response.headers);
    expect(headers).toMatchObject({
      'content-type': 'image/png',
      'content-length': String(picture('a').length),
      'content-disposition': 'inline; filename="picture.png"',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
      'cross-origin-resource-policy': 'same-origin',
    });
    expect(headers['cache-control']).toMatch(/^private, max-age=\d+$/);
  });

  it('is an annotator only while they hold the task, and once they handed it in', async () => {
    const { address, assignmentId } = await workAddress(ann);
    // nothing on the page says which file or which task it is
    const task = await firstTask();
    const file = await prisma.storedFile.findFirstOrThrow({ where: { name: 'a.png' } });
    for (const secret of [task.id, file.id, 'a.png']) expect(address).not.toContain(secret);
    expect((await get(address, ann)).status).toBe(200);

    const set = (data: object) => prisma.assignment.update({ where: { id: assignmentId }, data });
    for (const status of ['RELEASED', 'SKIPPED', 'EXPIRED'] as const) {
      await set({ status });
      expect((await get(address, ann)).status, status).toBe(404);
      expect((await again(address, ann)).status, status).toBe(404);
    }
    await set({ status: 'ACTIVE', expiresAt: new Date(Date.now() - 1000) });
    expect((await get(address, ann)).status).toBe(404);
    await set({ status: 'ACTIVE', expiresAt: new Date(Date.now() + 60_000) });
    const handedIn = await submitAssignment(assignmentId, ann.id, {
      answer: { labels: ['usable'] },
      activeSeconds: 1,
      reviewRequired: true,
      reviewSamplePercent: 100,
    });
    expect(handedIn).toMatchObject({ ok: true });
    expect((await get(address, ann)).status).toBe(200);
  });

  it('is nobody else, whoever passes the address on', async () => {
    const { address } = await workAddress(ann);
    const elsewhere = await person((await createOrg('Other')).id, 'ADMIN');
    for (const who of [bob, reviewer, manager, elsewhere]) {
      expect((await get(address, who)).status).toBe(404);
      expect((await again(address, who)).status).toBe(404);
    }
    const signedOut = (await run(fileLoader, makeRequest(address), {
      sealed: sealedOf(address),
    })) as Response;
    expect(signedOut.headers.get('Location')).toMatch(/^\/login/);
  });

  it('is no longer somebody who is off the project, has another role or left', async () => {
    const address = await taskAddress((await firstTask()).id, reviewer);
    expect((await get(address, reviewer)).status).toBe(200);
    await prisma.projectMember.deleteMany({ where: { userId: reviewer.id } });
    expect((await get(address, reviewer)).status).toBe(404);
    await addToProject(project.id, reviewer);
    expect((await get(address, reviewer)).status).toBe(200);
    const role = (to: 'ANNOTATOR' | 'REVIEWER') =>
      prisma.membership.updateMany({ where: { userId: reviewer.id }, data: { role: to } });
    await role('ANNOTATOR');
    expect((await get(address, reviewer)).status).toBe(404);
    await role('REVIEWER');
    await prisma.membership.deleteMany({ where: { userId: reviewer.id } });
    expect((await get(address, reviewer)).headers.get('Location')).toMatch(/^\/login/);
  });

  it('is a client for finished tasks of their projects, and for no other', async () => {
    const client = await person(orgId, 'CLIENT');
    const task = await firstTask();
    const open = () =>
      run(
        clientTaskLoader,
        makeRequest(`/client/projects/${project.id}/tasks/${task.id}`, { cookie: client.cookie }),
        { projectId: project.id, taskId: task.id },
      );
    const set = (data: object) => prisma.task.update({ where: { id: task.id }, data });
    const added = { projectId: project.id, userId: client.id };
    await prisma.projectClient.create({ data: added });
    await set({ status: 'COMPLETE', consensus: { labels: ['usable'] } });
    const page = payload<{ task: { data: { image_url: string } } }>(await open());
    const address = page.task.data.image_url;
    expect(address).toMatch(/^\/files\//);
    const both = async () => [
      (await get(address, client)).status,
      (await again(address, client)).status,
    ];
    expect(await both()).toEqual([200, 200]);
    expect((await get(address, manager)).status).toBe(404);

    // opened again, turned into gold, the project closed, or taken off it
    await set({ status: 'OPEN' });
    expect(await both()).toEqual([404, 404]);
    await set({ status: 'COMPLETE', isGold: true });
    expect(await both()).toEqual([404, 404]);
    await set({ isGold: false });
    expect(await both()).toEqual([200, 200]);
    await prisma.project.update({ where: { id: project.id }, data: { status: 'ARCHIVED' } });
    expect(await both()).toEqual([404, 404]);
    await prisma.project.update({ where: { id: project.id }, data: { status: 'ACTIVE' } });
    await prisma.projectClient.deleteMany({ where: added });
    // work from a time as an annotator opens nothing either
    await prisma.projectMember.create({ data: added });
    await prisma.assignment.create({
      data: {
        ...added,
        rateCents: 5,
        payMode: 'PER_TASK',
        taskId: task.id,
        status: 'SUBMITTED',
        expiresAt: new Date(),
        submittedAt: new Date(),
        answer: { labels: ['usable'] },
      },
    });
    expect(await both()).toEqual([404, 404]);
  });

  it('answers 404 for a file that is gone from the storage', async () => {
    const address = await taskAddress((await firstTask()).id);
    await rm(path.join(dir, 'files'), { recursive: true });
    expect((await get(address, manager)).status).toBe(404);
  });

  it('gives an address that runs out, and a new one while the task may be seen', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-23T10:02:00Z'));
    const { address } = await workAddress(ann);
    vi.setSystemTime(new Date('2026-12-23T10:14:59Z'));
    expect((await get(address, ann)).status).toBe(200);
    vi.setSystemTime(new Date('2026-12-23T10:15:00Z'));
    expect((await get(address, ann)).status).toBe(410);

    const renewed = ((await (await again(address, ann)).json()) as { address: string }).address;
    expect(sealedOf(renewed)).toBe(sealedOf(address));
    expect((await get(renewed, ann)).status).toBe(200);
    // the date is signed, for this file and no other
    const until = new URL(renewed, 'http://x').searchParams.get('until')!;
    expect((await get(address.replace(/until=\d+/, `until=${until}`), ann)).status).toBe(404);
    expect((await get(`${address.split('?')[0]}`, ann)).status).toBe(404);
    const changed = address.replace(/files\/(.)/, (_, c) => `files/${c === 'A' ? 'B' : 'A'}`);
    expect((await get(changed, ann)).status).toBe(404);
  });

  it('keeps the same address for some minutes, so that a reloaded page loads nothing twice', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-23T10:01:00Z'));
    const { id } = await firstTask();
    const first = await taskAddress(id);
    vi.setSystemTime(new Date('2026-12-23T10:04:00Z'));
    expect(await taskAddress(id)).toBe(first);
  });

  it('lets annotators see the questions of a test they can still take', async () => {
    await prisma.project.update({
      where: { id: project.id },
      data: { qualificationRequired: true },
    });
    await prisma.task.updateMany({ data: { isQualification: true } });
    const page = await run(
      qualificationLoader,
      makeRequest(`/projects/${project.id}/qualification`, { cookie: ann.cookie }),
      { projectId: project.id },
    );
    const { tasks } = payload<{ tasks: Array<{ data: { image_url: string } }> }>(page);
    const address = tasks[0].data.image_url;
    expect((await get(address, ann)).status).toBe(200);
    await prisma.projectMember.updateMany({
      where: { userId: ann.id },
      data: { qualifiedAt: new Date() },
    });
    expect((await get(address, ann)).status).toBe(404);
  });

  it('gives the gallery, the review page and the preview addresses that work', async () => {
    const at = (search = '') =>
      makeRequest(`/projects/${project.id}/x${search}`, { cookie: reviewer.cookie });
    const gallery = payload<{
      gallery: { pictures: Record<string, { src: string }> };
    }>(await run(tasksLoader, at('?show=gallery'), { projectId: project.id }));
    const sources = Object.values(gallery.gallery.pictures).map((p) => p.src);
    expect(sources).toHaveLength(2);
    for (const src of sources) expect((await get(src, reviewer)).status).toBe(200);

    const assignment = await submitWork(project, ann.id, { labels: ['usable'] });
    const review = payload<{ task: { data: { image_url: string } } }>(
      await run(reviewLoader, at(), { assignmentId: assignment.id }),
    );
    expect((await get(review.task.data.image_url, reviewer)).status).toBe(200);

    const settings = payload<{ previewTasks: Array<{ data: { image_url: string } }> }>(
      await run(
        settingsLoader,
        makeRequest(`/projects/${project.id}/settings`, { cookie: manager.cookie }),
        { projectId: project.id },
      ),
    );
    expect((await get(settings.previewTasks[0].data.image_url, manager)).status).toBe(200);
  });

  it('shows managers the name of the file in the raw data of a task', async () => {
    const task = await prisma.task.findFirstOrThrow({ where: { projectId: project.id } });
    const page = payload<{ task: { data: { image_url: string }; row: { image_url: string } } }>(
      await run(taskLoader, makeRequest('/x', { cookie: manager.cookie }), {
        projectId: project.id,
        taskId: task.id,
      }),
    );
    expect(page.task.row).toEqual(task.data);
    expect(page.task.data.image_url).toMatch(/^\/files\//);
  });

  it('writes the name into an export, which can be imported again', async () => {
    await prisma.project.update({ where: { id: project.id }, data: { reviewRequired: false } });
    await submitWork(project, ann.id, { labels: ['usable'] });
    const response = (await run(
      downloadLoader,
      makeRequest(`/projects/${project.id}/download?format=jsonl`, {
        cookie: manager.cookie,
      }),
      { projectId: project.id },
    )) as Response;
    const body = await response.text();
    expect(JSON.parse(body.split('\n')[0])).toMatchObject({ data: { image_url: 'a.png' } });
    const back = await run(
      importAction,
      makeRequest(`/projects/${project.id}/batches/new`, {
        cookie: manager.cookie,
        form: { file: new File([body], 'export.jsonl') },
      }),
      { projectId: project.id },
    );
    expect(statusOf(back)).toBe(302);
  });
});

describe('the end of a file', () => {
  const later = () => new Date(Date.now() + 60_000);
  const names = async () =>
    (await prisma.storedFile.findMany({ orderBy: { name: 'asc' } })).map((f) => f.name);

  it('stays while another batch names it, also in a gold copy or a moved task', async () => {
    const zip = zipOf({
      'gold.png': picture('gold'),
      'moved.png': picture('moved'),
      'shared.png': picture('shared'),
      'own.png': picture('own'),
    });
    const first = await importOk(['gold.png'], [await upload('a.zip', zip)]);
    const second = await importOk(
      ['moved.png', 'shared.png', 'own.png'],
      [await upload('b.zip', zip)],
      { name: 'second' },
    );
    const third = await importOk(['shared.png'], [], { name: 'third' });

    const source = await prisma.task.findFirstOrThrow({ where: { batchId: first } });
    await prisma.task.update({
      where: { id: source.id },
      data: { status: 'COMPLETE', consensus: { labels: ['usable'] } },
    });
    const outcome = await promoteToGold(project, [source.id], manager.id, { batchId: third });
    expect(outcome.created).toHaveLength(1);
    await prisma.task.update({
      where: {
        id: (
          await prisma.task.findFirstOrThrow({
            where: { batchId: second },
            orderBy: { position: 'asc' },
          })
        ).id,
      },
      data: { batchId: third },
    });

    for (const id of [first, second]) {
      expect(await deleteBatch(project.id, id, manager.id)).toMatchObject({ ok: true });
    }
    await runDueJobs(later());
    expect(await names()).toEqual(['gold.png', 'moved.png', 'shared.png']);
    await deleteBatch(project.id, third, manager.id);
    await runDueJobs(later());
    expect(await names()).toEqual([]);
    expect(await objects()).toEqual([]);
  });

  it('stays while a practice task shows it, for the people who practise', async () => {
    const batch = await importOk(['a.png'], [await upload('a.png', picture('a'))]);
    const source = await prisma.task.findFirstOrThrow({ where: { batchId: batch } });
    await prisma.task.update({
      where: { id: source.id },
      data: { status: 'COMPLETE', consensus: { labels: ['usable'] } },
    });
    const copies = await copyToPractice(project, [source.id], manager.id);
    if (!copies.ok) throw new Error(copies.error);
    const [practiceId] = copies.created;
    expect(await deleteBatch(project.id, batch, manager.id)).toMatchObject({ ok: true });
    await runDueJobs(later());
    expect(await names()).toEqual(['a.png']);

    const id = { projectId: project.id, practiceId };
    const page = async () =>
      run(practiceLoader, makeRequest('/x', { cookie: ann.cookie }), id) as Promise<unknown>;
    // not before it is ready: nobody is given it, so nobody sees its picture
    expect(statusOf(await page())).toBe(404);
    await prisma.practiceTask.updateMany({ data: { explanation: 'It is sharp' } });
    const { data } = payload<{ data: { image_url: string } }>(await page());
    const stranger = await person(orgId, 'ANNOTATOR');
    expect((await get(data.image_url, ann)).status).toBe(200);
    expect((await get(data.image_url, stranger)).status).toBe(404);

    await setPracticeRemoved(project, practiceId, manager.id, true);
    expect((await get(data.image_url, ann)).status).toBe(404);
    await runDueJobs(later());
    expect(await names()).toEqual([]);
    expect(await objects()).toEqual([]);
  });

  it('tries again when the storage did not answer, and does not touch a running import', async () => {
    useStorage(s3.env);
    const batchId = await importOk(['a.png'], [await upload('a.png', picture('a'))]);
    const running = await prisma.storedFile.create({
      data: { projectId: project.id, type: 'image/png', bytes: 1, sha256: 'x' },
    });
    await deleteBatch(project.id, batchId, manager.id);
    vi.stubEnv('S3_SECRET_ACCESS_KEY', 'wrong');
    await runDueJobs(later());
    expect((await objects()).filter((k) => k.startsWith('files/'))).toHaveLength(1);
    vi.stubEnv('S3_SECRET_ACCESS_KEY', s3.env.S3_SECRET_ACCESS_KEY);
    await runDueJobs(new Date(Date.now() + 3600_000));
    expect((await objects()).filter((k) => k.startsWith('files/'))).toEqual([]);
    expect(await prisma.storedFile.findMany()).toMatchObject([{ id: running.id }]);
  });

  it('cleans up once a day what was started and never finished', async () => {
    const yesterday = new Date(Date.now() - 25 * 3600_000);
    const storage = fileStorage()!;
    const oldUpload = await upload('old.png', picture('old'));
    await prisma.fileUpload.update({ where: { id: oldUpload }, data: { createdAt: yesterday } });
    const newUpload = await upload('new.png', picture('new'));
    const lost = await prisma.storedFile.create({
      data: {
        projectId: project.id,
        type: 'image/png',
        bytes: 1,
        sha256: 'x',
        createdAt: yesterday,
      },
    });
    await storage.write(storageKey.file(lost), picture('lost'), 'image/png');
    await importOk(['kept.png'], [await upload('kept.png', picture('kept'))]);
    await prisma.storedFile.updateMany({
      where: { name: 'kept.png' },
      data: { createdAt: yesterday },
    });
    await addDailyJobs(JOB_HANDLERS);
    await runDueJobs(later());
    expect(await names()).toEqual(['kept.png']);
    const kept = await prisma.storedFile.findFirstOrThrow();
    expect(await objects()).toEqual([`files/${project.id}/${kept.id}`, `incoming/${newUpload}`]);
  });
});
