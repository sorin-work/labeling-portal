import type { ReviewStatus } from '@prisma/client';

/** Review states that count a submission as finished work. */
export const ACCEPTED_STATUSES: readonly ReviewStatus[] = ['APPROVED', 'FIXED', 'NOT_REQUIRED'];

/** Review states of work that may still be accepted: a reviewer or its annotator has it. */
export const UNDECIDED_STATUSES: readonly ReviewStatus[] = ['PENDING', 'SENT_BACK'];

/**
 * The questions every part of the app asks about a submission are answered
 * here and in `models/review-state.server.ts`, which has the same answers as
 * conditions for the database. Nothing else compares review states to find out
 * whether work counts, waits or can be revised.
 */
export function isAccepted(status: ReviewStatus | null | undefined): boolean {
  return status != null && ACCEPTED_STATUSES.includes(status);
}

/** Waiting for a reviewer, whichever review it is waiting for. */
export function isWaitingForReview(status: string | null | undefined): boolean {
  return status === 'PENDING';
}

/** Accepted without anybody having looked at it: no review was asked for. */
export function isAcceptedUnseen(status: string | null | undefined): boolean {
  return status === 'NOT_REQUIRED';
}

type Overturnable = { overturnedAt?: Date | string | null };

/** The decisions that still count. One that a dispute overturned does not. */
export function standingReviews<R extends Overturnable>(reviews: R[]): R[] {
  return reviews.filter((r) => r.overturnedAt == null);
}

type ReviewLike = Overturnable & {
  decision: string;
  correctedAnswer: unknown;
  createdAt: Date | string;
};

const at = (review: { createdAt: Date | string }) => new Date(review.createdAt).getTime();
const newestFirst = (a: { createdAt: Date | string }, b: { createdAt: Date | string }) =>
  at(b) - at(a);

/**
 * The reviewer's correction that counts for a submission: the most recent one
 * that still stands. With several review stages a correction can be followed
 * by a send-back to the annotator, who then hands in a new answer; a
 * correction of the answer before it counts no more.
 */
export function standingFix<R extends ReviewLike>(reviews: R[]): R | null {
  const standing = standingReviews(reviews).sort(newestFirst);
  const fix = standing.find((r) => r.decision === 'FIX' && r.correctedAnswer != null);
  if (!fix) return null;
  return standing.some((r) => r.decision === 'SEND_BACK' && at(r) > at(fix)) ? null : fix;
}

/**
 * The answer that counts for a submission: the reviewer's correction that
 * stands (`standingFix`) if there is one, otherwise what the annotator
 * submitted. While work goes through several review stages this is also what
 * the next stage looks at. Spot checks are review rows too, but they never
 * correct (no FIX), so they never change what this returns.
 */
export function finalAnswer<T = unknown>(answer: unknown, reviews: ReviewLike[]): T {
  return (standingFix(reviews)?.correctedAnswer ?? answer) as T;
}

/**
 * The review that says how a submission stands with its annotator: what they
 * are shown and what they can dispute. That is the latest decision, but with
 * several review stages what one stage tells another stays between them:
 *
 * - corrected work: the correction, also when a later stage approved it;
 * - work a dispute was decided on in the annotator's favour: the decision
 *   that was overturned, unless their work was sent back again after it;
 * - work on its way through the stages: the send-back it came back from, and
 *   nothing of what the stages said since;
 * - never the note that went back to the stage before (`RETURN`).
 */
export function decidingReview<
  R extends Overturnable & { decision: string; createdAt: Date | string },
>(reviewStatus: string | null, reviews: R[]): R | undefined {
  const newest = reviews.filter((r) => r.decision !== 'RETURN').sort(newestFirst);
  if (isWaitingForReview(reviewStatus)) return newest.find((r) => r.decision === 'SEND_BACK');
  if (reviewStatus === 'SENT_BACK') return newest.at(0);
  if (reviewStatus === 'FIXED') {
    return standingReviews(newest).find((r) => r.decision === 'FIX') ?? newest.at(0);
  }
  const settled = newest.find((r) => r.overturnedAt != null || r.decision === 'SEND_BACK');
  return settled?.overturnedAt != null ? settled : newest.at(0);
}

/**
 * The decisions that count in an annotator's numbers (approval rate, sent
 * back, corrected), each once. Every decision of a project with one review
 * counts, as it always did. With several stages the ones on the same version
 * of an answer are one outcome: sent back if any stage sent it back, else
 * corrected if one corrected it, else approved. A return to the stage before
 * is about that stage's review and not counted.
 */
export function countedDecisions<
  R extends Overturnable & {
    decision: string;
    createdAt: Date | string;
    stage?: string | null;
    spotCheck?: boolean;
  },
>(reviews: R[]): R[] {
  const counted: R[] = [];
  let round: R[] = [];
  const close = () => {
    const outcome = round.filter((r) => r.decision === 'FIX').at(-1) ?? round.at(-1);
    if (outcome) counted.push(outcome);
    round = [];
  };
  const inOrder = standingReviews(reviews)
    .filter((r) => !r.spotCheck && r.decision !== 'RETURN')
    .sort((a, b) => at(a) - at(b));
  for (const review of inOrder) {
    if (review.stage == null) {
      close();
      counted.push(review);
    } else if (review.decision === 'SEND_BACK') {
      round = [];
      counted.push(review);
    } else round.push(review);
  }
  close();
  return counted;
}
