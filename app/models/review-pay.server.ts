import type { Prisma, Review } from '@prisma/client';

import { can } from '~/lib/permissions';

/**
 * Writes what a review decision pays, in the transaction that stores the
 * decision. The caller holds the project row `FOR SHARE` (`lockStages`), so a
 * change of the rate that commits at the same moment is either waited for or
 * not seen, as for a submission. The decision has one row at most: its id is
 * unique here.
 *
 * Every decision of the review queue is one, in every stage: approved,
 * corrected, sent back, and returned to the stage before. It stays paid when a
 * dispute overturns it. Spot checks, quality audits, adjudication and settling
 * a dispute are not paid here: nobody but the reviewer says how many there
 * are, or a manager asks for them and can add a pay line.
 *
 * Whoever may set the rate is not paid by it, so decisions of admins and
 * project managers write nothing.
 */
export async function payForDecision(
  tx: Prisma.TransactionClient,
  review: Pick<Review, 'id' | 'reviewerId'>,
  projectId: string,
  now: Date,
): Promise<void> {
  const project = await tx.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { orgId: true, reviewRateCents: true },
  });
  if (project.reviewRateCents === null) return;
  const member = await tx.membership.findUnique({
    where: { orgId_userId: { orgId: project.orgId, userId: review.reviewerId } },
    select: { role: true },
  });
  if (!member || can(member.role, 'manageProjects')) return;
  await tx.reviewPay.create({
    data: {
      reviewId: review.id,
      projectId,
      userId: review.reviewerId,
      rateCents: project.reviewRateCents,
      payableAt: now,
    },
  });
}
