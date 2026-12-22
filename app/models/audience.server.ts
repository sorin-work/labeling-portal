import { Prisma, type Project } from '@prisma/client';

import type { AudienceChoice, AudienceNames, Coverage } from '~/domain/audience';
import { prisma } from '~/lib/db.server';
import { can, ROLES } from '~/lib/permissions';

import { logActivity } from './activity.server';

type Tx = Prisma.TransactionClient;
type Db = typeof prisma | Tx;

/** Roles that label, and those of them that may work on a project without being on it. */
const LABELERS = ROLES.filter((role) => can(role, 'annotate'));
const EVERYWHERE = LABELERS.filter((role) => can(role, 'manageProjects'));

/**
 * SQL condition: batch `batch` (an alias of "Batch") is for the person. This
 * is the one place that says who a batch is for. `eligibleFor` in
 * `queue.server.ts` asks it for one person, which covers the claim and the
 * dashboard; `batchCoverage` asks it for everybody, so what managers read about
 * a batch is what the queue does.
 *
 * A batch for everyone, which is what most are, is decided on its own row. For
 * the others the database function `batch_names_person` looks for the person in
 * the batch's teams, tags and names (it is in the migration
 * `teams_and_batch_audience`, which says why it is a function). A batch whose
 * last team, tag and person are gone is for nobody.
 *
 * Only the pick asks. A claim that exists, work that was sent back and a
 * revision never look at the audience again: what was started is finished and
 * paid, whoever the batch is for by then.
 */
export function batchIsFor(batch: Prisma.Sql, userId: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(${batch}.audience = 'EVERYONE' OR batch_names_person(${batch}.id, ${userId}))`;
}

// Reading who a batch is for ------------------------------------------------------

export type BatchAudience = {
  names: AudienceNames;
  teamIds: string[];
  userIds: string[];
  /** equal for two batches that are for the same teams, tags and people */
  key: string;
};

/** Who each of the batches is for. Only those with an audience of their own are looked up. */
export async function audiencesOf(
  batches: Array<{ id: string; audience: 'EVERYONE' | 'CHOSEN' }>,
  db: Db = prisma,
): Promise<Map<string, BatchAudience>> {
  const everyone: BatchAudience = { names: null, teamIds: [], userIds: [], key: 'everyone' };
  const result = new Map(batches.map((b) => [b.id, everyone]));
  const chosen = batches.filter((b) => b.audience === 'CHOSEN').map((b) => b.id);
  if (chosen.length === 0) return result;
  const rows = await db.batch.findMany({
    where: { id: { in: chosen } },
    select: {
      id: true,
      audienceTags: true,
      teams: { select: { team: { select: { id: true, name: true } } } },
      people: { select: { user: { select: { id: true, name: true } } } },
    },
  });
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'en');
  for (const row of rows) {
    const teams = row.teams.map((t) => t.team).sort(byName);
    const people = row.people.map((p) => p.user).sort(byName);
    const teamIds = teams.map((t) => t.id);
    const userIds = people.map((p) => p.id);
    result.set(row.id, {
      names: {
        teams: teams.map((t) => t.name),
        tags: row.audienceTags,
        people: people.map((p) => p.name),
      },
      teamIds,
      userIds,
      key: audienceKey({ teamIds, tags: row.audienceTags, userIds }),
    });
  }
  return result;
}

function audienceKey(choice: { teamIds: string[]; tags: string[]; userIds: string[] }): string {
  return JSON.stringify([choice.teamIds, choice.tags, choice.userIds].map((l) => [...l].sort()));
}

/**
 * Whether the people each batch is for can finish it, for batches with open
 * ordinary tasks. Batches without any are left out.
 *
 * A task is stuck when it needs more answers than the people who can still
 * give one: those the batch is for who may work on the project, passed its
 * qualification test and have not done, skipped or claimed the task. Work of
 * people who have left counts as given. That is looked at task by task where
 * it can happen: in batches with an audience of their own, and in batches for
 * everyone when the project has fewer people than one of its tasks needs
 * answers.
 */
export async function batchCoverage(
  scope: { batchId: string } | { projectId: string } | { activeInOrg: string },
): Promise<Map<string, Coverage>> {
  const inScope =
    'batchId' in scope
      ? Prisma.sql`b.id = ${scope.batchId}`
      : 'projectId' in scope
        ? Prisma.sql`b."projectId" = ${scope.projectId}`
        : // a paused batch stands still because someone wants it to
          Prisma.sql`p."orgId" = ${scope.activeInOrg} AND p.status = 'ACTIVE' AND b."pausedAt" IS NULL`;
  const roles = (list: readonly string[]) =>
    Prisma.join(list.map((role) => Prisma.sql`${role}::"Role"`));
  const rows = await prisma.$queryRaw<Array<Coverage & { batchId: string }>>`
    WITH scope AS MATERIALIZED (
      SELECT b.id, b."projectId", b.audience, b."audienceTags",
             p."orgId", p.overlap, p."qualificationRequired", tasks.open, tasks.extra
      FROM "Batch" b
      JOIN "Project" p ON p.id = b."projectId"
      JOIN LATERAL (
        SELECT count(*)::int AS open, max(t."extraSlots") AS extra
        FROM "Task" t
        WHERE t."batchId" = b.id AND t.status = 'OPEN' AND NOT t."isGold" AND NOT t."isQualification"
      ) tasks ON tasks.open > 0
      WHERE ${inScope}
    ),
    people AS MATERIALIZED (
      SELECT b.id AS "batchId", m."userId",
             (m.role IN (${roles(EVERYWHERE)}) OR pm.id IS NOT NULL) AS "onProject",
             (NOT b."qualificationRequired" OR pm."qualifiedAt" IS NOT NULL) AS qualified
      FROM scope b
      JOIN "Membership" m ON m."orgId" = b."orgId" AND m.role IN (${roles(LABELERS)})
      LEFT JOIN "ProjectMember" pm ON pm."projectId" = b."projectId" AND pm."userId" = m."userId"
      WHERE ${batchIsFor(Prisma.sql`b`, Prisma.sql`m."userId"`)}
    ),
    counted AS MATERIALIZED (
      SELECT b.id, b.audience = 'EVERYONE' AS everyone, b.overlap, b.open, b.extra,
             count(people."userId")::int AS "inAudience",
             count(*) FILTER (WHERE people."onProject")::int AS "onProject",
             count(*) FILTER (WHERE people."onProject" AND people.qualified)::int AS able
      FROM scope b LEFT JOIN people ON people."batchId" = b.id
      GROUP BY b.id, b.audience, b.overlap, b.open, b.extra
    ),
    waiting AS (
      SELECT t.id, t."batchId", c.able, c.overlap + t."extraSlots" - t."takenSlots" AS missing
      FROM counted c
      JOIN "Task" t ON t."batchId" = c.id
      WHERE (NOT c.everyone OR c.able < c.overlap + c.extra)
        AND t.status = 'OPEN' AND NOT t."isGold" AND NOT t."isQualification"
        AND t."takenSlots" < c.overlap + t."extraSlots"
    ),
    stuck AS (
      SELECT "batchId", count(*)::int AS n
      FROM (
        SELECT w."batchId"
        FROM waiting w
        LEFT JOIN "Assignment" a ON a."taskId" = w.id AND a.status IN ('ACTIVE', 'SUBMITTED', 'SKIPPED')
        LEFT JOIN people ON people."batchId" = w."batchId" AND people."userId" = a."userId"
          AND people."onProject" AND people.qualified
        GROUP BY w.id, w."batchId", w.able, w.missing
        HAVING w.able - count(DISTINCT people."userId") < w.missing
      ) tasks
      GROUP BY "batchId"
    )
    SELECT c.id AS "batchId", c.everyone, c."inAudience", c."onProject", c.able, c.overlap, c.open,
           COALESCE(stuck.n, 0) AS stuck
    FROM counted c LEFT JOIN stuck ON stuck."batchId" = c.id`;
  return new Map(rows.map(({ batchId, ...coverage }) => [batchId, coverage]));
}

// Choosing who a batch is for -------------------------------------------------------

export type AudienceOptions = {
  teams: Array<{ id: string; name: string; people: number; onProject: number }>;
  tags: Array<{ tag: string; people: number }>;
  people: Array<{ id: string; name: string; onProject: boolean }>;
};

/**
 * What a manager can choose from: the organisation's teams, the tags in use on
 * the project, and the people on it who label. What the batch has already is
 * always in the list, also a tag nobody has any more or someone who left the
 * project, or saving the form would drop it without a word.
 */
export async function audienceOptions(
  project: Pick<Project, 'id' | 'orgId'>,
  current?: BatchAudience,
): Promise<AudienceOptions> {
  const [teams, members] = await Promise.all([
    prisma.team.findMany({
      where: { orgId: project.orgId },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, members: { select: { userId: true } } },
    }),
    prisma.projectMember.findMany({
      where: { projectId: project.id },
      orderBy: { user: { name: 'asc' } },
      select: {
        userId: true,
        tags: true,
        user: {
          select: {
            name: true,
            memberships: { where: { orgId: project.orgId }, select: { role: true } },
          },
        },
      },
    }),
  ]);
  const labelers = members.filter((m) => m.user.memberships.some((s) => can(s.role, 'annotate')));
  const here = new Set(labelers.map((m) => m.userId));
  const tags = new Map((current?.names?.tags ?? []).map((tag) => [tag, 0]));
  for (const member of labelers) {
    for (const tag of member.tags) tags.set(tag, (tags.get(tag) ?? 0) + 1);
  }
  const left = (current?.userIds ?? []).map((id, i) => ({
    id,
    name: current?.names?.people[i] ?? '',
    onProject: false,
  }));
  return {
    teams: teams.map((t) => ({
      id: t.id,
      name: t.name,
      people: t.members.length,
      onProject: t.members.filter((m) => here.has(m.userId)).length,
    })),
    tags: [...tags]
      .map(([tag, people]) => ({ tag, people }))
      .sort((a, b) => a.tag.localeCompare(b.tag, 'en')),
    people: [
      ...labelers.map((m) => ({ id: m.userId, name: m.user.name, onProject: true })),
      ...left.filter((p) => !here.has(p.id)),
    ],
  };
}

export type ResolvedAudience = {
  choice: AudienceChoice;
  names: AudienceNames;
  key: string;
};

/**
 * Looks up what was chosen and holds it: the teams have to be the
 * organisation's, the people have to be able to work on the project (or be
 * named on the batch already). An id of another organisation reads like one
 * that is gone. The locks last until the transaction ends, so a team that is
 * being deleted, or a person who is being removed, is seen or waits. They are
 * taken before anything is written: memberships, then teams, by id.
 */
export async function resolveAudience(
  tx: Tx,
  project: Pick<Project, 'id' | 'orgId'>,
  choice: AudienceChoice,
  alreadyNamed: string[] = [],
): Promise<{ ok: true; audience: ResolvedAudience } | { ok: false; error: string }> {
  if (choice === null) {
    return { ok: true, audience: { choice, names: null, key: 'everyone' } };
  }
  const people = await tx.$queryRaw<Array<{ id: string; name: string; may: boolean }>>`
    SELECT u.id, u.name,
           (m.role::text = ANY(${LABELERS}::text[]) AND (
             m.role::text = ANY(${EVERYWHERE}::text[]) OR EXISTS (
               SELECT 1 FROM "ProjectMember" pm
               WHERE pm."projectId" = ${project.id} AND pm."userId" = u.id))) AS may
    FROM "Membership" m JOIN "User" u ON u.id = m."userId"
    WHERE m."orgId" = ${project.orgId} AND m."userId" = ANY(${choice.userIds}::text[])
    ORDER BY m.id FOR KEY SHARE OF m`;
  const usable = people.filter((p) => p.may || alreadyNamed.includes(p.id));
  if (usable.length < new Set(choice.userIds).size) {
    return {
      ok: false,
      error: 'Someone you chose cannot work on this project. Add them to it first.',
    };
  }
  const teams = await tx.$queryRaw<Array<{ id: string; name: string }>>`
    SELECT id, name FROM "Team"
    WHERE "orgId" = ${project.orgId} AND id = ANY(${choice.teamIds}::text[])
    ORDER BY id FOR KEY SHARE`;
  if (teams.length < new Set(choice.teamIds).size) {
    return { ok: false, error: 'A team you chose is not there any more. Choose again.' };
  }
  const sorted = (rows: Array<{ name: string }>) =>
    rows.map((r) => r.name).sort((a, b) => a.localeCompare(b, 'en'));
  return {
    ok: true,
    audience: {
      choice,
      names: { teams: sorted(teams), tags: choice.tags, people: sorted(usable) },
      key: audienceKey(choice),
    },
  };
}

/** Writes who the batch is for, in place of what it was. */
export async function writeAudience(tx: Tx, batchId: string, choice: AudienceChoice) {
  await tx.batchTeam.deleteMany({ where: { batchId } });
  await tx.batchPerson.deleteMany({ where: { batchId } });
  await tx.batch.update({
    where: { id: batchId },
    data: {
      audience: choice === null ? 'EVERYONE' : 'CHOSEN',
      audienceTags: choice?.tags ?? [],
    },
  });
  if (!choice) return;
  await tx.batchTeam.createMany({ data: choice.teamIds.map((teamId) => ({ batchId, teamId })) });
  await tx.batchPerson.createMany({ data: choice.userIds.map((userId) => ({ batchId, userId })) });
}

export type SetAudienceResult =
  | { ok: true; names: AudienceNames }
  | { ok: false; error: 'not_found' | 'unchanged' }
  | { ok: false; error: 'refused'; message: string };

/**
 * Changes who a batch is for, from the next claim on. Tasks someone has claimed
 * stay theirs to finish, and nothing about finished work changes.
 */
export async function setBatchAudience(
  project: Pick<Project, 'id' | 'orgId'>,
  batchId: string,
  actorId: string,
  choice: AudienceChoice,
  now = new Date(),
): Promise<SetAudienceResult> {
  return prisma.$transaction(async (tx): Promise<SetAudienceResult> => {
    // two managers saving at once are recorded one after the other
    await tx.$queryRaw`
      SELECT id FROM "Batch" WHERE id = ${batchId} AND "projectId" = ${project.id}
      FOR NO KEY UPDATE`;
    const batch = await tx.batch.findFirst({ where: { id: batchId, projectId: project.id } });
    if (!batch) return { ok: false, error: 'not_found' };
    if (choice && (await tx.task.count({ where: { batchId, isQualification: true } })) > 0) {
      return { ok: false, error: 'refused', message: QUALIFICATION_FOR_ALL };
    }
    const before = (await audiencesOf([batch], tx)).get(batchId)!;
    const resolved = await resolveAudience(tx, project, choice, before.userIds);
    if (!resolved.ok) return { ok: false, error: 'refused', message: resolved.error };
    const { audience } = resolved;
    if (audience.key === before.key) return { ok: false, error: 'unchanged' };
    await writeAudience(tx, batchId, choice);
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'batch.audience',
      detail: { batchId, name: batch.name, from: before.names, to: audience.names },
      createdAt: now,
    });
    return { ok: true, names: audience.names };
  });
}

export const QUALIFICATION_FOR_ALL =
  'The qualification test is for everyone who wants to work on the project.';

// Tags of the people on a project -----------------------------------------------------

/**
 * Sets the tags someone has on a project. They count from that person's next
 * claim on. The person must be on the project; the entry in the audit trail
 * holds the tags before and after.
 */
export async function setMemberTags(
  project: Pick<Project, 'id' | 'orgId'>,
  userId: string,
  tags: string[],
  actorId: string,
): Promise<{ ok: true; changed: boolean; name: string } | { ok: false; error: 'not_found' }> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT id FROM "ProjectMember"
      WHERE "projectId" = ${project.id} AND "userId" = ${userId} FOR NO KEY UPDATE`;
    const member = await tx.projectMember.findUnique({
      where: { projectId_userId: { projectId: project.id, userId } },
      include: { user: { select: { name: true } } },
    });
    if (!member) return { ok: false, error: 'not_found' };
    const { name } = member.user;
    if (JSON.stringify(member.tags) === JSON.stringify(tags)) {
      return { ok: true, changed: false, name };
    }
    await tx.projectMember.update({ where: { id: member.id }, data: { tags } });
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'member.tags',
      detail: { userId, userName: name, from: member.tags, to: tags },
    });
    return { ok: true, changed: true, name };
  });
}
