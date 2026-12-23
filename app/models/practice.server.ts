import { Prisma, type PracticeTask, type Project, type Role } from '@prisma/client';

import { creditTime } from '~/domain/active-time';
import { validateAnswer, type Answer } from '~/domain/answers';
import { describeGoldAnswer, parseGold, sameAnswer } from '~/domain/gold';
import {
  MAX_PRACTICE_TASKS,
  notReady,
  parseExplanation,
  practiceFeedback,
  type FirstTries,
} from '~/domain/practice';
import { taskPreview } from '~/domain/preview';
import { requiredFields } from '~/domain/task-schema';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma, retryOnLockConflict } from '~/lib/db.server';
import { can, ROLES } from '~/lib/permissions';
import { readOpened } from '~/lib/practice-opened.server';

import { logActivity } from './activity.server';
import { dropUnusedFiles } from './files.server';
import { newestVersion } from './instructions.server';
import { lockPracticeLine } from './practice-content.server';
import type { PracticeSaved } from './practice-make.server';
import { projectSchema } from './projects.server';
import { lockWorkClock, recordCredit } from './queue.server';

/**
 * Practice tasks and what people answered to them. Both are in tables of their
 * own and never a `Task` or an `Assignment`: every number about work, pay or
 * quality is made from those, and one query that forgot to leave practice out
 * would pay for it or count it (docs/architecture.md, "Practice tasks").
 */

type Tx = Prisma.TransactionClient;

const json = (value: unknown) => value as Prisma.InputJsonValue;

/**
 * Whoever manages the project knows the answers, or wrote them. They can go
 * through the round to try it, but are in no number, and are not paid for it.
 */
const practisesForReal = (role: Role) => !can(role, 'manageProjects');

/** Whether a first try of somebody with this role is paid now. A paused project pays for nothing new. */
export function paysPractice(
  project: Pick<Project, 'practicePaid' | 'rateCents' | 'status'>,
  role: Role,
): boolean {
  return (
    project.practicePaid &&
    project.rateCents > 0 &&
    project.status === 'ACTIVE' &&
    practisesForReal(role) &&
    can(role, 'annotate')
  );
}

const MANAGING_ROLES = ROLES.filter((role) => !practisesForReal(role));

const READY_FIELDS = { data: true, answer: true, explanation: true, removedAt: true } as const;

// Changing them -------------------------------------------------------------------

/** Locks a practice task for the rest of the transaction, against answers and other managers. */
async function lockPractice(tx: Tx, projectId: string, id: string): Promise<PracticeTask | null> {
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT id FROM "PracticeTask" WHERE id = ${id} AND "projectId" = ${projectId}
    FOR NO KEY UPDATE`;
  return rows.length === 0 ? null : tx.practiceTask.findUniqueOrThrow({ where: { id } });
}

/**
 * Changes the right answer and the explanation. What people answered is held
 * against the new right answer, so that nobody stays wrong about a task whose
 * answer was.
 */
export async function editPractice(
  project: Project,
  id: string,
  actorId: string,
  input: { answer: unknown; explanation: unknown },
  now = new Date(),
): Promise<PracticeSaved> {
  const schema = projectSchema(project);
  const why = parseExplanation(input.explanation);
  if (!why.ok) return { ok: false, status: 400, error: why.error };
  return prisma.$transaction(async (tx): Promise<PracticeSaved> => {
    const task = await lockPractice(tx, project.id, id);
    if (!task) return { ok: false, status: 404, error: 'This practice task is not there.' };
    const data = task.data as Record<string, unknown>;
    const right = parseGold(schema, data, input.answer);
    if (!right.ok) return { ok: false, status: 400, error: `Right answer: ${right.error}.` };
    const otherAnswer = !sameAnswer(right.answer, task.answer);
    if (!otherAnswer && why.text === task.explanation) return { ok: true, id };
    await tx.practiceTask.update({
      where: { id },
      data: { answer: json(right.answer), explanation: why.text },
    });
    if (otherAnswer) {
      const isRight = (given: Prisma.JsonValue) => {
        // one that does not fit the schema any more keeps what it was
        const answer = validateAnswer(schema, data, given);
        return answer.ok ? practiceFeedback(schema, data, right.answer, answer.answer).right : null;
      };
      for (const row of await tx.practiceAnswer.findMany({ where: { practiceTaskId: id } })) {
        const firstRight = isRight(row.firstAnswer) ?? row.firstRight;
        const lastRight = isRight(row.lastAnswer) ?? row.lastRight;
        if (firstRight === row.firstRight && lastRight === row.lastRight) continue;
        await tx.practiceAnswer.update({
          where: { id: row.id },
          data: { firstRight, lastRight },
        });
      }
    }
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'practice.edited',
      detail: { position: task.position, answer: otherAnswer },
      createdAt: now,
    });
    return { ok: true, id };
  });
}

/**
 * Takes a practice task out of the round, or brings it back. One that nobody
 * answered is deleted. Any other is kept: its answer is known, so its content
 * can never become gold.
 */
export async function setPracticeRemoved(
  project: Project,
  id: string,
  actorId: string,
  removed: boolean,
  now = new Date(),
): Promise<{ ok: true; deleted: boolean } | { ok: false; status: 404 | 409; error: string }> {
  return prisma.$transaction(async (tx) => {
    await lockPracticeLine(tx, project.id);
    const task = await lockPractice(tx, project.id, id);
    if (!task) return { ok: false, status: 404, error: 'This practice task is not there.' };
    if ((task.removedAt !== null) === removed) {
      const error = removed
        ? 'It was taken out already.'
        : 'It is among the practice tasks already.';
      return { ok: false, status: 409, error };
    }
    const deleted =
      removed && (await tx.practiceAnswer.count({ where: { practiceTaskId: id } })) === 0;
    if (deleted) {
      await tx.practiceTask.delete({ where: { id } });
      await dropUnusedFiles(tx, project.id);
    } else {
      const where = { projectId: project.id, removedAt: null };
      if (!removed && (await tx.practiceTask.count({ where })) >= MAX_PRACTICE_TASKS) {
        const error = `A project can have ${MAX_PRACTICE_TASKS} practice tasks. Take another one out first.`;
        return { ok: false, status: 409, error };
      }
      await tx.practiceTask.update({ where: { id }, data: { removedAt: removed ? now : null } });
    }
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: removed ? 'practice.removed' : 'practice.restored',
      detail: { position: task.position },
      createdAt: now,
    });
    return { ok: true, deleted };
  });
}

/** Whether first tries are paid from now on. What was paid or not before stays so. */
export async function setPracticePaid(
  project: Pick<Project, 'id' | 'orgId'>,
  actorId: string,
  paid: boolean,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const changed = await tx.project.updateMany({
      where: { id: project.id, practicePaid: !paid },
      data: { practicePaid: paid },
    });
    if (changed.count === 0) return;
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'practice.pay',
      detail: { paid },
    });
  });
}

// Going through them ----------------------------------------------------------------

async function readyTasks(project: Pick<Project, 'id' | 'schema'>) {
  const schema = projectSchema(project);
  const tasks = await prisma.practiceTask.findMany({
    where: { projectId: project.id, removedAt: null },
    orderBy: { position: 'asc' },
    select: { id: true, position: true, ...READY_FIELDS },
  });
  return tasks.filter((task) => notReady(schema, task) === null);
}

/** How many practice tasks there are to go through, for a link to them. */
export async function countPractice(project: Pick<Project, 'id' | 'schema'>): Promise<number> {
  return (await readyTasks(project)).length;
}

export type RoundStep = {
  id: string;
  /** its place in the round, from 1 */
  number: number;
  /** nothing yet, right at the first try, right later, or not right so far */
  state: 'open' | 'right' | 'later' | 'wrong';
};

/** The round for one person: every task and how far they are, and nothing about its answer. */
export async function practiceRound(
  project: Pick<Project, 'id' | 'schema'>,
  userId: string,
): Promise<RoundStep[]> {
  const [tasks, answers] = await Promise.all([
    readyTasks(project),
    prisma.practiceAnswer.findMany({
      where: { userId, practiceTask: { projectId: project.id } },
      select: { practiceTaskId: true, firstRight: true, lastRight: true },
    }),
  ]);
  const own = new Map(answers.map((a) => [a.practiceTaskId, a]));
  return tasks.map(({ id }, i) => {
    const answer = own.get(id);
    return {
      id,
      number: i + 1,
      state: !answer ? 'open' : answer.firstRight ? 'right' : answer.lastRight ? 'later' : 'wrong',
    };
  });
}

/**
 * One practice task for one person. The right answer, the explanation and what
 * was wrong are only in it once this person has answered, and not while they
 * try again: `mine` is null then.
 */
export async function practiceFor(
  project: Pick<Project, 'id' | 'schema'>,
  id: string,
  userId: string,
  again: boolean,
) {
  const schema = projectSchema(project);
  const task = await prisma.practiceTask.findFirst({
    where: { id, projectId: project.id },
    include: { answers: { where: { userId } } },
  });
  if (!task || notReady(schema, task) !== null) return null;
  const data = task.data as Record<string, unknown>;
  const [row] = task.answers;
  // only what the task shows: another column of the file may give the answer away
  const fields = requiredFields(schema).map((field) => [field, data[field]] as const);
  const shown = { id: task.id, data: Object.fromEntries(fields), tries: row?.tries ?? 0 };
  if (!row || again) return { ...shown, mine: null };
  // from before an edit of the schema: it cannot be shown, so they start afresh
  const given = validateAnswer(schema, data, row.lastAnswer);
  if (!given.ok) return { ...shown, mine: null };
  const right = task.answer as Answer;
  return {
    ...shown,
    mine: {
      answer: given.answer,
      rightAnswer: right,
      explanation: task.explanation,
      ...practiceFeedback(schema, data, right, given.answer),
    },
  };
}

/**
 * Stores what somebody answered. The first answer counts for the managers and,
 * where the project pays for practice, is paid; later ones only replace the
 * last. `tries` is how many answers the page knew of: a form posted twice, or a
 * second tab, writes nothing.
 */
export async function answerPractice(
  current: CurrentUser,
  project: Project,
  id: string,
  input: { answer: unknown; tries: number; activeSeconds: number; opened: string },
  now = new Date(),
): Promise<{ ok: true } | { ok: false; status: 400 | 404; error: string }> {
  const userId = current.user.id;
  return retryOnLockConflict(() =>
    prisma.$transaction(async (tx) => {
      // the lock of the person's clock: their answers are stored one after the other
      const clock = await lockWorkClock(tx, project.orgId, userId, now);
      // the schema and the rate as they are now; a save of the settings waits or is seen
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${project.id} FOR SHARE`;
      const setup = await tx.project.findUniqueOrThrow({ where: { id: project.id } });
      // a manager's edit of the right answer is waited for, or finds this answer
      await tx.$queryRaw`SELECT id FROM "PracticeTask" WHERE id = ${id} FOR SHARE`;
      const task = await tx.practiceTask.findFirst({ where: { id, projectId: project.id } });
      const schema = projectSchema(setup);
      if (!task || notReady(schema, task) !== null) {
        return { ok: false, status: 404, error: 'This practice task is not there any more.' };
      }
      const data = task.data as Record<string, unknown>;
      const checked = validateAnswer(schema, data, input.answer);
      if (!checked.ok) return { ok: false, status: 400, error: checked.error };
      const { right } = practiceFeedback(schema, data, task.answer as Answer, checked.answer);
      const last = { lastAnswer: json(checked.answer), lastRight: right, lastAt: now };
      const key = { practiceTaskId_userId: { practiceTaskId: id, userId } };
      const before = await tx.practiceAnswer.findUnique({ where: key });
      if ((before?.tries ?? 0) !== input.tries) return { ok: true };
      if (before) {
        await tx.practiceAnswer.update({ where: key, data: { ...last, tries: before.tries + 1 } });
        return { ok: true };
      }
      await tx.practiceAnswer.create({
        data: {
          practiceTaskId: id,
          userId,
          firstAnswer: json(checked.answer),
          firstRight: right,
          firstAt: now,
          instructions: await newestVersion(tx, project.id),
          ...last,
        },
      });
      if (!paysPractice(setup, current.membership.role)) return { ok: true };
      // by the hour: the time since the page was opened, at most one time limit,
      // and never minutes that other work of theirs was credited
      const opened = readOpened(input.opened, { userId, practiceTaskId: id });
      const credit =
        setup.payMode === 'HOURLY'
          ? creditTime({
              reported: clock && opened ? input.activeSeconds || 0 : 0,
              start: opened ?? now,
              now,
              credited: clock?.credited ?? [],
              cap: setup.timeLimitMinutes * 60,
            })
          : null;
      if (credit?.seconds === 0) return { ok: true };
      await tx.practicePay.create({
        data: {
          practiceTaskId: id,
          projectId: project.id,
          userId,
          payMode: setup.payMode,
          rateCents: setup.rateCents,
          seconds: credit?.seconds ?? 0,
          payableAt: now,
        },
      });
      if (credit) await recordCredit(tx, clock, credit, now);
      return { ok: true };
    }),
  );
}

// For managers ------------------------------------------------------------------------

/** People of the organisation whose own answers are in no number. */
async function managersOf(orgId: string): Promise<string[]> {
  const managers = await prisma.membership.findMany({
    where: { orgId, role: { in: MANAGING_ROLES } },
    select: { userId: true },
  });
  return managers.map((m) => m.userId);
}

/** One practice task for the page that edits it. */
export function practiceTask(projectId: string, id: string) {
  return prisma.practiceTask.findFirst({ where: { id, projectId } });
}

/**
 * Every practice task with how the first tries went, by the version of the
 * instructions they were made under, and everybody who practised.
 */
export async function practiceReport(project: Project) {
  const schema = projectSchema(project);
  const notCounted = await managersOf(project.orgId);
  const [tasks, tries, people] = await Promise.all([
    prisma.practiceTask.findMany({
      where: { projectId: project.id },
      orderBy: { position: 'asc' },
    }),
    prisma.practiceAnswer.groupBy({
      by: ['practiceTaskId', 'instructions', 'firstRight'],
      where: { practiceTask: { projectId: project.id }, userId: { notIn: notCounted } },
      _count: { _all: true },
    }),
    practicePeople(project, notCounted),
  ]);
  const firstTries = (rows: typeof tries): FirstTries => ({
    tried: rows.reduce((n, r) => n + r._count._all, 0),
    wrong: rows.reduce((n, r) => n + (r.firstRight ? 0 : r._count._all), 0),
  });
  return {
    tasks: tasks.map((task) => {
      const own = tries.filter((t) => t.practiceTaskId === task.id);
      const versions = [...new Set(own.map((t) => t.instructions))].sort(
        (a, b) => (a ?? 0) - (b ?? 0),
      );
      return {
        id: task.id,
        position: task.position,
        preview: taskPreview(schema, task.data),
        answer: describeGoldAnswer(schema, task.answer),
        notReady: notReady(schema, task),
        ...firstTries(own),
        byVersion: versions.map((version) => ({
          version,
          ...firstTries(own.filter((t) => t.instructions === version)),
        })),
      };
    }),
    ...people,
  };
}

/**
 * How far everybody is who answered at least one practice task, out of those
 * there are now.
 */
export async function practicePeople(
  project: Pick<Project, 'id' | 'orgId' | 'schema'>,
  notCounted?: string[],
) {
  const ready = (await readyTasks(project)).map((task) => task.id);
  const answers = await prisma.practiceAnswer.groupBy({
    by: ['userId', 'firstRight'],
    where: {
      practiceTaskId: { in: ready },
      userId: { notIn: notCounted ?? (await managersOf(project.orgId)) },
    },
    _count: { _all: true },
    _max: { lastAt: true },
  });
  const users = await prisma.user.findMany({
    where: { id: { in: answers.map((a) => a.userId) } },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true },
  });
  return {
    of: ready.length,
    people: users.map((user) => {
      const own = answers.filter((a) => a.userId === user.id);
      return {
        userId: user.id,
        name: user.name,
        done: own.reduce((n, a) => n + a._count._all, 0),
        right: own.find((a) => a.firstRight)?._count._all ?? 0,
        lastAt: own
          .flatMap((a) => a._max.lastAt ?? [])
          .reduce((latest, at) => (at > latest ? at : latest)),
      };
    }),
  };
}
