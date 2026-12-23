import { createHmac } from 'node:crypto';

import type { Project } from '@prisma/client';

import { presentResponses, SHOWN_KEY } from '~/domain/ranking';
import type { TaskSchema } from '~/domain/task-schema';
import { prisma } from '~/lib/db.server';

import { queueSecretFor } from './queue.server';

/**
 * The order in which one annotator sees the responses of a ranking. What
 * stands first is read first and judged a little better, so everyone gets an
 * order of their own. It is worked out and stored nowhere: an HMAC of who,
 * which task and which response, keyed with the project's queue secret like
 * the shuffled queue. So it is the same after a reload and on a revision, and
 * nobody can work out what stands in front of somebody else.
 */
function orderFor(secret: string, userId: string, taskId: string, fields: string[]): string[] {
  const key = (field: string) =>
    createHmac('sha256', secret).update(`response:${userId}:${taskId}:${field}`).digest('hex');
  return fields
    .map((field) => ({ field, key: key(field) }))
    .sort((a, b) => (a.key < b.key ? -1 : 1))
    .map(({ field }) => field);
}

/**
 * The rows of tasks for the page of an annotator who works on them, each with
 * their order under `SHOWN_KEY`. That makes the page call the responses by
 * letters and not by their columns. Rows of other kinds come back as they are.
 */
export async function withOwnOrder<T extends { id: string; data: Record<string, unknown> }>(
  userId: string,
  project: Pick<Project, 'id'>,
  schema: TaskSchema,
  tasks: T[],
): Promise<T[]> {
  if (schema.kind !== 'ranking' || tasks.length === 0) return tasks;
  const secret = await queueSecretFor(prisma, project.id);
  return tasks.map((task) => ({
    ...task,
    data: {
      ...task.data,
      [SHOWN_KEY]: orderFor(secret, userId, task.id, presentResponses(schema, task.data)),
    },
  }));
}

/** `withOwnOrder` for the row of one task. */
export async function ownOrderData(
  userId: string,
  project: Pick<Project, 'id'>,
  schema: TaskSchema,
  task: { id: string },
  data: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return (await withOwnOrder(userId, project, schema, [{ id: task.id, data }]))[0].data;
}
