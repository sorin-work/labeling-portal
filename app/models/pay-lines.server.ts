import { Prisma, type PayLine, type PrismaClient } from '@prisma/client';

import {
  approversOf,
  momentOf,
  needsSecondAdmin,
  type LineRefusal,
  type PayLineInput,
} from '~/domain/pay-lines';
import type { NotificationKind } from '~/domain/notifications';
import { currentMonth, toDay } from '~/lib/dates';
import { prisma } from '~/lib/db.server';
import { can, ROLES } from '~/lib/permissions';

import { logActivity } from './activity.server';
import { notify } from './notifications.server';

/**
 * Bonuses and corrections (docs/architecture.md, "Pay lines"). The rules are
 * checked here, whatever the page showed, and the ones that must never break
 * are constraints and triggers of the table as well.
 */

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * The organisation's pay run lock, shared: a close, which takes it alone,
 * waits for this write or is done before it. Taken before the line's row, and
 * after the organisation's.
 */
async function lockPayRunsShared(tx: Prisma.TransactionClient, orgId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${`pay-run:${orgId}`}))`;
}

export type Admin = { userId: string; name: string };

export async function adminsOf(orgId: string, db: Db = prisma): Promise<Admin[]> {
  const rows = await db.membership.findMany({
    where: { orgId, role: 'ADMIN' },
    orderBy: { user: { name: 'asc' } },
    select: { userId: true, user: { select: { name: true } } },
  });
  return rows.map((r) => ({ userId: r.userId, name: r.user.name }));
}

export type PayablePerson = { id: string; name: string; email: string; left: boolean };

/**
 * Whose pay a line can be about: the members who can earn something, and
 * people who left but were paid here, since a mistake can show up later.
 */
export async function payablePeople(
  orgId: string,
  only?: string,
  db: Db = prisma,
): Promise<PayablePerson[]> {
  const earning = ROLES.filter((role) => can(role, 'viewEarnings'));
  const withLines = await db.payLine.findMany({
    where: { orgId, ...(only ? { userId: only } : {}) },
    distinct: ['userId'],
    select: { userId: true },
  });
  const people = await db.user.findMany({
    where: {
      ...(only ? { id: only } : {}),
      OR: [
        { memberships: { some: { orgId, role: { in: earning } } } },
        {
          memberships: { none: { orgId } },
          OR: [
            { assignments: { some: { project: { orgId }, payableAt: { not: null } } } },
            { reviewPay: { some: { project: { orgId } } } },
            { practicePay: { some: { project: { orgId } } } },
            { id: { in: withLines.map((l) => l.userId) } },
          ],
        },
      ],
    },
    orderBy: [{ name: 'asc' }, { email: 'asc' }],
    select: {
      id: true,
      name: true,
      email: true,
      memberships: { where: { orgId }, select: { id: true } },
    },
  });
  return people.map(({ memberships, ...person }) => ({
    ...person,
    left: memberships.length === 0,
  }));
}

/** The earnings page of the month a moment is in. */
function earningsLink(at: Date): string {
  return `/earnings?${new URLSearchParams(currentMonth(at)).toString()}`;
}

/** Tells the person whose pay it is, if they can still open the page it leads to. */
export async function tellOwner(
  tx: Prisma.TransactionClient,
  line: Pick<PayLine, 'orgId' | 'userId' | 'projectName' | 'amountCents'>,
  about: {
    kind: NotificationKind;
    link: string;
    detail: Prisma.InputJsonObject;
    actorId?: string;
    createdAt: Date;
  },
) {
  const member = await tx.membership.findUnique({
    where: { orgId_userId: { orgId: line.orgId, userId: line.userId } },
    select: { role: true },
  });
  if (!member || !can(member.role, 'viewEarnings')) return;
  const { actorId, ...rest } = about;
  await notify(tx, [{ ...rest, userId: line.userId, orgId: line.orgId }], actorId);
}

/** The line counts: its person hears of it. No amount and no reason, the page has them. */
function tellItCounts(tx: Prisma.TransactionClient, line: PayLine, now: Date) {
  return tellOwner(tx, line, {
    kind: 'pay.line',
    link: earningsLink(line.payableAt ?? now),
    detail: {
      actorName: line.madeByName,
      adds: line.amountCents > 0,
      ...(line.projectName ? { projectName: line.projectName } : {}),
    },
    createdAt: now,
  });
}

/** What the trail keeps of a line. The reason stays with the line, which is kept as long. */
const lineDetail = (line: PayLine) => ({
  lineId: line.id,
  userId: line.userId,
  userName: line.userName,
  amountCents: line.amountCents,
  day: toDay(line.payableAt ?? line.day),
  ...(line.projectName ? { projectName: line.projectName } : {}),
});

type Refused = { ok: false; error: LineRefusal };
export type MadeLine = { ok: true; line: PayLine; repeated: boolean } | Refused;

/** The same form again: the line it made, or a refusal when it says something else now. */
function repeat(line: PayLine, input: PayLineInput): MadeLine {
  const same =
    line.kind === 'LINE' &&
    line.userId === input.userId &&
    line.amountCents === input.amountCents &&
    line.reason === input.reason &&
    line.projectId === input.projectId &&
    toDay(line.day) === input.day;
  return same ? { ok: true, line, repeated: true } : { ok: false, error: 'form_used' };
}

/**
 * Makes a line. It counts at once, or waits for a second admin when it is
 * over the organisation's amount; the amount is read under a lock on the
 * organisation, so a change of it is before or after, never in between.
 *
 * A line for a day of a closed run counts from now instead: the trigger that
 * decides it holds the pay run lock, so with a close at the same moment the
 * line is in that run or counts from now, never both and never neither.
 *
 * A form posted twice makes one line: its key is unique in the organisation,
 * and the second post is answered with the line the first one made.
 */
export async function makePayLine(
  orgId: string,
  actorId: string,
  input: PayLineInput,
  now = new Date(),
): Promise<MadeLine> {
  // apart from the keys a close makes for what it carries over
  const requestKey = `form:${input.requestKey}`;
  const earlier = () =>
    prisma.payLine.findUnique({ where: { orgId_requestKey: { orgId, requestKey } } });
  const made = await earlier();
  if (made) return repeat(made, input);
  try {
    return await prisma.$transaction(async (tx) => {
      const [org] = await tx.$queryRaw<Array<{ limit: number | null }>>`
        SELECT "payLineLimitCents" AS "limit" FROM "Organization" WHERE id = ${orgId} FOR SHARE`;
      await lockPayRunsShared(tx, orgId);
      const admins = await adminsOf(orgId, tx);
      const maker = admins.find((a) => a.userId === actorId);
      if (!maker) return { ok: false, error: 'not_admin' };
      if (input.userId === actorId) return { ok: false, error: 'own' };
      const [person] = await payablePeople(orgId, input.userId, tx);
      if (!person) return { ok: false, error: 'person' };
      const project = input.projectId
        ? await tx.project.findFirst({
            where: { id: input.projectId, orgId },
            select: { id: true, name: true },
          })
        : null;
      if (input.projectId && !project) return { ok: false, error: 'project' };

      const waits = needsSecondAdmin(input.amountCents, org.limit);
      const approvers = approversOf(admins, { madeById: actorId, userId: input.userId });
      if (waits && approvers.length === 0) return { ok: false, error: 'nobody' };

      const line = await tx.payLine.create({
        data: {
          orgId,
          userId: person.id,
          userName: person.name,
          userEmail: person.email,
          amountCents: input.amountCents,
          reason: input.reason,
          projectId: project?.id,
          projectName: project?.name,
          day: new Date(`${input.day}T00:00:00Z`),
          requestKey,
          madeById: actorId,
          madeByName: maker.name,
          createdAt: now,
          needsSecond: waits,
          state: waits ? 'WAITING' : 'COUNTS',
          payableAt: waits ? null : momentOf(input.day, now),
        },
      });
      await logActivity(tx, {
        orgId,
        projectId: project?.id,
        actorId,
        action: 'payline.made',
        detail: { ...lineDetail(line), waits },
        createdAt: now,
      });
      if (waits) {
        await notify(
          tx,
          approvers.map((a) => ({
            userId: a.userId,
            orgId,
            kind: 'pay.line_waiting' as const,
            link: '/payouts/lines',
            detail: { actorName: maker.name },
            createdAt: now,
          })),
          actorId,
        );
      } else {
        await tellItCounts(tx, line, now);
      }
      return { ok: true, line, repeated: false };
    });
  } catch (error) {
    // the same form at the same moment: the other post won
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const other = await earlier();
      if (other) return repeat(other, input);
    }
    throw error;
  }
}

export type LineDecision = 'approve' | 'decline' | 'withdraw';

/**
 * A second admin approves or declines a waiting line, or its maker withdraws
 * it. One conditional write on the line still waiting: of two people who act
 * at once, one gets through. An approved line counts from the day it was made
 * for, or from now when a run has closed that day since.
 */
export async function decidePayLine(
  orgId: string,
  actorId: string,
  lineId: string,
  decision: LineDecision,
  now = new Date(),
): Promise<{ ok: true; line: PayLine } | Refused> {
  return prisma.$transaction(async (tx) => {
    await lockPayRunsShared(tx, orgId);
    const actor = (await adminsOf(orgId, tx)).find((a) => a.userId === actorId);
    if (!actor) return { ok: false, error: 'not_admin' };
    const found = await tx.payLine.findFirst({ where: { id: lineId, orgId } });
    if (!found) return { ok: false, error: 'not_found' };
    if (decision === 'withdraw' && found.madeById !== actorId) {
      return { ok: false, error: 'not_maker' };
    }
    if (decision !== 'withdraw' && approversOf([actor], found).length === 0) {
      return { ok: false, error: 'own_decision' };
    }
    const states = { approve: 'COUNTS', decline: 'DECLINED', withdraw: 'WITHDRAWN' } as const;
    const [line] = await tx.payLine.updateManyAndReturn({
      where: { id: lineId, orgId, state: 'WAITING' },
      data: {
        state: states[decision],
        decidedById: actorId,
        decidedByName: actor.name,
        decidedAt: now,
        payableAt: decision === 'approve' ? momentOf(toDay(found.day), now) : null,
      },
    });
    if (!line) return { ok: false, error: 'not_waiting' };
    await logActivity(tx, {
      orgId,
      projectId: await stillThere(tx, line.projectId),
      actorId,
      action: 'payline.decided',
      detail: { ...lineDetail(line), decision },
      createdAt: now,
    });
    if (decision === 'approve') await tellItCounts(tx, line, now);
    // the one who made it is a colleague who may have left since
    const maker = await tx.membership.findUnique({
      where: { orgId_userId: { orgId, userId: line.madeById } },
      select: { userId: true },
    });
    if (maker) {
      await notify(
        tx,
        [
          {
            userId: maker.userId,
            orgId,
            kind: 'pay.line_decided',
            link: '/payouts/lines',
            detail: { actorName: actor.name, approved: decision === 'approve' },
            createdAt: now,
          },
        ],
        actorId,
      );
    }
    return { ok: true, line };
  });
}

/** A line keeps its project's id for good; an entry in the trail only points at one that exists. */
async function stillThere(tx: Prisma.TransactionClient, projectId: string | null) {
  if (projectId === null) return null;
  const project = await tx.project.findUnique({ where: { id: projectId }, select: { id: true } });
  return project?.id ?? null;
}

/** The lines and what runs carried over, the latest first. */
export function listPayLines(orgId: string, { skip, take }: { skip: number; take: number }) {
  return prisma.payLine.findMany({
    where: { orgId, state: { not: 'WAITING' } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    skip,
    take,
    include: { payRun: { select: { periodStart: true, periodEnd: true } } },
  });
}

export function countPayLines(orgId: string) {
  return prisma.payLine.count({ where: { orgId, state: { not: 'WAITING' } } });
}

/** The lines that wait for a second admin, the oldest first, with who may decide on each. */
export async function waitingPayLines(orgId: string) {
  const [lines, admins] = await Promise.all([
    prisma.payLine.findMany({
      where: { orgId, state: 'WAITING' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    adminsOf(orgId),
  ]);
  return lines.map((line) => ({ ...line, approvers: approversOf(admins, line) }));
}

export function countWaitingPayLines(orgId: string) {
  return prisma.payLine.count({ where: { orgId, state: 'WAITING' } });
}

/** A line to put right with another one, for the form. */
export function findPayLine(orgId: string, id: string) {
  return prisma.payLine.findFirst({ where: { id, orgId, kind: 'LINE', state: 'COUNTS' } });
}

export async function payLineLimit(orgId: string): Promise<number | null> {
  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: orgId },
    select: { payLineLimitCents: true },
  });
  return org.payLineLimitCents;
}

/**
 * Sets the amount from which a line needs a second admin; null is never. One
 * admin can do that alone, so the others are told, and lines that wait go on
 * waiting.
 */
export async function setPayLineLimit(
  orgId: string,
  actorId: string,
  limitCents: number | null,
  now = new Date(),
): Promise<{ changed: boolean }> {
  return prisma.$transaction(async (tx) => {
    const [before] = await tx.$queryRaw<Array<{ limit: number | null }>>`
      SELECT "payLineLimitCents" AS "limit" FROM "Organization" WHERE id = ${orgId}
      FOR NO KEY UPDATE`;
    if (before.limit === limitCents) return { changed: false };
    await tx.organization.update({
      where: { id: orgId },
      data: { payLineLimitCents: limitCents },
    });
    await logActivity(tx, {
      orgId,
      actorId,
      action: 'org.pay_line_limit',
      detail: { from: before.limit, to: limitCents },
      createdAt: now,
    });
    const admins = await adminsOf(orgId, tx);
    await notify(
      tx,
      admins.map((a) => ({
        userId: a.userId,
        orgId,
        kind: 'pay.limit' as const,
        link: '/payouts/lines',
        detail: { actorName: admins.find((x) => x.userId === actorId)?.name ?? 'Someone' },
        createdAt: now,
      })),
      actorId,
    );
    return { changed: true };
  });
}
