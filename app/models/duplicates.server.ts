import { Prisma, type Project } from '@prisma/client';

import { contentHasher, type ContentHasher } from '~/domain/content-hash';
import type { SameTask } from '~/domain/duplicates';
import { parseTaskSchema, type TaskSchema } from '~/domain/task-schema';
import { prisma } from '~/lib/db.server';
import { enqueueJob, JobLater, wakeJobs, type JobHandler } from '~/lib/jobs.server';

/**
 * Finding rows that a project has already. Every regular task has the hash of
 * what it shows (`Task.contentHash`, see `domain/content-hash.ts`), written
 * with the task when it is imported. Tasks from before the hashes, and all
 * tasks after an edit of the schema that shows other fields, get theirs from
 * a background job, a slice at a time. Gold tasks and test questions have no
 * hash and are never looked for.
 */

type Db = Prisma.TransactionClient | typeof prisma;

/** Neither gold nor a test question. */
const REGULAR = Prisma.sql`NOT t."isGold" AND NOT t."isQualification"`;

/**
 * One import at a time per project, from here to the end of the transaction:
 * the second one then finds the rows of the first. An advisory lock, so that
 * settings, claims and submissions, which lock the project's row, do not wait
 * for it. It is the first lock of an import and nothing else takes it.
 */
export async function lockImports(tx: Prisma.TransactionClient, projectId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`import:${projectId}`}))`;
}

/** The project's tasks with one of these hashes; the first one where several have the same. */
export async function tasksWithHashes(
  db: Db,
  projectId: string,
  hashes: readonly string[],
): Promise<Map<string, SameTask>> {
  if (hashes.length === 0) return new Map();
  const rows = await db.$queryRaw<Array<SameTask & { hash: string }>>`
    SELECT DISTINCT ON (t."contentHash")
      t."contentHash" AS hash, t.id, t.position, b.name AS batch
    FROM "Task" t JOIN "Batch" b ON b.id = t."batchId"
    WHERE t."projectId" = ${projectId} AND t."contentHash" = ANY(${hashes}) AND ${REGULAR}
    ORDER BY t."contentHash", t.position, t.id`;
  return new Map(rows.map(({ hash, ...task }) => [hash, task]));
}

/**
 * The tasks without a hash made the way `prefix` says, as three parts that
 * are each a range of the index on project and hash. `;` is the character
 * after the colon every prefix ends with, and the column compares by bytes.
 */
function staleParts(prefix: string): Prisma.Sql[] {
  const after = `${prefix.slice(0, -1)};`;
  return [
    Prisma.sql`t."contentHash" IS NULL`,
    Prisma.sql`t."contentHash" < ${prefix}`,
    Prisma.sql`t."contentHash" >= ${after}`,
  ];
}

/** Whether any task of the project still has to be gone through. */
export async function hashesMissing(
  db: Db,
  projectId: string,
  hasher: ContentHasher | null,
): Promise<boolean> {
  if (!hasher) return false;
  const parts = staleParts(hasher.prefix).map(
    (part) =>
      Prisma.sql`EXISTS (
        SELECT 1 FROM "Task" t WHERE t."projectId" = ${projectId} AND ${part} AND ${REGULAR})`,
  );
  const [row] = await db.$queryRaw<Array<{ missing: boolean }>>`
    SELECT ${Prisma.join(parts, ' OR ')} AS missing`;
  return row.missing;
}

/** How many of the project's tasks can be compared, or null when all of them can. */
export async function hashProgress(
  projectId: string,
  schema: TaskSchema,
): Promise<{ done: number; tasks: number } | null> {
  const hasher = contentHasher(schema);
  if (!(await hashesMissing(prisma, projectId, hasher))) return null;
  const stale = Prisma.join(staleParts(hasher!.prefix), ' OR ');
  const [row] = await prisma.$queryRaw<Array<{ tasks: number; stale: number }>>`
    SELECT count(*)::int AS tasks, (count(*) FILTER (WHERE ${stale}))::int AS stale
    FROM "Task" t WHERE t."projectId" = ${projectId} AND ${REGULAR}`;
  // the job may have finished between the two statements
  return row.stale === 0 ? null : { done: row.tasks - row.stale, tasks: row.tasks };
}

// ---------- the job that fills them in ----------

export const TASK_HASH_JOB = 'task-hashes';
/** Tasks per statement: short enough that nobody notices the locks. */
const SLICE = 200;
/** After this long the job lets others have their turn and goes on after them. */
export const HASH_TURN_MS = 5_000;

/**
 * Adds the job that fills in what is missing, if anything is. Called with the
 * transaction of a schema edit, and by whoever notices that something is
 * missing. The key names the way the hashes are made, so an edit adds its own
 * job also while the one of the schema before is still running.
 */
export async function startTaskHashes(
  db: Db,
  projectId: string,
  schema: TaskSchema,
): Promise<boolean> {
  const hasher = contentHasher(schema);
  if (!hasher || !(await hashesMissing(db, projectId, hasher))) return false;
  await enqueueJob(db, {
    kind: TASK_HASH_JOB,
    payload: { projectId, prefix: hasher.prefix },
    key: `${TASK_HASH_JOB}:${projectId}:${hasher.prefix}`,
  });
  return true;
}

/**
 * For the import page and the API: what is missing, with a job on it. The job
 * is there already unless it gave up, or a process of an older version
 * imported tasks while this one was rolled out.
 */
export async function followTaskHashes(project: Pick<Project, 'id' | 'schema'>) {
  const parsed = parseTaskSchema(project.schema);
  if (!parsed.ok) return null;
  const progress = await hashProgress(project.id, parsed.schema);
  if (progress && (await startTaskHashes(prisma, project.id, parsed.schema))) wakeJobs();
  return progress;
}

type HashPayload = { projectId?: unknown; prefix?: unknown } | null;

/**
 * Without a project in its payload (the one the migration adds) it adds a job
 * for every project that needs one. Safe to run twice: a hash depends on the
 * task alone, and a task's data never changes.
 */
export const taskHashJob: JobHandler = {
  async run(payload, run) {
    const { projectId, prefix } = (payload as HashPayload) ?? {};
    if (typeof projectId !== 'string') {
      for (const project of await prisma.project.findMany({ select: { id: true, schema: true } })) {
        const parsed = parseTaskSchema(project.schema);
        if (parsed.ok) await startTaskHashes(prisma, project.id, parsed.schema);
      }
      return;
    }
    const turnEnds = performance.now() + HASH_TURN_MS;
    let after = { position: -1, id: '' };
    for (;;) {
      const next = await hashSlice(projectId, prefix, after);
      if (!next) return;
      after = next;
      if (performance.now() >= turnEnds) throw new JobLater(run.now());
    }
  },
};

/**
 * One slice, in the order of the queue. Returns where to go on, or null when
 * there is nothing left or the schema shows other fields by now, which has a
 * job of its own.
 */
export async function hashSlice(
  projectId: string,
  prefix: unknown,
  after: { position: number; id: string },
  size = SLICE,
): Promise<{ position: number; id: string } | null> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { schema: true },
  });
  const parsed = parseTaskSchema(project?.schema);
  const hasher = parsed.ok ? contentHasher(parsed.schema) : null;
  if (!hasher || hasher.prefix !== prefix) return null;
  const tasks = await prisma.$queryRaw<
    Array<{ id: string; position: number; data: Record<string, unknown> }>
  >`
    SELECT t.id, t.position, t.data FROM "Task" t
    WHERE t."projectId" = ${projectId} AND ${REGULAR}
      AND t.position >= ${after.position} AND (t.position, t.id) > (${after.position}, ${after.id})
      AND (${Prisma.join(staleParts(hasher.prefix), ' OR ')})
    ORDER BY t.position, t.id
    LIMIT ${size}`;
  if (tasks.length === 0) return null;
  const ids = tasks.map((task) => task.id);
  const hashes = tasks.map((task) => hasher.hash(task.data));
  await prisma.$transaction(async (tx) => {
    // the task rows by id first, as everything that locks several of them does
    await tx.$queryRaw`
      SELECT id FROM "Task" WHERE id = ANY(${ids}) ORDER BY id FOR NO KEY UPDATE`;
    await tx.$executeRaw`
      UPDATE "Task" t SET "contentHash" = made.hash
      FROM unnest(${ids}::text[], ${hashes}::text[]) AS made(id, hash)
      WHERE t.id = made.id`;
  });
  const last = tasks[tasks.length - 1];
  return { position: last.position, id: last.id };
}
