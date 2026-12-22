import { Prisma, type Task } from '@prisma/client';

import type { BatchStanding, ClientDecision } from '~/domain/client-access';
import { sameAnswer } from '~/domain/gold';
import { prisma } from '~/lib/db.server';

import { clientsToTell, hasClients } from './client-access.server';
import { managersOf, notify } from './notifications.server';

/**
 * Where a batch stands with the clients of its project, and what is said when
 * the work in it moves. Called from `taskChanged`; what people decide is in
 * `client-batches.server.ts`.
 */

type Db = typeof prisma | Prisma.TransactionClient;

// ---------- where the batches stand ----------

export type ClientBatch = BatchStanding & {
  id: string;
  name: string;
  /** the number of decisions so far; a form posts it back */
  round: number;
  /** tasks marked as wrong and not sent back */
  marks: number;
  /** tasks the reviewers have not settled yet */
  open: number;
};

/** Every batch of the project with ordinary tasks in it, in the order they were made. */
export async function clientBatches(
  projectId: string,
  batchId?: string,
  db: Db = prisma,
): Promise<ClientBatch[]> {
  return db.$queryRaw<ClientBatch[]>`
    SELECT b.id, b.name, b."clientDecision"::text AS decision, b."clientRound" AS round,
           count(*)::int AS total,
           count(*) FILTER (WHERE t.status = 'COMPLETE')::int AS finished,
           (SELECT count(*)::int FROM "ClientChange" c
              JOIN "ClientVerdict" v ON v.id = c."verdictId"
              WHERE v."batchId" = b.id AND v.round = b."clientRound") AS changed,
           (SELECT count(*)::int FROM "ClientReturn" r JOIN "Task" m ON m.id = r."taskId"
              WHERE m."batchId" = b.id AND r."verdictId" IS NULL AND r."resolvedAt" IS NULL) AS marks,
           (SELECT count(*)::int FROM "ClientReturn" r
              WHERE r."batchId" = b.id AND r."verdictId" IS NOT NULL AND r."resolvedAt" IS NULL) AS open
    FROM "Batch" b
    JOIN "Task" t ON t."batchId" = b.id AND NOT t."isGold" AND NOT t."isQualification"
    WHERE b."projectId" = ${projectId} ${batchId ? Prisma.sql`AND b.id = ${batchId}` : Prisma.empty}
    GROUP BY b.id
    ORDER BY b."createdAt", b.id`;
}

export async function clientBatch(projectId: string, batchId: string, db: Db = prisma) {
  return (await clientBatches(projectId, batchId, db)).at(0) ?? null;
}

// ---------- what happens around a decision ----------

type Result = Pick<Task, 'status' | 'consensus'>;

export const json = (value: Prisma.JsonValue) =>
  value === null ? Prisma.DbNull : (value as Prisma.InputJsonValue);

/**
 * The result of a task changed (`taskChanged`). In a batch the client has
 * accepted that is allowed: a dispute settled in the annotator's favour is
 * theirs by right, and refusing it here would let a client decide on their
 * pay. But it is not kept quiet. The change is noted with what the client had
 * accepted, the batch reads "Accepted, changed since", and the first one tells
 * the clients and the managers. A result that comes back to what was accepted
 * takes its note along.
 */
export async function resultChanged(
  tx: Prisma.TransactionClient,
  before: Result,
  after: Result & Pick<Task, 'id' | 'projectId' | 'batchId'>,
  now: Date,
): Promise<void> {
  // the lock below is for projects where somebody can decide on the batch, or did
  const decided = await tx.clientVerdict.count({ where: { batchId: after.batchId }, take: 1 });
  if (decided === 0 && !(await hasClients(tx, after.projectId))) return;
  const [batch] = await tx.$queryRaw<
    Array<{ name: string; decision: ClientDecision | null; round: number }>
  >`
    SELECT name, "clientDecision"::text AS decision, "clientRound" AS round
    FROM "Batch" WHERE id = ${after.batchId} FOR SHARE`;
  if (batch?.decision !== 'ACCEPTED') return;
  const verdict = await tx.clientVerdict.findUnique({
    where: { batchId_round: { batchId: after.batchId, round: batch.round } },
    select: { id: true, _count: { select: { changes: true } } },
  });
  if (!verdict) return;
  const place = { verdictId_taskId: { verdictId: verdict.id, taskId: after.id } };
  const noted = await tx.clientChange.findUnique({ where: place });
  if (noted) {
    if (after.status === 'COMPLETE' && sameAnswer(noted.before, after.consensus)) {
      await tx.clientChange.delete({ where: place });
    } else await tx.clientChange.update({ where: place, data: { changedAt: now } });
    return;
  }
  // it was not finished, so it was no part of what was accepted
  if (before.status !== 'COMPLETE') return;
  await tx.clientChange.create({
    data: {
      verdictId: verdict.id,
      taskId: after.id,
      before: json(before.consensus),
      changedAt: now,
    },
  });
  if (verdict._count.changes > 0) return;
  const project = await tx.project.findUniqueOrThrow({
    where: { id: after.projectId },
    select: { id: true, orgId: true, name: true },
  });
  const [clients, managers] = await Promise.all([
    clientsToTell(tx, project.id),
    managersOf(tx, project.orgId),
  ]);
  const told = (userIds: string[], link: string) =>
    userIds.map((userId) => ({
      userId,
      orgId: project.orgId,
      projectId: project.id,
      kind: 'client.batch_changed' as const,
      link,
      detail: { projectName: project.name, batchName: batch.name },
      createdAt: now,
    }));
  await notify(tx, [
    ...told(clients, `/client/projects/${project.id}/batches/${after.batchId}`),
    ...told(managers, `/projects/${project.id}/batches/${after.batchId}`),
  ]);
}

/** Tells the clients that they can decide on a batch, unless a decision of theirs stands. */
export async function tellBatchReady(
  tx: Prisma.TransactionClient,
  projectId: string,
  batchId: string,
  now: Date,
  again = false,
): Promise<void> {
  const clients = await clientsToTell(tx, projectId);
  if (clients.length === 0) return;
  const batch = await clientBatch(projectId, batchId, tx);
  if (!batch || batch.decision !== null || batch.finished < batch.total) return;
  const project = await tx.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { orgId: true, name: true },
  });
  await notify(
    tx,
    clients.map((userId) => ({
      userId,
      orgId: project.orgId,
      projectId,
      kind: 'client.batch_ready' as const,
      link: `/client/projects/${projectId}/batches/${batchId}`,
      detail: { projectName: project.name, batchName: batch.name, again },
      createdAt: now,
    })),
  );
}
