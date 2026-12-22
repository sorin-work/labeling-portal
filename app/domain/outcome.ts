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

/**
 * The answer that counts for a submission: the most recent reviewer correction
 * that still stands if there is one, otherwise what the annotator submitted.
 * Spot checks are review rows too, but they never correct (no FIX), so they
 * never change what this returns.
 */
export function finalAnswer<T = unknown>(answer: unknown, reviews: ReviewLike[]): T {
  const fixes = standingReviews(reviews)
    .filter((r) => r.decision === 'FIX' && r.correctedAnswer != null)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  return (fixes[0]?.correctedAnswer ?? answer) as T;
}
