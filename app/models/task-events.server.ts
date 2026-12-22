import type { Prisma, Task } from '@prisma/client';

import { consensusSource } from '~/domain/adjudication';
import { sameAnswer } from '~/domain/gold';
import { ACCEPTED_STATUSES } from '~/domain/outcome';
import { publicUrl } from '~/lib/env.server';

import { tellWebhooks, webhookEvents } from './webhooks.server';

/**
 * What happens when the result of a task changes. Every transaction that can
 * complete a task, open it again or change the answer of a complete one calls
 * `taskChanged` with the task before and after, and one that takes open tasks
 * out of a batch calls `tasksLeftBatches`; nothing else tells anybody.
 *
 * Gold tasks and qualification questions never send anything, and are in no
 * number: whoever reads the receiving system must not learn from it which
 * tasks were gold, or that there were any.
 *
 * Locks: the caller holds the task row. `batch.completed` takes one more, an
 * advisory lock per batch, as the last thing before it counts. Without it two
 * people finishing the last two tasks of a batch at the same moment would
 * each see the other's task open, and nobody would be told.
 */

type Tx = Prisma.TransactionClient;

type Result = Pick<Task, 'status' | 'consensus'>;
type Changed = Pick<
  Task,
  | 'id'
  | 'projectId'
  | 'batchId'
  | 'externalId'
  | 'isGold'
  | 'isQualification'
  | 'status'
  | 'consensus'
  | 'agreement'
  | 'completedAt'
  | 'adjudicatedAt'
>;

export async function taskChanged(tx: Tx, before: Result, after: Changed, now: Date) {
  if (after.isGold || after.isQualification) return;
  const was = before.status === 'COMPLETE';
  const is = after.status === 'COMPLETE';
  if (!was && !is) return;
  const corrected = was && is;
  // the same answers counted again, or one more that agrees
  if (corrected && sameAnswer(before.consensus, after.consensus)) return;

  const { projectId } = after;
  const wanted = await webhookEvents(tx, projectId);
  if (wanted.size === 0) return;
  const base = `${publicUrl()}/api/v1/projects/${projectId}`;
  const task = { id: after.id, externalId: after.externalId, batchId: after.batchId };
  const links = { task: `${base}/tasks?id=${after.id}` };

  if (!is) {
    await tellWebhooks(tx, { projectId, event: 'task.reopened', data: { task, links }, now });
    return;
  }
  if (wanted.has('task.completed')) {
    const answers = await tx.assignment.count({
      where: {
        taskId: after.id,
        status: 'SUBMITTED',
        reviewStatus: { in: [...ACCEPTED_STATUSES] },
      },
    });
    await tellWebhooks(tx, {
      projectId,
      event: 'task.completed',
      data: {
        task: {
          ...task,
          consensus: after.consensus,
          consensusSource: consensusSource(after),
          agreement: after.agreement,
          answers,
          completedAt: after.completedAt?.toISOString() ?? null,
          corrected,
        },
        links,
      },
      now,
    });
  }
  if (!corrected && wanted.has('batch.completed')) await batchMayBeDone(tx, after.batchId, now);
}

/** Tells about a batch when none of its regular tasks is open any more. */
async function batchMayBeDone(tx: Tx, batchId: string, now: Date) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`batch-done:${batchId}`}))`;
  // a statement of its own after the lock, so it sees what the one before it committed
  const regular = { batchId, isGold: false, isQualification: false };
  const open = await tx.task.count({
    where: { ...regular, status: { in: ['OPEN', 'ADJUDICATION'] } },
  });
  if (open > 0) return;
  const tasks = await tx.task.count({ where: regular });
  if (tasks === 0) return;
  const batch = await tx.batch.findUniqueOrThrow({
    where: { id: batchId },
    select: { id: true, name: true, projectId: true },
  });
  const base = `${publicUrl()}/api/v1/projects/${batch.projectId}`;
  await tellWebhooks(tx, {
    projectId: batch.projectId,
    event: 'batch.completed',
    data: {
      batch: { id: batch.id, name: batch.name, tasks, completedAt: now.toISOString() },
      links: { export: `${base}/export?format=jsonl&batch=${batch.id}` },
    },
    now,
  });
}

/**
 * The batches that lose a task that is not complete when these tasks move to
 * `targetId`. Ask before the move, with the task rows locked, and give the
 * answer to `tasksLeftBatches` after it: a batch can be done because its last
 * open tasks went elsewhere.
 */
export async function batchesLosingOpenTasks(
  tx: Tx,
  projectId: string,
  taskIds: string[],
  targetId: string,
): Promise<string[]> {
  if (!(await webhookEvents(tx, projectId)).has('batch.completed')) return [];
  const rows = await tx.task.findMany({
    where: {
      id: { in: taskIds },
      projectId,
      batchId: { not: targetId },
      status: { in: ['OPEN', 'ADJUDICATION'] },
      isGold: false,
      isQualification: false,
    },
    distinct: ['batchId'],
    select: { batchId: true },
  });
  return rows.map((row) => row.batchId).sort();
}

/** After a move: tells about the batches it left without an open task. */
export async function tasksLeftBatches(tx: Tx, batchIds: string[], now: Date) {
  for (const id of batchIds) await batchMayBeDone(tx, id, now);
}
