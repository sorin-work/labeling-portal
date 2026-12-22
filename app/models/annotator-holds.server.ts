import type { PersonAction } from '~/domain/automations';
import { prisma } from '~/lib/db.server';

import { logActivity } from './activity.server';

/**
 * What a manager decided about one person's work in a project, by accepting
 * a proposal of an automation: all of it goes to a reviewer, or they are given
 * no new tasks. Neither changes work that was handed in, its review or its
 * pay. The queue asks here.
 */

/** The projects among these that give the person no new tasks. */
export async function heldOffQueue(projectIds: string[], userId: string): Promise<Set<string>> {
  const rows = await prisma.annotatorHold.findMany({
    where: { userId, projectId: { in: projectIds }, offQueueAt: { not: null } },
    select: { projectId: true },
  });
  return new Set(rows.map((row) => row.projectId));
}

/** Whether everything the person hands in goes to a reviewer, whatever the project's share is. */
export async function reviewsAllOf(projectId: string, userId: string): Promise<boolean> {
  const hold = await prisma.annotatorHold.findUnique({
    where: { projectId_userId: { projectId, userId } },
    select: { reviewAllAt: true },
  });
  return hold?.reviewAllAt != null;
}

/** The column that holds each of the two, for the writes. */
export const HOLD_COLUMN = {
  review_all: 'reviewAllAt',
  take_off_queue: 'offQueueAt',
} as const satisfies Record<PersonAction, string>;

/** Everyone in the project a measure is in force for, by name. */
export async function listHolds(projectId: string) {
  const rows = await prisma.annotatorHold.findMany({
    where: {
      projectId,
      OR: [{ reviewAllAt: { not: null } }, { offQueueAt: { not: null } }],
    },
    include: { user: { select: { name: true } } },
    orderBy: { user: { name: 'asc' } },
  });
  return rows.map(({ userId, user, reviewAllAt, offQueueAt }) => ({
    userId,
    name: user.name,
    reviewAllAt,
    offQueueAt,
  }));
}

/** A manager ends one of the two. Work handed in meanwhile stays where it is. */
export async function endHold(
  project: { id: string; orgId: string },
  userId: string,
  kind: PersonAction,
  actorId: string,
  now = new Date(),
): Promise<boolean> {
  const column = HOLD_COLUMN[kind];
  return prisma.$transaction(async (tx) => {
    const ended = await tx.annotatorHold.updateMany({
      where: { projectId: project.id, userId, [column]: { not: null } },
      data: { [column]: null },
    });
    if (ended.count === 0) return false;
    const { name } = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { name: true },
    });
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'hold.ended',
      detail: { userId, userName: name, kind },
      createdAt: now,
    });
    return true;
  });
}
