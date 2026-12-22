import type { Project } from '@prisma/client';

import type { TokenRef } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';

import { logActivity } from './activity.server';
import { projectQuality } from './quality.server';

/**
 * Everybody who is on a project or has worked on it, with their row of the
 * quality page. Read through the API it is recorded like the download of that
 * table, unless `record` is false (a HEAD request gets no numbers).
 */
export async function projectPeople(
  project: Project,
  reader: { actorId: string; token: TokenRef; record: boolean },
) {
  const [members, { annotators }] = await Promise.all([
    prisma.projectMember.findMany({
      where: { projectId: project.id },
      select: { userId: true, tags: true, qualifiedAt: true },
    }),
    projectQuality(project),
  ]);
  const onIt = new Map(members.map((m) => [m.userId, m]));
  const numbers = new Map(annotators.map((a) => [a.userId, a]));
  const people = await prisma.user.findMany({
    where: { id: { in: [...new Set([...onIt.keys(), ...numbers.keys()])] } },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      memberships: { where: { orgId: project.orgId }, select: { role: true } },
    },
  });
  if (reader.record) {
    await logActivity(prisma, {
      orgId: project.orgId,
      projectId: project.id,
      actorId: reader.actorId,
      token: reader.token,
      action: 'export.quality',
      detail: { projectName: project.name },
    });
  }
  return people.map(({ id, name, memberships }) => ({
    userId: id,
    name,
    role: memberships[0]?.role ?? null,
    member: onIt.has(id),
    tags: onIt.get(id)?.tags ?? [],
    qualifiedAt: onIt.get(id)?.qualifiedAt ?? null,
    numbers: numbers.get(id) ?? null,
  }));
}
