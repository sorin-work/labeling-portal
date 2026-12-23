import { Prisma, type PayLine, type PrismaClient } from '@prisma/client';

import { payStatements, type PayEntry } from '~/domain/pay-lines';
import { computePayouts, type PaidWork } from '~/domain/payouts';
import { periodBounds } from '~/domain/pay-runs';
import { toDay } from '~/lib/dates';
import { prisma, utc } from '~/lib/db.server';

import { payoutReport, type PayoutRange } from './payouts.server';

/**
 * The whole pay of a period: the work (`payoutReport`, unchanged), the pay for
 * reviews, and the pay lines with what runs carried over. `/payouts`,
 * `/earnings`, the files and the close all read these functions, so they
 * cannot disagree.
 */

type Db = PrismaClient | Prisma.TransactionClient;

/** Pay for reviews as the pay code prices it: a decision is a task at a flat rate. */
export type ReviewWork = PaidWork & { runId: string | null };

/**
 * The pay for the decisions a condition leaves, one row per reviewer, project,
 * rate and run, counted by the database. `r` is the pay, `p` its project.
 */
export async function reviewWork(where: Prisma.Sql, db: Db = prisma): Promise<ReviewWork[]> {
  type Row = Pick<
    ReviewWork,
    'userId' | 'name' | 'email' | 'projectId' | 'projectName' | 'rateCents' | 'runId'
  > & { count: number };
  const rows = await db.$queryRaw<Row[]>`
    SELECT r."userId", u.name, u.email, r."projectId", p.name AS "projectName",
           r."rateCents", r."payRunId" AS "runId", count(*)::int AS count
    FROM "ReviewPay" r
    JOIN "Project" p ON p.id = r."projectId"
    JOIN "User" u ON u.id = r."userId"
    WHERE ${where}
    GROUP BY r."userId", u.name, u.email, r."projectId", p.name, r."rateCents", r."payRunId"`;
  return rows.map((row) => ({ ...row, payMode: 'PER_TASK', activeSeconds: 0 }));
}

type Scope = { orgId: string; userId?: string; projectId?: string | null };

function reviewsIn(scope: Scope, range: PayoutRange, db: Db) {
  const { start, end } = periodBounds(range);
  return reviewWork(
    Prisma.sql`p."orgId" = ${scope.orgId}
      AND r."payableAt" >= ${utc(start)} AND r."payableAt" < ${utc(end)}
      ${scope.userId ? Prisma.sql`AND r."userId" = ${scope.userId}` : Prisma.empty}
      ${scope.projectId ? Prisma.sql`AND r."projectId" = ${scope.projectId}` : Prisma.empty}`,
    db,
  );
}

/** A pay line that counts, as an entry of the period it counts in. */
export function lineEntry(line: PayLine): PayEntry {
  return {
    id: line.id,
    kind: line.kind === 'CARRY' ? 'carried_in' : 'line',
    userId: line.userId,
    name: line.userName,
    email: line.userEmail,
    amountCents: line.amountCents,
    reason: line.reason,
    projectId: line.projectId,
    projectName: line.projectName,
    day: toDay(line.payableAt ?? line.day),
    madeBy: line.kind === 'CARRY' ? null : line.madeByName,
    runId: line.payRunId,
  };
}

type CarriedLine = PayLine & { carriedFrom: { periodEnd: Date } | null };

/** The other side of a carried amount: what brought the run it came from to nothing. */
export function carriedOutEntry(line: CarriedLine): PayEntry {
  if (!line.carriedFrom) throw new Error('A carried amount without the run it came from');
  return {
    ...lineEntry(line),
    id: `${line.id}-out`,
    kind: 'carried_out',
    amountCents: -line.amountCents,
    reason: 'Below zero, so nothing was paid. The next period starts with it.',
    day: toDay(new Date(line.carriedFrom.periodEnd.getTime() - 1)),
    runId: line.carriedFromRunId,
  };
}

async function entriesIn(scope: Scope, range: PayoutRange, db: Db): Promise<PayEntry[]> {
  const { start, end } = periodBounds(range);
  const where: Prisma.PayLineWhereInput = {
    orgId: scope.orgId,
    ...(scope.userId ? { userId: scope.userId } : {}),
    ...(scope.projectId ? { projectId: scope.projectId } : {}),
  };
  const [lines, carried] = await Promise.all([
    db.payLine.findMany({ where: { ...where, payableAt: { gte: start, lt: end } } }),
    db.payLine.findMany({
      where: { ...where, kind: 'CARRY', carriedFrom: { periodEnd: { gt: start, lte: end } } },
      include: { carriedFrom: { select: { periodEnd: true } } },
    }),
  ]);
  return [...lines.map(lineEntry), ...carried.map(carriedOutEntry)];
}

/**
 * What a period holds for everyone, person by person. With a project it is
 * only that project's part: lines without a project and what was carried over
 * are left out, so a balance in it is not what somebody gets.
 */
export async function payReport(
  orgId: string,
  range: PayoutRange,
  projectId?: string | null,
  db: Db = prisma,
) {
  const [work, reviews, entries] = await Promise.all([
    payoutReport(orgId, range, projectId, db),
    reviewsIn({ orgId, projectId }, range, db),
    entriesIn({ orgId, projectId }, range, db),
  ]);
  return {
    statements: payStatements(work.lines, computePayouts(reviews).lines, entries),
    pending: work.pending,
  };
}

/**
 * What one person gets besides their work in a period, with the run that paid
 * each part of it. The work itself is `earningsReport`.
 */
export async function ownExtras(orgId: string, userId: string, range: PayoutRange) {
  const [reviews, entries] = await Promise.all([
    reviewsIn({ orgId, userId }, range, prisma),
    entriesIn({ orgId, userId }, range, prisma),
  ]);
  const runIds = [...reviews, ...entries].flatMap((r) => (r.runId === null ? [] : [r.runId]));
  const runs = await prisma.payRun.findMany({
    where: { orgId, id: { in: [...new Set(runIds)] } },
    orderBy: { periodStart: 'asc' },
    select: { id: true, closedAt: true },
  });
  const closedAt = (runId: string | null) => runs.find((r) => r.id === runId)?.closedAt ?? null;
  // one block per run, so that each is either paid or not
  const blocks = [...runs.map((r) => r.id), null].flatMap((runId) =>
    computePayouts(reviews.filter((r) => r.runId === runId)).lines.flatMap((line) =>
      line.projects.map((block) => ({ ...block, closedAt: closedAt(runId) })),
    ),
  );
  // sorted and added up by the function that does it for the pay report
  const [statement] = payStatements([], computePayouts(reviews).lines, entries);
  return {
    reviews: blocks,
    decisions: statement?.decisions ?? 0,
    reviewCents: statement?.reviewCents ?? 0,
    entries: (statement?.entries ?? []).map((entry) => ({
      ...entry,
      closedAt: closedAt(entry.runId),
    })),
    entryCents: statement?.entryCents ?? 0,
  };
}

/**
 * Pay lines and pay for reviews from before a day that no run holds. An
 * organisation that closes periods with a gap between them would not see them
 * in any of its reports. Null when there are none, or when it closes no runs.
 */
export async function openBefore(
  orgId: string,
  day: string,
): Promise<{ count: number; from: string } | null> {
  const before = {
    payRunId: null,
    payableAt: { lt: new Date(`${day}T00:00:00Z`) },
  };
  const [runs, lines, reviews] = await Promise.all([
    prisma.payRun.count({ where: { orgId } }),
    prisma.payLine.aggregate({
      where: { orgId, ...before },
      _count: { _all: true },
      _min: { payableAt: true },
    }),
    prisma.reviewPay.aggregate({
      where: { project: { orgId }, ...before },
      _count: { _all: true },
      _min: { payableAt: true },
    }),
  ]);
  const first = [lines._min.payableAt, reviews._min.payableAt]
    .filter((at) => at !== null)
    .sort((a, b) => a.getTime() - b.getTime())[0];
  if (runs === 0 || !first) return null;
  return { count: lines._count._all + reviews._count._all, from: toDay(first) };
}

export type ProjectExtras = { reviewCents: number; lineCents: number };

/** What projects cost besides their labeling: pay for reviews, and the lines that name them. */
export async function projectsExtras(
  projectIds: string[],
  db: Db = prisma,
): Promise<Map<string, ProjectExtras>> {
  const [reviews, lines] = await Promise.all([
    db.reviewPay.groupBy({
      by: ['projectId'],
      where: { projectId: { in: projectIds } },
      _sum: { rateCents: true },
    }),
    db.payLine.groupBy({
      by: ['projectId'],
      where: { projectId: { in: projectIds }, state: 'COUNTS' },
      _sum: { amountCents: true },
    }),
  ]);
  return new Map(
    projectIds.map((id) => [
      id,
      {
        reviewCents: reviews.find((r) => r.projectId === id)?._sum.rateCents ?? 0,
        lineCents: lines.find((l) => l.projectId === id)?._sum.amountCents ?? 0,
      },
    ]),
  );
}
