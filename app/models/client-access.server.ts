import { createHash } from 'node:crypto';

import type { Prisma, Project } from '@prisma/client';

import { clientLabel, type AliasKind } from '~/domain/client-access';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { forbidden, notFound } from '~/lib/http';
import { can, type Capability } from '~/lib/permissions';

import { logActivity } from './activity.server';

/**
 * Who the clients of a project are, what they may open, and what other people
 * are called to them. A client is on a project through `ProjectClient`, never
 * through `ProjectMember`, so no query about the people who work on it can
 * return one, and `requireProject` finds no project for them.
 */

type Db = typeof prisma | Prisma.TransactionClient;

/** As for the people who work on a project: a draft is not theirs yet, an archived one is over. */
const OPEN_TO_CLIENTS = ['ACTIVE', 'PAUSED'] as const;

/** The projects a client was added to; none for anybody else. */
export function clientProjectsWhere(current: CurrentUser): Prisma.ProjectWhereInput {
  const orgId = current.membership.orgId;
  if (!can(current.membership.role, 'followProjects')) return { orgId, id: { in: [] } };
  return {
    orgId,
    status: { in: [...OPEN_TO_CLIENTS] },
    clients: { some: { userId: current.user.id } },
  };
}

/**
 * A project for a page of a client. What they were not added to answers 404,
 * the same as what does not exist, whoever asks: these pages are for clients,
 * managers have their own.
 */
export async function requireClientProject(
  current: CurrentUser,
  projectId: string,
  capability: Capability = 'followProjects',
): Promise<Project> {
  const project = await prisma.project.findFirst({
    where: { AND: [{ id: projectId }, clientProjectsWhere(current)] },
  });
  if (!project) throw notFound('Project not found');
  if (!can(current.membership.role, capability)) throw forbidden();
  return project;
}

/**
 * The tasks a client is ever told about. Gold and qualification tasks are in
 * no list, count or file of theirs, and nothing says that there are any.
 */
export const CLIENT_TASKS = {
  isGold: false,
  isQualification: false,
} as const satisfies Prisma.TaskWhereInput;

/** Those with a result they can look at. */
export const FINISHED_TASKS = {
  ...CLIENT_TASKS,
  status: 'COMPLETE',
} as const satisfies Prisma.TaskWhereInput;

/** The people to tell when something is there for the clients of a project. */
export async function clientsToTell(db: Db, projectId: string): Promise<string[]> {
  const project = await db.project.findFirst({
    where: { id: projectId, status: { in: [...OPEN_TO_CLIENTS] } },
    select: { orgId: true, clients: { select: { userId: true } } },
  });
  if (!project || project.clients.length === 0) return [];
  const members = await db.membership.findMany({
    where: {
      orgId: project.orgId,
      role: 'CLIENT',
      userId: { in: project.clients.map((c) => c.userId) },
    },
    select: { userId: true },
  });
  return members.map((m) => m.userId);
}

export async function hasClients(db: Db, projectId: string): Promise<boolean> {
  return (await db.projectClient.count({ where: { projectId } })) > 0;
}

// ---------- what people are called ----------

export type ClientNames = (kind: AliasKind, userId: string) => string;

const key = (kind: AliasKind, userId: string) => `${kind}:${userId}`;

/**
 * What the clients of a project read in place of names: "Annotator 2" for
 * someone who labeled, "Reviewer 1" for someone who reviewed or wrote as a
 * reviewer or manager. A number is given the first time it is needed and
 * stays, so it is the same on every page, in every file and next month. It
 * follows no order a client could read something into.
 */
export async function clientNames(
  projectId: string,
  wanted: Partial<Record<AliasKind, readonly string[]>>,
): Promise<ClientNames> {
  const kinds: AliasKind[] = ['ANNOTATOR', 'REVIEWER'];
  const pairs = kinds.flatMap((kind) =>
    [...new Set(wanted[kind] ?? [])].map((userId) => ({ kind, userId })),
  );
  const labels = new Map<string, string>();
  const read = async (db: Db) => {
    const rows = await db.clientAlias.findMany({
      where: {
        projectId,
        OR: kinds.map((kind) => ({ kind, userId: { in: [...new Set(wanted[kind] ?? [])] } })),
      },
    });
    for (const { kind, userId, number } of rows) {
      if (userId) labels.set(key(kind, userId), clientLabel(kind, number));
    }
  };
  const missing = () => pairs.filter((p) => !labels.has(key(p.kind, p.userId)));
  if (pairs.length > 0) await read(prisma);
  if (missing().length > 0) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`client-alias:${projectId}`}))`;
      await read(tx);
      for (const kind of kinds) {
        const last = await tx.clientAlias.aggregate({
          where: { projectId, kind },
          _max: { number: true },
        });
        const first = (last._max.number ?? 0) + 1;
        const scramble = (userId: string) =>
          createHash('sha256').update(`${projectId}:${userId}`).digest('hex');
        const fresh = missing()
          .filter((p) => p.kind === kind)
          .map((p) => p.userId)
          .sort((a, b) => scramble(a).localeCompare(scramble(b)));
        await tx.clientAlias.createMany({
          data: fresh.map((userId, i) => ({ projectId, userId, kind, number: first + i })),
        });
      }
      await read(tx);
    });
  }
  return (kind, userId) => labels.get(key(kind, userId)) ?? 'Someone';
}

// ---------- who the clients are, for the managers of the project ----------

/** The clients of a project and those of the organisation who are not on it. */
export async function clientSettings(project: Project) {
  const [on, all] = await Promise.all([
    prisma.projectClient.findMany({ where: { projectId: project.id }, select: { userId: true } }),
    prisma.membership.findMany({
      where: { orgId: project.orgId, role: 'CLIENT' },
      orderBy: { user: { name: 'asc' } },
      select: { user: { select: { id: true, name: true, email: true } } },
    }),
  ]);
  const here = new Set(on.map((c) => c.userId));
  const people = all.map((m) => m.user);
  return {
    /** drafts and archived projects are not shown to them */
    open: (OPEN_TO_CLIENTS as readonly string[]).includes(project.status),
    mayExport: project.clientsMayExport,
    clients: people.filter((p) => here.has(p.id)),
    candidates: people.filter((p) => !here.has(p.id)),
  };
}

export type ClientSettings = Awaited<ReturnType<typeof clientSettings>>;

/** Adds a client of the organisation to a project. Doing it twice changes nothing. */
export async function addClient(
  project: Pick<Project, 'id' | 'orgId'>,
  userId: string,
  actorId: string,
): Promise<{ ok: boolean }> {
  return prisma.$transaction(async (tx) => {
    // held, so that their role cannot change before they are on the project
    await tx.$queryRaw`
      SELECT id FROM "Membership" WHERE "orgId" = ${project.orgId} AND "userId" = ${userId} FOR SHARE`;
    const member = await tx.membership.findFirst({
      where: { orgId: project.orgId, userId, role: 'CLIENT' },
      select: { user: { select: { name: true } } },
    });
    if (!member) return { ok: false };
    const added = await tx.projectClient.createMany({
      data: [{ projectId: project.id, userId }],
      skipDuplicates: true,
    });
    if (added.count > 0) {
      await logActivity(tx, {
        orgId: project.orgId,
        projectId: project.id,
        actorId,
        action: 'client.added',
        detail: { userId, userName: member.user.name },
      });
    }
    return { ok: true };
  });
}

export async function removeClient(
  project: Pick<Project, 'id' | 'orgId'>,
  userId: string,
  actorId: string,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const removed = await tx.projectClient.deleteMany({
      where: { projectId: project.id, userId },
    });
    if (removed.count === 0) return;
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true } });
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'client.removed',
      detail: { userId, userName: user.name },
    });
  });
}

/** Whether the clients of a project may download its finished labels. */
export async function setClientsMayExport(
  project: Pick<Project, 'id' | 'orgId'>,
  allowed: boolean,
  actorId: string,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const changed = await tx.project.updateMany({
      where: { id: project.id, clientsMayExport: !allowed },
      data: { clientsMayExport: allowed },
    });
    if (changed.count === 0) return;
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'client.export',
      detail: { allowed },
    });
  });
}

/**
 * Why someone cannot become a client of the organisation: whoever labeled or
 * reviewed in it knows the people, the gold tasks and the pay that clients
 * are not told about, and has work of their own there.
 */
export async function clientRoleRefusal(
  db: Db,
  orgId: string,
  userId: string,
): Promise<string | null> {
  const worked =
    (await db.assignment.count({ where: { userId, project: { orgId } }, take: 1 })) +
    (await db.review.count({
      where: { reviewerId: userId, assignment: { project: { orgId } } },
      take: 1,
    }));
  return worked > 0
    ? 'This person has labeled or reviewed here, and clients must not know who does. Give the client an account of their own.'
    : null;
}
