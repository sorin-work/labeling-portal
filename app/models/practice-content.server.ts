import type { Prisma } from '@prisma/client';

import { contentKey } from '~/domain/practice-content';
import type { TaskSchema } from '~/domain/task-schema';
import type { prisma } from '~/lib/db.server';

type Tx = Prisma.TransactionClient;
type Db = typeof prisma | Tx;

/**
 * The line between gold and practice: whoever makes a gold task, a test
 * question or a practice task asks here whether the other side has the same
 * content. What was taken out counts too. A practice task people have answered
 * is known for good, and a retired gold task can come back.
 *
 * All of them hold this lock from before the look until their commit, so a gold
 * task and a practice task made at the same moment cannot miss each other. It
 * comes before every row lock; only the lock of an import comes before it.
 */
export async function lockPracticeLine(tx: Tx, projectId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`practice:${projectId}`}))`;
}

/** Why a task cannot be gold, for a sentence that starts with the task. */
export const KNOWN_FROM_PRACTICE =
  'its content is a practice task, so people have seen the right answer';

/** The number of the practice task that has the same content as a row, or undefined. */
export async function practiceContent(
  db: Db,
  projectId: string,
  schema: TaskSchema,
): Promise<(data: unknown) => number | undefined> {
  const tasks = await db.practiceTask.findMany({
    where: { projectId },
    select: { position: true, data: true },
  });
  if (tasks.length === 0) return () => undefined;
  const key = contentKey(schema);
  const known = new Map(tasks.map((task) => [key(task.data), task.position]));
  return (data) => known.get(key(data));
}

/** Whether a row has the same content as a gold task or a question of the test. */
export async function testContent(
  db: Db,
  projectId: string,
  schema: TaskSchema,
): Promise<(data: unknown) => boolean> {
  const tasks = await db.task.findMany({
    where: { projectId, OR: [{ isGold: true }, { isQualification: true }] },
    select: { data: true },
  });
  const key = contentKey(schema);
  const known = new Set(tasks.map((task) => key(task.data)));
  return (data) => known.has(key(data));
}

/**
 * Whether a practice task would look like a gold task or a test question under
 * this schema: one that shows less can make two tasks the same.
 */
export async function practiceMeetsTest(
  db: Db,
  projectId: string,
  schema: TaskSchema,
): Promise<boolean> {
  const practice = await db.practiceTask.findMany({ where: { projectId }, select: { data: true } });
  if (practice.length === 0) return false;
  const isTest = await testContent(db, projectId, schema);
  return practice.some((task) => isTest(task.data));
}
