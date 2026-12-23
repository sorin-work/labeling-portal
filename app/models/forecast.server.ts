import type { Project } from '@prisma/client';

import {
  budgetState,
  costToFinish,
  reviewsToFinish,
  type CostEstimate,
} from '~/domain/cost-forecast';
import {
  addDays,
  dueState,
  forecast,
  HISTORY_DAYS,
  pausedDays,
  type Forecast,
  type LimitState,
  type WorkDay,
  type WorkLeft,
} from '~/domain/forecast';
import type { ProjectLimits } from '~/domain/project-limits';
import { plannedReviews } from '~/domain/review-stages';
import { toDay } from '~/lib/dates';
import { prisma, utc } from '~/lib/db.server';
import type { JobHandler } from '~/lib/jobs.server';

import { logActivity } from './activity.server';
import { managersOf, notify } from './notifications.server';
import { projectExtras } from './pay-report.server';
import { projectCost } from './payouts.server';
import { ACCEPTED_SQL, UNDECIDED, WAITING } from './review-state.server';

/**
 * The numbers behind `/projects/:id/progress` and the daily notice. "Ordinary"
 * tasks are the ones that are neither gold nor test questions: they are what
 * has to get done. Every day is a UTC day.
 */

type ForecastProject = Pick<
  Project,
  | 'id'
  | 'status'
  | 'overlap'
  | 'agreementThreshold'
  | 'payMode'
  | 'rateCents'
  | 'reviewRateCents'
  | 'reviewRequired'
  | 'reviewSamplePercent'
  | 'reviewStages'
  | 'dueDate'
  | 'budgetCents'
>;

/**
 * The last `HISTORY_DAYS` full days and today so far, oldest first. A
 * submission counts on the day of its last hand-in, and once more on the day
 * it was accepted (`payableAt`).
 */
async function workDays(project: ForecastProject, now: Date): Promise<WorkDay[]> {
  const today = toDay(now);
  const from = new Date(`${addDays(today, -HISTORY_DAYS)}T00:00:00Z`);
  const to = new Date(`${addDays(today, 1)}T00:00:00Z`);
  type Row = { day: string; handedIn: number; accepted: number; seconds: number; gold: number };
  const [rows, changes] = await Promise.all([
    prisma.$queryRaw<Row[]>`
      SELECT day, sum("handedIn")::int AS "handedIn", sum(accepted)::int AS accepted,
             sum(seconds)::float8 AS seconds, sum(gold)::int AS gold
      FROM (
        SELECT to_char(a."submittedAt", 'YYYY-MM-DD') AS day,
               count(*) FILTER (WHERE NOT t."isGold") AS "handedIn", 0 AS accepted,
               COALESCE(sum(a."activeSeconds") FILTER (WHERE NOT t."isGold"), 0) AS seconds,
               count(*) FILTER (WHERE t."isGold") AS gold
        FROM "Assignment" a JOIN "Task" t ON t.id = a."taskId"
        WHERE a."projectId" = ${project.id} AND a.status = 'SUBMITTED'
          AND a."submittedAt" >= ${utc(from)} AND a."submittedAt" < ${utc(to)}
        GROUP BY 1
        UNION ALL
        SELECT to_char(a."payableAt", 'YYYY-MM-DD'), 0, count(*), 0, 0
        FROM "Assignment" a JOIN "Task" t ON t.id = a."taskId"
        WHERE a."projectId" = ${project.id} AND a.status = 'SUBMITTED' AND NOT t."isGold"
          AND a."payableAt" >= ${utc(from)} AND a."payableAt" < ${utc(to)}
        GROUP BY 1
      ) both_stages
      GROUP BY day`,
    prisma.activity.findMany({
      where: { projectId: project.id, action: 'project.status', createdAt: { gte: from } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true, detail: true },
    }),
  ]);
  const byDay = new Map(rows.map((row) => [row.day, row]));
  const days = Array.from({ length: HISTORY_DAYS + 1 }, (_, i) => addDays(today, i - HISTORY_DAYS));
  const paused = pausedDays(
    days,
    changes.map(({ createdAt, detail }) => {
      const { from: before, to: after } = (detail ?? {}) as { from?: string; to?: string };
      return { at: createdAt, from: String(before), to: String(after) };
    }),
    project.status,
  );
  return days.map((day) => {
    const row = byDay.get(day);
    return {
      day,
      handedIn: row?.handedIn ?? 0,
      accepted: row?.accepted ?? 0,
      seconds: row?.seconds ?? 0,
      gold: row?.gold ?? 0,
      paused: paused.has(day),
    };
  });
}

export type Backlog = {
  /** ordinary tasks, and how many of them are done */
  tasks: number;
  complete: number;
  /** answers nobody has claimed yet */
  unclaimed: number;
  /** answers somebody is working on */
  inProgress: number;
  /** submissions in the review queue, the number on the Review tab */
  pendingReview: number;
  /** submissions their annotator has to change */
  sentBack: number;
  /** tasks to settle in adjudication */
  adjudication: number;
};

/** What there is still to do, by the stage it is in. */
async function workLeft(
  project: ForecastProject,
  now: Date,
): Promise<{ backlog: Backlog; left: WorkLeft }> {
  type TaskRow = {
    tasks: number;
    complete: number;
    adjudication: number;
    /**
     * tasks that have had their first full set of answers, and the extras they
     * got; work from another tool was never compared here and says nothing
     */
    judged: number;
    extras: number;
    /** open tasks that have not */
    fresh: number;
  };
  type OpenRow = { toHandIn: number; toAccept: number; inProgress: number };
  const [[tasks], [open], statuses] = await Promise.all([
    prisma.$queryRaw<TaskRow[]>`
      SELECT count(*)::int AS tasks,
             count(*) FILTER (WHERE status = 'COMPLETE')::int AS complete,
             count(*) FILTER (WHERE status = 'ADJUDICATION')::int AS adjudication,
             count(*) FILTER (WHERE (status <> 'OPEN' OR "extraSlots" > 0)
                                AND "importedFrom" IS NULL)::int AS judged,
             COALESCE(sum("extraSlots"), 0)::int AS extras,
             count(*) FILTER (WHERE status = 'OPEN' AND "extraSlots" = 0)::int AS fresh
      FROM "Task"
      WHERE "projectId" = ${project.id} AND NOT "isGold" AND NOT "isQualification"`,
    // per open task, so that a task with more answers than it needs (the
    // overlap was lowered) does not make up for one with too few
    prisma.$queryRaw<OpenRow[]>`
      SELECT COALESCE(sum(GREATEST(0, need - submitted)), 0)::int AS "toHandIn",
             COALESCE(sum(GREATEST(0, need - accepted)), 0)::int AS "toAccept",
             COALESCE(sum(LEAST(GREATEST(0, need - submitted), active)), 0)::int AS "inProgress"
      FROM (
        SELECT ${project.overlap}::int + t."extraSlots" AS need,
               count(a.id) FILTER (WHERE a.status = 'SUBMITTED') AS submitted,
               count(a.id) FILTER (WHERE ${ACCEPTED_SQL}) AS accepted,
               count(a.id) FILTER (WHERE a.status = 'ACTIVE'
                                     AND a."expiresAt" > ${utc(now)}) AS active
        FROM "Task" t
        LEFT JOIN "Assignment" a ON a."taskId" = t.id AND a.status IN ('ACTIVE', 'SUBMITTED')
        WHERE t."projectId" = ${project.id} AND t.status = 'OPEN'
          AND NOT t."isGold" AND NOT t."isQualification"
        GROUP BY t.id
      ) open_tasks`,
    prisma.assignment.groupBy({
      by: ['reviewStatus'],
      where: {
        projectId: project.id,
        ...UNDECIDED,
      },
      _count: { _all: true },
    }),
  ]);
  const count = (status: string) =>
    statuses.find((s) => s.reviewStatus === status)?._count._all ?? 0;
  // only a project that compares answers adds annotators (see decideCompletion)
  const addsExtras = project.agreementThreshold !== null && project.overlap >= 2;
  const expectedExtras =
    addsExtras && tasks.judged > 0 ? Math.ceil((tasks.fresh * tasks.extras) / tasks.judged) : 0;
  return {
    backlog: {
      tasks: tasks.tasks,
      complete: tasks.complete,
      unclaimed: open.toHandIn - open.inProgress,
      inProgress: open.inProgress,
      pendingReview: count('PENDING'),
      sentBack: count('SENT_BACK'),
      adjudication: tasks.adjudication,
    },
    left: {
      tasks: tasks.tasks,
      toHandIn: open.toHandIn,
      toAccept: open.toAccept,
      expectedExtras,
      adjudication: tasks.adjudication,
    },
  };
}

/** The day of the project's first submission. */
async function firstWorkDay(projectId: string): Promise<string | null> {
  const first = await prisma.assignment.findFirst({
    where: { projectId, submittedAt: { not: null } },
    orderBy: { submittedAt: 'asc' },
    select: { submittedAt: true },
  });
  return first?.submittedAt ? toDay(first.submittedAt) : null;
}

export type ProjectForecast = {
  today: string;
  days: WorkDay[];
  firstDay: string | null;
  backlog: Backlog;
  left: WorkLeft;
  forecast: Forecast;
  dueDate: string | null;
  /** null without a due date */
  due: LimitState | null;
};

/** The history, what is left and the range. No money in it. */
export async function projectForecast(
  project: ForecastProject,
  now = new Date(),
): Promise<ProjectForecast> {
  const today = toDay(now);
  const [days, { backlog, left }, firstDay] = await Promise.all([
    workDays(project, now),
    workLeft(project, now),
    firstWorkDay(project.id),
  ]);
  const result = forecast({ status: project.status, today, days, firstDay, left });
  const dueDate = project.dueDate ? toDay(project.dueDate) : null;
  return {
    today,
    days,
    firstDay,
    backlog,
    left,
    forecast: result,
    dueDate,
    due: dueDate === null ? null : dueState(result, dueDate, today),
  };
}

export type ProjectMoney = {
  /** everything: accepted work, pay for reviews and practice, and pay lines that name the project */
  soFarCents: number;
  workCents: number;
  reviewCents: number;
  practiceCents: number;
  /** bonuses and corrections; can be below zero */
  lineCents: number;
  waitingCents: number;
  sentBackCents: number;
  /** with the reviews still to come */
  toFinish: CostEstimate;
  /** the reviews' part of `toFinish`; null when reviews are not paid */
  reviewsToFinish: { lowCents: number; highCents: number } | null;
  budgetCents: number | null;
  /** null without a budget */
  budget: LimitState | null;
};

/** What the project cost, and an estimate of what finishing it costs. For who may see payouts. */
export async function projectMoney(
  project: ForecastProject,
  base: ProjectForecast,
): Promise<ProjectMoney> {
  const [cost, extras, decisions] = await Promise.all([
    projectCost(project.id),
    projectExtras(project.id),
    project.reviewRateCents === null ? 0 : decisionsSince(project.id, base.days[0]?.day),
  ]);
  const soFarCents = cost.soFarCents + extras.reviewCents + extras.practiceCents + extras.lineCents;
  const labeling = costToFinish({
    today: base.today,
    days: base.days,
    firstDay: base.firstDay,
    left: base.left,
    status: project.status,
    payMode: project.payMode,
    rateCents: project.rateCents,
    notPayableCents: cost.waitingCents + cost.sentBackCents,
  });
  const reviews = reviewsToFinish({
    rateCents: project.reviewRateCents,
    status: project.status,
    days: base.days,
    left: base.left,
    planned: plannedReviews(project),
    decisions,
  });
  const toFinish: CostEstimate =
    labeling.kind === 'none'
      ? labeling
      : {
          kind: 'range',
          lowCents: labeling.lowCents + reviews.lowCents,
          highCents: labeling.highCents + reviews.highCents,
        };
  return {
    ...cost,
    soFarCents,
    workCents: cost.soFarCents,
    ...extras,
    toFinish,
    reviewsToFinish: project.reviewRateCents === null ? null : reviews,
    budgetCents: project.budgetCents,
    budget:
      project.budgetCents === null ? null : budgetState(soFarCents, toFinish, project.budgetCents),
  };
}

/** Review decisions made since a day, by anyone; spot checks are none. */
function decisionsSince(projectId: string, day: string | undefined): Promise<number> {
  if (!day) return Promise.resolve(0);
  return prisma.review.count({
    where: {
      assignment: { projectId },
      spotCheck: false,
      createdAt: { gte: new Date(`${day}T00:00:00Z`) },
    },
  });
}

export type ReviewWait = {
  /** decisions made in the last `HISTORY_DAYS` days, and how long the work had waited */
  decisions: number;
  medianSeconds: number | null;
  /** nine in ten waited less than this */
  p90Seconds: number | null;
  /** the oldest submission in the review queue now */
  oldestAt: Date | null;
};

/**
 * How long submissions waited for their reviewer: from the hand-in to the
 * first decision after it. The time comes from the review itself and not from
 * `reviewedAt`, which an overturned dispute moves. A spot check is no wait.
 */
export async function reviewWait(projectId: string, now = new Date()): Promise<ReviewWait> {
  const from = new Date(`${addDays(toDay(now), -HISTORY_DAYS)}T00:00:00Z`);
  const [[row], oldest] = await Promise.all([
    prisma.$queryRaw<Array<{ decisions: number; median: number | null; p90: number | null }>>`
      SELECT count(*)::int AS decisions,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY waited)::float8 AS median,
             percentile_cont(0.9) WITHIN GROUP (ORDER BY waited)::float8 AS p90
      FROM (
        SELECT DISTINCT ON (a.id) EXTRACT(EPOCH FROM r."createdAt" - a."submittedAt") AS waited
        FROM "Review" r JOIN "Assignment" a ON a.id = r."assignmentId"
        WHERE a."projectId" = ${projectId} AND a.status = 'SUBMITTED' AND NOT r."spotCheck"
          AND r."createdAt" >= ${utc(from)} AND r."createdAt" >= a."submittedAt"
        ORDER BY a.id, r."createdAt"
      ) waits`,
    prisma.assignment.aggregate({
      where: { projectId, ...WAITING },
      _min: { submittedAt: true },
    }),
  ]);
  return {
    decisions: row.decisions,
    medianSeconds: row.median,
    p90Seconds: row.p90,
    oldestAt: oldest._min.submittedAt,
  };
}

export type AnnotatorPace = {
  userId: string;
  name: string;
  submitted: number;
  medianSeconds: number;
};

/** How many annotators the page lists; the quality page has everyone. */
export const PACE_SHOWN = 20;

/** The median working time per task of the people who handed in most lately, gold included. */
export async function annotatorPace(
  projectId: string,
  now = new Date(),
): Promise<{ people: number; shown: AnnotatorPace[] }> {
  const from = new Date(`${addDays(toDay(now), -HISTORY_DAYS)}T00:00:00Z`);
  const rows = await prisma.$queryRaw<Array<AnnotatorPace & { people: number }>>`
    SELECT p.*, u.name
    FROM (
      SELECT "userId", count(*)::int AS submitted, (count(*) OVER ())::int AS people,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY "activeSeconds")::float8 AS "medianSeconds"
      FROM "Assignment"
      WHERE "projectId" = ${projectId} AND status = 'SUBMITTED' AND "submittedAt" >= ${utc(from)}
      GROUP BY "userId"
      ORDER BY count(*) DESC, "userId"
      LIMIT ${PACE_SHOWN}
    ) p JOIN "User" u ON u.id = p."userId"
    ORDER BY p.submitted DESC, u.name, p."userId"`;
  return {
    people: rows[0]?.people ?? 0,
    shown: rows.map(({ people: _people, ...row }) => row),
  };
}

/**
 * Saves the due date and the budget, with their entry in the audit trail. A
 * limit that changed can be passed again, so its notice is forgotten.
 */
export async function setProjectLimits(
  projectId: string,
  limits: ProjectLimits,
  actorId: string,
): Promise<{ changed: boolean }> {
  return prisma.$transaction(async (tx) => {
    // one save at a time, so that the entry names what this one replaced
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR NO KEY UPDATE`;
    const before = await tx.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { dueDate: true, budgetCents: true },
    });
    const dueBefore = before.dueDate ? toDay(before.dueDate) : null;
    const dueChanged = dueBefore !== limits.dueDate;
    const budgetChanged = before.budgetCents !== limits.budgetCents;
    if (!dueChanged && !budgetChanged) return { changed: false };
    await tx.project.update({
      where: { id: projectId },
      data: {
        ...(dueChanged
          ? {
              dueDate: limits.dueDate === null ? null : new Date(`${limits.dueDate}T00:00:00Z`),
              dueNoticeAt: null,
            }
          : {}),
        ...(budgetChanged ? { budgetCents: limits.budgetCents, budgetNoticeAt: null } : {}),
      },
    });
    await logActivity(tx, {
      projectId,
      actorId,
      action: 'project.limits',
      detail: {
        ...(dueChanged ? { dueDate: [dueBefore, limits.dueDate] } : {}),
        ...(budgetChanged ? { budgetCents: [before.budgetCents, limits.budgetCents] } : {}),
      },
    });
    return { changed: true };
  });
}

export const FORECAST_JOB = 'forecast';

/**
 * Compares the forecast of one project with its due date and budget, and
 * tells the organisation's admins and managers when it passes one. Once per
 * crossing: the write that sets `dueNoticeAt` names an empty one and the due
 * date it was computed for, and commits together with the notices, so a job
 * that runs twice, or next to a settings save, tells nobody twice. The mark is
 * taken off once the whole range is inside the limit again. In between, or
 * without a forecast, nothing changes, so a range that wavers around the
 * limit is one crossing.
 */
export async function checkLimits(projectId: string, now = new Date()): Promise<number> {
  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) return 0;
  const base = await projectForecast(project, now);
  const { budget } =
    project.budgetCents === null ? { budget: null } : await projectMoney(project, base);
  const checks = [
    {
      state: base.due,
      noticeAt: project.dueNoticeAt,
      unchanged: { dueDate: project.dueDate },
      mark: 'dueNoticeAt' as const,
      kind: 'forecast.due' as const,
      detail: { projectName: project.name, dueDate: base.dueDate },
    },
    {
      state: budget,
      noticeAt: project.budgetNoticeAt,
      unchanged: { budgetCents: project.budgetCents },
      mark: 'budgetNoticeAt' as const,
      kind: 'forecast.budget' as const,
      detail: { projectName: project.name },
    },
  ];
  let told = 0;
  for (const { state, noticeAt, unchanged, mark, kind, detail } of checks) {
    if (state === 'within' && noticeAt !== null) {
      await prisma.project.updateMany({
        where: { id: project.id, ...unchanged, [mark]: noticeAt },
        data: { [mark]: null },
      });
    }
    if (state !== 'past' || noticeAt !== null) continue;
    told += await prisma.$transaction(async (tx) => {
      const marked = await tx.project.updateMany({
        where: { id: project.id, ...unchanged, [mark]: null },
        data: { [mark]: now },
      });
      if (marked.count === 0) return 0;
      const managers = await managersOf(tx, project.orgId);
      await notify(
        tx,
        managers.map((userId) => ({
          userId,
          orgId: project.orgId,
          projectId: project.id,
          kind,
          link: `/projects/${project.id}/progress`,
          detail,
          createdAt: now,
        })),
      );
      return 1;
    });
  }
  return told;
}

/**
 * The daily check of every running or paused project with a due date or a
 * budget. One that fails does not keep the others from being checked: the job
 * fails at the end and is tried again, which repeats nothing (`checkLimits`).
 */
export async function checkAllLimits(now = new Date()): Promise<void> {
  const projects = await prisma.project.findMany({
    where: {
      status: { in: ['ACTIVE', 'PAUSED'] },
      OR: [{ dueDate: { not: null } }, { budgetCents: { not: null } }],
    },
    orderBy: { id: 'asc' },
    select: { id: true },
  });
  const failed: unknown[] = [];
  for (const { id } of projects) {
    try {
      await checkLimits(id, now);
    } catch (error) {
      failed.push(error);
    }
  }
  if (failed.length > 0) throw failed[0];
}

export const forecastJob: JobHandler = { daily: true, run: () => checkAllLimits() };
