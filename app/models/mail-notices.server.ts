import { Prisma, type MailWhen } from '@prisma/client';

import {
  hourLabel,
  isMailChoice,
  mailChoiceOf,
  noticeMail,
  noticesMail,
  type MailChoice,
} from '~/domain/mail';
import { isForClients, type NotificationKind } from '~/domain/notifications';
import { prisma, utc } from '~/lib/db.server';
import { enqueueJob, type JobHandler, type JobRun } from '~/lib/jobs.server';
import { mailOn, sendMail } from '~/lib/mail.server';
import { safeRedirect } from '~/lib/redirect';

import { logActivity } from './activity.server';
import { linkBase, MAIL_ATTEMPTS, MAIL_INVITE_JOB, MAIL_RESET_JOB } from './mail.server';

/**
 * Notifications by mail. `notify` puts each one that its person wants by mail
 * into `MailNotice`, in the transaction that wrote it. From there it goes out:
 *
 * - at once: a job two minutes later, which takes everything of that person
 *   that waits, so a burst is one mail and what they have read by then is none;
 * - daily: at the hour of the organisation a job makes one job per person who
 *   has something waiting.
 *
 * A job marks the rows it takes with its id, so no two mails hold the same
 * notice, and removes them when the mail is out. What cannot be sent is still
 * on the notifications page.
 */

export const MAIL_NOTICES_JOB = 'mail-notices';
export const MAIL_ORG_DAY_JOB = 'mail-org-day';
export const MAIL_DAY_JOB = 'mail-day';

const MAIL_JOBS = [MAIL_INVITE_JOB, MAIL_RESET_JOB, MAIL_NOTICES_JOB, MAIL_ORG_DAY_JOB];

/** How long a notice that goes out at once waits for others. */
export const NOTICE_WAIT_MS = 2 * 60_000;

type Tx = Prisma.TransactionClient;

type Written = { id: string; userId: string; orgId: string; kind: NotificationKind };

/**
 * Queues the mails of notifications that were just written, in the same
 * transaction. It takes no lock: jobs without a key, and rows of its own.
 */
export async function queueNoticeMails(tx: Tx, written: Written[], now = new Date()) {
  const mailable = written.filter((n) => noticeMail(n.kind) !== null);
  if (mailable.length === 0) return;
  // nobody who has not taken up their invitation: the address may be wrong
  const people = await tx.user.findMany({
    where: { id: { in: [...new Set(mailable.map((n) => n.userId))] }, invitePending: false },
    select: { id: true, mailChoices: true },
  });
  const choices = new Map(people.map((p) => [p.id, p.mailChoices]));
  const wanted = mailable.flatMap((n) => {
    if (!choices.has(n.userId)) return [];
    const choice = mailChoiceOf(choices.get(n.userId), n.kind);
    if (choice === 'off') return [];
    const when: MailWhen = choice === 'now' ? 'NOW' : 'DAILY';
    return [{ notificationId: n.id, userId: n.userId, orgId: n.orgId, when, createdAt: now }];
  });
  if (wanted.length === 0) return;
  await tx.mailNotice.createMany({ data: wanted });
  const soon = new Map(
    wanted.filter((n) => n.when === 'NOW').map((n) => [`${n.orgId}:${n.userId}`, n]),
  );
  await tx.job.createMany({
    data: [...soon.values()].map((n) =>
      noticesJob(n.orgId, n.userId, 'NOW', new Date(now.getTime() + NOTICE_WAIT_MS)),
    ),
  });
}

function noticesJob(orgId: string, userId: string, when: MailWhen, runAt: Date) {
  return {
    kind: MAIL_NOTICES_JOB,
    payload: { orgId, userId, when },
    runAt,
    maxAttempts: MAIL_ATTEMPTS,
  };
}

async function sendNotices(payload: unknown, run: JobRun): Promise<void> {
  const { orgId, userId, when } = payload as { orgId: string; userId: string; when: MailWhen };
  const jobId = run.job.id;
  // mine now, unless another job was first; a second try finds its own again
  await prisma.mailNotice.updateMany({
    where: { orgId, userId, when, OR: [{ jobId: null }, { jobId }] },
    data: { jobId },
  });
  const rows = await prisma.mailNotice.findMany({
    where: { jobId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: { notification: { include: { project: { select: { name: true } } } } },
  });
  if (rows.length === 0) return;
  const member = await prisma.membership.findUnique({
    where: { orgId_userId: { orgId, userId } },
    include: {
      org: { select: { name: true } },
      user: { select: { email: true, mailChoices: true } },
    },
  });
  if (member) {
    const base = linkBase();
    const mail = noticesMail({
      orgName: member.org.name,
      daily: when === 'DAILY',
      // read in the app meanwhile, or not wanted by mail any more
      notices: rows
        .map((row) => row.notification)
        .filter((n) => n.readAt === null && mailChoiceOf(member.user.mailChoices, n.kind) !== 'off')
        // a client who had another role before may still have some of that time
        .filter((n) => member.role !== 'CLIENT' || isForClients(n.kind))
        .map((n) => ({
          kind: n.kind,
          projectName: n.project?.name ?? null,
          link: base + safeRedirect(n.link, '/notifications'),
        })),
      allLink: `${base}/notifications`,
      choicesLink: `${base}/account#mail`,
    });
    if (mail) await sendMail({ ...mail, to: member.user.email, id: jobId });
  }
  await prisma.mailNotice.deleteMany({ where: { jobId } });
}

export const mailNoticesJob: JobHandler = { beside: true, run: sendNotices };

/** At the hour of an organisation: one job for each person who has something waiting. */
async function startOrgDay(payload: unknown, run: JobRun): Promise<void> {
  const { orgId } = payload as { orgId: string };
  await prisma.$transaction(async (tx) => {
    if (!(await run.holds(tx))) return;
    const people = await tx.mailNotice.findMany({
      where: { orgId, when: 'DAILY', jobId: null },
      distinct: ['userId'],
      select: { userId: true },
    });
    const now = run.now();
    await tx.job.createMany({
      data: people.map(({ userId }) => noticesJob(orgId, userId, 'DAILY', now)),
    });
  });
}

export const mailOrgDayJob: JobHandler = { run: startOrgDay };

const DAY_MS = 24 * 3600_000;
/** What waited this long was given up by its job, or mail was switched off. */
export const NOTICE_KEPT_DAYS = 3;
/** Used and expired links, and finished mail jobs. */
export const MAIL_KEPT_DAYS = 7;

/**
 * Once a day, at its beginning: queues the daily mail of every organisation for
 * its hour, and removes what is left over. A process that starts later in the
 * day finds the hour past and sends right away.
 */
async function startDay(payload: unknown, run: JobRun): Promise<void> {
  const { day } = payload as { day: string };
  if (mailOn()) {
    const orgs = await prisma.organization.findMany({ select: { id: true, mailHour: true } });
    for (const { id, mailHour } of orgs) {
      await enqueueJob(prisma, {
        kind: MAIL_ORG_DAY_JOB,
        payload: { orgId: id },
        key: `${MAIL_ORG_DAY_JOB}:${id}:${day}`,
        once: true,
        runAt: new Date(Date.parse(`${day}T00:00:00Z`) + mailHour * 3600_000),
      });
    }
  }
  const now = run.now().getTime();
  const old = new Date(now - MAIL_KEPT_DAYS * DAY_MS);
  await prisma.mailNotice.deleteMany({
    where: { createdAt: { lt: new Date(now - NOTICE_KEPT_DAYS * DAY_MS) } },
  });
  await prisma.mailToken.deleteMany({
    where: { OR: [{ expiresAt: { lt: old } }, { usedAt: { lt: old } }] },
  });
  await prisma.job.deleteMany({
    where: {
      kind: { in: MAIL_JOBS },
      OR: [{ doneAt: { lt: old } }, { failedAt: { lt: old } }],
    },
  });
}

export const mailDayJob: JobHandler = { daily: true, run: startDay };

// Settings --------------------------------------------------------------------

/**
 * Saves what a person wants by mail, for the kinds the page offered. What they
 * chose for another kind, in another role, stays.
 */
export async function saveMailChoices(
  userId: string,
  kinds: NotificationKind[],
  read: (kind: NotificationKind) => unknown,
): Promise<void> {
  const chosen = Object.fromEntries(
    kinds.flatMap((kind): Array<[string, MailChoice]> => {
      const value = read(kind);
      return isMailChoice(value) ? [[kind, value]] : [];
    }),
  );
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR NO KEY UPDATE`;
    const { mailChoices } = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { mailChoices: true },
    });
    await tx.user.update({
      where: { id: userId },
      data: { mailChoices: { ...(mailChoices as Record<string, string>), ...chosen } },
    });
  });
}

/** The hour of the daily mail, from the next day on: today's is queued already. */
export async function setMailHour(orgId: string, actorId: string, hour: number): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const changed = await tx.organization.updateMany({
      where: { id: orgId, mailHour: { not: hour } },
      data: { mailHour: hour },
    });
    if (changed.count === 0) return;
    await logActivity(tx, {
      orgId,
      actorId,
      action: 'org.mail_hour',
      detail: { hour: hourLabel(hour) },
    });
  });
}

/**
 * The newest mail of the organisation in the last week that did not go out, or
 * not yet. Mails for a forgotten password belong to no organisation and are
 * only in the log of the server.
 */
export async function lastMailTrouble(orgId: string, now = new Date()) {
  const job = await prisma.job.findFirst({
    where: {
      kind: { in: MAIL_JOBS },
      payload: { path: ['orgId'], equals: orgId },
      createdAt: { gte: new Date(now.getTime() - MAIL_KEPT_DAYS * DAY_MS) },
      doneAt: null,
      lastError: { not: null },
    },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true, failedAt: true, lastError: true },
  });
  return job ? { at: job.createdAt, again: job.failedAt === null, error: job.lastError! } : null;
}

/**
 * Since when no mail of the organisation has gone out: the oldest of those that
 * did not, after the last one that did. Null when mails go out, also when a
 * single address was refused.
 */
export async function mailStuckSince(orgId: string, now = new Date()): Promise<Date | null> {
  const from = new Date(now.getTime() - MAIL_KEPT_DAYS * DAY_MS);
  const [row] = await prisma.$queryRaw<Array<{ since: Date | null }>>`
    WITH mine AS (
      SELECT "createdAt", "doneAt", "lastError",
        -- failed before its last try: this mail cannot go out, others can
        "failedAt" IS NOT NULL AND attempts < "maxAttempts" AS refused
      FROM "Job"
      -- a job never waits for a time before it was made, and this has an index
      WHERE "runAt" >= ${utc(from)} AND "createdAt" >= ${utc(from)}
        AND kind IN (${Prisma.join([MAIL_INVITE_JOB, MAIL_NOTICES_JOB])})
        AND payload->>'orgId' = ${orgId}
    )
    SELECT min("createdAt") AS since FROM mine
    WHERE "doneAt" IS NULL AND "lastError" IS NOT NULL AND NOT refused
      AND "createdAt" > coalesce((SELECT max("doneAt") FROM mine), '-infinity')`;
  return row.since;
}
