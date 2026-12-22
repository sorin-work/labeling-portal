import { Prisma } from '@prisma/client';

import { ACCEPTED_STATUSES, UNDECIDED_STATUSES } from '~/domain/outcome';

/**
 * The questions of `domain/outcome.ts` as conditions for the database: is
 * this submission accepted, does it wait for a reviewer, may it still be
 * accepted. One place, so a query cannot answer them in its own way. The
 * fragments are about the assignment `a`.
 */

const statuses = (list: readonly string[]) =>
  Prisma.sql`(${Prisma.join(list.map((status) => Prisma.sql`${status}::"ReviewStatus"`))})`;

/** Handed in and accepted: it counts for its task and has a payable date. */
export const ACCEPTED_SQL = Prisma.sql`(a.status = 'SUBMITTED' AND a."reviewStatus" IN ${statuses(ACCEPTED_STATUSES)})`;

/** Handed in and waiting for a reviewer. */
export const WAITING_SQL = Prisma.sql`(a.status = 'SUBMITTED' AND a."reviewStatus" = 'PENDING')`;

/** Accepted without anybody having looked at it. */
export const UNSEEN_SQL = Prisma.sql`(a.status = 'SUBMITTED' AND a."reviewStatus" = 'NOT_REQUIRED')`;

/** Handed in, not accepted, and nothing says it will not be: waiting or sent back. */
export const UNDECIDED_SQL = Prisma.sql`(a.status = 'SUBMITTED' AND a."reviewStatus" IN ${statuses(UNDECIDED_STATUSES)})`;

export const ACCEPTED = {
  status: 'SUBMITTED',
  reviewStatus: { in: [...ACCEPTED_STATUSES] },
} satisfies Prisma.AssignmentWhereInput;

export const WAITING = {
  status: 'SUBMITTED',
  reviewStatus: 'PENDING',
} satisfies Prisma.AssignmentWhereInput;

/** Sent back to its annotator, who can revise it. */
export const SENT_BACK = {
  status: 'SUBMITTED',
  reviewStatus: 'SENT_BACK',
} satisfies Prisma.AssignmentWhereInput;

export const UNDECIDED = {
  status: 'SUBMITTED',
  reviewStatus: { in: [...UNDECIDED_STATUSES] },
} satisfies Prisma.AssignmentWhereInput;
