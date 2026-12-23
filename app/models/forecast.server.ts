import type { Project, ReviewStatus } from '@prisma/client';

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
import { projectsExtras, type ProjectExtras } from './pay-report.server';
import { projectCosts, type ProjectCost } from './payouts.server';
import { ACCEPTED_SQL, UNDECIDED, WAITING } from './review-state.server';

/**
 * The numbers behind `/projects/:id/progress`, `/projects/numbers` and the
 * daily notice. "Ordinary" tasks are the ones that are neither gold nor test
 * questions: they are what has to get done. Every day is a UTC day.
 *
 * The page of one project and the table of all of them show the same numbers,
 * so there is one function for both: it takes a list of projects and asks the
 * database once for all of them (`projectForecasts`, `projectsMoney`). The
 * ones for a single project hand it a list of one.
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

const idsOf = (projects: ReadonlyArray<{ id: string }>) => projects.map((p) => p.id);

/** What belongs to a project of the list; every one of them has its part. */
function partOf<T>(parts: ReadonlyMap<string, T>, project: { id: string }): T {
  const part = parts.get(project.id);
  if (part === undefined) throw new Error('A project that was not asked for');
  return part;
}

/** The rows of each project, for those that have any. */
function byProject<T extends { projectId: string }>(rows: readonly T[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const list = map.get(row.projectId);
    if (list) list.push(row);
    else map.set(row.projectId, [row]);
  }
  return map;
}

/**
 * The last `HISTORY_DAYS` full days and today so far, oldest first. A
 * submission counts on the day of its last hand-in, and once more on the day
 * it was accepted (`payableAt`).
 */
async function workDays(
  projects: readonly ForecastProject[],
  now: Date,
): Promise<Map<string, WorkDay[]>> {
  const ids = idsOf(projects);
  const today = toDay(now);
  const from = new Date(`${addDays(today, -HISTORY_DAYS)}T00:00:00Z`);
  const to = new Date(`${addDays(today, 1)}T00:00:00Z`);
  type Row = {
    projectId: string;
    day: string;
    handedIn: number;
    accepted: number;
    seconds: number;
    gold: number;
  };
  const [rows, changes] = await Promise.all([
    prisma.$queryRaw<Row[]>`
      SELECT "projectId", day, sum("handedIn")::int AS "handedIn", sum(accepted)::int AS accepted,
             sum(seconds)::float8 AS seconds, sum(gold)::int AS gold
      FROM (
        SELECT a."projectId", to_char(a."submittedAt", 'YYYY-MM-DD') AS day,
               count(*) FILTER (WHERE NOT t."isGold") AS "handedIn", 0 AS accepted,
               COALESCE(sum(a."activeSeconds") FILTER (WHERE NOT t."isGold"), 0) AS seconds,
               count(*) FILTER (WHERE t."isGold") AS gold
        FROM "Assignment" a JOIN "Task" t ON t.id = a."taskId"
        WHERE a."projectId" = ANY(${ids}) AND a.status = 'SUBMITTED'
          AND a."submittedAt" >= ${utc(from)} AND a."submittedAt" < ${utc(to)}
        GROUP BY 1, 2
        UNION ALL
        SELECT a."projectId", to_char(a."payableAt", 'YYYY-MM-DD'), 0, count(*), 0, 0
        FROM "Assignment" a JOIN "Task" t ON t.id = a."taskId"
        WHERE a."projectId" = ANY(${ids}) AND a.status = 'SUBMITTED' AND NOT t."isGold"
          AND a."payableAt" >= ${utc(from)} AND a."payableAt" < ${utc(to)}
        GROUP BY 1, 2
      ) both_stages
      GROUP BY "projectId", day`,
    prisma.activity.findMany({
      where: { projectId: { in: ids }, action: 'project.status', createdAt: { gte: from } },
      orderBy: { createdAt: 'asc' },
      select: { projectId: true, createdAt: true, detail: true },
    }),
  ]);
  const worked = byProject(rows);
  const days = Array.from({ length: HISTORY_DAYS + 1 }, (_, i) => addDays(today, i - HISTORY_DAYS));
  return new Map(
    projects.map((project) => {
      const byDay = new Map(worked.get(project.id)?.map((row) => [row.day, row]));
      const paused = pausedDays(
        days,
        changes
          .filter((change) => change.projectId === project.id)
          .map(({ createdAt, detail }) => {
            const { from: before, to: after } = (detail ?? {}) as { from?: string; to?: string };
            return { at: createdAt, from: String(before), to: String(after) };
          }),
        project.status,
      );
      const history = days.map((day) => {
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
      return [project.id, history];
    }),
  );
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
  projects: readonly ForecastProject[],
  now: Date,
): Promise<Map<string, { backlog: Backlog; left: WorkLeft }>> {
  const ids = idsOf(projects);
  type TaskRow = TaskCounts & { projectId: string };
  type OpenRow = { projectId: string; toHandIn: number; toAccept: number; inProgress: number };
  const [taskRows, openRows, statuses] = await Promise.all([
    prisma.$queryRaw<TaskRow[]>`
      SELECT "projectId", count(*)::int AS tasks,
             count(*) FILTER (WHERE status = 'COMPLETE')::int AS complete,
             count(*) FILTER (WHERE status = 'ADJUDICATION')::int AS adjudication,
             count(*) FILTER (WHERE (status <> 'OPEN' OR "extraSlots" > 0)
                                AND "importedFrom" IS NULL)::int AS judged,
             COALESCE(sum("extraSlots"), 0)::int AS extras,
             count(*) FILTER (WHERE status = 'OPEN' AND "extraSlots" = 0)::int AS fresh
      FROM "Task"
      WHERE "projectId" = ANY(${ids}) AND NOT "isGold" AND NOT "isQualification"
      GROUP BY "projectId"`,
    // per open task, so that a task with more answers than it needs (the
    // overlap was lowered) does not make up for one with too few
    prisma.$queryRaw<OpenRow[]>`
      SELECT "projectId",
             COALESCE(sum(GREATEST(0, need - submitted)), 0)::int AS "toHandIn",
             COALESCE(sum(GREATEST(0, need - accepted)), 0)::int AS "toAccept",
             COALESCE(sum(LEAST(GREATEST(0, need - submitted), active)), 0)::int AS "inProgress"
      FROM (
        SELECT t."projectId", p.overlap + t."extraSlots" AS need,
               count(a.id) FILTER (WHERE a.status = 'SUBMITTED') AS submitted,
               count(a.id) FILTER (WHERE ${ACCEPTED_SQL}) AS accepted,
               count(a.id) FILTER (WHERE a.status = 'ACTIVE'
                                     AND a."expiresAt" > ${utc(now)}) AS active
        FROM unnest(${ids}::text[], ${projects.map((p) => p.overlap)}::int[]) AS p(id, overlap)
        JOIN "Task" t ON t."projectId" = p.id
        LEFT JOIN "Assignment" a ON a."taskId" = t.id AND a.status IN ('ACTIVE', 'SUBMITTED')
        WHERE t.status = 'OPEN' AND NOT t."isGold" AND NOT t."isQualification"
        GROUP BY t.id, p.overlap
      ) open_tasks
      GROUP BY "projectId"`,
    prisma.assignment.groupBy({
      by: ['projectId', 'reviewStatus'],
      where: { projectId: { in: ids }, ...UNDECIDED },
      _count: { _all: true },
    }),
  ]);
  const tasksOf = new Map(taskRows.map((row) => [row.projectId, row]));
  const openOf = new Map(openRows.map((row) => [row.projectId, row]));
  return new Map(
    projects.map((project) => [
      project.id,
      leftOf(
        project,
        tasksOf.get(project.id) ?? NO_TASKS,
        openOf.get(project.id) ?? { toHandIn: 0, toAccept: 0, inProgress: 0 },
        (status) =>
          statuses.find((s) => s.projectId === project.id && s.reviewStatus === status)?._count
            ._all ?? 0,
      ),
    ]),
  );
}

type TaskCounts = {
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
const NO_TASKS: TaskCounts = {
  tasks: 0,
  complete: 0,
  adjudication: 0,
  judged: 0,
  extras: 0,
  fresh: 0,
};

function leftOf(
  project: ForecastProject,
  tasks: TaskCounts,
  open: { toHandIn: number; toAccept: number; inProgress: number },
  count: (status: ReviewStatus) => number,
): { backlog: Backlog; left: WorkLeft } {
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

/** The day of the first submission of each project that has one, from the index. */
async function firstWorkDays(projectIds: string[]): Promise<Map<string, string>> {
  const rows = await prisma.$queryRaw<Array<{ projectId: string; day: string }>>`
    SELECT p.id AS "projectId", to_char(first."submittedAt", 'YYYY-MM-DD') AS day
    FROM unnest(${projectIds}::text[]) AS p(id)
    CROSS JOIN LATERAL (
      SELECT a."submittedAt" FROM "Assignment" a
      WHERE a."projectId" = p.id AND a."submittedAt" IS NOT NULL
      ORDER BY a."submittedAt" LIMIT 1
    ) first`;
  return new Map(rows.map((row) => [row.projectId, row.day]));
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

/** The history, what is left and the range of each project. No money in it. */
export async function projectForecasts(
  projects: readonly ForecastProject[],
  now = new Date(),
): Promise<Map<string, ProjectForecast>> {
  if (projects.length === 0) return new Map();
  const today = toDay(now);
  const [histories, lefts, firstDays] = await Promise.all([
    workDays(projects, now),
    workLeft(projects, now),
    firstWorkDays(idsOf(projects)),
  ]);
  return new Map(
    projects.map((project) => {
      const days = partOf(histories, project);
      const { backlog, left } = partOf(lefts, project);
      const firstDay = firstDays.get(project.id) ?? null;
      const result = forecast({ status: project.status, today, days, firstDay, left });
      const dueDate = project.dueDate ? toDay(project.dueDate) : null;
      const due = dueDate === null ? null : dueState(result, dueDate, today);
      return [project.id, { today, days, firstDay, backlog, left, forecast: result, dueDate, due }];
    }),
  );
}

export async function projectForecast(
  project: ForecastProject,
  now = new Date(),
): Promise<ProjectForecast> {
  return partOf(await projectForecasts([project], now), project);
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

/**
 * What each project cost, and an estimate of what finishing it costs. For who
 * may see payouts. `bases` are their forecasts, all of the same moment.
 */
export async function projectsMoney(
  projects: readonly ForecastProject[],
  bases: ReadonlyMap<string, ProjectForecast>,
): Promise<Map<string, ProjectMoney>> {
  if (projects.length === 0) return new Map();
  const ids = idsOf(projects);
  const since = partOf(bases, projects[0]).days[0]?.day;
  const [costs, extras, decisions] = await Promise.all([
    projectCosts(ids),
    projectsExtras(ids),
    decisionsSince(idsOf(projects.filter((p) => p.reviewRateCents !== null)), since),
  ]);
  return new Map(
    projects.map((project) => [
      project.id,
      moneyOf(
        project,
        partOf(bases, project),
        partOf(costs, project),
        partOf(extras, project),
        decisions.get(project.id) ?? 0,
      ),
    ]),
  );
}

export async function projectMoney(
  project: ForecastProject,
  base: ProjectForecast,
): Promise<ProjectMoney> {
  return partOf(await projectsMoney([project], new Map([[project.id, base]])), project);
}

function moneyOf(
  project: ForecastProject,
  base: ProjectForecast,
  cost: ProjectCost,
  extras: ProjectExtras,
  decisions: number,
): ProjectMoney {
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

/** Review decisions of each project made since a day, by anyone; spot checks are none. */
async function decisionsSince(
  projectIds: string[],
  day: string | undefined,
): Promise<Map<string, number>> {
  if (!day || projectIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<Array<{ projectId: string; decisions: number }>>`
    SELECT a."projectId", count(*)::int AS decisions
    FROM "Review" r JOIN "Assignment" a ON a.id = r."assignmentId"
    WHERE a."projectId" = ANY(${projectIds}) AND NOT r."spotCheck"
      AND r."createdAt" >= ${utc(new Date(`${day}T00:00:00Z`))}
    GROUP BY a."projectId"`;
  return new Map(rows.map((row) => [row.projectId, row.decisions]));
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
