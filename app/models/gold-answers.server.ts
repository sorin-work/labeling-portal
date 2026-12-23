import { Prisma, type Project, type Task } from '@prisma/client';

import type { GOLD_OUTCOMES } from '~/domain/api-schemas';
import { parseGold } from '~/domain/gold';
import type { TaskSchema } from '~/domain/task-schema';
import { prisma, retryOnLockConflict } from '~/lib/db.server';

import { logActivity } from './activity.server';
import type { ApiCall } from './api-answers.server';
import { queueMoved } from './automation-events.server';
import { editGoldIn } from './gold.server';
import { lockPracticeLine, practiceContent } from './practice-content.server';
import { projectSchema } from './projects.server';
import { lockNamedTasks, Refused, type ItemError, type TaskRef } from './task-refs.server';

type Tx = Prisma.TransactionClient;

export type GoldSet = Array<{
  id: string;
  externalId: string | null;
  outcome: (typeof GOLD_OUTCOMES)[number];
  /** answers that were handed in for it; their scores are left as they are */
  answersToRescore: number;
}>;

/**
 * Sets the expected answer of tasks, for the API: all of them or none.
 *
 * A gold task or a qualification question gets it by the same function as on
 * its page (`editGoldIn`), with its history. Any other task becomes a gold
 * task, which is only possible while nothing gives it away:
 *
 *   - nobody was ever given it. Whoever had it would learn from its score, or
 *     from work of theirs that counts nowhere, that it is gold, and answers
 *     that were paid as work would turn into a test;
 *   - it does not lack a suggestion its neighbours have (`standsOut`);
 *   - it is not a practice task as well, whose answer people were shown;
 *   - its batch keeps open regular tasks. A gold task in a batch that is
 *     otherwise done is all that is left of it.
 *
 * Locks: the line between gold and practice, the task rows in id order, then
 * the project row shared, as a review takes them. The schema is read under
 * that lock, so an answer is not checked against one that a settings save is
 * just replacing.
 */
export async function setGoldAnswers(
  projectId: string,
  items: Array<TaskRef & { answer: unknown }>,
  reason: string,
  actorId: string,
  api: ApiCall<GoldSet>,
  now = new Date(),
): Promise<{ ok: true; tasks: GoldSet } | { ok: false; status: number; errors: ItemError[] }> {
  try {
    const tasks = await retryOnLockConflict(() =>
      prisma.$transaction(
        async (tx) => {
          const set = await setIn(tx, projectId, items, reason, actorId, api, now);
          if (set.some((t) => t.outcome !== 'unchanged')) await api.keep(tx, set);
          return set;
        },
        { timeout: 30_000 },
      ),
    );
    return { ok: true, tasks };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, status: error.status, errors: error.errors };
    throw error;
  }
}

async function setIn(
  tx: Tx,
  projectId: string,
  items: Array<TaskRef & { answer: unknown }>,
  reason: string,
  actorId: string,
  api: ApiCall<GoldSet>,
  now: Date,
): Promise<GoldSet> {
  await lockPracticeLine(tx, projectId);
  const { tasks, errors } = await lockNamedTasks(tx, { projectId }, 'answers', items);
  if (errors.length > 0) throw new Refused(400, errors);
  await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR SHARE`;
  const project = await tx.project.findUniqueOrThrow({ where: { id: projectId } });
  const schema = projectSchema(project);
  const answers = await tx.assignment.groupBy({
    by: ['taskId'],
    where: { taskId: { in: tasks.flatMap((t) => t?.id ?? []) }, status: 'SUBMITTED' },
    _count: { _all: true },
  });
  const isPractice = await practiceContent(tx, projectId, schema);
  const handedIn = new Map(answers.map((a) => [a.taskId, a._count._all]));

  const invalid: ItemError[] = [];
  const refused: ItemError[] = [];
  const made: Array<{ task: Task; path: string }> = [];
  const result: GoldSet = [];
  for (const [i, task] of tasks.entries()) {
    if (!task) continue;
    const path = `answers.${i}`;
    const { answer } = items[i];
    let outcome: GoldSet[number]['outcome'];
    if (task.goldAnswer && (task.isGold || task.isQualification)) {
      const input = { answer, reason, token: api.token };
      const edited = await editGoldIn(tx, project, task.id, actorId, input, now);
      if (!edited.ok && edited.error === 'invalid') {
        invalid.push({ path: `${path}.answer`, message: edited.message });
        continue;
      }
      if (!edited.ok && edited.error !== 'unchanged') {
        refused.push({ path, message: 'This task has no expected answer to change' });
        continue;
      }
      outcome = edited.ok ? 'edited' : 'unchanged';
    } else {
      const why =
        isPractice(task.data) === undefined
          ? await cannotBeGold(tx, project, task)
          : 'Its content is a practice task, so people have seen the right answer';
      if (why) {
        refused.push({ path, message: why });
        continue;
      }
      const bad = await makeGold(tx, schema, task, answer, reason, actorId, now);
      if (bad) {
        invalid.push({ path: `${path}.answer`, message: bad });
        continue;
      }
      made.push({ task, path });
      outcome = 'made';
    }
    // a qualification question has no scores to work out again
    const answersToRescore = outcome === 'edited' && task.isGold ? (handedIn.get(task.id) ?? 0) : 0;
    result.push({ id: task.id, externalId: task.externalId, outcome, answersToRescore });
  }
  if (invalid.length > 0) throw new Refused(400, invalid);

  for (const batchId of new Set(made.map((m) => m.task.batchId))) {
    const left = await tx.task.count({
      where: { batchId, status: 'OPEN', isGold: false, isQualification: false },
    });
    if (left > 0) continue;
    for (const { task, path } of made) {
      if (task.batchId !== batchId) continue;
      refused.push({
        path,
        message:
          'Its batch would have no other open task left, so annotators could tell it is gold',
      });
    }
  }
  if (refused.length > 0) throw new Refused(409, refused);

  if (made.length > 0) {
    await logActivity(tx, {
      orgId: project.orgId,
      projectId,
      actorId,
      token: api.token,
      action: 'gold.marked',
      detail: {
        tasks: made.length,
        taskIds: made.map((m) => m.task.id),
        reason,
      },
      createdAt: now,
    });
    await queueMoved(tx, projectId, now);
  }
  return result;
}

/** Why this task cannot become gold where it is, or null. */
async function cannotBeGold(
  tx: Tx,
  project: Project,
  task: Task & { handedOut: boolean },
): Promise<string | null> {
  if (project.status === 'ARCHIVED') return 'Archived projects take no new gold tasks';
  if (task.isGold || task.isQualification) return 'This task has no expected answer to change';
  if (task.handedOut || task.status !== 'OPEN') {
    return 'Somebody was given this task already, so it cannot become gold. Once it is complete, “Use as gold” on its page makes a copy';
  }
  return (await standsOut(tx, task))
    ? 'Other tasks of its batch have a suggested answer and this one has none, so annotators could tell it is gold'
    : null;
}

/**
 * Whether the task has no suggestion while others of its batch do. Where a
 * rule or a language model has dealt with it and found nothing, its lack says
 * nothing: that happens to tasks of every sort.
 */
async function standsOut(tx: Tx, task: Task): Promise<boolean> {
  if (task.suggestion !== null || task.suggestionSource !== null) return false;
  const others = await tx.task.count({
    where: {
      batchId: task.batchId,
      isGold: false,
      isQualification: false,
      suggestionSource: { not: null },
    },
  });
  return others > 0;
}

/** Turns a regular task into a gold task with this answer. Returns what is wrong with the answer. */
async function makeGold(
  tx: Tx,
  schema: TaskSchema,
  task: Task,
  given: unknown,
  reason: string,
  actorId: string,
  now: Date,
): Promise<string | null> {
  const parsed = parseGold(schema, task.data as Record<string, unknown>, given);
  if (!parsed.ok) return parsed.error;
  const answer = parsed.answer as Prisma.InputJsonValue;
  await tx.task.update({ where: { id: task.id }, data: { isGold: true, goldAnswer: answer } });
  await tx.goldRevision.create({
    data: {
      taskId: task.id,
      change: 'CREATED',
      answer,
      reason,
      changedById: actorId,
      createdAt: now,
    },
  });
  return null;
}
