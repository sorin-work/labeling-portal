import type { ReviewStatus } from '@prisma/client';

import { isAccepted } from '~/domain/outcome';
import { round } from '~/domain/geometry';
import { prisma } from '~/lib/db.server';

import { SENT_BACK } from './review-state.server';

const DAY = 24 * 60 * 60 * 1000;

export type MyStats = {
  submitted: number;
  accepted: number;
  sentBack: number;
  acceptanceRate: number | null;
  goldAccuracy: number | null;
  hours: number;
};

/** An annotator's own numbers across all projects for the last `days` days. */
export async function myStats(userId: string, days = 30, now = new Date()): Promise<MyStats> {
  const since = new Date(now.getTime() - days * DAY);
  const where = { userId, status: 'SUBMITTED' as const, submittedAt: { gte: since } };
  const [byStatus, gold, time] = await Promise.all([
    prisma.assignment.groupBy({ by: ['reviewStatus'], where, _count: { _all: true } }),
    prisma.assignment.aggregate({
      // Retired gold tasks count for nobody. Projects that give no gold
      // feedback stay out too: this number moves right after a gold task, and
      // would tell the annotator which one it was.
      where: {
        ...where,
        goldScore: { not: null },
        task: { isGold: true, goldRetiredAt: null, project: { goldFeedback: true } },
      },
      _avg: { goldScore: true },
    }),
    prisma.assignment.aggregate({ where, _sum: { activeSeconds: true } }),
  ]);
  const count = (counts: (status: ReviewStatus | null) => boolean) =>
    byStatus.filter((g) => counts(g.reviewStatus)).reduce((s, g) => s + g._count._all, 0);
  const submitted = byStatus.reduce((s, g) => s + g._count._all, 0);
  const accepted = count(isAccepted);
  // work the annotator took back themselves was not sent back by anyone
  const takenBack = await prisma.assignment.count({
    where: { ...where, ...SENT_BACK, takenBackAt: { not: null } },
  });
  const sentBack = count((status) => status === 'SENT_BACK') - takenBack;
  const decided = accepted + sentBack;
  return {
    submitted,
    accepted,
    sentBack,
    acceptanceRate: decided ? round(accepted / decided, 4) : null,
    goldAccuracy: gold._avg.goldScore === null ? null : round(gold._avg.goldScore, 4),
    hours: round((time._sum.activeSeconds ?? 0) / 3600, 1),
  };
}

export type ReviewerStats = {
  reviews: number;
  sentBack: number;
  fixed: number;
  /** decisions a dispute overturned in the period; they are not in the other numbers */
  overturned: number;
  avgScore: number | null;
};

/** What a reviewer did in the last `days` days. Overturned decisions are counted apart. */
export async function reviewerStats(
  userId: string,
  days = 7,
  now = new Date(),
): Promise<ReviewerStats> {
  const since = new Date(now.getTime() - days * DAY);
  // spot checks decide nothing, so they are not among the decisions counted here
  const standing = {
    reviewerId: userId,
    createdAt: { gte: since },
    overturnedAt: null,
    spotCheck: false,
  };
  const groups = await prisma.review.groupBy({
    by: ['decision'],
    where: standing,
    _count: { _all: true },
  });
  const scores = await prisma.review.aggregate({
    where: { ...standing, qaScore: { not: null } },
    _avg: { qaScore: true },
  });
  const overturned = await prisma.review.count({
    where: { reviewerId: userId, overturnedAt: { gte: since } },
  });
  const count = (d: string) => groups.find((g) => g.decision === d)?._count._all ?? 0;
  return {
    reviews: groups.reduce((s, g) => s + g._count._all, 0),
    // to the annotator, or to the review stage before
    sentBack: count('SEND_BACK') + count('RETURN'),
    fixed: count('FIX'),
    overturned,
    avgScore: scores._avg.qaScore === null ? null : round(scores._avg.qaScore, 1),
  };
}
