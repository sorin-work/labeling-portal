import { createHash } from 'node:crypto';

import { Prisma, type Project } from '@prisma/client';

import { describeAudience } from '~/domain/audience';
import { goldFromConsensus } from '~/domain/gold';
import { numberRanges, type TaskSelection } from '~/domain/task-filters';
import { prisma, retryOnLockConflict, utc } from '~/lib/db.server';

import { logActivity } from './activity.server';
import { decidedBatches } from './client-batches.server';
import { audiencesOf } from './audience.server';
import { queueMoved } from './automation-events.server';
import { countExportSelection } from './export.server';
import { openBatches, promoteToGold, type PromoteOutcome } from './gold.server';
import { projectSchema } from './projects.server';
import { batchesLosingOpenTasks, tasksLeftBatches } from './task-events.server';
import { countTasks, selectionWhere } from './task-query.server';

/**
 * Actions on many tasks. Each has a plan, which says what it would do and
 * changes nothing, and a digest that stands for exactly that plan. The page
 * shows the plan and sends the digest back with the confirmation. The action
 * then works the plan out again from the selection, and does nothing when it
 * is another one: tasks finished, arrived or were moved in the meantime.
 */

type Tx = Prisma.TransactionClient;
type Db = typeof prisma | Tx;

/** Tasks moved in one go: as many as one import holds. They stay locked while they are written. */
export const MAX_MOVE = 5000;
/** Gold tasks made in one go, as on the batch page. */
export const MAX_GOLD_COPIES = 200;

/** Tasks the selection finds and the action leaves alone, and why. */
export type LeftOut = { tasks: number; why: string };

export type BulkRefusal = { error: 'not_found' | 'refused'; message: string };

const refuse = (message: string) => ({ ok: false as const, error: 'refused' as const, message });

function digestOf(parts: unknown[], ids: string[]): string {
  const hash = createHash('sha256').update(JSON.stringify(parts));
  for (const id of [...ids].sort()) hash.update(`\n${id}`);
  return hash.digest('hex').slice(0, 32);
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

function leftOut(entries: Array<[number, string]>): LeftOut[] {
  return entries.filter(([tasks]) => tasks > 0).map(([tasks, why]) => ({ tasks, why }));
}

// Moving to another batch -------------------------------------------------------

/** A batch by its id, or the name of one that the move itself makes. */
export type MoveTarget = string | { name: string };

export type MovePlan = {
  /** without an id while the batch is still to be made */
  target: { id: string | null; name: string };
  /** the tasks that would move */
  ids: string[];
  numbers: number[];
  from: Array<{ id: string; name: string; tasks: number }>;
  leftOut: LeftOut[];
  /** what the move does to the queue, in sentences */
  notes: string[];
  digest: string;
};

/** The batches tasks can be moved to: all but those of the qualification test. */
export async function moveTargets(projectId: string) {
  const batches = await prisma.batch.findMany({
    where: { projectId, tasks: { none: { isQualification: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, name: true, pausedAt: true, audience: true },
  });
  const audiences = await audiencesOf(batches);
  return batches.map(({ audience: _, ...batch }) => {
    const names = audiences.get(batch.id)?.names ?? null;
    return { ...batch, audience: names && describeAudience(names, 3) };
  });
}

/**
 * Whether these batches are for other people than the target, and who the
 * target is for. `key` stands for that in the digest: the audience of a batch
 * may change between the question and the answer.
 */
async function audienceCheck(projectId: string, target: string | null, from: string[], db: Db) {
  const targetId = target ?? 'new';
  const rows = await db.batch.findMany({
    where: { projectId, id: { in: [targetId, ...from] } },
    select: { id: true, audience: true },
  });
  // a new batch is for everyone, as an import makes it
  const made = target === null ? [{ id: targetId, audience: 'EVERYONE' as const }] : [];
  const audiences = await audiencesOf([...rows, ...made], db);
  const key = (id: string) => audiences.get(id)?.key;
  const differs = new Set(from.filter((id) => key(id) !== key(targetId)));
  return {
    differs,
    who: describeAudience(audiences.get(targetId)?.names ?? null),
    key: [key(targetId), [...differs].sort()],
  };
}

type MoveRow = {
  id: string;
  position: number;
  batchId: string;
  batchName: string;
  paused: boolean;
  ruleRunning: boolean;
  open: boolean;
  gold: boolean;
  isQualification: boolean;
};

/**
 * What moving the selection to a batch would do.
 *
 * A task keeps its number, which people, the audit trail and gold histories
 * call it by. In its new batch it is handed out where that number puts it.
 * Everything on the task stays: answers, reviews, claims. What stays behind:
 *
 * - qualification questions, which are not in the queue at all;
 * - tasks of a batch that a suggestion rule or a language model is still
 *   running over, or they would miss their suggestion;
 * - gold tasks, when the target would have no open task to put them among.
 *   Annotators see the batch's name, and a batch that hands out nothing but
 *   gold tells them what they are looking at.
 */
export async function planMove(
  project: Project,
  selection: TaskSelection,
  to: MoveTarget,
  now = new Date(),
  db: Db = prisma,
): Promise<{ ok: true; plan: MovePlan } | ({ ok: false } & BulkRefusal)> {
  if (typeof to === 'object' && !to.name) return refuse('Give the new batch a name.');
  const target =
    typeof to === 'object'
      ? { id: null, name: to.name, pausedAt: null }
      : await db.batch.findFirst({
          where: { id: to, projectId: project.id },
          select: { id: true, name: true, pausedAt: true },
        });
  if (!target)
    return { ok: false, error: 'not_found', message: 'That batch is not there any more.' };
  if (
    target.id !== null &&
    (await db.task.count({ where: { batchId: target.id, isQualification: true } })) > 0
  ) {
    return refuse('Tasks cannot be moved into a batch of the qualification test.');
  }
  // what a client accepted or sent back is the batch as it was then
  const decided = await decidedBatches(db, project.id);
  if (target.id !== null && decided.has(target.id)) {
    return refuse(`The client has decided on “${target.name}”, so no tasks can be moved into it.`);
  }
  const rows = await db.$queryRaw<MoveRow[]>`
    SELECT t.id, t.position, t."batchId", b.name AS "batchName",
           b."pausedAt" IS NOT NULL AS paused,
           (COALESCE(b."prelabelState" = 'PENDING', false) OR EXISTS (
             SELECT 1 FROM "LlmSuggestionRun" r WHERE r."batchId" = b.id AND r.state = 'RUNNING'
           )) AS "ruleRunning",
           (t.status = 'OPEN' AND NOT t."isGold" AND NOT t."isQualification") AS open,
           (t."isGold" AND t."goldRetiredAt" IS NULL) AS gold,
           t."isQualification"
    FROM "Task" t JOIN "Batch" b ON b.id = t."batchId"
    WHERE ${selectionWhere(project, selection, now)}
    ORDER BY t.position, t.id
    LIMIT ${MAX_MOVE + 1}`;
  if (rows.length > MAX_MOVE) {
    return refuse(
      `At most ${MAX_MOVE.toLocaleString('en-US')} tasks can be moved at once. Narrow the filter.`,
    );
  }

  const there = rows.filter((r) => r.batchId === target.id);
  const others = rows.filter((r) => r.batchId !== target.id);
  const questions = others.filter((r) => r.isQualification);
  const withClient = others.filter((r) => !r.isQualification && decided.has(r.batchId));
  const rest = others.filter((r) => !r.isQualification && !decided.has(r.batchId));
  const waiting = rest.filter((r) => r.ruleRunning);
  const free = rest.filter((r) => !r.ruleRunning);
  const openMoving = free.filter((r) => r.open);
  const openThere =
    target.id === null
      ? 0
      : await db.task.count({
          where: { batchId: target.id, status: 'OPEN', isGold: false, isQualification: false },
        });
  const goldAlone = openThere + openMoving.length === 0;
  const moving = goldAlone ? free.filter((r) => !r.gold) : free;
  const ids = moving.map((r) => r.id);

  const from = new Map<string, { id: string; name: string; tasks: number }>();
  for (const row of moving) {
    const entry = from.get(row.batchId) ?? { id: row.batchId, name: row.batchName, tasks: 0 };
    entry.tasks += 1;
    from.set(row.batchId, entry);
  }

  const notes: string[] = [];
  if (openMoving.length > 0 && target.pausedAt) {
    notes.push(
      `“${target.name}” is paused, so ${plural(openMoving.length, 'open task')} will not be handed out until it is resumed.`,
    );
  }
  const released = openMoving.filter((r) => r.paused).length;
  if (released > 0 && !target.pausedAt) {
    notes.push(
      `${plural(released, 'open task')} from a paused batch will be handed out from now on.`,
    );
  }
  const audience = await audienceCheck(project.id, target.id, [...from.keys()], db);
  const otherPeople = openMoving.filter((r) => audience.differs.has(r.batchId)).length;
  if (otherPeople > 0) {
    notes.push(
      `“${target.name}” is for ${audience.who}, unlike the batches ${plural(otherPeople, 'open task')} ${otherPeople === 1 ? 'comes' : 'come'} from. From now on ${otherPeople === 1 ? 'it goes' : 'they go'} to those people.`,
    );
  }
  if (ids.length > 0) {
    const [{ n: claims }] = await db.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM "Assignment" a
      WHERE a."taskId" = ANY(${ids}::text[]) AND a.status = 'ACTIVE' AND a."expiresAt" > ${utc(now)}`;
    if (claims > 0) {
      notes.push(
        `${plural(claims, 'claim')} on these tasks ${claims === 1 ? 'goes' : 'go'} on: whoever is working can hand the task in as usual.`,
      );
    }
    // gold that stays in a batch whose open tasks all leave
    const left = await db.$queryRaw<Array<{ name: string; gold: number }>>`
      SELECT b.name, count(*) FILTER (WHERE t."isGold")::int AS gold
      FROM "Task" t JOIN "Batch" b ON b.id = t."batchId"
      WHERE t."batchId" = ANY(${[...new Set(openMoving.map((r) => r.batchId))]}::text[])
        AND NOT t.id = ANY(${ids}::text[])
        AND t.status = 'OPEN' AND NOT t."isQualification" AND t."goldRetiredAt" IS NULL
      GROUP BY b.id, b.name
      HAVING bool_and(t."isGold")
      ORDER BY b.name`;
    for (const batch of left) {
      notes.push(
        `“${batch.name}” keeps ${plural(batch.gold, 'gold task')} and no other open task, so annotators could tell ${batch.gold === 1 ? 'it is' : 'they are'} gold. Move ${batch.gold === 1 ? 'it' : 'them'} too, or retire ${batch.gold === 1 ? 'it' : 'them'}.`,
      );
    }
  }

  return {
    ok: true,
    plan: {
      target: { id: target.id, name: target.name },
      ids,
      numbers: moving.map((r) => r.position),
      from: [...from.values()],
      leftOut: leftOut([
        [there.length, `already in “${target.name}”`],
        [questions.length, 'qualification questions, which stay where they are'],
        [withClient.length, 'in a batch the client has decided on'],
        [
          waiting.length,
          'in a batch whose suggestions are still being made; try again when that is done',
        ],
        [
          free.length - moving.length,
          `gold tasks, which need open tasks around them, and “${target.name}” has none`,
        ],
      ]),
      notes,
      digest: digestOf(
        target.id === null
          ? // where from as well: posted again, the tasks are in the new batch already
            ['move to new', target.name, [...from.keys()].sort(), audience.key]
          : ['move', target.id, target.pausedAt !== null, audience.key],
        ids,
      ),
    },
  };
}

export type MoveResult =
  | { ok: true; plan: MovePlan }
  | { ok: false; error: 'changed'; plan: MovePlan }
  | ({ ok: false } & BulkRefusal);

/**
 * Moves the selection as `planMove` said it would. Locks: the target batch
 * first (`FOR KEY SHARE`, which only a delete of the batch waits for, and
 * a delete takes the batch before its tasks too), then the task rows in id
 * order like every other writer. The plan is made again after the locks are
 * held, so it sees what the transactions it waited for did. No assignment is
 * read for writing or changed: a claim, a draft or a review goes on as it was.
 */
export async function moveTasks(
  project: Project,
  selection: TaskSelection,
  to: MoveTarget,
  confirmed: string,
  actorId: string,
  now = new Date(),
): Promise<MoveResult> {
  return retryOnLockConflict(() =>
    prisma.$transaction(
      async (tx): Promise<MoveResult> => {
        // refuse and compare first, so a selection that is too large or stale locks nothing
        const before = await planMove(project, selection, to, now, tx);
        if (!before.ok) return before;
        if (before.plan.digest !== confirmed) {
          return { ok: false, error: 'changed', plan: before.plan };
        }
        if (before.plan.ids.length === 0) return refuse('There is nothing to move.');
        // shared, so that no client decides on one of these batches meanwhile
        await tx.$queryRaw`
          SELECT id FROM "Batch"
          WHERE "projectId" = ${project.id}
            AND id = ANY(${[
              ...(typeof to === 'string' ? [to] : []),
              ...before.plan.from.map((b) => b.id),
            ]}::text[])
          ORDER BY id FOR SHARE`;
        await tx.$queryRaw`
          SELECT id FROM "Task" WHERE id = ANY(${before.plan.ids}::text[])
          ORDER BY id FOR NO KEY UPDATE`;
        const locked = await planMove(project, selection, to, now, tx);
        if (!locked.ok) return locked;
        // the same digest is the same set of ids, so every task about to be written is locked
        if (locked.plan.digest !== confirmed) {
          return { ok: false, error: 'changed', plan: locked.plan };
        }
        const targetId =
          typeof to === 'string'
            ? to
            : (
                await tx.batch.create({
                  data: { projectId: project.id, name: to.name, format: 'TASKS' },
                })
              ).id;
        const plan = { ...locked.plan, target: { id: targetId, name: locked.plan.target.name } };
        const losing = await batchesLosingOpenTasks(tx, project.id, plan.ids, targetId);
        await tx.$executeRaw`
          UPDATE "Task" SET "batchId" = ${targetId}
          WHERE id = ANY(${plan.ids}::text[]) AND "projectId" = ${project.id}`;
        await logActivity(tx, {
          orgId: project.orgId,
          projectId: project.id,
          actorId,
          action: 'task.moved',
          detail: {
            tasks: plan.ids.length,
            to: plan.target.name,
            toBatchId: plan.target.id,
            ...(typeof to === 'string' ? {} : { newBatch: true }),
            from: plan.from.map((b) => ({ batchId: b.id, name: b.name, tasks: b.tasks })),
            numbers: numberRanges(plan.numbers),
          },
          createdAt: now,
        });
        // a batch whose last open tasks went elsewhere is done
        await tasksLeftBatches(tx, project.id, losing, now);
        await queueMoved(tx, project.id, now);
        return { ok: true, plan };
      },
      { timeout: 30_000 },
    ),
  );
}

// Using tasks as gold -------------------------------------------------------------

export type GoldPlan = {
  target: { id: string; name: string };
  ids: string[];
  leftOut: LeftOut[];
  notes: string[];
  digest: string;
};

/**
 * Which tasks of the selection can become gold, by the rules `promoteToGold`
 * checks again under its locks: complete, with a consensus that is a valid
 * answer today, and without a gold copy in use.
 */
export async function planGold(
  project: Project,
  selection: TaskSelection,
  targetId: string,
  now = new Date(),
): Promise<{ ok: true; plan: GoldPlan } | ({ ok: false } & BulkRefusal)> {
  const target = (await openBatches(project.id)).find((b) => b.id === targetId);
  if (!target) {
    return refuse('Choose a batch that has open tasks and is not paused to put the gold tasks in.');
  }
  const where = selectionWhere(project, selection, now);
  const regular = Prisma.sql`(NOT t."isGold" AND NOT t."isQualification")`;
  const done = Prisma.sql`(t.status = 'COMPLETE' AND t.consensus IS NOT NULL)`;
  const live = Prisma.sql`EXISTS (
    SELECT 1 FROM "Task" copy WHERE copy."goldSourceId" = t.id AND copy."goldRetiredAt" IS NULL)`;
  const [[counts], candidates] = await Promise.all([
    prisma.$queryRaw<Array<{ special: number; unfinished: number; used: number }>>`
      SELECT count(*) FILTER (WHERE NOT ${regular})::int AS special,
             count(*) FILTER (WHERE ${regular} AND NOT ${done})::int AS unfinished,
             count(*) FILTER (WHERE ${regular} AND ${done} AND ${live})::int AS used
      FROM "Task" t WHERE ${where}`,
    prisma.$queryRaw<
      Array<{ id: string; batchId: string; data: Record<string, unknown>; consensus: unknown }>
    >`
      SELECT t.id, t."batchId", t.data, t.consensus FROM "Task" t
      WHERE ${where} AND ${regular} AND ${done} AND NOT ${live}
      ORDER BY t.position, t.id
      LIMIT ${MAX_GOLD_COPIES + 1}`,
  ]);
  if (candidates.length > MAX_GOLD_COPIES) {
    return refuse(
      `At most ${MAX_GOLD_COPIES} tasks can become gold at once, and more than that could. Narrow the filter or pick them.`,
    );
  }
  const schema = projectSchema(project);
  const usable = candidates.filter((t) => goldFromConsensus(schema, t.data, t.consensus)?.ok);
  const ids = usable.map((t) => t.id);
  const from = [...new Set(usable.map((t) => t.batchId))];
  const audience = await audienceCheck(project.id, target.id, from, prisma);
  const otherPeople = usable.filter((t) => audience.differs.has(t.batchId)).length;
  return {
    ok: true,
    plan: {
      target: { id: target.id, name: target.name },
      ids,
      // a task that does not belong among the others tells people it is gold
      notes:
        otherPeople > 0
          ? [
              `“${target.name}” is for ${audience.who}, unlike the batches ${plural(otherPeople, 'of these tasks', 'of these tasks')} ${otherPeople === 1 ? 'comes' : 'come'} from. A task that does not fit in there stands out, and annotators could tell it is gold.`,
            ]
          : [],
      leftOut: leftOut([
        [counts.special, 'already gold, or qualification questions'],
        [counts.unfinished, 'not complete, or without a consensus'],
        [counts.used, 'used as gold already'],
        [candidates.length - ids.length, 'with a consensus today’s schema does not allow'],
      ]),
      digest: digestOf(['gold', target.id, audience.key], ids),
    },
  };
}

export type GoldBulkResult =
  | { ok: true; outcome: PromoteOutcome; plan: GoldPlan }
  | { ok: false; error: 'changed'; plan: GoldPlan }
  | ({ ok: false } & BulkRefusal);

/** Makes the gold copies of a confirmed plan. The rules, the locks and the audit entry are `promoteToGold`'s. */
export async function makeGoldCopies(
  project: Project,
  selection: TaskSelection,
  targetId: string,
  confirmed: string,
  actorId: string,
  now = new Date(),
): Promise<GoldBulkResult> {
  const planned = await planGold(project, selection, targetId, now);
  if (!planned.ok) return planned;
  const { plan } = planned;
  if (plan.digest !== confirmed) return { ok: false, error: 'changed', plan };
  if (plan.ids.length === 0) return refuse('None of these tasks can be used as gold.');
  const outcome = await promoteToGold(project, plan.ids, actorId, { batchId: targetId, now });
  if (outcome.refused) return refuse(`No gold task was made: ${outcome.refused}.`);
  return { ok: true, outcome, plan };
}

// Export ----------------------------------------------------------------------------

/** How many tasks a download of the selection holds, and how many it leaves out. */
export async function planExport(project: Project, selection: TaskSelection, now = new Date()) {
  const [tasks, found] = await Promise.all([
    countExportSelection(project, selection),
    countTasks(selectionWhere(project, selection, now), 2 ** 31 - 2),
  ]);
  return {
    tasks,
    leftOut: leftOut([
      [found.count - tasks, 'gold tasks and qualification questions, which are never exported'],
    ]),
  };
}
