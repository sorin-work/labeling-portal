import { Prisma, type Project, type Role } from '@prisma/client';

import { validateAnswer, type Answer } from '~/domain/answers';
import {
  acceptRefusal,
  sendBackRefusal,
  type DecisionRefusal,
  type SettleRefusal,
} from '~/domain/client-access';
import { sameAnswer } from '~/domain/gold';
import { decidedElsewhere, readStages, worksOn } from '~/domain/review-stages';
import { prisma, retryOnLockConflict } from '~/lib/db.server';
import { can } from '~/lib/permissions';

import { logActivity } from './activity.server';
import { FINISHED_TASKS } from './client-access.server';
import { clientBatch, json, tellBatchReady } from './client-events.server';
import { managersOf, notify } from './notifications.server';
import { projectSchema } from './projects.server';
import { handsOn } from './review-stages.server';
import { ACCEPTED } from './review-state.server';
import { taskChanged } from './task-events.server';

/**
 * What clients decide about a batch, and what becomes of it
 * (docs/architecture.md, "Access for clients").
 *
 * A client looks at the result of a task, so what they send back is about the
 * result and not about a submission. Reviewers get it in a list of its own on
 * the review queue; they keep the result or give the task another one, the way
 * a reviewer settles a task in adjudication. No submission changes: not its
 * review status, not its payable date, not its rate. So a send-back can come
 * after the work was paid and moves no money.
 *
 * Locks: a decision takes the batch's row (`FOR NO KEY UPDATE`) and no task.
 * Whatever changes the result of a task has the task's row and then takes the
 * batch's `FOR SHARE` (`resultChanged`), so a change is either in the batch
 * that was accepted or noticed as one that came after. Settling takes the task
 * and then the batch, in the same order.
 */

type Db = typeof prisma | Prisma.TransactionClient;
type ProjectRef = Pick<Project, 'id' | 'orgId' | 'name'>;

const lockBatch = (tx: Prisma.TransactionClient, batchId: string) =>
  tx.$queryRaw`SELECT id FROM "Batch" WHERE id = ${batchId} FOR NO KEY UPDATE`;

// ---------- what a client does ----------

/**
 * Marks a finished task as wrong, with a note, or changes the note of a mark.
 * Only clients see marks, until they send the batch back with them. Refused
 * while the reviewers are on the batch: the task may be with them.
 */
export async function markTask(
  projectId: string,
  taskId: string,
  userId: string,
  note: string,
): Promise<{ ok: true } | { ok: false; error: 'not_found' | 'with_reviewers' }> {
  return prisma.$transaction(async (tx) => {
    const task = await tx.task.findFirst({
      where: { id: taskId, projectId, ...FINISHED_TASKS },
      select: { batchId: true },
    });
    if (!task) return { ok: false, error: 'not_found' };
    // two people marking the same task, and a decision at the same moment, take turns
    await lockBatch(tx, task.batchId);
    const batch = await tx.batch.findUnique({
      where: { id: task.batchId },
      select: { clientDecision: true },
    });
    if (!batch) return { ok: false, error: 'not_found' };
    if (batch.clientDecision === 'SENT_BACK') return { ok: false, error: 'with_reviewers' };
    const changed = await tx.clientReturn.updateMany({
      where: { taskId, verdictId: null, resolvedAt: null },
      data: { note, markedById: userId },
    });
    if (changed.count === 0) {
      await tx.clientReturn.create({
        data: { projectId, batchId: task.batchId, taskId, note, markedById: userId },
      });
    }
    return { ok: true };
  });
}

/** Takes a mark off again. One that was sent back stays. */
export async function unmarkTask(projectId: string, taskId: string): Promise<void> {
  await prisma.clientReturn.deleteMany({
    where: { projectId, taskId, verdictId: null, resolvedAt: null },
  });
}

export type DecisionResult =
  { ok: true; tasks: number } | { ok: false; error: DecisionRefusal | 'not_found' };

type DecisionInput = {
  /** `ClientBatch.round` as the page showed it */
  round: number;
  comment: string;
} & ({ decision: 'ACCEPTED' } | { decision: 'SENT_BACK'; which: 'marked' | 'all' });

/**
 * A client accepts a batch or sends it back. The form says which round it was
 * made for, so of two people who decide at once, and of a form posted twice,
 * the second one changes nothing.
 */
export async function decideOnBatch(
  project: ProjectRef,
  batchId: string,
  client: { id: string; name: string },
  input: DecisionInput,
  now = new Date(),
): Promise<DecisionResult> {
  return retryOnLockConflict(() =>
    prisma.$transaction(
      async (tx): Promise<DecisionResult> => {
        await lockBatch(tx, batchId);
        const batch = await clientBatch(project.id, batchId, tx);
        if (!batch) return { ok: false, error: 'not_found' };
        if (batch.round !== input.round) return { ok: false, error: 'stale' };
        const refusal =
          input.decision === 'ACCEPTED'
            ? acceptRefusal(batch, batch.marks)
            : sendBackRefusal(batch, batch.marks, input.which);
        if (refusal) return { ok: false, error: refusal };

        const round = batch.round + 1;
        const verdict = await tx.clientVerdict.create({
          data: {
            projectId: project.id,
            batchId,
            round,
            decision: input.decision,
            comment: input.comment,
            tasks: batch.total,
            decidedById: client.id,
            createdAt: now,
          },
        });
        let tasks = batch.total;
        if (input.decision === 'SENT_BACK') {
          const marked = await tx.clientReturn.updateMany({
            where: { task: { batchId }, verdictId: null, resolvedAt: null },
            data: { verdictId: verdict.id, batchId },
          });
          tasks = marked.count;
          if (input.which === 'all') {
            tasks += await tx.$executeRaw`
              INSERT INTO "ClientReturn" (id, "projectId", "batchId", "taskId", "markedById", "createdAt", "verdictId")
              SELECT gen_random_uuid()::text, t."projectId", t."batchId", t.id, ${client.id}, v."createdAt", v.id
              FROM "Task" t JOIN "ClientVerdict" v ON v.id = ${verdict.id}
              WHERE t."batchId" = ${batchId} AND t.status = 'COMPLETE'
                AND NOT t."isGold" AND NOT t."isQualification"
                AND NOT EXISTS (
                  SELECT 1 FROM "ClientReturn" r WHERE r."taskId" = t.id AND r."resolvedAt" IS NULL
                )`;
          }
          await tx.clientVerdict.update({ where: { id: verdict.id }, data: { tasks } });
        }
        await tx.batch.update({
          where: { id: batchId },
          data: { clientDecision: input.decision, clientRound: round },
        });
        await logActivity(tx, {
          orgId: project.orgId,
          projectId: project.id,
          actorId: client.id,
          action: input.decision === 'ACCEPTED' ? 'client.accepted' : 'client.sent_back',
          detail: { batchId, name: batch.name, tasks },
          createdAt: now,
        });
        await notify(
          tx,
          (await managersOf(tx, project.orgId)).map((userId) => ({
            userId,
            orgId: project.orgId,
            projectId: project.id,
            kind: input.decision === 'ACCEPTED' ? 'client.accepted' : 'client.sent_back',
            link:
              input.decision === 'ACCEPTED'
                ? `/projects/${project.id}/batches/${batchId}`
                : `/projects/${project.id}/client-returns`,
            detail: {
              projectName: project.name,
              batchName: batch.name,
              actorName: client.name,
              tasks,
            },
            createdAt: now,
          })),
        );
        return { ok: true, tasks };
      },
      // sending back a large batch writes a row per task
      { timeout: 30_000 },
    ),
  );
}

// ---------- the reviewers' side ----------

/** Sent back and not settled: what the number on the Review tab adds. */
export const openReturnsWhere = (projectId: string) =>
  ({
    projectId,
    verdictId: { not: null },
    resolvedAt: null,
  }) satisfies Prisma.ClientReturnWhereInput;

export function countOpenReturns(projectId: string): Promise<number> {
  return prisma.clientReturn.count({ where: openReturnsWhere(projectId) });
}

type Settler = { userId: string; role: Role };

/**
 * Why this person may not settle a task a client sent back; null when they
 * may. Never someone who labeled it. In a project with review stages it goes
 * to the last one, which is where the work was accepted: its people, or a
 * manager, as for disputes, and nobody who decided on the work in another
 * stage. Whoever accepted it in the last stage may look at it again, as they
 * may when work comes back to a stage.
 */
export async function settleRefusal(
  project: Pick<Project, 'reviewStages'>,
  taskId: string,
  person: Settler,
  db: Db = prisma,
): Promise<SettleRefusal | null> {
  const work = await db.assignment.findMany({
    where: { taskId, status: 'SUBMITTED' },
    select: { id: true, userId: true },
  });
  if (work.some((a) => a.userId === person.userId)) return 'own_work';
  const stages = readStages(project.reviewStages);
  if (!stages) return null;
  const last = stages[stages.length - 1];
  if (!worksOn(last, person) && !worksOn({ who: { kind: 'managers' } }, person)) {
    return 'other_stage';
  }
  for (const { id } of work) {
    if (decidedElsewhere(stages, last, await handsOn(id, db), person.userId)) return 'four_eyes';
  }
  return null;
}

export type SettleInput = {
  /** what the client reads as the answer */
  reply: string;
} & ({ outcome: 'KEPT' } | { outcome: 'CORRECTED'; answer: unknown });

export type SettleResult =
  | { ok: true; left: number }
  | {
      ok: false;
      error: 'not_found' | 'already_settled' | 'unchanged' | 'not_finished' | SettleRefusal;
    }
  | { ok: false; error: 'invalid'; message: string };

/** With the last of them settled the batch is the client's to decide on again. */
async function closeRound(
  tx: Prisma.TransactionClient,
  projectId: string,
  batchId: string,
  now: Date,
): Promise<number> {
  const left = await tx.clientReturn.count({
    where: { batchId, verdictId: { not: null }, resolvedAt: null },
  });
  if (left > 0) return left;
  const over = await tx.batch.updateMany({
    where: { id: batchId, clientDecision: 'SENT_BACK' },
    data: { clientDecision: null },
  });
  if (over.count > 0) await tellBatchReady(tx, projectId, batchId, now, true);
  return 0;
}

/**
 * Settles one task a client sent back: the result stands, or it gets another
 * one. A corrected result is stored like one from adjudication (who, when,
 * why), so later reviews and disputes of the submissions leave it alone. The
 * submissions stay as they are, with their review status, their payable date
 * and the pay run they may be in, and their annotators are told nothing:
 * nobody judged their work.
 */
export async function settleReturn(
  project: Project,
  returnId: string,
  person: Settler,
  input: SettleInput,
  now = new Date(),
): Promise<SettleResult> {
  return retryOnLockConflict(() => settleOnce(project, returnId, person, input, now));
}

function settleOnce(
  project: Project,
  returnId: string,
  person: Settler,
  input: SettleInput,
  now: Date,
): Promise<SettleResult> {
  return prisma.$transaction(async (tx): Promise<SettleResult> => {
    const found = await tx.clientReturn.findFirst({
      where: { id: returnId, projectId: project.id, verdictId: { not: null } },
      select: { taskId: true, batchId: true },
    });
    if (!found) return { ok: false, error: 'not_found' };
    await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${found.taskId} FOR NO KEY UPDATE`;
    await lockBatch(tx, found.batchId);
    const task = await tx.task.findUniqueOrThrow({ where: { id: found.taskId } });
    const refusal = await settleRefusal(project, task.id, person, tx);
    if (refusal) return { ok: false, error: refusal };

    let after: Answer | null = null;
    if (input.outcome === 'CORRECTED') {
      if (task.status !== 'COMPLETE') return { ok: false, error: 'not_finished' };
      const checked = validateAnswer(projectSchema(project), task.data, input.answer);
      if (!checked.ok) return { ok: false, error: 'invalid', message: checked.error };
      if (sameAnswer(task.consensus, checked.answer)) return { ok: false, error: 'unchanged' };
      after = checked.answer;
    }
    const settled = await tx.clientReturn.updateMany({
      where: { id: returnId, resolvedAt: null },
      data: {
        resolvedAt: now,
        resolvedById: person.userId,
        outcome: input.outcome,
        reply: input.reply,
        before: json(task.consensus),
        ...(after ? { after: after as Prisma.InputJsonValue } : {}),
      },
    });
    if (settled.count === 0) return { ok: false, error: 'already_settled' };
    if (after) {
      const corrected = await tx.task.update({
        where: { id: task.id },
        data: {
          consensus: after as Prisma.InputJsonValue,
          adjudicatedById: person.userId,
          adjudicatedAt: now,
          adjudicatedNote: input.reply,
        },
      });
      await taskChanged(tx, task, corrected, now);
    }
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId: person.userId,
      action: 'client.settled',
      detail: { taskId: task.id, position: task.position, outcome: input.outcome, tasks: 1 },
      createdAt: now,
    });
    return { ok: true, left: await closeRound(tx, project.id, found.batchId, now) };
  });
}

/**
 * Keeps the result of every task of a batch that is still open, with one
 * answer to the client: for a batch that came back as a whole for one reason.
 * For managers. Tasks they may not settle themselves are left for others.
 */
export async function keepRest(
  project: Project,
  batchId: string,
  person: Settler,
  reply: string,
  now = new Date(),
): Promise<{ kept: number; left: number }> {
  if (!can(person.role, 'manageProjects')) return { kept: 0, left: 0 };
  const stages = readStages(project.reviewStages);
  const last = stages?.at(-1);
  const elsewhere: Prisma.ReviewWhereInput | null =
    stages && last
      ? {
          // a decision without a stage was made in the first
          ...(last === stages[0]
            ? { stage: { not: last.key } }
            : { OR: [{ stage: null }, { stage: { not: last.key } }] }),
          AND: {
            OR: [
              { reviewerId: person.userId, spotCheck: false },
              { dispute: { resolvedById: person.userId } },
            ],
          },
        }
      : null;
  return prisma.$transaction(
    async (tx) => {
      await lockBatch(tx, batchId);
      const kept = await tx.clientReturn.updateMany({
        where: {
          ...openReturnsWhere(project.id),
          batchId,
          task: {
            assignments: {
              none: {
                status: 'SUBMITTED',
                OR: [
                  { userId: person.userId },
                  ...(elsewhere ? [{ reviews: { some: elsewhere } }] : []),
                ],
              },
            },
          },
        },
        data: { resolvedAt: now, resolvedById: person.userId, outcome: 'KEPT', reply },
      });
      if (kept.count > 0) {
        await logActivity(tx, {
          orgId: project.orgId,
          projectId: project.id,
          actorId: person.userId,
          action: 'client.settled',
          detail: { batchId, outcome: 'KEPT', tasks: kept.count },
          createdAt: now,
        });
      }
      return { kept: kept.count, left: await closeRound(tx, project.id, batchId, now) };
    },
    { timeout: 30_000 },
  );
}

const PERSON = { select: { name: true } } as const;

/** A page of the tasks that wait for a reviewer, in the order they came back. */
export async function listOpenReturns(projectId: string, page: { skip: number; take: number }) {
  return prisma.clientReturn.findMany({
    where: openReturnsWhere(projectId),
    orderBy: [{ verdict: { createdAt: 'asc' } }, { task: { position: 'asc' } }, { id: 'asc' }],
    skip: page.skip,
    take: page.take,
    select: {
      id: true,
      note: true,
      batchId: true,
      batch: { select: { name: true } },
      verdict: { select: { comment: true, createdAt: true, decidedBy: PERSON } },
      task: { select: { position: true, externalId: true, data: true } },
    },
  });
}

/** The batches with something to settle, with what the client wrote about each. */
export async function openReturnBatches(projectId: string) {
  const rows = await prisma.clientReturn.groupBy({
    by: ['batchId', 'verdictId'],
    where: openReturnsWhere(projectId),
    _count: { _all: true },
  });
  const verdicts = await prisma.clientVerdict.findMany({
    where: { id: { in: rows.flatMap((r) => (r.verdictId ? [r.verdictId] : [])) } },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      comment: true,
      batch: { select: { id: true, name: true } },
      decidedBy: PERSON,
    },
  });
  return verdicts.map((v) => ({
    id: v.batch.id,
    name: v.batch.name,
    comment: v.comment,
    by: v.decidedBy?.name ?? 'The client',
    open: rows.find((r) => r.verdictId === v.id)?._count._all ?? 0,
  }));
}

/** The open one of a task, for a link on its page. */
export async function openReturnOf(projectId: string, taskId: string): Promise<string | null> {
  const row = await prisma.clientReturn.findFirst({
    where: { ...openReturnsWhere(projectId), taskId },
    select: { id: true },
  });
  return row?.id ?? null;
}

/** One of them with everything the reviewer decides by. */
export async function findReturn(projectId: string, returnId: string) {
  return prisma.clientReturn.findFirst({
    where: { id: returnId, projectId, verdictId: { not: null } },
    include: {
      resolvedBy: PERSON,
      markedBy: PERSON,
      batch: { select: { name: true } },
      verdict: { select: { comment: true, createdAt: true, decidedBy: PERSON } },
      task: {
        include: {
          assignments: {
            where: ACCEPTED,
            orderBy: { submittedAt: 'asc' },
            include: { user: PERSON, reviews: { orderBy: { createdAt: 'asc' } } },
          },
        },
      },
    },
  });
}

/** The first one in the queue this person may settle, to go on with after a decision. */
export async function nextOpenReturn(project: Project, person: Settler): Promise<string | null> {
  const waiting = await prisma.clientReturn.findMany({
    where: {
      ...openReturnsWhere(project.id),
      task: { assignments: { none: { userId: person.userId, status: 'SUBMITTED' } } },
    },
    orderBy: [{ verdict: { createdAt: 'asc' } }, { task: { position: 'asc' } }, { id: 'asc' }],
    take: 20,
    select: { id: true, taskId: true },
  });
  for (const { id, taskId } of waiting) {
    if ((await settleRefusal(project, taskId, person)) === null) return id;
  }
  return null;
}

/** Where a batch stands with the clients, for its managers; null when no client is involved. */
export async function clientSideOfBatch(projectId: string, batchId: string) {
  const [batch, clients, verdicts] = await Promise.all([
    clientBatch(projectId, batchId),
    prisma.projectClient.count({ where: { projectId } }),
    prisma.clientVerdict.findMany({
      where: { batchId },
      orderBy: { round: 'desc' },
      select: {
        id: true,
        round: true,
        decision: true,
        comment: true,
        tasks: true,
        createdAt: true,
        decidedBy: PERSON,
        changes: {
          orderBy: { task: { position: 'asc' } },
          take: 50,
          select: { task: { select: { id: true, position: true } } },
        },
      },
    }),
  ]);
  if (!batch || (clients === 0 && verdicts.length === 0)) return null;
  return {
    total: batch.total,
    finished: batch.finished,
    decision: batch.decision,
    changed: batch.changed,
    open: batch.open,
    verdicts: verdicts.map((v) => ({
      id: v.id,
      decision: v.decision,
      comment: v.comment,
      tasks: v.tasks,
      createdAt: v.createdAt,
      by: v.decidedBy?.name ?? 'Someone',
    })),
    // of the decision that stands; an earlier one is history
    changedTasks: verdicts.at(0)?.changes.map((c) => c.task) ?? [],
  };
}

export type ClientSideOfBatch = NonNullable<Awaited<ReturnType<typeof clientSideOfBatch>>>;

/** Batches whose tasks have to stay where they are: a client has decided on them. */
export async function decidedBatches(db: Db, projectId: string): Promise<Map<string, string>> {
  const rows = await db.batch.findMany({
    where: { projectId, clientDecision: { not: null } },
    select: { id: true, name: true },
  });
  return new Map(rows.map((b) => [b.id, b.name]));
}
