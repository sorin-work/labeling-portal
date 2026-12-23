import { createHash } from 'node:crypto';

import { Prisma, type Project } from '@prisma/client';

import type { Answer } from '~/domain/answers';
import { describeAudience } from '~/domain/audience';
import {
  describeGoldAnswer,
  goldImpact,
  goldFromConsensus,
  parseGold,
  rescore,
  sameAnswer,
  scoreAgainstGold,
  type GoldImpact,
  type ScoreChange,
} from '~/domain/gold';
import { LLM_SOURCE } from '~/domain/llm-suggest';
import { taskPreview } from '~/domain/preview';
import { parseTaskSchema } from '~/domain/task-schema';
import type { TokenRef } from '~/lib/auth.server';
import { prisma, retryOnLockConflict } from '~/lib/db.server';

import { logActivity } from './activity.server';
import { audiencesOf } from './audience.server';
import { goldScoresChanged } from './automation-events.server';
import { notify } from './notifications.server';
import { KNOWN_FROM_PRACTICE, lockPracticeLine, practiceContent } from './practice-content.server';
import { projectSchema } from './projects.server';

type Tx = Prisma.TransactionClient;
type Db = typeof prisma | Tx;

/** Gold submissions whose score counts: submitted, scored, on a gold task that is not retired. */
const counted = (projectId: string) =>
  ({
    projectId,
    status: 'SUBMITTED',
    goldScore: { not: null },
    task: { isGold: true, goldRetiredAt: null },
  }) satisfies Prisma.AssignmentWhereInput;

/**
 * Locks a task of the project for the rest of the transaction. Everything
 * that changes a gold task starts here, and a submission scores itself under
 * a shared lock on the same row (`scoreGoldSubmission`), so an edit, a
 * rescore and a new submission never interleave.
 */
async function lockTask(tx: Tx, projectId: string, taskId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Task" WHERE id = ${taskId} AND "projectId" = ${projectId} FOR NO KEY UPDATE`;
  return rows.length > 0;
}

/**
 * Scores a submission against the expected answer of its gold task, inside
 * the transaction that stores the submission. The expected answer is read
 * with the task row locked (`FOR NO KEY UPDATE`, the lock every writer of an
 * assignment takes first): a manager's edit either lands first and is used
 * here, or waits until this submission is stored and is then picked up by a
 * rescore. Annotators submitting the same gold task queue on the row for the
 * moment a submission takes.
 */
export async function scoreGoldSubmission(
  tx: Tx,
  taskId: string,
  schemaJson: unknown,
  answer: unknown,
): Promise<number | null> {
  const [task] = await tx.$queryRaw<Array<{ goldAnswer: unknown }>>`
    SELECT "goldAnswer" FROM "Task" WHERE id = ${taskId} FOR NO KEY UPDATE`;
  const schema = parseTaskSchema(schemaJson);
  if (!task?.goldAnswer || !schema.ok) return null;
  return scoreAgainstGold(schema.schema, answer as Answer, task.goldAnswer as Answer);
}

export type GoldRefusal =
  | { error: 'not_found' | 'not_gold' | 'unchanged' | 'already_done' | 'another_live' }
  | { error: 'invalid'; message: string };

type GoldResult = { ok: true } | ({ ok: false } & GoldRefusal);

/**
 * Replaces the expected answer of a gold task or a qualification question.
 * The answer goes through the same validation as an imported gold answer for
 * the project's schema as it is now. The old answer, who changed it, when
 * and why are kept as a `GoldRevision`. Scores already given are left alone:
 * rescoring is its own step (`applyRescore`).
 */
export async function editGoldAnswer(
  project: Project,
  taskId: string,
  actorId: string,
  input: { answer: unknown; reason: string },
  now = new Date(),
): Promise<GoldResult> {
  return prisma.$transaction((tx) => editGoldIn(tx, project, taskId, actorId, input, now));
}

/** `editGoldAnswer` as part of a transaction that changes more. */
export async function editGoldIn(
  tx: Tx,
  project: Project,
  taskId: string,
  actorId: string,
  input: { answer: unknown; reason: string; token?: TokenRef },
  now: Date,
): Promise<GoldResult> {
  const schema = projectSchema(project);
  if (!(await lockTask(tx, project.id, taskId))) return { ok: false, error: 'not_found' };
  const task = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
  if (!task.goldAnswer || !(task.isGold || task.isQualification)) {
    return { ok: false, error: 'not_gold' };
  }
  const parsed = parseGold(schema, task.data as Record<string, unknown>, input.answer);
  if (!parsed.ok) return { ok: false, error: 'invalid', message: parsed.error };
  if (sameAnswer(parsed.answer, task.goldAnswer)) return { ok: false, error: 'unchanged' };

  const answer = parsed.answer as Prisma.InputJsonValue;
  await tx.task.update({ where: { id: taskId }, data: { goldAnswer: answer } });
  await tx.goldRevision.create({
    data: {
      taskId,
      change: 'EDITED',
      previousAnswer: task.goldAnswer,
      answer,
      reason: input.reason,
      changedById: actorId,
      createdAt: now,
    },
  });
  await logActivity(tx, {
    orgId: project.orgId,
    projectId: project.id,
    actorId,
    token: input.token,
    action: 'gold.edited',
    detail: {
      taskId,
      position: task.position,
      reason: input.reason,
    },
    createdAt: now,
  });
  return { ok: true };
}

/**
 * Retires a gold task or brings it back. A retired task is not handed out
 * and its scores do not count for anyone; the scores themselves are kept, so
 * bringing it back restores them. The write requires the state it expects,
 * so two managers doing the same thing at once leave one history entry.
 */
export async function setGoldRetired(
  project: Project,
  taskId: string,
  actorId: string,
  input: { retired: boolean; reason: string },
  now = new Date(),
): Promise<GoldResult> {
  return prisma.$transaction(async (tx) => {
    if (!(await lockTask(tx, project.id, taskId))) return { ok: false, error: 'not_found' };
    if (!input.retired) {
      // An original has at most one live copy, or someone could be handed the
      // same item twice. Promoting a task locks the original too, so the
      // check below and a new copy cannot pass each other.
      const { goldSourceId } = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
      if (goldSourceId) {
        await lockTask(tx, project.id, goldSourceId);
        const live = await tx.task.count({
          where: { goldSourceId, goldRetiredAt: null, id: { not: taskId } },
        });
        if (live > 0) return { ok: false, error: 'another_live' };
      }
    }
    const changed = await tx.task.updateManyAndReturn({
      where: {
        id: taskId,
        isGold: true,
        goldRetiredAt: input.retired ? null : { not: null },
      },
      data: { goldRetiredAt: input.retired ? now : null },
      select: { position: true },
    });
    if (changed.length === 0) {
      const task = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
      return { ok: false, error: task.isGold ? 'already_done' : 'not_gold' };
    }
    await tx.goldRevision.create({
      data: {
        taskId,
        change: input.retired ? 'RETIRED' : 'RESTORED',
        reason: input.reason,
        changedById: actorId,
        createdAt: now,
      },
    });
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: input.retired ? 'gold.retired' : 'gold.restored',
      detail: { taskId, position: changed[0].position, reason: input.reason },
      createdAt: now,
    });
    // its scores stopped or started to count for everyone who answered it
    const scored = await tx.assignment.findMany({
      where: { taskId, status: 'SUBMITTED', goldScore: { not: null } },
      select: { userId: true },
    });
    await goldScoresChanged(
      tx,
      project.id,
      scored.map((s) => s.userId),
      now,
    );
    return { ok: true };
  });
}

/** The scores that count for each of these annotators in the project, by submission. */
async function countedScores(db: Db, projectId: string, userIds: string[]) {
  const rows = await db.assignment.findMany({
    where: { ...counted(projectId), userId: { in: userIds } },
    select: { id: true, userId: true, taskId: true, goldScore: true },
  });
  return rows.map((r) => ({ ...r, goldScore: r.goldScore ?? 0 }));
}

function byAnnotator<T extends { userId: string }>(rows: T[], score: (row: T) => number) {
  const map = new Map<string, number[]>();
  for (const row of rows) map.set(row.userId, [...(map.get(row.userId) ?? []), score(row)]);
  return map;
}

export type RescorePlan = {
  /** submissions of the task that have a stored answer */
  submissions: number;
  /** the scores that would change, or did */
  changes: ScoreChange[];
  /** what that does to the annotators' gold accuracy and flags */
  impact: GoldImpact;
  /**
   * Stands for exactly this plan: the expected answer, every score change and
   * every annotator's standing before and after. The page sends it back with
   * "Rescore", and the rescore is refused when it would do something else.
   */
  digest: string;
};

function planDigest(gold: unknown, changes: ScoreChange[], impact: GoldImpact): string {
  const byId = <T>(rows: T[], id: (row: T) => string) =>
    [...rows].sort((a, b) => id(a).localeCompare(id(b)));
  const canonical = JSON.stringify([
    describeForDigest(gold),
    byId(changes, (c) => c.assignmentId).map((c) => [c.assignmentId, c.from, c.to]),
    byId(impact.moved, (m) => m.userId).map((m) => [
      m.userId,
      m.before.attempts,
      m.before.accuracy,
      m.before.flagged,
      m.after.attempts,
      m.after.accuracy,
      m.after.flagged,
    ]),
  ]);
  return createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}

/** JSON with its keys in order, so the same answer always gives the same text. */
function describeForDigest(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(describeForDigest);
  if (value && typeof value === 'object') {
    return Object.keys(value)
      .sort()
      .map((key) => [key, describeForDigest((value as Record<string, unknown>)[key])]);
  }
  return value;
}

/**
 * Works out what rescoring a gold task changes, without changing anything:
 * every stored answer is scored against the expected answer as it is now.
 */
async function planRescore(db: Db, project: Project, taskId: string): Promise<RescorePlan | null> {
  const task = await db.task.findFirst({ where: { id: taskId, projectId: project.id } });
  if (!task?.isGold || !task.goldAnswer) return null;
  const submissions = await db.assignment.findMany({
    where: { taskId, status: 'SUBMITTED' },
    select: { id: true, userId: true, answer: true, goldScore: true },
  });
  const changes = rescore(
    projectSchema(project),
    task.goldAnswer as Answer,
    submissions.map((s) => ({ ...s, assignmentId: s.id })),
  );

  // A retired task counts for nobody, so rescoring it moves no annotator.
  const users = [...new Set(changes.map((c) => c.userId))];
  const before = await countedScores(db, project.id, users);
  const next = new Map(changes.map((c) => [c.assignmentId, c.to]));
  const after = task.goldRetiredAt
    ? before
    : [
        ...before.map((row) => ({ ...row, goldScore: next.get(row.id) ?? row.goldScore })),
        // answers that had no score yet start to count
        ...changes
          .filter((c) => c.from === null)
          .map((c) => ({ id: c.assignmentId, userId: c.userId, taskId, goldScore: c.to })),
      ];
  const impact = goldImpact(
    byAnnotator(before, (r) => r.goldScore),
    byAnnotator(after, (r) => r.goldScore),
  );
  return {
    submissions: submissions.filter((s) => s.answer !== null).length,
    changes,
    impact,
    digest: planDigest(task.goldAnswer, changes, impact),
  };
}

/** What a rescore of the task would change. Reads only. */
export function previewRescore(project: Project, taskId: string) {
  return planRescore(prisma, project, taskId);
}

/**
 * Rescores every submission of a gold task against its expected answer as it
 * is now, in one transaction, and returns what changed. It recomputes from
 * the stored answers, so running it again changes nothing. Only `goldScore`
 * is written: the work stays accepted and paid as it was.
 *
 * `previewed` is the digest of the plan the manager looked at. The plan is
 * worked out again under the lock, and if it is not the same one (the
 * expected answer was edited again, a submission arrived, another task was
 * rescored) nothing is written and the new plan comes back to be shown.
 */
export async function applyRescore(
  project: Project,
  taskId: string,
  actorId: string,
  previewed: string,
  now = new Date(),
): Promise<
  | { ok: true; plan: RescorePlan }
  | { ok: false; error: 'not_found' | 'not_gold' }
  | { ok: false; error: 'stale'; plan: RescorePlan }
> {
  return prisma.$transaction(async (tx) => {
    if (!(await lockTask(tx, project.id, taskId))) return { ok: false, error: 'not_found' };
    const plan = await planRescore(tx, project, taskId);
    if (!plan) return { ok: false, error: 'not_gold' };
    if (plan.digest !== previewed) return { ok: false, error: 'stale', plan };
    for (const change of plan.changes) {
      await tx.assignment.update({
        where: { id: change.assignmentId },
        data: { goldScore: change.to },
      });
    }
    if (plan.changes.length > 0) {
      const task = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
      await logActivity(tx, {
        orgId: project.orgId,
        projectId: project.id,
        actorId,
        action: 'gold.rescored',
        detail: {
          taskId,
          position: task.position,
          scores: plan.changes.length,
          annotators: plan.impact.moved.length,
          newlyFlagged: plan.impact.newlyFlagged,
          noLongerFlagged: plan.impact.noLongerFlagged,
        },
        createdAt: now,
      });
      // A notice says the task was gold. Only where gold feedback tells the
      // annotator that already, after they hand it in, and only for a gold
      // task that counts; a qualification question is not in the queue.
      if (project.goldFeedback && task.isGold && !task.isQualification && !task.goldRetiredAt) {
        await notify(
          tx,
          plan.changes.map((change) => ({
            userId: change.userId,
            orgId: project.orgId,
            projectId: project.id,
            kind: 'gold.rescored' as const,
            link: `/my-work/${change.assignmentId}`,
            detail: { projectName: project.name, from: change.from, to: change.to },
            createdAt: now,
          })),
          actorId,
        );
      }
      await goldScoresChanged(
        tx,
        project.id,
        plan.changes.map((change) => change.userId),
        now,
      );
    }
    return { ok: true, plan };
  });
}

/**
 * What retiring a gold task (or bringing a retired one back) does to the
 * annotators who answered it: their scores on it stop or start to count.
 */
export async function previewRetire(project: Project, taskId: string): Promise<GoldImpact | null> {
  const task = await prisma.task.findFirst({ where: { id: taskId, projectId: project.id } });
  if (!task?.isGold) return null;
  const own = await prisma.assignment.findMany({
    where: { taskId, status: 'SUBMITTED', goldScore: { not: null } },
    select: { id: true, userId: true, taskId: true, goldScore: true },
  });
  const users = [...new Set(own.map((s) => s.userId))];
  const others = (await countedScores(prisma, project.id, users)).filter(
    (row) => row.taskId !== taskId,
  );
  const withTask = [...others, ...own.map((s) => ({ ...s, goldScore: s.goldScore ?? 0 }))];
  const [before, after] = task.goldRetiredAt ? [others, withTask] : [withTask, others];
  return goldImpact(
    byAnnotator(before, (r) => r.goldScore),
    byAnnotator(after, (r) => r.goldScore),
  );
}

export type PromoteOutcome = {
  created: string[];
  skipped: Array<{ taskId: string; why: string }>;
  /** set when nothing could be made at all */
  refused?: string;
};

const openRegular = { status: 'OPEN', isGold: false, isQualification: false } as const;

/**
 * The batches a new gold task can go into: those that still have open tasks
 * and are not paused, the most recently imported first. A gold task in a
 * batch that is otherwise finished would be the only task an annotator still
 * gets from it.
 *
 * `audience` says who a batch is for when that is not everyone. With the
 * batches the tasks come from in `from`, batches for the same people come
 * first: a text for French speakers among tasks for everyone would stand out,
 * and be handed to people who cannot read it.
 */
export async function openBatches(
  projectId: string,
  db: Db = prisma,
  from: string[] = [],
): Promise<Array<{ id: string; name: string; audience: string | null }>> {
  const batches = await db.batch.findMany({
    where: { projectId, pausedAt: null, tasks: { some: openRegular } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, name: true, audience: true },
  });
  const sources = await db.batch.findMany({
    where: { id: { in: from }, projectId },
    select: { id: true, audience: true },
  });
  const audiences = await audiencesOf([...batches, ...sources], db);
  const wanted = new Set(sources.map((s) => audiences.get(s.id)?.key));
  const same = (b: { id: string }) => wanted.has(audiences.get(b.id)?.key);
  return [...batches.filter(same), ...batches.filter((b) => !same(b))].map(({ id, name }) => {
    const names = audiences.get(id)?.names ?? null;
    return { id, name, audience: names && describeAudience(names, 3) };
  });
}

/**
 * Makes gold tasks out of completed tasks: for each one a copy with the same
 * data whose expected answer is the consensus. The original is left alone,
 * because its labels are real data and gold tasks are left out of the export.
 *
 * The consensus goes through the same validation as an imported gold answer,
 * against the project's schema as it is now.
 *
 * A copy must look like any other task to the annotator who gets it. So it
 * goes into a batch that still has open tasks (the one chosen, or the most
 * recent, one for the same people first), and so to the people that batch is
 * for, at the position of one of that batch's open tasks picked at
 * random, and it does not take the original's external id. An original has
 * at most one live copy. What people practised cannot be copied: they saw its
 * answer.
 */
export async function promoteToGold(
  project: Project,
  taskIds: string[],
  actorId: string,
  options: { batchId?: string | null; random?: () => number; now?: Date } = {},
): Promise<PromoteOutcome> {
  const { random = Math.random, now = new Date() } = options;
  const schema = projectSchema(project);
  const ids = [...new Set(taskIds)];
  if (ids.length === 0) return { created: [], skipped: [] };
  return retryOnLockConflict(() =>
    prisma.$transaction(async (tx) => {
      await lockPracticeLine(tx, project.id);
      // two managers promoting the same task wait for each other here, and so
      // does bringing back a retired copy of one of them
      await tx.$queryRaw`
      SELECT id FROM "Task"
      WHERE id IN (${Prisma.join(ids)}) AND "projectId" = ${project.id}
      ORDER BY id FOR NO KEY UPDATE`;

      const sources = await tx.task.findMany({
        where: { id: { in: ids }, projectId: project.id },
        include: { goldCopies: { where: { goldRetiredAt: null }, select: { id: true } } },
      });
      const from = [...new Set(sources.map((s) => s.batchId))];
      const batches = await openBatches(project.id, tx, from);
      const batch = options.batchId ? batches.find((b) => b.id === options.batchId) : batches.at(0);
      if (!batch) {
        return {
          created: [],
          skipped: [],
          refused: options.batchId
            ? 'the chosen batch has no open tasks left to put a gold task among'
            : 'no batch has open tasks to put a gold task among; import tasks first',
        };
      }
      const open = await tx.task.findMany({
        where: { batchId: batch.id, ...openRegular },
        orderBy: { position: 'asc' },
        select: { position: true },
      });

      // whether a language model has suggested answers in the target batch
      const modelThere =
        (await tx.task.count({
          where: { batchId: batch.id, suggestionHeldOut: { not: null } },
        })) > 0;

      // with the schema as it is saved: a save of another one waits for this copy
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${project.id} FOR SHARE`;
      const saved = await tx.project.findUniqueOrThrow({
        where: { id: project.id },
        select: { schema: true },
      });
      const isPractice = await practiceContent(tx, project.id, projectSchema(saved));
      const outcome: PromoteOutcome = { created: [], skipped: [] };
      for (const id of ids) {
        const source = sources.find((s) => s.id === id);
        const skip = (why: string) => outcome.skipped.push({ taskId: id, why });
        if (!source) {
          skip('not a task of this project');
          continue;
        }
        if (source.isGold || source.isQualification) {
          skip('already a gold task or a qualification question');
          continue;
        }
        if (source.status !== 'COMPLETE' || !source.consensus) {
          skip('not complete, or without a consensus');
          continue;
        }
        if (source.goldCopies.length > 0) {
          skip('already used as gold');
          continue;
        }
        const data = source.data as Record<string, unknown>;
        if (isPractice(data) !== undefined) {
          skip(KNOWN_FROM_PRACTICE);
          continue;
        }
        const parsed = goldFromConsensus(schema, data, source.consensus);
        if (!parsed) {
          skip('nothing in its consensus can be scored');
          continue;
        }
        if (!parsed.ok) {
          skip(`its consensus is not a valid answer any more: ${parsed.error}`);
          continue;
        }
        const fromModel = source.suggestionSource === LLM_SOURCE;
        const byRule =
          source.suggestion !== null &&
          source.suggestionSource !== null &&
          source.suggestionSource !== 'file' &&
          !fromModel;
        if (modelThere && !fromModel && !byRule) {
          skip(
            `a language model suggested answers in “${batch.name}” and not for this task, so its copy would stand out as gold there`,
          );
          continue;
        }
        const answer = parsed.answer as Prisma.InputJsonValue;
        const slot = open[Math.min(open.length - 1, Math.floor(random() * open.length))];
        const copy = await tx.task.create({
          data: {
            projectId: project.id,
            batchId: batch.id,
            position: slot.position,
            data: source.data as Prisma.InputJsonValue,
            isGold: true,
            goldAnswer: answer,
            goldSourceId: source.id,
            // The copy shows what the task showed when the rule suggested it, so
            // a missing suggestion does not mark it as gold. A file's
            // prediction is not copied: gold tasks only show the rule's, or a
            // language model's among tasks that have such suggestions too. A
            // task that was drawn to have none stays one of those.
            ...(byRule || (fromModel && modelThere)
              ? {
                  suggestion:
                    source.suggestion === null
                      ? undefined
                      : (source.suggestion as Prisma.InputJsonValue),
                  suggestionSource: source.suggestionSource,
                  suggestionHeldOut: source.suggestionHeldOut,
                }
              : {}),
            createdAt: now,
          },
        });
        await tx.goldRevision.create({
          data: {
            taskId: copy.id,
            change: 'CREATED',
            answer,
            reason: `Copied from the consensus of task #${source.position}`,
            changedById: actorId,
            createdAt: now,
          },
        });
        outcome.created.push(copy.id);
      }
      if (outcome.created.length > 0) {
        await logActivity(tx, {
          orgId: project.orgId,
          projectId: project.id,
          actorId,
          action: 'gold.created',
          detail: { tasks: outcome.created.length, batch: batch.name },
          createdAt: now,
        });
      }
      return outcome;
    }),
  );
}

/** Everything the task page shows a manager about a gold task or a qualification question. */
export async function goldTaskView(project: Project, taskId: string) {
  const task = await prisma.task.findFirst({
    where: { id: taskId, projectId: project.id },
    include: {
      goldSource: { select: { id: true, position: true } },
      goldCopies: { select: { id: true, position: true, goldRetiredAt: true } },
      goldRevisions: {
        orderBy: { createdAt: 'desc' },
        include: { changedBy: { select: { name: true } } },
      },
    },
  });
  if (!task) return null;
  const schema = projectSchema(project);
  const isGold = task.isGold && task.goldAnswer !== null;
  const [rescorePlan, retireImpact] = isGold
    ? await Promise.all([previewRescore(project, taskId), previewRetire(project, taskId)])
    : [null, null];
  const users = new Set([
    ...(rescorePlan?.impact.moved ?? []).map((m) => m.userId),
    ...(retireImpact?.moved ?? []).map((m) => m.userId),
  ]);
  const people = await prisma.user.findMany({
    where: { id: { in: [...users] } },
    select: { id: true, name: true },
  });
  return {
    isGold,
    isQualification: task.isQualification && task.goldAnswer !== null,
    answer: (task.goldAnswer ?? null) as Answer | null,
    retiredAt: task.goldRetiredAt,
    source: task.goldSource,
    copies: task.goldCopies.map((c) => ({
      id: c.id,
      position: c.position,
      retired: c.goldRetiredAt !== null,
    })),
    revisions: task.goldRevisions.map((r) => ({
      id: r.id,
      change: r.change,
      by: r.changedBy.name,
      at: r.createdAt,
      reason: r.reason,
      from: r.previousAnswer ? describeGoldAnswer(schema, r.previousAnswer) : null,
      to: r.answer ? describeGoldAnswer(schema, r.answer) : null,
    })),
    rescore: rescorePlan,
    retireImpact,
    names: Object.fromEntries(people.map((p) => [p.id, p.name])),
  };
}

/**
 * The gold tasks annotators miss most often: the lowest average score first.
 * A gold task that most people get wrong is usually the one that is wrong.
 * Retired tasks and tasks with a single answer are left out.
 */
export async function lowestGoldTasks(project: Project, take = 5) {
  const groups = await prisma.assignment.groupBy({
    by: ['taskId'],
    where: counted(project.id),
    _avg: { goldScore: true },
    _count: { _all: true },
  });
  const lowest = groups
    .filter((g) => g._count._all >= 2)
    .sort((a, b) => (a._avg.goldScore ?? 0) - (b._avg.goldScore ?? 0))
    .slice(0, take);
  const tasks = await prisma.task.findMany({
    where: { id: { in: lowest.map((g) => g.taskId) } },
    select: { id: true, position: true, externalId: true, data: true },
  });
  const schema = projectSchema(project);
  return lowest.flatMap((g) => {
    const task = tasks.find((t) => t.id === g.taskId);
    if (!task) return [];
    return [
      {
        taskId: task.id,
        position: task.position,
        externalId: task.externalId,
        preview: taskPreview(schema, task.data, 70),
        answers: g._count._all,
        average: Math.round((g._avg.goldScore ?? 0) * 100) / 100,
      },
    ];
  });
}
