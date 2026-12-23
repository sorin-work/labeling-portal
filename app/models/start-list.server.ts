import { prisma } from '~/lib/db.server';

import { logActivity } from './activity.server';

/** The first steps of a new organisation, each ticked by what the database holds. */
export type StartListData = {
  people: boolean;
  project: boolean;
  import: boolean;
  /** where a file would go: the newest project that is not archived */
  into: { id: string; name: string } | null;
};

/** Null for an organisation that has none: put away, or not made at `/setup`. */
export async function startList(orgId: string): Promise<StartListData | null> {
  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: orgId },
    select: { startList: true },
  });
  if (!org.startList) return null;
  const [people, project, batch, into] = await Promise.all([
    prisma.membership.count({ where: { orgId } }),
    prisma.project.findFirst({ where: { orgId }, select: { id: true } }),
    prisma.batch.findFirst({ where: { project: { orgId } }, select: { id: true } }),
    prisma.project.findFirst({
      where: { orgId, status: { not: 'ARCHIVED' } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true },
    }),
  ]);
  return { people: people > 1, project: project !== null, import: batch !== null, into };
}

/** For every admin of the organisation, and for good. */
export async function putStartListAway(orgId: string, actorId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.organization.updateMany({
      where: { id: orgId, startList: true },
      data: { startList: false },
    });
    if (count > 0) await logActivity(tx, { orgId, actorId, action: 'org.start_list' });
  });
}
