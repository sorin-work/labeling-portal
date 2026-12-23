import type { Prisma, Project } from '@prisma/client';

import { addDays, STRETCH, weekPace } from '~/domain/forecast';
import { knownSpelling, type ProjectSorting } from '~/domain/project-labels';
import {
  addMonths,
  isListed,
  readColumns,
  WEEKS,
  type AttentionKind,
  type AttentionNote,
  type MonthNumbers,
  type NumberColumn,
  type NumbersView,
  type ProjectNumbers,
} from '~/domain/project-numbers';
import type { CurrentUser } from '~/lib/auth.server';
import { toDay } from '~/lib/dates';
import { prisma, utc } from '~/lib/db.server';
import { can } from '~/lib/permissions';

import { logActivity } from './activity.server';
import { projectAgreements, projectGold } from './agreement.server';
import { needsAttention, type AttentionItem } from './attention.server';
import { projectForecasts, projectsMoney } from './forecast.server';
import { practiceByMonth } from './pay-report.server';
import { payableByMonth } from './payouts.server';
import { visibleProjectsWhere } from './projects.server';

/**
 * The page over all projects. Every number of a project comes from the
 * function its own page uses, which asks the database once for all of them;
 * nothing is kept, so what is corrected later is right at once. The page asks
 * for `manageProjects`, and whoever has that sees every project of the
 * organisation (`visibleProjectsWhere`), so the months may add up all of it.
 */

/** The answers of each project in the last `WEEKS` stretches of seven full days, oldest first. */
async function answersByWeek(projectIds: string[], now: Date): Promise<Map<string, number[]>> {
  const to = new Date(`${toDay(now)}T00:00:00Z`);
  const from = new Date(`${addDays(toDay(now), -WEEKS * STRETCH)}T00:00:00Z`);
  const rows = await prisma.$queryRaw<Array<{ projectId: string; week: number; count: number }>>`
    SELECT a."projectId", count(*)::int AS count,
           floor(extract(epoch FROM a."submittedAt" - ${utc(from)}) / ${STRETCH * 86_400}::int)::int
             AS week
    FROM "Assignment" a JOIN "Task" t ON t.id = a."taskId"
    WHERE a."projectId" = ANY(${projectIds}) AND a.status = 'SUBMITTED' AND NOT t."isGold"
      AND a."submittedAt" >= ${utc(from)} AND a."submittedAt" < ${utc(to)}
    GROUP BY 1, 3`;
  const weeks = new Map(projectIds.map((id) => [id, Array<number>(WEEKS).fill(0)]));
  for (const row of rows) weeks.get(row.projectId)![row.week] = row.count;
  return weeks;
}

/** Where something can be done about it: the one thing it is about, or the list of them. */
function attentionPath(item: Exclude<AttentionItem, { hours: unknown } | { at: unknown }>): string {
  switch (item.kind) {
    case 'proposals':
      return '/automations';
    case 'stale-reviews':
      return '/review';
    case 'low-gold':
      return '/quality';
    case 'stuck-batch':
      return `/batches/${item.batchId}`;
    case 'work-signs':
      return `/annotators/${item.userId}`;
  }
}

/** With several of a kind, the page that lists them. */
const LISTED_AT: Partial<Record<AttentionKind, string>> = {
  'stuck-batch': '/batches',
  'work-signs': '/quality',
};

/** The needs-attention list of the dashboard, one line per project and kind. */
function notesByProject(items: readonly AttentionItem[]): Map<string, AttentionNote[]> {
  const notes = new Map<string, AttentionNote[]>();
  for (const item of items) {
    // backups are about the server
    if (!('projectId' in item)) continue;
    const list = notes.get(item.projectId) ?? [];
    notes.set(item.projectId, list);
    const count = 'count' in item ? item.count : 1;
    const known = list.find((note) => note.kind === item.kind);
    if (!known) list.push({ kind: item.kind, count, path: attentionPath(item) });
    else {
      known.count += count;
      known.path = LISTED_AT[item.kind] ?? known.path;
    }
  }
  return notes;
}

/** The numbers of these projects. `money` says whether to load what they cost at all. */
export async function numbersOf(
  projects: readonly Project[],
  viewer: { userId: string; orgId: string; money: boolean },
  now = new Date(),
): Promise<ProjectNumbers[]> {
  if (projects.length === 0) return [];
  const ids = projects.map((p) => p.id);
  const forecasts = projectForecasts(projects, now);
  const [bases, monies, agreements, golds, weeks, attention] = await Promise.all([
    forecasts,
    viewer.money ? forecasts.then((known) => projectsMoney(projects, known)) : null,
    projectAgreements(projects),
    projectGold(ids),
    answersByWeek(ids, now),
    needsAttention(viewer.orgId, now, viewer.userId).then(notesByProject),
  ]);
  return projects.map((project): ProjectNumbers => {
    const base = bases.get(project.id)!;
    const money = monies?.get(project.id);
    const agreement = agreements.get(project.id)!;
    return {
      id: project.id,
      name: project.name,
      status: project.status,
      clientName: project.clientName,
      ownLabels: project.ownLabels,
      tasks: base.backlog.tasks,
      complete: base.backlog.complete,
      pace: weekPace(base.days),
      weeks: weeks.get(project.id)!,
      forecast: base.forecast,
      dueDate: base.dueDate,
      due: base.due,
      agreement: agreement.categorical
        ? { kind: 'kappa', value: agreement.fleiss }
        : { kind: 'mean', value: agreement.meanTaskAgreement },
      gold: golds.get(project.id)!,
      waiting: base.backlog.pendingReview,
      money: money
        ? { soFarCents: money.soFarCents, budgetCents: money.budgetCents, budget: money.budget }
        : null,
      attention: attention.get(project.id) ?? [],
    };
  });
}

/** What a page or a file over all projects may show this person. */
const viewerOf = (current: CurrentUser) => ({
  userId: current.user.id,
  orgId: current.membership.orgId,
  money: can(current.membership.role, 'viewPayouts'),
});

/** The table: the projects the filter leaves, and what there is to filter by. */
export async function allProjects(current: CurrentUser, view: NumbersView, now = new Date()) {
  const projects = await prisma.project.findMany({
    where: visibleProjectsWhere(current),
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  const unique = (values: string[]) =>
    [...new Set(values)].filter(Boolean).sort((a, b) => a.localeCompare(b));
  return {
    // the numbers of a project that is not shown are not worked out
    rows: await numbersOf(
      projects.filter((project) => isListed(project, view)),
      viewerOf(current),
      now,
    ),
    projects: projects.length,
    clients: unique(projects.map((p) => p.clientName)),
    labels: unique(projects.flatMap((p) => p.ownLabels)),
  };
}

/**
 * What the organisation did in each month, the newest first, back to the first
 * one with anything in it or to `from` (`YYYY-MM`). A month is a UTC month.
 * What a month holds can still change: work handed in again counts on its last
 * day, and work is payable from the day it is accepted.
 */
export async function monthNumbers(
  orgId: string,
  { from = '0001-01', money }: { from?: string; money: boolean },
  now = new Date(),
): Promise<MonthNumbers[]> {
  const start = new Date(`${from}-01T00:00:00Z`);
  const [tasks, answers, people, work, practice, reviews, lines] = await Promise.all([
    prisma.$queryRaw<Array<{ month: string; tasks: number }>>`
      SELECT to_char(t."completedAt", 'YYYY-MM') AS month, count(*)::int AS tasks
      FROM "Task" t JOIN "Project" p ON p.id = t."projectId"
      WHERE p."orgId" = ${orgId} AND t.status = 'COMPLETE' AND t."completedAt" >= ${utc(start)}
        AND NOT t."isGold" AND NOT t."isQualification"
        -- finished in another tool, unless somebody here had to settle it
        AND (t."importedFrom" IS NULL OR t."adjudicatedAt" IS NOT NULL)
      GROUP BY 1`,
    prisma.$queryRaw<Array<{ month: string; answers: number; seconds: number }>>`
      SELECT to_char(a."submittedAt", 'YYYY-MM') AS month,
             count(*) FILTER (WHERE NOT t."isGold")::int AS answers,
             sum(a."activeSeconds")::float8 AS seconds
      FROM "Assignment" a JOIN "Task" t ON t.id = a."taskId" JOIN "Project" p ON p.id = a."projectId"
      WHERE p."orgId" = ${orgId} AND a.status = 'SUBMITTED' AND a."submittedAt" >= ${utc(start)}
      GROUP BY 1`,
    prisma.$queryRaw<Array<{ month: string; people: number }>>`
      SELECT month, count(*)::int AS people
      FROM (
        SELECT to_char(a."submittedAt", 'YYYY-MM') AS month, a."userId"
        FROM "Assignment" a JOIN "Project" p ON p.id = a."projectId"
        WHERE p."orgId" = ${orgId} AND a.status = 'SUBMITTED' AND a."submittedAt" >= ${utc(start)}
        UNION
        SELECT to_char(r."createdAt", 'YYYY-MM'), r."reviewerId"
        FROM "Review" r JOIN "Assignment" a ON a.id = r."assignmentId"
        JOIN "Project" p ON p.id = a."projectId"
        WHERE p."orgId" = ${orgId} AND r."createdAt" >= ${utc(start)}
      ) active
      GROUP BY month`,
    money ? payableByMonth(orgId, start) : new Map<string, number>(),
    money ? practiceByMonth(orgId, start) : new Map<string, number>(),
    money
      ? prisma.$queryRaw<Array<{ month: string; cents: number }>>`
          SELECT to_char(r."payableAt", 'YYYY-MM') AS month, sum(r."rateCents")::float8 AS cents
          FROM "ReviewPay" r JOIN "Project" p ON p.id = r."projectId"
          WHERE p."orgId" = ${orgId} AND r."payableAt" >= ${utc(start)}
          GROUP BY 1`
      : [],
    // what a run carried over is in the month it was earned or taken off in already
    money
      ? prisma.$queryRaw<Array<{ month: string; cents: number }>>`
          SELECT to_char(l."payableAt", 'YYYY-MM') AS month, sum(l."amountCents")::float8 AS cents
          FROM "PayLine" l
          WHERE l."orgId" = ${orgId} AND l.kind <> 'CARRY' AND l."payableAt" >= ${utc(start)}
          GROUP BY 1`
      : [],
  ]);
  const known = [
    ...[tasks, answers, people, reviews, lines].flatMap((rows) => rows.map((row) => row.month)),
    ...work.keys(),
    ...practice.keys(),
  ].sort();
  if (known.length === 0) return [];
  const of = <T extends { month: string }>(rows: readonly T[], month: string) =>
    rows.find((row) => row.month === month);
  const months: MonthNumbers[] = [];
  const thisMonth = toDay(now).slice(0, 7);
  // a pay line can be dated ahead of today
  const last = known.at(-1)! > thisMonth ? known.at(-1)! : thisMonth;
  for (let month = last; month >= known[0]; month = addMonths(month, -1)) {
    months.push({
      month,
      tasks: of(tasks, month)?.tasks ?? 0,
      answers: of(answers, month)?.answers ?? 0,
      seconds: of(answers, month)?.seconds ?? 0,
      costCents: money
        ? (work.get(month) ?? 0) +
          (practice.get(month) ?? 0) +
          (of(reviews, month)?.cents ?? 0) +
          (of(lines, month)?.cents ?? 0)
        : null,
      people: of(people, month)?.people ?? 0,
    });
  }
  return months;
}

export async function allMonths(current: CurrentUser, from?: string, now = new Date()) {
  const { orgId, money } = viewerOf(current);
  return monthNumbers(orgId, { from, money }, now);
}

// ---------- the columns somebody chose ----------

export async function chosenColumns(current: CurrentUser): Promise<NumberColumn[]> {
  const { orgId, userId, money } = viewerOf(current);
  const kept = await prisma.membership.findUnique({
    where: { orgId_userId: { orgId, userId } },
    select: { numbersColumns: true },
  });
  return readColumns(kept?.numbersColumns ?? [], money);
}

/** Keeps them for this person in this organisation. All of them is kept as no choice. */
export async function chooseColumns(current: CurrentUser, names: readonly string[]) {
  const { orgId, userId, money } = viewerOf(current);
  const columns = readColumns(names, money);
  const all = columns.length === readColumns([], money).length;
  await prisma.membership.updateMany({
    where: { orgId, userId },
    data: { numbersColumns: all ? [] : columns },
  });
}

// ---------- the client and the labels of a project ----------

/** Other clients and labels of the organisation, to pick from in the settings. */
export async function knownSorting(
  project: Pick<Project, 'id' | 'orgId'>,
  db: Prisma.TransactionClient = prisma,
): Promise<{ clients: string[]; labels: string[] }> {
  const others = await db.project.findMany({
    where: { orgId: project.orgId, id: { not: project.id } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { clientName: true, ownLabels: true },
  });
  return {
    clients: [...new Set(others.map((p) => p.clientName).filter(Boolean))],
    labels: [...new Set(others.flatMap((p) => p.ownLabels))].sort(),
  };
}

export async function setProjectSorting(
  projectId: string,
  sorting: ProjectSorting,
  actorId: string,
): Promise<{ changed: boolean }> {
  return prisma.$transaction(async (tx) => {
    // one save at a time, so that the entry names what this one replaced
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR NO KEY UPDATE`;
    const before = await tx.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { id: true, orgId: true, clientName: true, ownLabels: true },
    });
    const { clients } = await knownSorting(before, tx);
    const clientName = knownSpelling(sorting.clientName, clients);
    const clientChanged = clientName !== before.clientName;
    const labelsChanged = sorting.ownLabels.join() !== before.ownLabels.join();
    if (!clientChanged && !labelsChanged) return { changed: false };
    await tx.project.update({
      where: { id: projectId },
      data: { clientName, ownLabels: sorting.ownLabels },
    });
    await logActivity(tx, {
      projectId,
      actorId,
      action: 'project.sorting',
      detail: {
        ...(clientChanged ? { client: [before.clientName, clientName] } : {}),
        ...(labelsChanged ? { labels: [before.ownLabels, sorting.ownLabels] } : {}),
      },
    });
    return { changed: true };
  });
}
