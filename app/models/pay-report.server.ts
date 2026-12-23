import { Prisma, type PayLine, type PrismaClient } from '@prisma/client';

import { payStatements, type PayEntry } from '~/domain/pay-lines';
import { computePayouts, type PaidWork } from '~/domain/payouts';
import { periodBounds } from '~/domain/pay-runs';
import { toDay } from '~/lib/dates';
import { prisma, utc } from '~/lib/db.server';

import { payoutReport, type PayoutRange } from './payouts.server';

/**
 * The whole pay of a period: the work (`payoutReport`, unchanged), the pay for
 * reviews and for practice, and the pay lines with what runs carried over. `/payouts`,
 * `/earnings`, the files and the close all read these functions, so they
 * cannot disagree.
 */

type Db = PrismaClient | Prisma.TransactionClient;

/** Pay besides the labeling as the pay code prices it: a review decision is a task at a flat rate. */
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

/** As `reviewWork`, for practice: a first try is a task at the rate it was made under. */
export function practiceWork(where: Prisma.Sql, db: Db = prisma): Promise<ReviewWork[]> {
  return db.$queryRaw<ReviewWork[]>`
    SELECT r."userId", u.name, u.email, r."projectId", p.name AS "projectName",
           r."payMode", r."rateCents", r."payRunId" AS "runId",
           count(*)::int AS count, sum(r.seconds)::int AS "activeSeconds"
    FROM "PracticePay" r
    JOIN "Project" p ON p.id = r."projectId"
    JOIN "User" u ON u.id = r."userId"
    WHERE ${where}
    GROUP BY r."userId", u.name, u.email, r."projectId", p.name, r."payMode", r."rateCents",
             r."payRunId"`;
}

type Scope = { orgId: string; userId?: string; projectId?: string | null };

/** What of the pay for reviews (or practice) counts in a period; `r` is the pay, `p` its project. */
function payIn(scope: Scope, range: PayoutRange): Prisma.Sql {
  const { start, end } = periodBounds(range);
  return Prisma.sql`p."orgId" = ${scope.orgId}
      AND r."payableAt" >= ${utc(start)} AND r."payableAt" < ${utc(end)}
      ${scope.userId ? Prisma.sql`AND r."userId" = ${scope.userId}` : Prisma.empty}
      ${scope.projectId ? Prisma.sql`AND r."projectId" = ${scope.projectId}` : Prisma.empty}`;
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
  const [work, reviews, practice, entries] = await Promise.all([
    payoutReport(orgId, range, projectId, db),
    reviewWork(payIn({ orgId, projectId }, range), db),
    practiceWork(payIn({ orgId, projectId }, range), db),
    entriesIn({ orgId, projectId }, range, db),
  ]);
  return {
    statements: payStatements(
      work.lines,
      computePayouts(reviews).lines,
      entries,
      computePayouts(practice).lines,
    ),
    pending: work.pending,
  };
}

/**
 * What one person gets besides their work in a period, with the run that paid
 * each part of it. The work itself is `earningsReport`.
 */
export async function ownExtras(orgId: string, userId: string, range: PayoutRange) {
  const [reviews, practice, entries] = await Promise.all([
    reviewWork(payIn({ orgId, userId }, range)),
    practiceWork(payIn({ orgId, userId }, range)),
    entriesIn({ orgId, userId }, range, prisma),
  ]);
  const runIds = [...reviews, ...practice, ...entries].flatMap((r) =>
    r.runId === null ? [] : [r.runId],
  );
  const runs = await prisma.payRun.findMany({
    where: { orgId, id: { in: [...new Set(runIds)] } },
    orderBy: { periodStart: 'asc' },
    select: { id: true, closedAt: true },
  });
  const closedAt = (runId: string | null) => runs.find((r) => r.id === runId)?.closedAt ?? null;
  // one block per run, so that each is either paid or not
  const blocks = (rows: ReviewWork[]) =>
    [...runs.map((r) => r.id), null].flatMap((runId) =>
      computePayouts(rows.filter((r) => r.runId === runId)).lines.flatMap((line) =>
        line.projects.map((block) => ({ ...block, closedAt: closedAt(runId) })),
      ),
    );
  // sorted and added up by the function that does it for the pay report
  const [statement] = payStatements(
    [],
    computePayouts(reviews).lines,
    entries,
    computePayouts(practice).lines,
  );
  return {
    reviews: blocks(reviews),
    decisions: statement?.decisions ?? 0,
    reviewCents: statement?.reviewCents ?? 0,
    practice: blocks(practice),
    practised: statement?.practised ?? 0,
    practiceCents: statement?.practiceCents ?? 0,
    entries: (statement?.entries ?? []).map((entry) => ({
      ...entry,
      closedAt: closedAt(entry.runId),
    })),
    entryCents: statement?.entryCents ?? 0,
  };
}

/**
 * Pay lines and pay for reviews and practice from before a day that no run holds. An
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
  const [runs, lines, reviews, practice] = await Promise.all([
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
    prisma.practicePay.aggregate({
      where: { project: { orgId }, ...before },
      _count: { _all: true },
      _min: { payableAt: true },
    }),
  ]);
  const first = [lines._min.payableAt, reviews._min.payableAt, practice._min.payableAt]
    .filter((at) => at !== null)
    .sort((a, b) => a.getTime() - b.getTime())[0];
  if (runs === 0 || !first) return null;
  return {
    count: lines._count._all + reviews._count._all + practice._count._all,
    from: toDay(first),
  };
}

export type ProjectExtras = { reviewCents: number; practiceCents: number; lineCents: number };

/** What projects cost besides their labeling: pay for reviews and practice, and the lines that name them. */
export async function projectsExtras(
  projectIds: string[],
  db: Db = prisma,
): Promise<Map<string, ProjectExtras>> {
  const [reviews, practice, lines] = await Promise.all([
    db.reviewPay.groupBy({
      by: ['projectId'],
      where: { projectId: { in: projectIds } },
      _sum: { rateCents: true },
    }),
    practiceWork(Prisma.sql`r."projectId" = ANY(${projectIds}::text[])`, db),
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
        // added up over the runs, as the cost of the work is
        practiceCents: computePayouts(practice.filter((p) => p.projectId === id)).totalCents,
        lineCents: lines.find((l) => l.projectId === id)?._sum.amountCents ?? 0,
      },
    ]),
  );
}

/**
 * What the paid practice of an organisation comes to in each month (`YYYY-MM`)
 * from a day on, in the blocks of the pay report.
 */
export async function practiceByMonth(orgId: string, from: Date): Promise<Map<string, number>> {
  const rows = await prisma.$queryRaw<Array<PaidWork & { month: string }>>`
    SELECT to_char(r."payableAt", 'YYYY-MM') AS month, r."userId", '' AS name, '' AS email,
           r."projectId", '' AS "projectName", r."payMode", r."rateCents",
           count(*)::int AS count, sum(r.seconds)::int AS "activeSeconds"
    FROM "PracticePay" r JOIN "Project" p ON p.id = r."projectId"
    WHERE p."orgId" = ${orgId} AND r."payableAt" >= ${utc(from)}
    GROUP BY 1, r."userId", r."projectId", r."payMode", r."rateCents"`;
  return new Map(
    [...new Set(rows.map((row) => row.month))].map((month) => [
      month,
      computePayouts(rows.filter((row) => row.month === month)).totalCents,
    ]),
  );
}
