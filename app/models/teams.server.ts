import { Prisma } from '@prisma/client';

import { prisma } from '~/lib/db.server';
import { can, ROLES } from '~/lib/permissions';

import { logActivity } from './activity.server';

/**
 * Teams of an organisation. Every function takes the organisation of the
 * signed-in person and touches nothing outside it: an id of another
 * organisation is "not found".
 */

const LABELERS = ROLES.filter((role) => can(role, 'annotate'));

/** A batch that still has ordinary tasks to do, and so still needs its audience. */
const UNFINISHED = {
  tasks: { some: { status: { not: 'COMPLETE' }, isGold: false, isQualification: false } },
} satisfies Prisma.BatchWhereInput;

export type TeamRefusal = { ok: false; error: string };
const NOT_FOUND: TeamRefusal = { ok: false, error: 'That team is not there any more.' };

export async function listTeams(orgId: string) {
  const teams = await prisma.team.findMany({
    where: { orgId },
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      members: {
        orderBy: { user: { name: 'asc' } },
        select: {
          user: {
            select: {
              id: true,
              name: true,
              memberships: { where: { orgId }, select: { role: true } },
            },
          },
        },
      },
      batches: {
        where: { batch: UNFINISHED },
        orderBy: { batch: { name: 'asc' } },
        select: {
          batch: {
            select: { id: true, name: true, project: { select: { id: true, name: true } } },
          },
        },
      },
    },
  });
  return teams.map((team) => ({
    id: team.id,
    name: team.name,
    members: team.members.map(({ user }) => ({
      id: user.id,
      name: user.name,
      // someone whose role changed stays in the team and gets no tasks
      labels: user.memberships.some((m) => can(m.role, 'annotate')),
    })),
    batches: team.batches.map(({ batch }) => batch),
  }));
}

/** Everyone in the organisation who labels, and so can be put in a team. */
export async function teamCandidates(orgId: string) {
  const rows = await prisma.membership.findMany({
    where: { orgId, role: { in: [...LABELERS] } },
    orderBy: { user: { name: 'asc' } },
    select: { user: { select: { id: true, name: true } } },
  });
  return rows.map((r) => r.user);
}

/** The names of the teams a person is in: all an annotator is told about teams. */
export async function teamNamesOf(orgId: string, userId: string): Promise<string[]> {
  const rows = await prisma.team.findMany({
    where: { orgId, members: { some: { userId } } },
    orderBy: { name: 'asc' },
    select: { name: true },
  });
  return rows.map((r) => r.name);
}

/** The teams a script names. A name that is not a team of the organisation stops the upload. */
export async function teamIdsByName(
  orgId: string,
  names: string[],
): Promise<{ ok: true; ids: string[] } | { ok: false; error: string }> {
  const ids = new Set<string>();
  for (const name of names) {
    const team = await prisma.team.findFirst({
      where: { orgId, name: { equals: name.trim(), mode: 'insensitive' } },
      select: { id: true },
    });
    if (!team) return { ok: false, error: `There is no team “${name}”.` };
    ids.add(team.id);
  }
  return { ok: true, ids: [...ids] };
}

/** "nurses" next to "Nurses" would be read as the same team. */
async function nameTaken(
  db: Prisma.TransactionClient,
  orgId: string,
  name: string,
  except?: string,
) {
  const other = await db.team.findFirst({
    where: {
      orgId,
      name: { equals: name, mode: 'insensitive' },
      ...(except ? { id: { not: except } } : {}),
    },
    select: { id: true },
  });
  return other !== null;
}

const taken = (name: string): TeamRefusal => ({
  ok: false,
  error: `There is a team “${name}” already.`,
});

const isDuplicate = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

export async function createTeam(
  orgId: string,
  actorId: string,
  name: string,
): Promise<{ ok: true; id: string } | TeamRefusal> {
  try {
    return await prisma.$transaction(async (tx) => {
      if (await nameTaken(tx, orgId, name)) return taken(name);
      const team = await tx.team.create({ data: { orgId, name } });
      await logActivity(tx, {
        orgId,
        actorId,
        action: 'team.created',
        detail: { teamId: team.id, name },
      });
      return { ok: true, id: team.id };
    });
  } catch (error) {
    // the button pressed twice, or two people at once
    if (isDuplicate(error)) return taken(name);
    throw error;
  }
}

/** The team's row, locked against a rename or a deletion at the same moment. */
async function lockTeam(tx: Prisma.TransactionClient, orgId: string, teamId: string) {
  const [team] = await tx.$queryRaw<Array<{ id: string; name: string }>>`
    SELECT id, name FROM "Team" WHERE id = ${teamId} AND "orgId" = ${orgId} FOR UPDATE`;
  return team ?? null;
}

export async function renameTeam(
  orgId: string,
  actorId: string,
  teamId: string,
  name: string,
): Promise<{ ok: true } | TeamRefusal> {
  try {
    return await prisma.$transaction(async (tx) => {
      const team = await lockTeam(tx, orgId, teamId);
      if (!team) return NOT_FOUND;
      if (team.name === name) return { ok: true };
      if (await nameTaken(tx, orgId, name, teamId)) return taken(name);
      await tx.team.update({ where: { id: teamId }, data: { name } });
      await logActivity(tx, {
        orgId,
        actorId,
        action: 'team.renamed',
        detail: { teamId, from: team.name, to: name },
      });
      return { ok: true };
    });
  } catch (error) {
    if (isDuplicate(error)) return taken(name);
    throw error;
  }
}

/**
 * Puts people in a team or takes them out. It counts from their next claim on:
 * a task they hold stays theirs. The memberships are held before the team, so
 * someone who is being removed from the organisation is either gone here or
 * taken out of the team by that removal (`removePerson`).
 */
export async function changeTeamMembers(
  orgId: string,
  actorId: string,
  teamId: string,
  change: { add?: string[]; remove?: string[] },
): Promise<{ ok: true; added: string[]; removed: string[] } | TeamRefusal> {
  const add = [...new Set(change.add ?? [])];
  const remove = [...new Set(change.remove ?? [])];
  return prisma.$transaction(async (tx) => {
    const people = await tx.$queryRaw<Array<{ id: string; name: string; labels: boolean }>>`
      SELECT u.id, u.name, m.role::text = ANY(${LABELERS}::text[]) AS labels
      FROM "Membership" m JOIN "User" u ON u.id = m."userId"
      WHERE m."orgId" = ${orgId} AND m."userId" = ANY(${[...add, ...remove]}::text[])
      ORDER BY m.id FOR KEY SHARE OF m`;
    const team = await lockTeam(tx, orgId, teamId);
    if (!team) return NOT_FOUND;
    const known = new Map(people.map((p) => [p.id, p]));
    if (add.some((id) => !known.has(id))) {
      return { ok: false, error: 'Someone you chose is not in this organisation.' };
    }
    const other = people.find((p) => add.includes(p.id) && !p.labels);
    if (other) {
      return { ok: false, error: `${other.name} does not label, so a team is no use to them.` };
    }
    const before = new Set(
      (await tx.teamMember.findMany({ where: { teamId }, select: { userId: true } })).map(
        (m) => m.userId,
      ),
    );
    const coming = people.filter((p) => add.includes(p.id) && !before.has(p.id));
    const going = people.filter((p) => remove.includes(p.id) && before.has(p.id));
    await tx.teamMember.createMany({ data: coming.map((p) => ({ teamId, userId: p.id })) });
    await tx.teamMember.deleteMany({
      where: { teamId, userId: { in: going.map((p) => p.id) } },
    });
    const [added, removed] = [coming, going].map((list) =>
      list.map((p) => p.name).sort((a, b) => a.localeCompare(b, 'en')),
    );
    if (added.length + removed.length > 0) {
      await logActivity(tx, {
        orgId,
        actorId,
        action: 'team.members',
        detail: { teamId, name: team.name, added, removed },
      });
    }
    return { ok: true, added, removed };
  });
}

/**
 * Deletes a team. Refused while a batch with work left is for it: that batch
 * would be for fewer people, or for nobody, without anyone having said so.
 */
export async function deleteTeam(
  orgId: string,
  actorId: string,
  teamId: string,
): Promise<{ ok: true; name: string } | TeamRefusal> {
  return prisma.$transaction(async (tx) => {
    // a batch that is being given to the team holds the row until it is saved
    const team = await lockTeam(tx, orgId, teamId);
    if (!team) return NOT_FOUND;
    const used = await tx.batch.findMany({
      where: { teams: { some: { teamId } }, ...UNFINISHED },
      orderBy: { name: 'asc' },
      select: { name: true, project: { select: { name: true } } },
      take: 4,
    });
    if (used.length > 0) {
      const names = used.slice(0, 3).map((b) => `“${b.name}” in ${b.project.name}`);
      return {
        ok: false,
        error: `Batches with work left are for this team: ${names.join(', ')}${used.length > 3 ? ' and more' : ''}. Say who they are for instead, then delete the team.`,
      };
    }
    const members = await tx.teamMember.count({ where: { teamId } });
    await tx.team.delete({ where: { id: teamId } });
    await logActivity(tx, {
      orgId,
      actorId,
      action: 'team.deleted',
      detail: { teamId, name: team.name, members },
    });
    return { ok: true, name: team.name };
  });
}
