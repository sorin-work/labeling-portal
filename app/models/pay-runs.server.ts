import { Prisma, type PayLine } from '@prisma/client';

import type { PayRow } from '~/domain/pay-csv';
import { payStatements, totalCarried, totalPaid, type PayStatement } from '~/domain/pay-lines';
import { closeRefusal, periodBounds, type CloseRefusal } from '~/domain/pay-runs';
import { computePayouts, type PaidWork } from '~/domain/payouts';
import { prisma, utc } from '~/lib/db.server';

import { logActivity } from './activity.server';
import { tellOwner } from './pay-lines.server';
import { carriedOutEntry, lineEntry, practiceWork, reviewWork } from './pay-report.server';
import type { PayoutRange } from './payouts.server';

/**
 * Closes a pay period of an organisation as paid: copies the payout report
 * of the period into a `PayRun` with its lines and marks every piece of work
 * in it with the run, in one transaction.
 *
 * Lock order (docs/architecture.md, "Pay runs"): the organisation's pay run
 * lock first (an advisory lock, exclusive here), then the assignment rows of
 * the period in id order, `FOR NO KEY UPDATE` so that the foreign-key checks
 * of reviews, disputes, spot checks and rescores on them are not held up.
 * Closing locks no task row and no work clock. A write that sets a payable
 * date takes the pay run lock shared after its own rows (the exception to
 * "pay run lock first"); it never holds a row the close wants, see
 * docs/architecture.md, "Pay runs".
 *
 * The work is marked by the `UPDATE ... payRunId IS NULL` that also decides
 * what the lines hold: the lines are computed from exactly the rows marked,
 * so no work is in two runs and no run pays work it did not mark. The pay for
 * reviews and practice and the pay lines of the period are taken the same way, after the
 * work. Nobody's total is below zero in a run: what is missing is carried over
 * into the next period, by a line the close makes.
 */
export async function closePayRun(
  orgId: string,
  actorId: string,
  range: PayoutRange,
  note: string,
  now = new Date(),
): Promise<{ ok: true; runId: string; totalCents: number } | { ok: false; error: CloseRefusal }> {
  const period = periodBounds(range);
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pay-run:${orgId}`}))`;
      const runs = await tx.payRun.findMany({
        where: { orgId },
        select: { periodStart: true, periodEnd: true },
      });
      const refused = closeRefusal(
        period,
        now,
        runs.map((r) => ({ start: r.periodStart, end: r.periodEnd })),
      );
      if (refused) return { ok: false, error: refused } as const;

      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT a.id FROM "Assignment" a
        JOIN "Project" p ON p.id = a."projectId"
        WHERE p."orgId" = ${orgId}
          AND a.status IN ('SUBMITTED', 'RELEASED')
          AND a."payRunId" IS NULL
          AND a."payableAt" >= ${utc(period.start)} AND a."payableAt" < ${utc(period.end)}
        ORDER BY a.id
        FOR NO KEY UPDATE OF a`;
      const ids = locked.map((r) => r.id);
      const rows = await tx.assignment.findMany({
        where: { id: { in: ids } },
        select: {
          status: true,
          activeSeconds: true,
          rateCents: true,
          payMode: true,
          user: { select: { id: true, name: true, email: true } },
          project: { select: { id: true, name: true } },
        },
      });
      const work: PaidWork[] = rows.map((row) => {
        if (row.rateCents === null || row.payMode === null) {
          throw new Error('Payable work without a frozen rate');
        }
        return {
          userId: row.user.id,
          name: row.user.name,
          email: row.user.email,
          projectId: row.project.id,
          projectName: row.project.name,
          payMode: row.payMode,
          rateCents: row.rateCents,
          activeSeconds: row.activeSeconds,
          released: row.status === 'RELEASED',
        };
      });
      const extras = await lockExtras(tx, orgId, period);
      const statements = payStatements(
        computePayouts(work).lines,
        computePayouts(extras.reviews).lines,
        extras.lines.map(lineEntry),
        computePayouts(extras.practice).lines,
      );
      const totalCents = totalPaid(statements);
      const actor = await tx.user.findUniqueOrThrow({
        where: { id: actorId },
        select: { name: true },
      });
      const run = await tx.payRun.create({
        data: {
          orgId,
          periodStart: period.start,
          periodEnd: period.end,
          closedById: actorId,
          closedByName: actor.name,
          closedAt: now,
          totalCents,
          note,
          lines: {
            create: statements.flatMap((line) =>
              [
                ...line.projects.map((block) => ({ kind: 'WORK' as const, ...block })),
                ...line.reviews.map((block) => ({ kind: 'REVIEW' as const, ...block })),
                ...line.practice.map((block) => ({ kind: 'PRACTICE' as const, ...block })),
              ].map((block) => ({
                kind: block.kind,
                userId: line.userId,
                name: line.name,
                email: line.email,
                projectId: block.projectId,
                projectName: block.projectName,
                payMode: block.payMode,
                rateCents: block.rateCents,
                tasks: block.tasks,
                seconds: block.seconds,
                amountCents: block.amountCents,
              })),
            ),
          },
        },
      });
      if (ids.length > 0) {
        const marked = await tx.assignment.updateMany({
          where: { id: { in: ids }, payRunId: null },
          data: { payRunId: run.id },
        });
        // the rows are locked: nothing can have taken them in between
        if (marked.count !== ids.length) throw new Error('Pay run: work changed while closing');
      }
      await markExtras(tx, run.id, extras);
      await carryOver(tx, { ...run, range }, statements, now);
      const carriedCents = totalCarried(statements);
      await logActivity(tx, {
        orgId,
        actorId,
        action: 'payrun.closed',
        detail: {
          runId: run.id,
          from: range.from,
          to: range.to,
          totalCents,
          lines: statements.reduce(
            (sum, s) => sum + s.projects.length + s.reviews.length + s.practice.length,
            0,
          ),
          people: statements.length,
          ...(extras.lines.length > 0 ? { payLines: extras.lines.length } : {}),
          ...(carriedCents < 0 ? { carriedCents } : {}),
        },
        createdAt: now,
      });
      return { ok: true, runId: run.id, totalCents } as const;
    },
    { timeout: 30_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
}

type Extras = {
  reviews: Awaited<ReturnType<typeof reviewWork>>;
  reviewIds: string[];
  practice: Awaited<ReturnType<typeof practiceWork>>;
  practiceIds: string[];
  lines: PayLine[];
};

/**
 * Locks the pay for reviews, the pay for practice and the pay lines of the period that no run has,
 * each in id order, and reads them. Whoever writes one holds the pay run lock
 * shared, so nothing is on its way in while the close holds it.
 */
async function lockExtras(
  tx: Prisma.TransactionClient,
  orgId: string,
  period: { start: Date; end: Date },
): Promise<Extras> {
  const open = Prisma.sql`
    JOIN "Project" p ON p.id = r."projectId"
    WHERE p."orgId" = ${orgId}
      AND r."payRunId" IS NULL
      AND r."payableAt" >= ${utc(period.start)} AND r."payableAt" < ${utc(period.end)}
    ORDER BY r.id
    FOR UPDATE OF r`;
  const reviews = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT r.id FROM "ReviewPay" r ${open}`;
  const practice = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT r.id FROM "PracticePay" r ${open}`;
  const lines = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "PayLine"
    WHERE "orgId" = ${orgId}
      AND "payRunId" IS NULL
      AND "payableAt" >= ${utc(period.start)} AND "payableAt" < ${utc(period.end)}
    ORDER BY id
    FOR UPDATE`;
  const reviewIds = reviews.map((r) => r.id);
  const practiceIds = practice.map((r) => r.id);
  return {
    practiceIds,
    practice: await practiceWork(Prisma.sql`r.id = ANY(${practiceIds}::text[])`, tx),
    reviewIds,
    reviews: await reviewWork(Prisma.sql`r.id = ANY(${reviewIds}::text[])`, tx),
    lines: await tx.payLine.findMany({ where: { id: { in: lines.map((l) => l.id) } } }),
  };
}

/** Marks what `lockExtras` read with the run, as the work is marked. */
async function markExtras(tx: Prisma.TransactionClient, runId: string, extras: Extras) {
  const reviews = await tx.$executeRaw`
    UPDATE "ReviewPay" SET "payRunId" = ${runId}
    WHERE id = ANY(${extras.reviewIds}::text[]) AND "payRunId" IS NULL`;
  const practice = await tx.practicePay.updateMany({
    where: { id: { in: extras.practiceIds }, payRunId: null },
    data: { payRunId: runId },
  });
  const lines = await tx.payLine.updateMany({
    where: { id: { in: extras.lines.map((l) => l.id) }, payRunId: null },
    data: { payRunId: runId },
  });
  if (
    reviews !== extras.reviewIds.length ||
    practice.count !== extras.practiceIds.length ||
    lines.count !== extras.lines.length
  ) {
    throw new Error('Pay run: reviews, practice or pay lines changed while closing');
  }
}

/**
 * Carries every total below zero over into the next period: one line per
 * person that takes the rest off there, from the first moment after the run.
 * If a run has that day already, the trigger dates it to now. The people it is
 * about are told, with nothing about the amount.
 */
async function carryOver(
  tx: Prisma.TransactionClient,
  run: {
    id: string;
    orgId: string;
    periodEnd: Date;
    closedById: string;
    closedByName: string;
    range: PayoutRange;
  },
  statements: PayStatement[],
  now: Date,
) {
  const { from, to } = run.range;
  for (const person of statements.filter((s) => s.balanceCents < 0)) {
    const line = await tx.payLine.create({
      data: {
        orgId: run.orgId,
        kind: 'CARRY',
        userId: person.userId,
        userName: person.name,
        userEmail: person.email,
        amountCents: person.balanceCents,
        reason: `Carried over from ${from} to ${to}, which came out below zero`,
        day: run.periodEnd,
        requestKey: `carry:${run.id}:${person.userId}`,
        madeById: run.closedById,
        madeByName: run.closedByName,
        createdAt: now,
        state: 'COUNTS',
        payableAt: run.periodEnd,
        carriedFromRunId: run.id,
      },
    });
    await tellOwner(tx, line, {
      kind: 'pay.carried',
      link: `/earnings?${new URLSearchParams({ from, to }).toString()}`,
      detail: { from, to },
      createdAt: now,
    });
  }
}

/** The organisation's closed runs, the latest first. */
export function listPayRuns(orgId: string, take = 24) {
  return prisma.payRun.findMany({
    where: { orgId },
    orderBy: { periodStart: 'desc' },
    take,
    select: {
      id: true,
      periodStart: true,
      periodEnd: true,
      closedByName: true,
      closedAt: true,
      totalCents: true,
      note: true,
      _count: { select: { lines: true, payLines: true, carriedOut: true } },
    },
  });
}

/** A closed run with its lines, as they were copied; null for another organisation's. */
export function payRunWithLines(orgId: string, runId: string) {
  return prisma.payRun.findFirst({
    where: { id: runId, orgId },
    include: {
      lines: { orderBy: [{ name: 'asc' }, { projectName: 'asc' }, { rateCents: 'asc' }] },
    },
  });
}

const ROW_TYPES = { WORK: 'work', REVIEW: 'review', PRACTICE: 'practice' } as const;

/**
 * Everything in a closed run as the rows of its file. The blocks are the
 * copies made when it was closed; a pay line is its own copy, since it never
 * changes. The amounts add up to the total of the run. The blocks keep the
 * order they always had, and the lines of a person stand behind their blocks.
 */
export async function payRunRows(
  run: NonNullable<Awaited<ReturnType<typeof payRunWithLines>>>,
): Promise<PayRow[]> {
  const [lines, carried] = await Promise.all([
    prisma.payLine.findMany({
      where: { payRunId: run.id },
      orderBy: [{ userName: 'asc' }, { payableAt: 'asc' }, { id: 'asc' }],
    }),
    prisma.payLine.findMany({
      where: { carriedFromRunId: run.id },
      orderBy: [{ userName: 'asc' }, { id: 'asc' }],
      include: { carriedFrom: { select: { periodEnd: true } } },
    }),
  ]);
  const rows: PayRow[] = [
    ...run.lines.map((l) => ({
      ...l,
      type: ROW_TYPES[l.kind],
    })),
    ...[...lines.map(lineEntry), ...carried.map(carriedOutEntry)].map((e) => ({
      ...e,
      type: 'entry' as const,
    })),
  ];
  const place = new Map<string, number>();
  for (const { name } of rows) if (!place.has(name)) place.set(name, place.size);
  // a stable sort, so the rows of one name stay as they are
  return rows.sort((a, b) => place.get(a.name)! - place.get(b.name)!);
}
