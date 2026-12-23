import { clientProjectsWhere, FINISHED_TASKS } from './client-access.server';
import type { PracticeTask, Prisma, Project } from '@prisma/client';

import {
  fileFinder,
  fileNamesOf,
  isFileName,
  MAX_FILES_BYTES,
  MAX_OPEN_UPLOAD_BYTES,
  MAX_PICTURE_BYTES,
  MAX_UPLOADS,
  megabytes,
  notAPicture,
  pictureType,
  UPLOAD_KEPT_MS,
  uploadKind,
} from '~/domain/files';
import { MAX_REPORTED_ERRORS, type ImportError, type ImportRow } from '~/domain/import';
import { HEADER_BYTES, pictureSize } from '~/domain/moving/picture-size';
import { notReady } from '~/domain/practice';
import { sha256Hex } from '~/domain/s3-signature';
import { pictureFields } from '~/domain/task-picture';
import type { TaskSchema } from '~/domain/task-schema';
import { entryProblem, readZipDirectory, readZipEntry, ZipProblem } from '~/domain/zip-read';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma, utc } from '~/lib/db.server';
import { fileAddress, openSealed } from '~/lib/file-address.server';
import { fileStorage, storageKey, type FileStorage } from '~/lib/file-storage.server';
import { enqueueJob, type JobHandler } from '~/lib/jobs.server';
import { logError } from '~/lib/log.server';
import { can } from '~/lib/permissions';

import { mayOpenProject, projectSchema } from './projects.server';
import { qualificationStatus } from './qualification.server';

/**
 * Pictures the installation keeps itself (`StoredFile`), from the upload over
 * the import and the page that shows them to the end of their last task.
 *
 * A task holds the name of a file and nothing else. So a gold or practice copy
 * of a task, or a task moved to another batch, needs nothing done here, and
 * whether a file is still in use is asked of the tasks and never counted.
 *
 * Locks: an import holds its project `FOR SHARE`, then the project's advisory
 * lock for names, then the files it uses again `FOR SHARE`. The job that looks
 * for unused files takes the project's files `FOR UPDATE` and nothing else.
 */

type Tx = Prisma.TransactionClient;
type ProjectSetup = Pick<Project, 'id' | 'schema'>;

/** Whether this project can be given files: there is a storage, and its tasks show pictures. */
export function takesFiles(schema: TaskSchema): boolean {
  return pictureFields(schema).length > 0 && fileStorage() !== null;
}

// Showing ---------------------------------------------------------------------

/**
 * The data of tasks as a page gets it: a file's name replaced by an address
 * that works for some minutes, for this person and this task. Call it only
 * where the page has already decided that the person may see the tasks. The
 * address is checked against the same rule again when it is used.
 */
export async function pageData(
  userId: string,
  project: ProjectSetup,
  tasks: Array<{ id: string; data: unknown }>,
  now = new Date(),
): Promise<Array<Record<string, unknown>>> {
  const plain = tasks.map((task) => (task.data ?? {}) as Record<string, unknown>);
  if (fileStorage() === null) return plain;
  const schema = projectSchema(project);
  const names = [...new Set(plain.flatMap((data) => fileNamesOf(schema, data)))];
  if (names.length === 0) return plain;
  const ids = await filesByName(project.id, names);
  return plain.map((data, i) => {
    const shown = { ...data };
    for (const field of pictureFields(schema)) {
      const file = typeof data[field] === 'string' ? ids.get(data[field]) : undefined;
      if (file) {
        shown[field] = fileAddress({ fileId: file.id, taskId: tasks[i].id, userId }, now);
      }
    }
    return shown;
  });
}

/** `pageData` for one task. */
export async function pageTaskData(
  userId: string,
  project: ProjectSetup,
  task: { id: string; data: unknown },
  now = new Date(),
): Promise<Record<string, unknown>> {
  return (await pageData(userId, project, [task], now))[0];
}

type NamedFile = { id: string; name: string; sha256: string };

async function filesByName(projectId: string, names: string[]): Promise<Map<string, NamedFile>> {
  // one array and not a list of parameters: an import can name very many
  const files = await prisma.$queryRaw<NamedFile[]>`
    SELECT id, name, sha256 FROM "StoredFile"
    WHERE "projectId" = ${projectId} AND name = ANY(${names}::text[])`;
  return new Map(files.map((file) => [file.name, file]));
}

/**
 * Whether someone may see the picture of a task right now, by the rules of the
 * pages that show it: a client the finished tasks of the projects they are on;
 * managers and reviewers who can open the project; an
 * annotator while they hold the task and once they have handed it in; and for a
 * question of the qualification test whoever can take the test.
 */
async function maySeeTask(
  current: CurrentUser,
  project: Project,
  task: { id: string; isQualification: boolean },
  now: Date,
): Promise<boolean> {
  const { role } = current.membership;
  // before anything else: work from an earlier role opens nothing for a client
  if (role === 'CLIENT') {
    const finished = await prisma.task.count({
      where: { id: task.id, ...FINISHED_TASKS, project: clientProjectsWhere(current) },
    });
    return finished > 0;
  }
  const opens = await mayOpenProject(current, project.id);
  if (opens && (can(role, 'manageProjects') || can(role, 'review'))) return true;
  if (task.isQualification) {
    if (!opens || !can(role, 'annotate')) return false;
    const status = await qualificationStatus(project, current.user.id);
    return !status.qualified && status.attemptsLeft > 0;
  }
  const own = await prisma.assignment.count({
    where: {
      taskId: task.id,
      userId: current.user.id,
      OR: [{ status: 'SUBMITTED' }, { status: 'ACTIVE', expiresAt: { gt: now } }],
    },
  });
  return own > 0;
}

/**
 * A practice task is for whoever can open the project, a client never; one
 * that is not in the round is for its managers.
 */
async function maySeePractice(
  current: CurrentUser,
  project: Project,
  task: PracticeTask,
): Promise<boolean> {
  const { role } = current.membership;
  if (role === 'CLIENT' || !(await mayOpenProject(current, project.id))) return false;
  return can(role, 'manageProjects') || notReady(projectSchema(project), task) === null;
}

/**
 * The file behind the sealed part of an address, or null: made for somebody
 * else, of another organisation, not in that task any more, or the task is not
 * theirs to see any more. Which of these it was is not said.
 */
async function fileForUser(current: CurrentUser, sealed: string, now: Date) {
  const grant = openSealed(sealed);
  if (!grant || grant.userId !== current.user.id) return null;
  const file = await prisma.storedFile.findFirst({
    where: {
      id: grant.fileId,
      name: { not: null },
      project: { orgId: current.membership.orgId },
    },
    include: { project: true },
  });
  if (!file) return null;
  const { project } = file;
  const named = { id: grant.taskId, projectId: project.id };
  const task = await prisma.task.findFirst({
    where: named,
    select: { id: true, data: true, isQualification: true },
  });
  if (!task) {
    const practice = await prisma.practiceTask.findFirst({ where: named });
    if (!practice || !fileNamesOf(projectSchema(project), practice.data).includes(file.name!)) {
      return null;
    }
    return (await maySeePractice(current, project, practice)) ? { file, grant } : null;
  }
  if (!fileNamesOf(projectSchema(project), task.data).includes(file.name!)) return null;
  return (await maySeeTask(current, project, task, now)) ? { file, grant } : null;
}

/** The content for an address whose date and signature were found right. */
export async function openFile(current: CurrentUser, sealed: string, now = new Date()) {
  const storage = fileStorage();
  if (!storage) return null;
  const found = await fileForUser(current, sealed, now);
  if (!found) return null;
  const body = await storage.stream(storageKey.file(found.file));
  return body && { body, type: found.file.type, bytes: found.file.bytes };
}

/**
 * A new address for one that ran out while the page was open, if the person may
 * still see the task. The old one only says which picture was meant.
 */
export async function renewAddress(current: CurrentUser, sealed: string, now = new Date()) {
  if (fileStorage() === null) return null;
  const found = await fileForUser(current, sealed, now);
  return found && fileAddress(found.grant, now);
}

// Uploading -------------------------------------------------------------------

export type StartedUpload =
  { ok: true; id: string; address: string } | { ok: false; error: string };

/**
 * Makes room for a file somebody is about to send and says where to send it.
 * The caller has checked that they manage the project.
 */
export async function startUpload(
  userId: string,
  project: Project,
  file: { name: unknown; bytes: unknown },
  now = new Date(),
): Promise<StartedUpload> {
  const storage = fileStorage();
  if (!storage || !takesFiles(projectSchema(project))) {
    return { ok: false, error: 'This project takes no files.' };
  }
  if (project.status === 'ARCHIVED') {
    return { ok: false, error: 'Archived projects cannot take new tasks.' };
  }
  const { name, bytes } = file;
  if (!isFileName(name)) return { ok: false, error: 'This file name cannot be used.' };
  const kind = uploadKind(name);
  if (!kind) {
    return { ok: false, error: 'Only zip files and JPEG, PNG, GIF, WebP or AVIF pictures.' };
  }
  if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes < 1) {
    return { ok: false, error: 'The file is empty.' };
  }
  const most = kind === 'zip' ? MAX_FILES_BYTES : MAX_PICTURE_BYTES;
  if (bytes > most) return { ok: false, error: `Larger than ${megabytes(most)}.` };
  const upload = await prisma.$transaction(async (tx) => {
    // several files start at once, and each has to count the others
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`uploads:${userId}`}))`;
    const open = await tx.fileUpload.aggregate({ where: { userId }, _sum: { bytes: true } });
    if ((open._sum.bytes ?? 0) + bytes > MAX_OPEN_UPLOAD_BYTES) return null;
    return tx.fileUpload.create({
      data: { projectId: project.id, userId, name, bytes, createdAt: now },
    });
  });
  if (!upload) {
    return {
      ok: false,
      error: `You have ${megabytes(MAX_OPEN_UPLOAD_BYTES)} of files waiting for an import. Import or remove them first; what is left goes after a day.`,
    };
  }
  return { ok: true, id: upload.id, address: storage.uploadAddress(upload, now) };
}

/** An upload of this person to a project of theirs, for the routes that go on with it. */
export function ownUpload(current: CurrentUser, id: string) {
  return prisma.fileUpload.findFirst({
    where: { id, userId: current.user.id, project: { orgId: current.membership.orgId } },
  });
}

/** Removes an upload the person took out of their list again. */
export async function dropUpload(userId: string, projectId: string, id: string): Promise<void> {
  const upload = await prisma.fileUpload.findFirst({ where: { id, userId, projectId } });
  if (upload) await removeUploads(fileStorage(), [upload]);
}

/** Runs `work` over a list, a few at a time. */
async function each<T>(list: readonly T[], work: (item: T) => Promise<void>, atOnce = 4) {
  let next = 0;
  let failed = false;
  const lane = async () => {
    while (next < list.length && !failed) {
      try {
        await work(list[next++]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  // every lane has stopped before the caller goes on, also when one threw
  const lanes = await Promise.allSettled(Array.from({ length: atOnce }, lane));
  const broken = lanes.find((l) => l.status === 'rejected');
  if (broken) throw broken.reason;
}

async function removeUploads(storage: FileStorage | null, uploads: Array<{ id: string }>) {
  if (!storage) return;
  await each(uploads, async ({ id }) => {
    await storage.remove(storageKey.upload({ id }));
    await prisma.fileUpload.deleteMany({ where: { id } });
  });
}

/**
 * Removes objects and then their rows, in that order: a row left over is found
 * again. A file that has a name belongs to a task and is left alone; one that
 * is marked here cannot be given a name any more (`claimFiles`).
 */
async function removeFiles(storage: FileStorage, files: Array<{ id: string; projectId: string }>) {
  await each(files, async (file) => {
    const marked = await prisma.storedFile.updateMany({
      where: { id: file.id, name: null },
      data: { droppedAt: new Date() },
    });
    if (marked.count === 0) return;
    await storage.remove(storageKey.file(file));
    await prisma.storedFile.deleteMany({ where: { id: file.id } });
  });
}

// Importing -------------------------------------------------------------------

/** A file for a new batch. `fresh`: brought by this import, so it has no name yet. */
export type BatchFile = { id: string; name: string; fresh: boolean };

type Candidate = { bytes: number; problem: string | null; read: () => Promise<Uint8Array> };

const JUNK = /(^|\/)(__MACOSX\/|\.|Thumbs\.db$|desktop\.ini$)/i;

export type ImportFiles = {
  /** what is wrong with each of these names, for `ImportOptions.fileProblem` */
  check: (names: string[]) => Promise<(name: string) => string | null>;
  /** how large these pictures are, for a file that counts in shares of them; unknown ones are left out */
  sizes: (names: string[]) => Promise<Map<string, { width: number; height: number }>>;
  /** stores what the rows name and is new; nothing of it is in use until `createBatch` */
  keep: (rows: ImportRow[]) => Promise<KeptFiles>;
  /** removes the uploads, once the batch is there */
  done: () => Promise<void>;
};

export type KeptFiles =
  | {
      ok: true;
      files: BatchFile[];
      /** files of the upload that no row names */
      unused: number;
      /** takes back what was stored, when there is no batch after all */
      undo: () => Promise<void>;
    }
  | { ok: false; errors: ImportError[]; more: number };

/**
 * The files an import can use: those of the project and those just sent. Null
 * for a project that takes none.
 */
export async function importFiles(
  userId: string,
  project: Project,
  schema: TaskSchema,
  uploadIds: string[],
): Promise<{ ok: true; files: ImportFiles | null } | { ok: false; error: string }> {
  const storage = fileStorage();
  if (!storage || !takesFiles(schema)) {
    return uploadIds.length
      ? { ok: false, error: 'This project takes no files.' }
      : { ok: true, files: null };
  }
  const ids = [...new Set(uploadIds)];
  if (ids.length > MAX_UPLOADS) {
    return {
      ok: false,
      error: `An import can bring at most ${MAX_UPLOADS} files. Put them in a zip.`,
    };
  }
  const uploads = await prisma.fileUpload.findMany({
    where: { id: { in: ids }, projectId: project.id, userId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  if (uploads.length !== ids.length) {
    return {
      ok: false,
      error: 'Some of the files you sent are not there any more. Send them again.',
    };
  }
  if (uploads.reduce((sum, upload) => sum + upload.bytes, 0) > MAX_FILES_BYTES) {
    return {
      ok: false,
      error: `The files of one import can have ${megabytes(MAX_FILES_BYTES)} together.`,
    };
  }

  const sent = new Map<string, Candidate>();
  let reading = '';
  try {
    for (const upload of uploads) {
      reading = upload.name;
      const key = storageKey.upload(upload);
      // it went straight to the storage, so this is the first look at it
      if ((await storage.size(key)) !== upload.bytes) {
        throw new ZipProblem('did not arrive completely. Remove it and send it again.');
      }
      const read = (start: number, end: number) => storage.read(key, start, end);
      const add = (name: string, candidate: Candidate) => {
        if (sent.has(name)) throw new ZipProblem(`has “${name}”, which another file has too.`);
        sent.set(name, candidate);
      };
      if (uploadKind(upload.name) === 'zip') {
        for (const entry of await readZipDirectory(upload.bytes, read)) {
          if (JUNK.test(entry.name)) continue;
          add(entry.name, {
            bytes: entry.size,
            problem:
              entry.size > MAX_PICTURE_BYTES
                ? `is larger than ${megabytes(MAX_PICTURE_BYTES)}`
                : entryProblem(entry, MAX_PICTURE_BYTES),
            read: () => readZipEntry(entry, read, MAX_PICTURE_BYTES),
          });
        }
      } else {
        add(upload.name, {
          bytes: upload.bytes,
          problem: null,
          read: () => read(0, upload.bytes),
        });
      }
    }
  } catch (error) {
    if (!(error instanceof ZipProblem)) throw error;
    return { ok: false, error: `${reading}: ${error.message}` };
  }

  const find = fileFinder(sent.keys());
  return {
    ok: true,
    files: {
      check: async (names) => {
        const known = await filesByName(project.id, names);
        return (name) => {
          if (!isFileName(name)) {
            return 'must be a public http(s) URL, a path starting with / or the name of a file';
          }
          const found = find(name);
          if (found.ok) {
            const { problem } = sent.get(found.name)!;
            return problem && `names “${name}”, which ${problem}`;
          }
          if (found.why === 'many') {
            return `names “${name}”, which fits several files of the upload. Write the folder too`;
          }
          return known.has(name)
            ? null
            : `names “${name}”, which is neither in the upload nor in this project`;
        };
      },
      sizes: async (names) => {
        const sizes = new Map<string, { width: number; height: number }>();
        const known = await filesByName(project.id, names);
        await each([...new Set(names)], async (name) => {
          const found = find(name);
          const old = known.get(name);
          let bytes: Uint8Array | null = null;
          try {
            if (found.ok) bytes = await sent.get(found.name)!.read();
            else if (old) {
              const key = storageKey.file({ projectId: project.id, id: old.id });
              const size = (await storage.size(key)) ?? 0;
              bytes = await storage.read(key, 0, Math.min(size, HEADER_BYTES));
            }
          } catch (error) {
            // what is wrong with it is said when the rows are checked
            if (!(error instanceof ZipProblem)) throw error;
          }
          const size = bytes && pictureSize(bytes);
          if (size) sizes.set(name, size);
        });
        return sizes;
      },
      keep: (rows) => keepFiles(storage, project, schema, rows, sent),
      done: () => removeUploads(storage, uploads),
    },
  };
}

async function keepFiles(
  storage: FileStorage,
  project: Project,
  schema: TaskSchema,
  rows: ImportRow[],
  sent: Map<string, Candidate>,
): Promise<KeptFiles> {
  const lines = new Map<string, number>();
  for (const row of rows) {
    for (const name of fileNamesOf(schema, row.data)) {
      if (!lines.has(name)) lines.set(name, row.line);
    }
  }
  const find = fileFinder(sent.keys());
  const known = await filesByName(project.id, [...lines.keys()]);
  const used = new Set<string>();
  let total = 0;
  for (const name of lines.keys()) {
    const found = find(name);
    if (!found.ok || used.has(found.name)) continue;
    used.add(found.name);
    total += sent.get(found.name)!.bytes;
  }
  if (total > MAX_FILES_BYTES) {
    const message = `The files of one import can have ${megabytes(MAX_FILES_BYTES)} together, unpacked`;
    return { ok: false, errors: [{ line: 0, message }], more: 0 };
  }

  const files: BatchFile[] = [];
  const stored: Array<{ id: string; projectId: string }> = [];
  const errors: ImportError[] = [];
  const undo = () => removeFiles(storage, stored);
  try {
    await each([...lines], async ([name, line]) => {
      const found = find(name);
      const old = known.get(name);
      if (!found.ok) {
        // `check` has seen it in the project; `claimFiles` makes sure it still is
        files.push({ id: old?.id ?? '', name, fresh: false });
        return;
      }
      const refuse = (why: string) => errors.push({ line, message: `“${name}” ${why}` });
      let bytes: Uint8Array;
      try {
        bytes = await sent.get(found.name)!.read();
      } catch (error) {
        if (!(error instanceof ZipProblem)) throw error;
        refuse(error.message);
        return;
      }
      const type = pictureType(bytes);
      if (!type) {
        refuse(notAPicture(bytes));
        return;
      }
      const sha256 = sha256Hex(bytes);
      if (old && old.sha256 !== sha256) {
        refuse('is in this project already as another picture. Give the new one another name');
        return;
      }
      if (old) {
        files.push({ id: old.id, name, fresh: false });
        return;
      }
      // nothing more is stored for an import that is refused anyway
      if (errors.length > 0) return;
      const file = await prisma.storedFile.create({
        data: { projectId: project.id, type, bytes: bytes.length, sha256 },
        select: { id: true, projectId: true },
      });
      stored.push(file);
      await storage.write(storageKey.file(file), bytes, type);
      files.push({ id: file.id, name, fresh: true });
    });
  } catch (error) {
    await undo().catch((e: unknown) => logError('could not take back stored files', e));
    throw error;
  }
  if (errors.length > 0) {
    await undo();
    errors.sort((a, b) => a.line - b.line);
    return {
      ok: false,
      errors: errors.slice(0, MAX_REPORTED_ERRORS),
      more: Math.max(0, errors.length - MAX_REPORTED_ERRORS),
    };
  }
  return { ok: true, files, unused: sent.size - used.size, undo };
}

/** Thrown inside the transaction of `createBatch`, which then writes nothing. */
export class FilesChanged extends Error {}

/**
 * Gives new files their names and holds the ones used again, in the
 * transaction that writes the tasks: from its commit on they are in use, and
 * without it they never were.
 */
export async function claimFiles(tx: Tx, projectId: string, files: BatchFile[]): Promise<void> {
  // two imports at once that bring the same name go one after the other here
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`files:${projectId}`}))`;
  const fresh = files.filter((file) => file.fresh);
  const old = files.filter((file) => !file.fresh);
  const held = await tx.$queryRaw<unknown[]>`
    SELECT id FROM "StoredFile"
    WHERE "projectId" = ${projectId} AND id = ANY(${old.map((f) => f.id)}::text[]) AND name IS NOT NULL
    ORDER BY id FOR SHARE`;
  if (held.length !== old.length) throw new FilesChanged();
  const named = await tx.$executeRaw`
    UPDATE "StoredFile" f SET name = v.name
    FROM unnest(${fresh.map((f) => f.id)}::text[], ${fresh.map((f) => f.name)}::text[]) AS v(id, name)
    WHERE f.id = v.id AND f."projectId" = ${projectId} AND f.name IS NULL AND f."droppedAt" IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM "StoredFile" o WHERE o."projectId" = ${projectId} AND o.name = v.name
      )`;
  if (named !== fresh.length) throw new FilesChanged();
}

// Cleaning up -----------------------------------------------------------------

export const FILES_UNUSED_JOB = 'files-unused';
export const FILES_CLEANUP_JOB = 'files-cleanup';

/**
 * After tasks of a project were deleted, in the same transaction: a job looks
 * which of its files no task names any more and deletes them. Call `wakeJobs()`
 * after the commit.
 */
export async function dropUnusedFiles(tx: Tx, projectId: string): Promise<void> {
  if ((await tx.storedFile.count({ where: { projectId } })) === 0) return;
  // without a key: a job that is running now may have looked before this change
  await enqueueJob(tx, { kind: FILES_UNUSED_JOB, payload: { projectId } });
}

/**
 * Takes the name from every file of the project that no task has in its row.
 * Any field counts, not only those shown as a picture today: an edit of the
 * schema can take a picture away and bring it back.
 */
async function dropUnused(projectId: string, now: Date): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // an import that uses one of them again has committed its tasks by then, or
    // finds the file gone
    await tx.$queryRaw`
      SELECT id FROM "StoredFile" WHERE "projectId" = ${projectId} AND name IS NOT NULL
      ORDER BY id FOR UPDATE`;
    await tx.$executeRaw`
      WITH used AS (
        SELECT DISTINCT s.id
        FROM (
          SELECT data FROM "Task" WHERE "projectId" = ${projectId}
          UNION ALL
          SELECT data FROM "PracticeTask" WHERE "projectId" = ${projectId}
        ) AS t
        CROSS JOIN LATERAL jsonb_each_text(
          CASE WHEN jsonb_typeof(t.data) = 'object' THEN t.data ELSE '{}'::jsonb END
        ) AS cell
        JOIN "StoredFile" s ON s."projectId" = ${projectId} AND s.name = cell.value
      )
      UPDATE "StoredFile" SET name = NULL, "droppedAt" = ${utc(now)}
      WHERE "projectId" = ${projectId} AND name IS NOT NULL AND id NOT IN (SELECT id FROM used)`;
  });
}

/** Deletes the files of a project whose last task is gone. Safe to run twice. */
export const filesUnusedJob: JobHandler = {
  run: async (payload, { now }) => {
    const { projectId } = payload as { projectId: string };
    await dropUnused(projectId, now());
    const storage = fileStorage();
    if (!storage) return;
    const files = await prisma.storedFile.findMany({
      where: { projectId, droppedAt: { not: null } },
      select: { id: true, projectId: true },
    });
    await removeFiles(storage, files);
  },
};

/**
 * Once a day: what an import left behind that never finished, uploads nobody
 * imported, and dropped files that could not be deleted at the time.
 */
export const filesCleanupJob: JobHandler = {
  daily: true,
  run: async (_payload, { now }) => {
    const storage = fileStorage();
    if (!storage) return;
    const old = { lt: new Date(now().getTime() - UPLOAD_KEPT_MS) };
    const files = await prisma.storedFile.findMany({
      where: { name: null, OR: [{ droppedAt: { not: null } }, { createdAt: old }] },
      select: { id: true, projectId: true },
    });
    await removeFiles(storage, files);
    await removeUploads(
      storage,
      await prisma.fileUpload.findMany({ where: { createdAt: old }, select: { id: true } }),
    );
  },
};
