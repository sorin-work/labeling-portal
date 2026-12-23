import { randomBytes } from 'node:crypto';

import type { MailPurpose, MailToken, Prisma } from '@prisma/client';

import { INVITE_DAYS, inviteMail, RESET_MINUTES, resetMail, welcomeMail } from '~/domain/mail';
import { signInKey } from '~/domain/sign-in-key';
import { prisma } from '~/lib/db.server';
import { enqueueJob, type JobHandler, type JobRun } from '~/lib/jobs.server';
import { MailNotSent, mailSettings, sendMail } from '~/lib/mail.server';
import { hashPassword } from '~/lib/password.server';
import { refuseInDemo } from '~/lib/public-demo.server';
import { inviteLimiter } from '~/lib/rate-limit.server';
import { hashToken } from '~/lib/tokens.server';

import { logActivity } from './activity.server';

/**
 * The links in a mail that set a password: for someone an admin invited, and
 * for someone who forgot theirs.
 *
 * A link is made by the job that sends it, so a token that works is nowhere
 * but in the mail: the job's payload names the person and the database keeps
 * the SHA-256. Using a link never signs anybody in. It sets the password, and
 * then the sign-in page asks for it and for the second step, if there is one.
 */

export const MAIL_INVITE_JOB = 'mail-invite';
export const MAIL_RESET_JOB = 'mail-reset';

type Tx = Prisma.TransactionClient;

/** Tries before a mail is given up: about three hours. */
export const MAIL_ATTEMPTS = 10;
/** The link for a forgotten password is wanted now: about a quarter of an hour. */
const RESET_ATTEMPTS = 6;

/** The base address of the links; a job without it is tried again later. */
export function linkBase(): string {
  const settings = mailSettings();
  if (!settings.on) throw new MailNotSent('Mail is switched off in the process that sends it.');
  return settings.url;
}

// Making and using a link -----------------------------------------------------

const LIFETIME_MS: Record<MailPurpose, number> = {
  INVITE: INVITE_DAYS * 24 * 3600_000,
  RESET: RESET_MINUTES * 60_000,
};

async function newLink(
  user: { id: string; sessionVersion: number },
  purpose: MailPurpose,
  now: Date,
): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await prisma.mailToken.create({
    data: {
      userId: user.id,
      purpose,
      tokenHash: hashToken(token),
      sessionVersion: user.sessionVersion,
      expiresAt: new Date(now.getTime() + LIFETIME_MS[purpose]),
      createdAt: now,
    },
  });
  return `${linkBase()}/set-password?token=${token}`;
}

function works(
  row: Pick<MailToken, 'usedAt' | 'expiresAt' | 'sessionVersion'>,
  user: { sessionVersion: number },
  now: Date,
): boolean {
  return row.usedAt === null && row.expiresAt > now && row.sessionVersion === user.sessionVersion;
}

/** Whose password a link sets, or null for one that does not work (any more). */
export async function readLink(token: string, now = new Date()) {
  // ours have 43 characters; nothing longer is hashed or looked up
  if (!token || token.length > 100) return null;
  const row = await prisma.mailToken.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: { select: { id: true, name: true, email: true, sessionVersion: true } } },
  });
  if (!row || !works(row, row.user, now)) return null;
  return { id: row.id, purpose: row.purpose, user: row.user };
}

/**
 * Sets the password with a link. In one transaction the link is marked used
 * and the password is written, both only if they are still as they were read:
 * the same link twice at once, or a password change in between, leaves one
 * winner. The session version goes up, which ends every session and every
 * other link the person has.
 */
export async function setPasswordByLink(
  token: string,
  password: string,
  now = new Date(),
): Promise<boolean> {
  refuseInDemo('passwords');
  const link = await readLink(token, now);
  if (!link) return false;
  const passwordHash = await hashPassword(password);
  const { user } = link;
  return prisma.$transaction(async (tx) => {
    // the person's row first, as every other password change does
    const changed = await tx.user.updateMany({
      where: { id: user.id, sessionVersion: user.sessionVersion },
      data: { passwordHash, invitePending: false, sessionVersion: { increment: 1 } },
    });
    if (changed.count === 0) return false;
    await tx.mailToken.update({ where: { id: link.id }, data: { usedAt: now } });
    // in the organisation they sign in to, as for a sign-in
    const membership = await tx.membership.findFirst({
      where: { userId: user.id },
      orderBy: { createdAt: 'asc' },
      select: { orgId: true },
    });
    if (membership) {
      await logActivity(tx, {
        orgId: membership.orgId,
        actorId: user.id,
        action: 'account.password_link',
        detail: { purpose: link.purpose },
      });
    }
    return true;
  });
}

// A forgotten password --------------------------------------------------------

/**
 * Queues the mail for a forgotten password. It does not look the address up
 * and the page has nothing to give away: the same row is written for every
 * address, and only the job finds out whether there is an account. The loop is
 * not woken, so what the job does cannot be measured on the answer either.
 */
export async function askForReset(email: string, now = new Date()): Promise<void> {
  await enqueueJob(prisma, {
    kind: MAIL_RESET_JOB,
    payload: { email: signInKey(email), at: now.toISOString() },
    runAt: now,
    maxAttempts: RESET_ATTEMPTS,
  });
}

async function sendReset(payload: unknown, run: JobRun): Promise<void> {
  const { email, at } = payload as { email: string; at: string };
  const now = run.now();
  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      email: true,
      sessionVersion: true,
      memberships: { select: { id: true }, take: 1 },
    },
  });
  // nobody, or somebody who is in no organisation and cannot sign in; or the
  // jobs stood still and nobody waits for this any more
  const wanted = now.getTime() - new Date(at).getTime() < LIFETIME_MS.RESET;
  if (user && user.memberships.length > 0 && wanted) {
    const link = await newLink(user, 'RESET', now);
    await sendMail({ ...resetMail({ link }), to: user.email, id: run.job.id });
  }
  // the row holds an address that somebody typed, which nobody needs any more
  await prisma.job.deleteMany({ where: { id: run.job.id } });
}

export const mailResetJob: JobHandler = { beside: true, run: sendReset };

// Invitations -----------------------------------------------------------------

function inviteKey(orgId: string, userId: string) {
  return `${MAIL_INVITE_JOB}:${orgId}:${userId}`;
}

/**
 * Queues the invitation of a member, in the transaction that adds them. Call it
 * last there: the job's key is an advisory lock. One that already waits is not
 * queued twice.
 */
export async function queueInvite(tx: Tx, orgId: string, userId: string): Promise<void> {
  await enqueueJob(tx, {
    kind: MAIL_INVITE_JOB,
    payload: { orgId, userId },
    key: inviteKey(orgId, userId),
    maxAttempts: MAIL_ATTEMPTS,
  });
}

/** Whether one more invitation may go to this address now. Counts it. */
export async function mayInvite(email: string): Promise<boolean> {
  return (await inviteLimiter.hit(signInKey(email))).allowed;
}

/** Sends the invitation again, to someone who has not set a password yet. */
export async function inviteAgain(
  orgId: string,
  actorId: string,
  userId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const member = await prisma.membership.findUnique({
    where: { orgId_userId: { orgId, userId } },
    include: { user: { select: { name: true, email: true, invitePending: true } } },
  });
  if (!member) return { ok: false, error: 'Person not found.' };
  if (!member.user.invitePending) {
    return { ok: false, error: 'They have a password already and need no invitation.' };
  }
  if (!(await mayInvite(member.user.email))) return { ok: false, error: TOO_MANY_INVITES };
  await prisma.$transaction(async (tx) => {
    await logActivity(tx, {
      orgId,
      actorId,
      action: 'person.invited',
      detail: { userId, userName: member.user.name },
    });
    await queueInvite(tx, orgId, userId);
  });
  return { ok: true };
}

export const TOO_MANY_INVITES =
  'Several invitations went to this address in the last hour. Try again later.';

async function sendInvite(payload: unknown, run: JobRun): Promise<void> {
  const { orgId, userId } = payload as { orgId: string; userId: string };
  const member = await prisma.membership.findUnique({
    where: { orgId_userId: { orgId, userId } },
    include: {
      org: { select: { name: true } },
      user: { select: { id: true, email: true, sessionVersion: true, invitePending: true } },
    },
  });
  // removed again before the mail went out
  if (!member) return;
  const { user, org } = member;
  const mail = user.invitePending
    ? inviteMail({ orgName: org.name, link: await newLink(user, 'INVITE', run.now()) })
    : welcomeMail({ orgName: org.name, link: `${linkBase()}/login` });
  await sendMail({ ...mail, to: user.email, id: run.job.id });
}

export const mailInviteJob: JobHandler = { beside: true, run: sendInvite };

export type InviteState =
  | { state: 'waiting'; error: string | null }
  | { state: 'failed'; error: string }
  | { state: 'open'; until: Date }
  | { state: 'over' };

/** How the invitation of each of these people stands, for the People page. */
export async function inviteStates(
  orgId: string,
  people: Array<{ id: string; sessionVersion: number }>,
  now = new Date(),
): Promise<Map<string, InviteState>> {
  const states = new Map<string, InviteState>();
  if (people.length === 0) return states;
  const ids = people.map((p) => p.id);
  const [jobs, tokens] = await Promise.all([
    prisma.job.findMany({
      where: { key: { in: ids.map((id) => inviteKey(orgId, id)) } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { key: true, doneAt: true, failedAt: true, lastError: true },
    }),
    prisma.mailToken.findMany({
      where: { userId: { in: ids }, expiresAt: { gt: now }, usedAt: null },
      orderBy: { expiresAt: 'desc' },
    }),
  ]);
  for (const person of people) {
    const mine = jobs.filter((job) => job.key === inviteKey(orgId, person.id));
    // one that waits is the news, whatever the clock said when it was made
    const job = mine.find((j) => !j.doneAt && !j.failedAt) ?? mine[0];
    const token = tokens.find((t) => t.userId === person.id && works(t, person, now));
    if (job && !job.doneAt && !job.failedAt) {
      states.set(person.id, { state: 'waiting', error: job.lastError });
    } else if (job?.failedAt) {
      states.set(person.id, { state: 'failed', error: job.lastError ?? 'It could not be sent.' });
    } else if (token) {
      states.set(person.id, { state: 'open', until: token.expiresAt });
    } else {
      states.set(person.id, { state: 'over' });
    }
  }
  return states;
}
