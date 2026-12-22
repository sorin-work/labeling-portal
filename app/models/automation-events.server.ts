import { randomUUID } from 'node:crypto';

import { Prisma, type Automation, type Task } from '@prisma/client';

import {
  crossing,
  storedRule,
  type EventFacts,
  type Trigger,
  type TriggerKind,
} from '~/domain/automations';
import { enqueueJob } from '~/lib/jobs.server';

import { goldStandings } from './quality.server';

/**
 * Where events become runs of automations (docs/architecture.md,
 * "Automations"). Each function is called in the transaction of what it is
 * about, as its last step, and writes a run with its job for every automation
 * that listens. A change that is rolled back takes them along. A project
 * without automations pays one count.
 *
 * Automations never call these: what one does starts no other one.
 *
 * Lock order: these come after every row the caller locks. First an advisory
 * lock, batches before gold before the queue, then the automation rows
 * (`FOR KEY SHARE`, which only a removal of one waits for), then the marks.
 * Whoever holds them only has its commit left to do.
 */

type Tx = Prisma.TransactionClient;

export const AUTOMATION_JOB = 'automation';

/** One transaction at a time may look at what a value is and whether it was crossed. */
export async function lockSubject(tx: Tx, subject: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`automation:${subject}`}))`;
}

async function anyListening(tx: Tx, projectId: string, trigger: TriggerKind): Promise<boolean> {
  return (await tx.automation.count({ where: { projectId, trigger, enabled: true } })) > 0;
}

/**
 * The automations that listen, held against removal: a run that points at a
 * removed one would otherwise fail the submission it is written with.
 */
async function listeners(tx: Tx, projectId: string, trigger: TriggerKind): Promise<Automation[]> {
  return tx.$queryRaw<Automation[]>`
    SELECT * FROM "Automation"
    WHERE "projectId" = ${projectId} AND trigger = ${trigger} AND enabled
    ORDER BY id
    FOR KEY SHARE`;
}

/** The trigger of an automation as this kind; null when what is stored is not readable as one. */
export function triggerOf<K extends Trigger['kind']>(
  automation: Automation,
  kind: K,
): Extract<Trigger, { kind: K }> | null {
  const trigger = storedRule(automation)?.trigger;
  return trigger?.kind === kind ? (trigger as Extract<Trigger, { kind: K }>) : null;
}

/**
 * Writes the run and its job. The key names the event: a second one with it
 * is the same event, and nothing is written.
 */
export async function fire(
  tx: Tx,
  automation: Pick<Automation, 'id' | 'trigger'>,
  eventKey: string,
  facts: EventFacts,
  now: Date,
): Promise<boolean> {
  const [run] = await tx.automationRun.createManyAndReturn({
    data: [
      {
        automationId: automation.id,
        eventKey,
        trigger: automation.trigger,
        facts,
        createdAt: now,
      },
    ],
    skipDuplicates: true,
    select: { id: true },
  });
  if (!run) return false;
  await enqueueJob(tx, { kind: AUTOMATION_JOB, payload: { runId: run.id } });
  return true;
}

async function fireAll(
  tx: Tx,
  projectId: string,
  trigger: TriggerKind,
  eventKey: string,
  facts: EventFacts,
  now: Date,
) {
  for (const automation of await listeners(tx, projectId, trigger)) {
    await fire(tx, automation, eventKey, facts, now);
  }
}

/** The tasks of a batch that have to get done: neither gold nor test questions. */
const ORDINARY = Prisma.sql`NOT t."isGold" AND NOT t."isQualification"`;

/**
 * Fires when nothing in the batch is left to do. Two transactions that finish
 * its last two tasks at the same moment would each see the other's task as
 * open, so they look one after the other, and the second sees both.
 */
async function batchMayBeDone(
  tx: Tx,
  projectId: string,
  batchId: string,
  cause: string,
  now: Date,
): Promise<void> {
  await lockSubject(tx, `batch:${batchId}`);
  const open = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM "Task" t
    WHERE t."batchId" = ${batchId} AND t.status IN ('OPEN', 'ADJUDICATION') AND ${ORDINARY}
    LIMIT 1`;
  if (open.length > 0) return;
  const [batch] = await tx.$queryRaw<Array<{ name: string; tasks: number }>>`
    SELECT b.name, (
      SELECT count(*)::int FROM "Task" t WHERE t."batchId" = b.id AND ${ORDINARY}
    ) AS tasks
    FROM "Batch" b WHERE b.id = ${batchId}`;
  // a batch that every task was moved out of is empty, not done
  if (!batch || batch.tasks === 0) return;
  await fireAll(
    tx,
    projectId,
    'batch.completed',
    `batch:${batchId}:${cause}`,
    { batchId, batchName: batch.name, batchTasks: batch.tasks },
    now,
  );
}

/** A task got its result. It may have been the last one of its batch. */
export async function taskCompleted(
  tx: Tx,
  task: Pick<Task, 'id' | 'projectId' | 'batchId' | 'completedAt'>,
  now: Date,
): Promise<void> {
  if (!(await anyListening(tx, task.projectId, 'batch.completed'))) return;
  // a task that was opened again and finished again is another event
  const cause = `${task.id}:${(task.completedAt ?? now).getTime()}`;
  await batchMayBeDone(tx, task.projectId, task.batchId, cause, now);
}

/** Unfinished tasks were moved out of these batches; what stayed may all be done. */
export async function batchesLeftDone(
  tx: Tx,
  projectId: string,
  batchIds: string[],
  now: Date,
): Promise<void> {
  if (batchIds.length === 0) return;
  if (!(await anyListening(tx, projectId, 'batch.completed'))) return;
  const cause = `moved:${randomUUID()}`;
  for (const batchId of [...new Set(batchIds)].sort()) {
    await batchMayBeDone(tx, projectId, batchId, cause, now);
  }
}

/** A task went to adjudication, by its answers or by hand. */
export async function taskEscalated(
  tx: Tx,
  task: Pick<Task, 'id' | 'projectId' | 'batchId' | 'position' | 'agreement'>,
  now: Date,
): Promise<void> {
  if (!(await anyListening(tx, task.projectId, 'task.adjudication'))) return;
  const batch = await tx.batch.findUniqueOrThrow({
    where: { id: task.batchId },
    select: { name: true },
  });
  await fireAll(
    tx,
    task.projectId,
    'task.adjudication',
    // a task goes there once: after it was settled it is never touched again
    `adjudication:${task.id}`,
    {
      taskId: task.id,
      position: task.position,
      batchId: task.batchId,
      batchName: batch.name,
      agreement: task.agreement === null ? null : Math.round(task.agreement * 100),
    },
    now,
  );
}

const WEEK_MS = 7 * 24 * 3600_000;

/** A reviewer sent a submission back. */
export async function submissionSentBack(
  tx: Tx,
  assignment: { id: string; projectId: string; taskId: string; userId: string },
  review: { id: string; qaScore: number | null },
  now: Date,
): Promise<void> {
  if (!(await anyListening(tx, assignment.projectId, 'submission.sent_back'))) return;
  const task = await tx.task.findUniqueOrThrow({
    where: { id: assignment.taskId },
    select: { position: true, batchId: true, batch: { select: { name: true } } },
  });
  const user = await tx.user.findUniqueOrThrow({
    where: { id: assignment.userId },
    select: { name: true },
  });
  // decisions that a dispute overturned count against nobody
  const standing = { decision: 'SEND_BACK', overturnedAt: null, spotCheck: false } as const;
  const timesSentBack = await tx.review.count({
    where: { ...standing, assignmentId: assignment.id },
  });
  const sentBackLately = await tx.review.count({
    where: {
      ...standing,
      createdAt: { gt: new Date(now.getTime() - WEEK_MS) },
      assignment: { projectId: assignment.projectId, userId: assignment.userId },
    },
  });
  await fireAll(
    tx,
    assignment.projectId,
    'submission.sent_back',
    `review:${review.id}`,
    {
      taskId: assignment.taskId,
      position: task.position,
      batchId: task.batchId,
      batchName: task.batch.name,
      userId: assignment.userId,
      userName: user.name,
      qaScore: review.qaScore,
      timesSentBack,
      sentBackLately,
    },
    now,
  );
}

/** The accuracy is watched as a percentage with the two places the quality page keeps. */
const asReading = (standing: { accuracy: number; scored: number }) => ({
  value: Math.round(standing.accuracy * 10_000) / 100,
  count: standing.scored,
});

/**
 * Gold scores of these people changed: a gold task was handed in, rescored,
 * retired or brought back. Fires for whoever dropped under the value of an
 * automation just now, and lets it fire again for whoever is back.
 */
export async function goldScoresChanged(
  tx: Tx,
  projectId: string,
  userIds: string[],
  now: Date,
): Promise<void> {
  if (userIds.length === 0) return;
  if (!(await anyListening(tx, projectId, 'gold.accuracy'))) return;
  await lockSubject(tx, `gold:${projectId}`);
  const automations = await listeners(tx, projectId, 'gold.accuracy');
  const standings = await goldStandings(tx, projectId, [...new Set(userIds)]);
  const users = await tx.user.findMany({
    where: { id: { in: standings.map((s) => s.userId) } },
    select: { id: true, name: true },
  });
  for (const automation of automations) {
    const rule = triggerOf(automation, 'gold.accuracy');
    if (!rule) continue;
    const marks = await tx.automationMark.findMany({ where: { automationId: automation.id } });
    for (const standing of standings) {
      const { userId } = standing;
      const step = crossing(
        asReading(standing),
        { under: rule.under, count: rule.scored },
        marks.some((mark) => mark.subject === userId),
      );
      if (step === 'back') await unmark(tx, automation.id, userId);
      if (step !== 'fire') continue;
      await mark(tx, automation.id, userId, now);
      await fire(
        tx,
        automation,
        `gold:${userId}:${randomUUID()}`,
        {
          userId,
          userName: users.find((u) => u.id === userId)?.name,
          accuracy: standing.accuracy,
          scored: standing.scored,
          under: rule.under,
        },
        now,
      );
    }
  }
}

async function mark(tx: Tx, automationId: string, subject: string, since: Date) {
  await tx.automationMark.create({ data: { automationId, subject, since } });
}

async function unmark(tx: Tx, automationId: string, subject: string) {
  await tx.automationMark.deleteMany({ where: { automationId, subject } });
}

const QUEUE = 'queue';

/**
 * How many tasks the queue could still hand out to somebody: ordinary open
 * tasks with a free slot in batches that are not paused. Counting stops at
 * `enough`, so a long queue costs no more than a short one.
 */
export async function tasksLeft(tx: Tx, projectId: string, enough = 1_000_000): Promise<number> {
  const [row] = await tx.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM (
      SELECT 1
      FROM "Task" t
      JOIN "Batch" b ON b.id = t."batchId" AND b."pausedAt" IS NULL
      JOIN "Project" p ON p.id = t."projectId"
      WHERE t."projectId" = ${projectId} AND t.status = 'OPEN' AND ${ORDINARY}
        AND t."takenSlots" < p.overlap + t."extraSlots"
      LIMIT ${enough}
    ) left_over`;
  return row.n;
}

/**
 * The queue got shorter or longer: a claim, an import, a batch paused, resumed
 * or changed by a move. An automation that pauses a batch passes `silent`:
 * the queue is then known to be short and nothing fires for it, now or at the
 * next claim.
 */
export async function queueMoved(
  tx: Tx,
  projectId: string,
  now = new Date(),
  { silent = false } = {},
): Promise<void> {
  if (!(await anyListening(tx, projectId, 'queue.low'))) return;
  await lockSubject(tx, `queue:${projectId}`);
  const watching = (await listeners(tx, projectId, 'queue.low')).flatMap((automation) => {
    const rule = triggerOf(automation, 'queue.low');
    return rule ? [{ automation, under: rule.under }] : [];
  });
  if (watching.length === 0) return;
  const left = await tasksLeft(tx, projectId, Math.max(...watching.map((w) => w.under)));
  for (const { automation, under } of watching) {
    const marked = await tx.automationMark.count({
      where: { automationId: automation.id, subject: QUEUE },
    });
    const step = crossing({ value: left }, { under }, marked > 0);
    if (step === 'back') await unmark(tx, automation.id, QUEUE);
    if (step !== 'fire') continue;
    await mark(tx, automation.id, QUEUE, now);
    if (silent) continue;
    await fire(tx, automation, `queue:${randomUUID()}`, { tasksLeft: left, under }, now);
  }
}

/**
 * Marks what is under the value already when an automation is made, changed
 * or turned on, so that it fires for the next one to drop and not for those
 * who are there. Returns who that is. The caller holds the automation's row.
 */
export async function markPresent(
  tx: Tx,
  automation: Automation,
  now: Date,
): Promise<{ people: string[]; queue: boolean }> {
  const none = { people: [], queue: false };
  const trigger = storedRule(automation)?.trigger;
  if (trigger?.kind === 'gold.accuracy') {
    await lockSubject(tx, `gold:${automation.projectId}`);
    await tx.automationMark.deleteMany({ where: { automationId: automation.id } });
    const under = (await goldStandings(tx, automation.projectId, null)).filter(
      (standing) =>
        crossing(asReading(standing), { under: trigger.under, count: trigger.scored }, false) ===
        'fire',
    );
    for (const { userId } of under) await mark(tx, automation.id, userId, now);
    return { ...none, people: under.map((u) => u.userId) };
  }
  if (trigger?.kind === 'queue.low') {
    await lockSubject(tx, `queue:${automation.projectId}`);
    await tx.automationMark.deleteMany({ where: { automationId: automation.id } });
    if ((await tasksLeft(tx, automation.projectId, trigger.under)) >= trigger.under) return none;
    await mark(tx, automation.id, QUEUE, now);
    return { ...none, queue: true };
  }
  await tx.automationMark.deleteMany({ where: { automationId: automation.id } });
  return none;
}
