import { randomBytes } from 'node:crypto';

import type { Role } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '~/lib/db.server';
import { hashPassword, MIN_PASSWORD_LENGTH } from '~/lib/password.server';
import { ROLES } from '~/lib/permissions';
import { refuseInDemo } from '~/lib/public-demo.server';

import { logActivity } from './activity.server';
import { clientRoleRefusal } from './client-access.server';
import { mayInvite, queueInvite, TOO_MANY_INVITES } from './mail.server';

export const newPersonSchema = z.object({
  name: z.string().trim().min(2, 'Enter a name').max(100),
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  role: z.enum(ROLES),
  password: z
    .string()
    .min(MIN_PASSWORD_LENGTH, `Passwords need at least ${MIN_PASSWORD_LENGTH} characters`),
});

/** The form for someone who is invited by mail and chooses the password. */
export const invitedPersonSchema = newPersonSchema.omit({ password: true });

export function listPeople(orgId: string) {
  return prisma.membership.findMany({
    where: { orgId },
    orderBy: [{ role: 'asc' }, { user: { name: 'asc' } }],
    include: {
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          createdAt: true,
          totpEnabledAt: true,
          sessionVersion: true,
          invitePending: true,
        },
      },
    },
  });
}

/**
 * Adds someone to the organisation, creating their account when it does not
 * exist yet. The entry in the audit trail names the person and the role,
 * nothing about the password. Without a password they are invited by mail,
 * queued in the same transaction: a new account then has one that nobody
 * knows until its owner sets their own with the link.
 */
export async function addPerson(
  orgId: string,
  actorId: string,
  input: z.infer<typeof invitedPersonSchema> & { password?: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  refuseInDemo('people');
  const existing = await prisma.user.findUnique({
    where: { email: input.email },
    include: { memberships: { where: { orgId } } },
  });
  if (existing?.memberships.length) {
    return { ok: false, error: 'That person is already in this organisation.' };
  }
  if (existing && input.role === 'CLIENT') {
    // someone who was in the organisation before and worked here
    const refused = await clientRoleRefusal(prisma, orgId, existing.id);
    if (refused) return { ok: false, error: refused };
  }
  const invited = input.password === undefined;
  if (invited && !(await mayInvite(input.email))) return { ok: false, error: TOO_MANY_INVITES };
  // hashed before the transaction, which should not wait for it
  const passwordHash = existing
    ? null
    : await hashPassword(input.password ?? randomBytes(32).toString('base64url'));
  await prisma.$transaction(async (tx) => {
    const user = existing
      ? existing
      : await tx.user.create({
          data: {
            email: input.email,
            name: input.name,
            passwordHash: passwordHash!,
            invitePending: invited,
          },
        });
    await tx.membership.create({ data: { orgId, userId: user.id, role: input.role } });
    await logActivity(tx, {
      orgId,
      actorId,
      action: 'person.added',
      detail: {
        userId: user.id,
        userName: user.name,
        role: input.role,
        newAccount: !existing,
        ...(invited ? { invited } : {}),
      },
    });
    if (invited) await queueInvite(tx, orgId, user.id);
  });
  return { ok: true };
}

/** Admins cannot demote or remove themselves, so an org always keeps an admin. */
export async function changeRole(orgId: string, actorId: string, userId: string, role: Role) {
  refuseInDemo('people');
  if (actorId === userId) return { ok: false as const, error: 'You cannot change your own role.' };
  return prisma.$transaction(async (tx) => {
    const member = await tx.membership.findUnique({
      where: { orgId_userId: { orgId, userId } },
      include: { user: { select: { name: true } } },
    });
    if (!member) return { ok: false as const, error: 'Person not found.' };
    if (member.role === role) return { ok: true as const };
    if (role === 'CLIENT') {
      const refused = await clientRoleRefusal(tx, orgId, userId);
      if (refused) return { ok: false as const, error: refused };
    }
    await tx.membership.update({ where: { id: member.id }, data: { role } });
    // a client is on projects in another way than the people who work on them,
    // and neither kind of place is kept through a change to the other
    if (role === 'CLIENT') {
      await tx.projectMember.deleteMany({ where: { userId, project: { orgId } } });
      await tx.teamMember.deleteMany({ where: { userId, team: { orgId } } });
      await tx.batchPerson.deleteMany({ where: { userId, batch: { project: { orgId } } } });
      await tx.apiToken.updateMany({
        where: { orgId, userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    } else if (member.role === 'CLIENT') {
      await tx.projectClient.deleteMany({ where: { userId, project: { orgId } } });
    }
    await logActivity(tx, {
      orgId,
      actorId,
      action: 'person.role',
      detail: { userId, userName: member.user.name, from: member.role, to: role },
    });
    return { ok: true as const };
  });
}

/**
 * Sets a new password for a member of the organisation (e.g. after they
 * forgot it, or after their account was taken over). It ends every session
 * they have, in every browser. The audit trail says who set whose password,
 * and nothing else.
 */
export async function setPassword(
  orgId: string,
  actorId: string,
  userId: string,
  password: string,
) {
  refuseInDemo('passwords');
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      ok: false as const,
      error: `Passwords need at least ${MIN_PASSWORD_LENGTH} characters.`,
    };
  }
  const member = await prisma.membership.findFirst({
    where: { orgId, userId },
    include: { user: { select: { name: true } } },
  });
  if (!member) return { ok: false as const, error: 'Person not found.' };
  const passwordHash = await hashPassword(password);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { passwordHash, invitePending: false, sessionVersion: { increment: 1 } },
    });
    await logActivity(tx, {
      orgId,
      actorId,
      action: 'person.password',
      detail: { userId, userName: member.user.name },
    });
  });
  return { ok: true as const };
}

/**
 * Ends every session of a member: each browser they are signed in on goes to
 * the sign-in page on its next request. When the actor is the member, this is
 * "Sign out everywhere" on the account page and the caller drops the cookie
 * of the browser that asked too. API tokens are not sessions and are left
 * alone.
 */
export async function endSessions(orgId: string, actorId: string, userId: string) {
  refuseInDemo('sessions');
  return prisma.$transaction(async (tx) => {
    const member = await tx.membership.findUnique({
      where: { orgId_userId: { orgId, userId } },
      include: { user: { select: { name: true } } },
    });
    if (!member) return { ok: false as const, error: 'Person not found.' };
    await tx.user.update({ where: { id: userId }, data: { sessionVersion: { increment: 1 } } });
    await logActivity(tx, {
      orgId,
      actorId,
      action: 'person.sessions_ended',
      detail: { userId, userName: member.user.name, own: actorId === userId },
    });
    return { ok: true as const };
  });
}

/**
 * Removes someone from the organisation. Their sessions end (the version goes
 * up, so a cookie made before does not come back if they are added again)
 * and their API tokens for this organisation are revoked.
 */
export async function removePerson(orgId: string, actorId: string, userId: string) {
  refuseInDemo('people');
  if (actorId === userId) return { ok: false as const, error: 'You cannot remove yourself.' };
  return prisma.$transaction(async (tx) => {
    const member = await tx.membership.findUnique({
      where: { orgId_userId: { orgId, userId } },
      include: { user: { select: { name: true } } },
    });
    if (!member) return { ok: false as const, error: 'Person not found.' };
    await tx.projectMember.deleteMany({ where: { userId, project: { orgId } } });
    await tx.projectClient.deleteMany({ where: { userId, project: { orgId } } });
    await tx.membership.delete({ where: { id: member.id } });
    // after the membership, whose row anyone adding them to a team or naming
    // them on a batch holds: what they wrote is there by now. Added again
    // later, the person starts without teams and named on nothing.
    const teams = await tx.team.findMany({
      where: { orgId, members: { some: { userId } } },
      orderBy: { name: 'asc' },
      select: { name: true },
    });
    await tx.teamMember.deleteMany({ where: { userId, team: { orgId } } });
    await tx.batchPerson.deleteMany({ where: { userId, batch: { project: { orgId } } } });
    await tx.user.update({ where: { id: userId }, data: { sessionVersion: { increment: 1 } } });
    const revoked = await tx.apiToken.updateMany({
      where: { orgId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await logActivity(tx, {
      orgId,
      actorId,
      action: 'person.removed',
      detail: {
        userId,
        userName: member.user.name,
        role: member.role,
        tokensRevoked: revoked.count,
        ...(teams.length > 0 ? { teams: teams.map((t) => t.name) } : {}),
      },
    });
    return { ok: true as const };
  });
}
