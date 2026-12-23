import { randomUUID } from 'node:crypto';

import type { Prisma, Project, Webhook } from '@prisma/client';

import { retryDelayMs } from '~/domain/jobs';
import {
  MAX_WEBHOOKS,
  messageSubject,
  WEBHOOK_GIVE_UP_MS,
  WEBHOOK_KEPT_DAYS,
  webhookErrorText,
  webhookHost,
  type WebhookEvent,
} from '~/domain/webhooks';
import { prisma } from '~/lib/db.server';
import { JobLater, type JobHandler, type JobRun } from '~/lib/jobs.server';
import { countWebhook } from '~/lib/metrics.server';
import type { PageInfo } from '~/lib/pagination';
import { refuseInDemo } from '~/lib/public-demo.server';
import { openSecret, sealSecret } from '~/lib/secret-box.server';
import {
  newWebhookSecret,
  sendWebhook,
  signWebhook,
  type Resolver,
} from '~/lib/webhook-sender.server';

import { logActivity } from './activity.server';
import { managersOf, notify } from './notifications.server';

/**
 * Webhooks of a project. An event is written as a `WebhookMessage` with a job,
 * in the transaction that made it happen (an outbox): a change that is rolled
 * back sends nothing, and one that is committed is sent even if the process
 * stops right after. The job sends it, tries again with a growing delay, and
 * turns the webhook off after a day without one request that arrived.
 *
 * Locks: a transaction that queues messages takes the webhook rows
 * `FOR KEY SHARE`, after its task and assignment rows. The job takes its own
 * row, then the webhook, then the message, and no lock while it sends.
 */

export const WEBHOOK_JOB = 'webhook';
export const WEBHOOK_CLEANUP_JOB = 'webhook-cleanup';

type Tx = Prisma.TransactionClient;
type ProjectRef = Pick<Project, 'id' | 'orgId'>;

// Queueing --------------------------------------------------------------------

export type QueueInput = {
  projectId: string;
  event: WebhookEvent;
  /** the fields of the body besides `id`, `event`, `occurredAt` and `project` */
  data: Prisma.InputJsonObject;
  /** when it happened */
  now?: Date;
};

/**
 * Queues one delivery: this event with this body to this webhook, inside this
 * transaction. Nothing is sent if the transaction rolls back. The webhook must
 * belong to the project and be on; whether it is subscribed to the event is
 * not asked, so an automation can send to a webhook of its choice. Call
 * `wakeJobs()` after the commit to have it sent at once instead of within a
 * few seconds.
 *
 * `data` must hold nothing about gold or qualification tasks and nobody's
 * name or address. It never throws for a webhook that is gone: the change it
 * is part of goes on.
 */
export async function queueWebhook(
  tx: Tx,
  input: QueueInput & { webhookId: string },
): Promise<{ queued: true; messageId: string } | { queued: false; why: 'not_found' | 'off' }> {
  // held against a delete, which would make the insert below fail
  const [webhook] = await tx.$queryRaw<Array<{ id: string; enabled: boolean }>>`
    SELECT id, enabled FROM "Webhook"
    WHERE id = ${input.webhookId} AND "projectId" = ${input.projectId}
    FOR KEY SHARE`;
  if (!webhook) return { queued: false, why: 'not_found' };
  if (!webhook.enabled) return { queued: false, why: 'off' };
  return { queued: true, messageId: await addMessage(tx, webhook.id, input) };
}

/** Which of the events at least one webhook of the project is on for. */
export async function webhookEvents(tx: Tx, projectId: string): Promise<Set<string>> {
  const rows = await tx.webhook.findMany({
    where: { projectId, enabled: true },
    select: { events: true },
  });
  return new Set(rows.flatMap((row) => row.events));
}

/** Queues an event for every webhook of the project that is on and subscribed to it. */
export async function tellWebhooks(tx: Tx, input: QueueInput): Promise<void> {
  const webhooks = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Webhook"
    WHERE "projectId" = ${input.projectId} AND enabled AND ${input.event} = ANY(events)
    ORDER BY id FOR KEY SHARE`;
  for (const { id } of webhooks) await addMessage(tx, id, input);
}

async function addMessage(tx: Tx, webhookId: string, input: QueueInput): Promise<string> {
  const now = input.now ?? new Date();
  const project = await tx.project.findUniqueOrThrow({
    where: { id: input.projectId },
    select: { id: true, name: true },
  });
  const id = randomUUID();
  await tx.webhookMessage.create({
    data: {
      id,
      webhookId,
      event: input.event,
      payload: {
        id,
        event: input.event,
        occurredAt: now.toISOString(),
        project,
        ...input.data,
      },
      createdAt: now,
      queuedAt: now,
    },
  });
  await tx.job.createMany({ data: [jobFor(id, now)] });
  return id;
}

/**
 * The job of a message names when the message was queued. Queueing it again
 * makes a new job, and the old one then finds another time and does nothing,
 * so there is never more than one job that sends a message.
 */
function jobFor(messageId: string, queuedAt: Date) {
  return {
    kind: WEBHOOK_JOB,
    payload: { messageId, queuedAt: queuedAt.toISOString() },
    runAt: queuedAt,
  };
}

/** Everything that waits is due now, for when the reason it waited is gone. */
async function requeueWaiting(tx: Tx, webhookId: string, now: Date) {
  const rows = await tx.webhookMessage.updateManyAndReturn({
    where: { webhookId, state: 'WAITING', event: { not: 'test' } },
    data: { queuedAt: now, nextAttemptAt: null },
    select: { id: true },
  });
  await tx.job.createMany({ data: rows.map((row) => jobFor(row.id, now)) });
}

/** What waits when a webhook goes off is not sent; "Send again" can still send it. */
async function skipWaiting(tx: Tx, webhookId: string, now: Date) {
  await tx.webhookMessage.updateMany({
    where: { webhookId, state: 'WAITING', event: { not: 'test' } },
    data: { state: 'SKIPPED', nextAttemptAt: null, finishedAt: now },
  });
}

// Sending ---------------------------------------------------------------------

/** The waiting message a job is for, as a condition of a write. */
function waitingFor(payload: unknown) {
  const { messageId, queuedAt } = (payload ?? {}) as { messageId?: unknown; queuedAt?: unknown };
  return {
    id: String(messageId ?? ''),
    queuedAt: new Date(String(queuedAt ?? 0)),
    state: 'WAITING' as const,
  };
}

/** The signing secret, or null when the server's key is missing or another one. */
function secretOf(webhook: Pick<Webhook, 'secret'>): string | null {
  return openSecret(webhook.secret, 'webhook');
}

async function lockWebhook(tx: Tx, id: string): Promise<Webhook | null> {
  await tx.$queryRaw`SELECT id FROM "Webhook" WHERE id = ${id} FOR NO KEY UPDATE`;
  return tx.webhook.findUnique({ where: { id } });
}

/**
 * Sends one message and writes down how it went. It is safe to run twice:
 * only a message that waits is sent, and only the attempt that holds the job
 * writes. A process that stops between the request and the write sends the
 * message again later, so a receiver may get it twice, with the same id.
 *
 * After a failure the webhook is on hold for a while and its other messages
 * wait too, without a request each. So an address that is down costs one
 * round of requests per hold, however much waits for it.
 */
export async function deliverMessage(
  payload: unknown,
  run: Pick<JobRun, 'holds' | 'now'>,
  resolve?: Resolver,
): Promise<void> {
  const waiting = waitingFor(payload);
  const message = await prisma.webhookMessage.findFirst({
    where: waiting,
    include: { webhook: true },
  });
  if (!message) return;
  const { id, webhook } = message;
  const test = message.event === 'test';
  const at = run.now();
  if (!webhook.enabled && !test) {
    await prisma.webhookMessage.updateMany({
      where: waiting,
      data: { state: 'SKIPPED', nextAttemptAt: null, finishedAt: at },
    });
    return;
  }
  if (!test && webhook.holdUntil && webhook.holdUntil > at) {
    // so the page says when, and does not wait for it as if it were going out now
    await prisma.webhookMessage.updateMany({
      where: waiting,
      data: { nextAttemptAt: webhook.holdUntil },
    });
    throw new JobLater(webhook.holdUntil);
  }

  const secret = secretOf(webhook);
  const body = JSON.stringify(message.payload);
  const sent =
    secret === null
      ? ({ ok: false, statusCode: null, error: 'secret', ms: 0 } as const)
      : await sendWebhook(
          {
            url: webhook.url,
            headers: {
              'User-Agent': 'labeling-portal-webhooks',
              'Labeling-Event': message.event,
              'Labeling-Event-Id': message.id,
              'Labeling-Signature': signWebhook(secret, body, at),
            },
            body,
          },
          { resolve },
        );

  countWebhook(sent.ok ? 'ok' : sent.error);

  const ended = run.now();
  const next = await prisma.$transaction(async (tx): Promise<Date | null> => {
    if (!(await run.holds(tx))) return null;
    const current = await lockWebhook(tx, webhook.id);
    // deleted while the request was on its way: its messages went with it
    if (!current) return null;
    const attempt = message.attempts + 1;
    const settle = async (data: Prisma.WebhookMessageUpdateManyMutationInput) => {
      const written = await tx.webhookMessage.updateMany({
        where: waiting,
        data: { attempts: attempt, nextAttemptAt: null, ...data },
      });
      if (written.count === 0) return;
      await tx.webhookDelivery.create({
        data: {
          messageId: id,
          attempt,
          at,
          ok: sent.ok,
          statusCode: sent.statusCode,
          error: sent.ok ? null : sent.error,
          ms: sent.ms,
        },
      });
    };

    if (sent.ok) {
      await settle({ state: 'DELIVERED', finishedAt: ended });
      if (current.failingSince || current.holdUntil || current.failures > 0) {
        await tx.webhook.update({
          where: { id: current.id },
          data: { failingSince: null, holdUntil: null, failures: 0 },
        });
      }
      return null;
    }
    // a test says how it went and has no part in the rest
    if (test) {
      await settle({ state: 'FAILED', finishedAt: ended });
      return null;
    }

    const failingSince = current.failingSince ?? at;
    // requests that were out at the same moment count as one failure
    const counts = !current.holdUntil || current.holdUntil <= at;
    const failures = current.failures + (counts ? 1 : 0);
    const holdUntil = counts
      ? new Date(ended.getTime() + retryDelayMs(failures))
      : current.holdUntil!;
    const givesUp =
      current.enabled && ended.getTime() - failingSince.getTime() >= WEBHOOK_GIVE_UP_MS;
    await tx.webhook.update({
      where: { id: current.id },
      data: {
        failingSince,
        failures,
        holdUntil,
        ...(givesUp ? { enabled: false, gaveUpAt: ended } : {}),
      },
    });
    if (givesUp || ended.getTime() - message.queuedAt.getTime() >= WEBHOOK_GIVE_UP_MS) {
      await settle({ state: 'FAILED', finishedAt: ended });
      if (givesUp) {
        await skipWaiting(tx, current.id, ended);
        await tellOwner(tx, current, ended);
      }
      return null;
    }
    const own = new Date(ended.getTime() + retryDelayMs(attempt));
    const nextAttemptAt = own > holdUntil ? own : holdUntil;
    await settle({ nextAttemptAt });
    return nextAttemptAt;
  });
  if (next) throw new JobLater(next);
}

/**
 * Tells the person who made the webhook that it was turned off. When they
 * cannot open the page any more (gone, or another role), the managers of the
 * organisation are told instead, so somebody is.
 */
async function tellOwner(tx: Tx, webhook: Webhook, now: Date) {
  const project = await tx.project.findUniqueOrThrow({
    where: { id: webhook.projectId },
    select: { orgId: true, name: true },
  });
  const managers = await managersOf(tx, project.orgId);
  const owner = managers.filter((id) => id === webhook.createdById);
  await notify(
    tx,
    (owner.length > 0 ? owner : managers).map((userId) => ({
      userId,
      orgId: project.orgId,
      projectId: webhook.projectId,
      kind: 'webhook.off' as const,
      link: `/projects/${webhook.projectId}/webhooks/${webhook.id}`,
      detail: { projectName: project.name, host: webhookHost(webhook.url) },
      createdAt: now,
    })),
  );
}

export const webhookJob: JobHandler = {
  // it waits for another server nearly all the time
  beside: true,
  run: (payload, run) => deliverMessage(payload, run),
  // only runs that broke here count as attempts of the job (`JobLater`)
  async giveUp(payload) {
    await prisma.webhookMessage.updateMany({
      where: waitingFor(payload),
      data: { state: 'FAILED', nextAttemptAt: null, finishedAt: new Date() },
    });
  },
};

/** Once a day: removes finished messages, their attempts and their jobs after 30 days. */
export const webhookCleanupJob: JobHandler = {
  daily: true,
  async run(_payload, run) {
    const before = new Date(run.now().getTime() - WEBHOOK_KEPT_DAYS * 24 * 3600_000);
    await prisma.webhookMessage.deleteMany({ where: { finishedAt: { lt: before } } });
    await prisma.job.deleteMany({
      where: { kind: WEBHOOK_JOB, OR: [{ doneAt: { lt: before } }, { failedAt: { lt: before } }] },
    });
  },
};

// Managing --------------------------------------------------------------------

export type WebhookInput = { url: string; events: WebhookEvent[] };

/**
 * Makes a webhook. Its secret is returned once, here, and stored encrypted.
 * Throws `TotpKeyMissing` when the server has no key to encrypt it with: a
 * secret in plain text in the database is not a fallback.
 */
export async function createWebhook(
  project: ProjectRef,
  input: WebhookInput,
  actorId: string,
): Promise<{ ok: true; id: string; secret: string } | { ok: false; error: 'full' }> {
  refuseInDemo('webhooks');
  const secret = newWebhookSecret();
  const sealed = sealSecret(secret, 'webhook');
  return prisma.$transaction(async (tx) => {
    // two forms at once are counted one after the other
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${project.id} FOR NO KEY UPDATE`;
    if ((await tx.webhook.count({ where: { projectId: project.id } })) >= MAX_WEBHOOKS) {
      return { ok: false, error: 'full' } as const;
    }
    const row = await tx.webhook.create({
      data: { projectId: project.id, ...input, secret: sealed, createdById: actorId },
    });
    await log(tx, project, actorId, 'webhook.created', row, { events: input.events });
    return { ok: true, id: row.id, secret } as const;
  });
}

type Logged = 'webhook.created' | 'webhook.changed' | 'webhook.secret' | 'webhook.deleted';

/** The entry names the host only: the path or the query of an address can hold a key. */
function log(
  tx: Tx,
  project: ProjectRef,
  actorId: string,
  action: Logged,
  webhook: Pick<Webhook, 'id' | 'url'>,
  detail: Prisma.InputJsonObject = {},
) {
  return logActivity(tx, {
    orgId: project.orgId,
    projectId: project.id,
    actorId,
    action,
    detail: { webhookId: webhook.id, host: webhookHost(webhook.url), ...detail },
  });
}

/** Locks a webhook of the project and runs a change on it; false when there is none. */
async function change(
  project: ProjectRef,
  id: string,
  write: (tx: Tx, webhook: Webhook) => Promise<unknown>,
): Promise<boolean> {
  refuseInDemo('webhooks');
  return prisma.$transaction(async (tx) => {
    const webhook = await lockWebhook(tx, id);
    if (!webhook || webhook.projectId !== project.id) return false;
    await write(tx, webhook);
    return true;
  });
}

/** A webhook that is changed starts over: what went wrong before is no measure of it. */
const FRESH = { failingSince: null, holdUntil: null, failures: 0 } as const;

export function updateWebhook(
  project: ProjectRef,
  id: string,
  input: WebhookInput,
  actorId: string,
  now = new Date(),
): Promise<boolean> {
  return change(project, id, async (tx, before) => {
    const moved = before.url !== input.url;
    const events = before.events.join() !== input.events.join();
    if (!moved && !events) return;
    const row = await tx.webhook.update({
      where: { id },
      data: { ...input, ...(moved ? FRESH : {}) },
    });
    if (moved) await requeueWaiting(tx, id, now);
    await log(tx, project, actorId, 'webhook.changed', row, {
      ...(moved ? { address: true } : {}),
      ...(events ? { events: input.events } : {}),
    });
  });
}

/** Turns a webhook on or off. What happened while it was off is not sent later. */
export function setWebhookEnabled(
  project: ProjectRef,
  id: string,
  enabled: boolean,
  actorId: string,
  now = new Date(),
): Promise<boolean> {
  return change(project, id, async (tx, before) => {
    if (before.enabled === enabled) return;
    const row = await tx.webhook.update({
      where: { id },
      data: { enabled, gaveUpAt: null, ...FRESH },
    });
    if (!enabled) await skipWaiting(tx, id, now);
    await log(tx, project, actorId, 'webhook.changed', row, { on: enabled });
  });
}

/** Makes a new secret and returns it, once. The old one signs nothing from then on. */
export async function renewWebhookSecret(
  project: ProjectRef,
  id: string,
  actorId: string,
  now = new Date(),
): Promise<string | null> {
  const secret = newWebhookSecret();
  const sealed = sealSecret(secret, 'webhook');
  const done = await change(project, id, async (tx) => {
    const row = await tx.webhook.update({ where: { id }, data: { secret: sealed, ...FRESH } });
    await requeueWaiting(tx, id, now);
    await log(tx, project, actorId, 'webhook.secret', row);
  });
  return done ? secret : null;
}

export async function deleteWebhook(
  project: ProjectRef,
  id: string,
  actorId: string,
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<Array<{ id: string; url: string }>>`
      SELECT id, url FROM "Webhook"
      WHERE id = ${id} AND "projectId" = ${project.id} FOR UPDATE`;
    if (!row) return false;
    await tx.webhook.delete({ where: { id } });
    await log(tx, project, actorId, 'webhook.deleted', row);
    return true;
  });
}

/**
 * Queues a test. It goes to a webhook that is off or failing too, is tried
 * once, and only one waits at a time.
 */
export async function sendTest(
  project: ProjectRef,
  id: string,
  now = new Date(),
): Promise<'queued' | 'waiting' | 'not_found'> {
  let result: 'queued' | 'waiting' = 'queued';
  const found = await change(project, id, async (tx) => {
    if (
      await tx.webhookMessage.count({ where: { webhookId: id, event: 'test', state: 'WAITING' } })
    ) {
      result = 'waiting';
      return;
    }
    await addMessage(tx, id, { projectId: project.id, event: 'test', data: {}, now });
  });
  return found ? result : 'not_found';
}

/**
 * Sends a message that did not arrive once more, with the body and the id it
 * had. It gets a new day of attempts.
 */
export async function sendAgain(
  project: ProjectRef,
  webhookId: string,
  messageId: string,
  now = new Date(),
): Promise<'queued' | 'off' | 'not_found'> {
  let result: 'queued' | 'off' | 'not_found' = 'not_found';
  await change(project, webhookId, async (tx, webhook) => {
    if (!webhook.enabled) {
      result = 'off';
      return;
    }
    // the state it expects: of two presses at once one queues it
    const again = await tx.webhookMessage.updateMany({
      where: {
        id: messageId,
        webhookId,
        event: { not: 'test' },
        state: { in: ['FAILED', 'SKIPPED'] },
      },
      data: { state: 'WAITING', queuedAt: now, nextAttemptAt: null, finishedAt: null },
    });
    if (again.count === 0) return;
    await tx.job.createMany({ data: [jobFor(messageId, now)] });
    result = 'queued';
  });
  return result;
}

// Reading ---------------------------------------------------------------------

/** What the pages show of a webhook. Its secret is not in here. */
const SHOWN = {
  id: true,
  url: true,
  events: true,
  enabled: true,
  gaveUpAt: true,
  failingSince: true,
  createdAt: true,
  createdBy: { select: { name: true } },
} satisfies Prisma.WebhookSelect;

export async function listWebhooks(projectId: string) {
  const rows = await prisma.webhook.findMany({
    where: { projectId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      ...SHOWN,
      messages: {
        where: { state: 'DELIVERED', event: { not: 'test' } },
        orderBy: { finishedAt: 'desc' },
        take: 1,
        select: { finishedAt: true },
      },
      _count: { select: { messages: { where: { state: 'WAITING' } } } },
    },
  });
  return rows.map(({ messages, _count, ...row }) => ({
    ...row,
    lastDeliveredAt: messages[0]?.finishedAt ?? null,
    waiting: _count.messages,
  }));
}

export async function findWebhook(projectId: string, id: string) {
  const row = await prisma.webhook.findFirst({
    where: { id, projectId },
    select: { ...SHOWN, secret: true },
  });
  if (!row) return null;
  const { secret, ...shown } = row;
  return { ...shown, secretReadable: secretOf({ secret }) !== null };
}

export function countMessages(webhookId: string) {
  return prisma.webhookMessage.count({ where: { webhookId } });
}

/** Attempts of one message the page lists; a message tried for a day has about thirty. */
const ATTEMPTS_SHOWN = 40;

/** A page of a webhook's messages, newest first, each with its attempts. */
export async function listMessages(webhookId: string, page: Pick<PageInfo, 'skip' | 'take'>) {
  const rows = await prisma.webhookMessage.findMany({
    where: { webhookId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    skip: page.skip,
    take: page.take,
    include: { deliveries: { orderBy: [{ at: 'desc' }, { id: 'desc' }], take: ATTEMPTS_SHOWN } },
  });
  return rows.map((row) => ({
    id: row.id,
    event: row.event,
    subject: messageSubject(row.payload),
    state: row.state,
    attempts: row.attempts,
    createdAt: row.createdAt,
    nextAttemptAt: row.nextAttemptAt,
    deliveries: row.deliveries.map((d) => ({
      id: d.id,
      at: d.at,
      ok: d.ok,
      statusCode: d.statusCode,
      error: d.ok ? null : webhookErrorText(d.error),
      ms: d.ms,
    })),
  }));
}
