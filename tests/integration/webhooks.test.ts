import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { describeActivity } from '~/domain/activity';
import type { WebhookEvent } from '~/domain/webhooks';
import { sendWebhook } from '~/lib/webhook-sender.server';
import { adjudicateTask } from '~/models/adjudication.server';
import { openDispute, resolveDispute } from '~/models/disputes.server';
import { runDueJobs } from '~/models/jobs.server';
import { duplicateProject } from '~/models/projects.server';
import { claimNextTask, submitAssignment } from '~/models/queue.server';
import { recordReview } from '~/models/reviews.server';
import { moveTasks, planMove } from '~/models/task-bulk.server';
import {
  createWebhook,
  deleteWebhook,
  deliverMessage,
  listMessages,
  queueWebhook,
  renewWebhookSecret,
  sendAgain,
  sendTest,
  setWebhookEnabled,
  updateWebhook,
} from '~/models/webhooks.server';
import { action as oneAction, loader as oneLoader } from '~/routes/project-webhook';
import { action as listAction, loader as listLoader } from '~/routes/project-webhooks';

import {
  addToProject,
  cookieFor,
  createMember,
  createOrg,
  createTasks,
  createTestProject,
  locationOf,
  makeRequest,
  payload,
  prisma,
  resetDb,
  run,
  statusOf,
  submitWork,
} from './helpers';

type Received = { headers: IncomingMessage['headers']; body: string };
type Body = {
  id: string;
  event: string;
  occurredAt: string;
  project: { id: string; name: string };
  task?: Record<string, unknown>;
  batch?: Record<string, unknown>;
  links?: Record<string, string>;
};

const yes = { labels: ['positive'] };
const no = { labels: ['negative'] };
const ALL: WebhookEvent[] = ['task.completed', 'task.reopened', 'batch.completed'];
const HOUR = 3600_000;

let server: Server;
let port: number;
let received: Received[] = [];
let respond: (res: ServerResponse, req: IncomingMessage) => void;
const address = (path = '/hook', host = '127.0.0.1') => `http://${host}:${port}${path}`;
const bodies = () => received.map((r) => JSON.parse(r.body) as Body);
const events = () => bodies().map((b) => b.event);

const env = { ...process.env };

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      respond(res, req);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(async () => {
  await resetDb();
  received = [];
  respond = (res) => res.writeHead(200).end('ok');
  process.env.WEBHOOK_INTERNAL_HOSTS = '127.0.0.1, hooks.test';
});
afterEach(() => {
  for (const name of ['WEBHOOK_INTERNAL_HOSTS', 'PUBLIC_URL', 'TOTP_KEY', 'NODE_ENV']) {
    if (env[name] === undefined) delete process.env[name];
    else process.env[name] = env[name];
  }
});

async function setup(
  options: { rows?: number; overlap?: number; review?: boolean; events?: WebhookEvent[] } = {},
) {
  const org = await createOrg();
  const project = await createTestProject(org.id, {
    overlap: options.overlap ?? 1,
    reviewRequired: options.review ?? false,
  });
  const tasks = await createTasks(
    project.id,
    Array.from({ length: options.rows ?? 1 }, (_, i) => ({ text: `row ${i}` })),
  );
  const pm = await createMember(org.id, 'PROJECT_MANAGER', { name: 'Priya' });
  const people = [];
  for (let i = 0; i < 3; i++) people.push(await createMember(org.id, 'ANNOTATOR'));
  const reviewer = await createMember(org.id, 'REVIEWER');
  await addToProject(project.id, ...people, reviewer);
  const made = await createWebhook(
    project,
    { url: address(), events: options.events ?? ALL },
    pm.id,
  );
  if (!made.ok) throw new Error(made.error);
  return { org, project, tasks, pm, people, reviewer, hook: made.id, secret: made.secret };
}

const hookRow = (id: string) => prisma.webhook.findUniqueOrThrow({ where: { id } });
const messages = () => prisma.webhookMessage.findMany({ orderBy: { createdAt: 'asc' } });

/** Runs every job that is due at `at`, with the clock standing still. */
const runAt = (at: Date) => runDueJobs(at, { clock: () => at, limit: 100 });

describe('webhook events', () => {
  it('a completed task is sent, signed, with its answer and no person in it', async () => {
    process.env.PUBLIC_URL = 'https://labels.example.test/';
    const { project, tasks, people, hook, secret } = await setup({ rows: 2 });
    await submitWork(project, people[0].id, yes);
    await runDueJobs();

    expect(received).toHaveLength(1);
    const [{ headers, body }] = received;
    const [message] = await messages();
    const sent = JSON.parse(body) as Body;
    expect(sent).toEqual({
      id: message.id,
      event: 'task.completed',
      occurredAt: message.createdAt.toISOString(),
      project: { id: project.id, name: 'Sentiment' },
      task: {
        id: tasks[0].id,
        externalId: 't1',
        batchId: tasks[0].batchId,
        consensus: yes,
        consensusSource: 'majority',
        agreement: 1,
        answers: 1,
        completedAt: message.createdAt.toISOString(),
        corrected: false,
      },
      links: {
        task: `https://labels.example.test/api/v1/projects/${project.id}/tasks?id=${tasks[0].id}`,
      },
    });
    for (const person of people) {
      expect(body).not.toContain(person.id);
      expect(body).not.toContain(person.email);
    }
    expect(headers['labeling-event']).toBe('task.completed');
    expect(headers['labeling-event-id']).toBe(message.id);
    const [, time, mac] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(
      String(headers['labeling-signature']),
    )!;
    expect(Math.abs(Number(time) - Date.now() / 1000)).toBeLessThan(60);
    expect(mac).toBe(createHmac('sha256', secret).update(`${time}.${body}`).digest('hex'));

    expect(message).toMatchObject({ state: 'DELIVERED', attempts: 1 });
    const [shown] = await listMessages(hook, { skip: 0, take: 10 });
    expect(shown).toMatchObject({
      subject: 'task t1',
      deliveries: [{ ok: true, statusCode: 200 }],
    });
  });

  it('a review completes a task, and only the review', async () => {
    const { project, people, reviewer } = await setup({ review: true });
    const work = await submitWork(project, people[0].id, yes);
    expect(await messages()).toHaveLength(0);
    const decided = await recordReview(work.id, reviewer.id, {
      decision: 'FIX',
      qaScore: 3,
      feedback: 'It is negative.',
      correctedAnswer: no,
    });
    expect(decided.ok).toBe(true);
    await runDueJobs();
    expect(events().sort()).toEqual(['batch.completed', 'task.completed']);
    expect(bodies().find((b) => b.task)?.task).toMatchObject({ consensus: no, corrected: false });
  });

  it('a dispute that changes the answer of a complete task sends it again, corrected', async () => {
    const { project, people, reviewer, pm } = await setup({ review: true });
    const work = await submitWork(project, people[0].id, yes);
    await recordReview(work.id, reviewer.id, {
      decision: 'FIX',
      qaScore: 3,
      feedback: 'It is negative.',
      correctedAnswer: no,
    });
    await runDueJobs();
    received = [];
    const opened = await openDispute(work.id, people[0].id, 'Read the last sentence.');
    if (!opened.ok) throw new Error('not opened');
    const dispute = await prisma.dispute.findFirstOrThrow();
    const settled = await resolveDispute(dispute.id, pm.id, {
      outcome: 'OVERTURNED',
      resolution: 'Right.',
    });
    expect(settled.ok).toBe(true);
    await runDueJobs();
    // the batch was done before and is not told about again
    expect(events()).toEqual(['task.completed']);
    expect(bodies()[0].task).toMatchObject({ consensus: yes, corrected: true });
  });

  it('adjudication completes a task and says so', async () => {
    const { project, people, reviewer, tasks } = await setup({ overlap: 2 });
    await prisma.project.update({
      where: { id: project.id },
      data: { agreementThreshold: 0.8, maxExtraAnnotators: 0 },
    });
    await submitWork(project, people[0].id, yes);
    await submitWork(project, people[1].id, no);
    expect(await messages()).toHaveLength(0);
    const done = await adjudicateTask(
      project,
      tasks[0].id,
      reviewer.id,
      { kind: 'own', answer: no },
      'Clear.',
    );
    expect(done).toEqual({ ok: true });
    await runDueJobs();
    expect(events().sort()).toEqual(['batch.completed', 'task.completed']);
    expect(bodies().find((b) => b.task)?.task).toMatchObject({
      consensus: no,
      consensusSource: 'adjudicated',
      answers: 2,
    });
    expect(received.map((r) => r.body).join()).not.toContain('Clear.');
  });

  it('a task that is no longer complete is told about, and completes again later', async () => {
    const { project, people, reviewer } = await setup({ review: true });
    const claims = [];
    // overlap 2 while they claim, then 1, so one approval completes it
    await prisma.project.update({ where: { id: project.id }, data: { overlap: 3 } });
    for (const person of people) claims.push(await submitWork(project, person.id, yes));
    const approve = (id: string) =>
      recordReview(id, reviewer.id, { decision: 'APPROVE', qaScore: 5, feedback: '' });
    await prisma.project.update({ where: { id: project.id }, data: { overlap: 1 } });
    await approve(claims[0].id);
    await prisma.project.update({ where: { id: project.id }, data: { overlap: 3 } });
    await approve(claims[1].id);
    await approve(claims[2].id);
    const sent = (await messages()).map((m) => m.event);
    expect(sent.filter((e) => e === 'task.completed')).toHaveLength(2);
    expect(sent.filter((e) => e === 'task.reopened')).toHaveLength(1);
    expect(sent.filter((e) => e === 'batch.completed')).toHaveLength(2);
    await runDueJobs();
    const reopened = bodies().find((b) => b.event === 'task.reopened')!;
    expect(Object.keys(reopened.task!).sort()).toEqual(['batchId', 'externalId', 'id']);
  });

  it('the same answer counted again sends nothing', async () => {
    const { project, people, reviewer } = await setup({ review: true, overlap: 2 });
    const a = await submitWork(project, people[0].id, yes);
    const b = await submitWork(project, people[1].id, yes);
    await prisma.project.update({ where: { id: project.id }, data: { overlap: 1 } });
    const input = { decision: 'APPROVE' as const, qaScore: 5, feedback: '' };
    await recordReview(a.id, reviewer.id, input);
    await recordReview(b.id, reviewer.id, input);
    expect((await messages()).map((m) => m.event).sort()).toEqual([
      'batch.completed',
      'task.completed',
    ]);
  });

  it('gold and qualification tasks send nothing and are in no number', async () => {
    const { project, tasks, people } = await setup({ rows: 3 });
    await prisma.task.update({
      where: { id: tasks[1].id },
      data: { isGold: true, goldAnswer: yes },
    });
    await prisma.task.update({ where: { id: tasks[2].id }, data: { isQualification: true } });
    // the regular task and the gold task, in whatever order they come
    await submitWork(project, people[0].id, yes);
    await submitWork(project, people[0].id, yes);
    await runDueJobs();
    expect(events().sort()).toEqual(['batch.completed', 'task.completed']);
    expect(bodies().find((b) => b.batch)?.batch).toMatchObject({ tasks: 1 });
    const all = received.map((r) => r.body).join();
    expect(all).not.toMatch(/gold|qualification|position/i);
    expect(all).not.toContain(tasks[1].id);
  });

  it('two people finishing the last two tasks at once send one batch.completed', async () => {
    for (let round = 0; round < 3; round++) {
      await resetDb();
      const { project, people } = await setup({ rows: 2, events: ['batch.completed'] });
      const at = new Date(Date.now() - 10 * 60_000);
      const claims = [];
      for (const person of people.slice(0, 2)) {
        const claim = await claimNextTask(project, person.id, at);
        if (!claim.ok) throw new Error(claim.reason);
        claims.push(claim.assignment);
      }
      await Promise.all(
        claims.map((claim) =>
          submitAssignment(claim.id, claim.userId, {
            answer: yes,
            activeSeconds: 10,
            reviewRequired: false,
          }),
        ),
      );
      expect((await messages()).map((m) => m.event)).toEqual(['batch.completed']);
    }
  });

  it('a batch is done when its last open tasks move elsewhere', async () => {
    const { project, tasks, people, pm } = await setup({ rows: 2, events: ['batch.completed'] });
    const [other] = await createTasks(project.id, [{ text: 'elsewhere' }]);
    await submitWork(project, people[0].id, yes);
    expect(await messages()).toHaveLength(0);
    const picked = { kind: 'picked' as const, ids: [tasks[1].id] };
    const plan = await planMove(project, picked, other.batchId);
    if (!plan.ok) throw new Error(plan.message);
    const moved = await moveTasks(project, picked, other.batchId, plan.plan.digest, pm.id);
    expect(moved.ok).toBe(true);
    await runDueJobs();
    expect(bodies().map((b) => b.batch)).toMatchObject([{ id: tasks[0].batchId, tasks: 1 }]);
  });

  it('goes only to webhooks of the project that are on and subscribed', async () => {
    const { org, project, people, pm, hook } = await setup({ rows: 3, events: ['task.completed'] });
    const elsewhere = await createTestProject(org.id);
    await createWebhook(elsewhere, { url: address('/other'), events: ALL }, pm.id);
    await createWebhook(project, { url: address('/batches'), events: ['batch.completed'] }, pm.id);
    await submitWork(project, people[0].id, yes);
    expect((await messages()).map((m) => m.webhookId)).toEqual([hook]);
    await setWebhookEnabled(project, hook, false, pm.id);
    await submitWork(project, people[0].id, yes);
    expect(await messages()).toHaveLength(1);
  });

  it('a change that is rolled back sends nothing', async () => {
    const { project, hook } = await setup();
    await expect(
      prisma.$transaction(async (tx) => {
        const queued = await queueWebhook(tx, {
          projectId: project.id,
          webhookId: hook,
          event: 'batch.completed',
          data: {},
        });
        expect(queued.queued).toBe(true);
        throw new Error('no');
      }),
    ).rejects.toThrow('no');
    expect(await prisma.job.count()).toBe(0);
    await runDueJobs();
    expect(received).toHaveLength(0);
  });

  it('queueWebhook sends to one webhook, of the project only', async () => {
    const { org, project, pm, hook } = await setup({ events: ['batch.completed'] });
    const other = await createTestProject(org.id);
    const queue = (projectId: string) =>
      prisma.$transaction((tx) =>
        queueWebhook(tx, {
          projectId,
          webhookId: hook,
          // not subscribed to: the caller chose this webhook
          event: 'task.completed',
          data: { note: 'hello' },
        }),
      );
    expect(await queue(other.id)).toEqual({ queued: false, why: 'not_found' });
    expect(await queue(project.id)).toMatchObject({ queued: true });
    await runDueJobs();
    expect(bodies()).toMatchObject([{ event: 'task.completed', note: 'hello' }]);
    await setWebhookEnabled(project, hook, false, pm.id);
    expect(await queue(project.id)).toEqual({ queued: false, why: 'off' });
  });
});

describe('sending webhooks', () => {
  const at = (ms: number) => new Date(start.getTime() + ms);
  let start: Date;
  beforeEach(() => {
    start = new Date();
  });

  it('tries again with a growing delay, with the same id and body', async () => {
    const { project, people, hook } = await setup({ rows: 2, events: ['task.completed'] });
    respond = (res) => res.writeHead(500).end('<b>broken</b>');
    await submitWork(project, people[0].id, yes);
    await runAt(at(0));
    expect((await messages())[0]).toMatchObject({
      state: 'WAITING',
      attempts: 1,
      nextAttemptAt: at(30_000),
    });
    await runAt(at(29_000));
    expect(received).toHaveLength(1);
    await runAt(at(30_000));
    expect((await messages())[0].nextAttemptAt).toEqual(at(90_000));
    expect(await hookRow(hook)).toMatchObject({ failures: 2, failingSince: at(0) });

    respond = (res) => res.writeHead(204).end();
    await runAt(at(90_000));
    expect(received).toHaveLength(3);
    expect(new Set(received.map((r) => r.body)).size).toBe(1);
    expect(new Set(received.map((r) => r.headers['labeling-signature'])).size).toBe(3);
    expect((await messages())[0]).toMatchObject({ state: 'DELIVERED', attempts: 3 });
    expect(await hookRow(hook)).toMatchObject({ failures: 0, failingSince: null, holdUntil: null });
    const [shown] = await listMessages(hook, { skip: 0, take: 10 });
    expect(shown.deliveries.map((d) => [d.statusCode, d.error])).toEqual([
      [204, null],
      [500, 'The address did not answer with a 2xx status.'],
      [500, 'The address did not answer with a 2xx status.'],
    ]);
    // the job counts none of this as attempts of its own
    expect(await prisma.job.findFirstOrThrow()).toMatchObject({ attempts: 1, failedAt: null });
  });

  it('holds the other messages back while an address fails', async () => {
    const { project, people, hook } = await setup({ rows: 2, events: ['task.completed'] });
    respond = (res) => res.writeHead(503).end();
    await submitWork(project, people[0].id, yes);
    await runAt(at(0));
    await submitWork(project, people[0].id, yes);
    await runAt(at(1000));
    expect(received).toHaveLength(1);
    const held = await prisma.webhookMessage.findFirstOrThrow({ where: { attempts: 0 } });
    expect(held.nextAttemptAt).toEqual(at(30_000));
    respond = (res) => res.writeHead(200).end();
    await runAt(at(30_000));
    expect(received).toHaveLength(3);
    expect(await prisma.webhookMessage.count({ where: { state: 'DELIVERED' } })).toBe(2);
    expect(await hookRow(hook)).toMatchObject({ enabled: true, failures: 0 });
  });

  it('turns a webhook off after a day of failures and tells who made it', async () => {
    const { project, people, hook, pm } = await setup({ rows: 3, events: ['task.completed'] });
    respond = (res) => res.writeHead(404).end();
    await submitWork(project, people[0].id, yes);
    await runAt(at(0));
    await runAt(at(23 * HOUR));
    expect(await hookRow(hook)).toMatchObject({ enabled: true });
    await submitWork(project, people[0].id, yes);
    await runAt(at(24 * HOUR));
    expect(await hookRow(hook)).toMatchObject({ enabled: false, gaveUpAt: at(24 * HOUR) });
    expect((await messages()).map((m) => m.state).sort()).not.toContain('WAITING');
    const notices = await prisma.notification.findMany();
    expect(notices).toMatchObject([
      { userId: pm.id, kind: 'webhook.off', link: `/projects/${project.id}/webhooks/${hook}` },
    ]);
    // nothing is queued while it is off, and nothing old is tried
    const before = received.length;
    await submitWork(project, people[0].id, yes);
    await runAt(at(48 * HOUR));
    expect(received).toHaveLength(before);
    expect(await messages()).toHaveLength(2);
  });

  it('tells the managers when who made it is not one any more', async () => {
    const { org, project, people, pm } = await setup({ events: ['task.completed'] });
    const admin = await createMember(org.id, 'ADMIN');
    await prisma.membership.updateMany({ where: { userId: pm.id }, data: { role: 'ANNOTATOR' } });
    respond = (res) => res.writeHead(500).end();
    await submitWork(project, people[0].id, yes);
    await runAt(at(0));
    await runAt(at(25 * HOUR));
    expect((await prisma.notification.findMany()).map((n) => n.userId)).toEqual([admin.id]);
  });

  it('one refused message is given up after a day while others arrive', async () => {
    const { project, people, hook } = await setup({ rows: 3, events: ['task.completed'] });
    const poison = await submitWork(project, people[0].id, yes);
    respond = (res) => {
      const refused = received.at(-1)!.body.includes(poison.taskId);
      res.writeHead(refused ? 422 : 200).end();
    };
    await runAt(at(0));
    await submitWork(project, people[0].id, yes);
    await runAt(at(12 * HOUR));
    await runAt(at(13 * HOUR));
    await submitWork(project, people[0].id, yes);
    await runAt(at(24 * HOUR));
    await runAt(at(25 * HOUR));
    expect(await hookRow(hook)).toMatchObject({ enabled: true });
    expect((await messages()).map((m) => m.state).sort()).toEqual([
      'DELIVERED',
      'DELIVERED',
      'FAILED',
    ]);
  });

  it('sends a message again on request, once, and an old job of it does nothing', async () => {
    const { project, people, hook, pm } = await setup({ events: ['task.completed'] });
    respond = (res) => res.writeHead(500).end();
    await submitWork(project, people[0].id, yes);
    await runAt(at(0));
    await setWebhookEnabled(project, hook, false, pm.id);
    const [message] = await messages();
    expect(message.state).toBe('SKIPPED');
    expect(await sendAgain(project, hook, message.id)).toBe('off');
    await setWebhookEnabled(project, hook, true, pm.id);
    respond = (res) => res.writeHead(200).end();
    received = [];
    const later = at(60_000);
    const both = await Promise.all([
      sendAgain(project, hook, message.id, later),
      sendAgain(project, hook, message.id, later),
    ]);
    expect(both.sort()).toEqual(['not_found', 'queued']);
    // the first job is still there, due now
    expect(await prisma.job.count({ where: { doneAt: null } })).toBe(2);
    await runAt(later);
    expect(received).toHaveLength(1);
    expect(bodies()[0].id).toBe(message.id);
    expect((await messages())[0]).toMatchObject({ state: 'DELIVERED', attempts: 2 });
  });

  it('a new address or secret sends what waits at once', async () => {
    const { project, people, hook, pm } = await setup({ events: ['task.completed'] });
    respond = (res, req) => res.writeHead(req.url === '/right' ? 200 : 404).end();
    await submitWork(project, people[0].id, yes);
    await runAt(at(0));
    await updateWebhook(
      project,
      hook,
      { url: address('/right'), events: ['task.completed'] },
      pm.id,
      at(1000),
    );
    await runAt(at(1000));
    expect((await messages())[0].state).toBe('DELIVERED');
    const old = await hookRow(hook);
    const secret = await renewWebhookSecret(project, hook, pm.id);
    expect(secret).toMatch(/^whsec_/);
    expect((await hookRow(hook)).secret).not.toBe(old.secret);
  });

  it('a test goes to a webhook that is off, is tried once and turns nothing off', async () => {
    const { project, hook, pm } = await setup();
    await setWebhookEnabled(project, hook, false, pm.id);
    respond = (res) => res.writeHead(418).end();
    expect(await sendTest(project, hook)).toBe('queued');
    expect(await sendTest(project, hook)).toBe('waiting');
    await runDueJobs();
    expect(events()).toEqual(['test']);
    expect((await messages())[0]).toMatchObject({ state: 'FAILED', attempts: 1 });
    expect(await hookRow(hook)).toMatchObject({ failures: 0, failingSince: null });
    expect(await sendTest({ id: 'other', orgId: 'x' }, hook)).toBe('not_found');
  });

  it('a run that lost its job writes nothing', async () => {
    const { project, people } = await setup({ events: ['task.completed'] });
    await submitWork(project, people[0].id, yes);
    const job = await prisma.job.findFirstOrThrow();
    await deliverMessage(job.payload, { holds: async () => false, now: () => new Date() });
    expect(received).toHaveLength(1);
    expect((await messages())[0]).toMatchObject({ state: 'WAITING', attempts: 0 });
    expect(await prisma.webhookDelivery.count()).toBe(0);
  });

  it('a webhook deleted with messages waiting leaves jobs that do nothing', async () => {
    const { project, people, hook, pm } = await setup({ events: ['task.completed'] });
    await submitWork(project, people[0].id, yes);
    expect(await deleteWebhook({ ...project, id: 'other' }, hook, pm.id)).toBe(false);
    expect(await deleteWebhook(project, hook, pm.id)).toBe(true);
    await runDueJobs();
    expect(received).toHaveLength(0);
    expect(await prisma.job.count({ where: { doneAt: null } })).toBe(0);
  });

  it('removes finished messages and jobs after 30 days', async () => {
    const { project, people } = await setup({ rows: 2, events: ['task.completed'] });
    await submitWork(project, people[0].id, yes);
    await runDueJobs();
    await submitWork(project, people[0].id, yes);
    const { webhookCleanupJob } = await import('~/models/webhooks.server');
    const month = new Date(Date.now() + 31 * 24 * HOUR);
    const job = await prisma.job.findFirstOrThrow();
    await webhookCleanupJob.run({}, { job, holds: async () => true, now: () => month });
    expect((await messages()).map((m) => m.state)).toEqual(['WAITING']);
    expect(await prisma.job.count({ where: { kind: 'webhook' } })).toBe(1);
  });
});

describe('secrets of webhooks', () => {
  it('are stored encrypted, and refused without a key in production', async () => {
    const { project, hook, secret, pm } = await setup();
    const row = await hookRow(hook);
    expect(row.secret).toMatch(/^v1\./);
    expect(JSON.stringify(row)).not.toContain(secret);
    process.env.NODE_ENV = 'production';
    delete process.env.TOTP_KEY;
    await expect(createWebhook(project, { url: address(), events: ALL }, pm.id)).rejects.toThrow(
      'TOTP_KEY',
    );
    expect(await prisma.webhook.count()).toBe(1);
  });

  it('nothing is sent with a secret that cannot be read', async () => {
    const { project, people, hook } = await setup({ events: ['task.completed'] });
    process.env.TOTP_KEY = 'another-key-0123456789';
    await submitWork(project, people[0].id, yes);
    await runDueJobs();
    expect(received).toHaveLength(0);
    const [shown] = await listMessages(hook, { skip: 0, take: 1 });
    expect(shown.deliveries[0].error).toMatch(/The secret cannot be read/);
  });
});

describe('where a webhook may go', () => {
  const send = (url: string, options: Parameters<typeof sendWebhook>[1] = {}) =>
    sendWebhook({ url, headers: {}, body: '{}' }, options);

  it('refuses a name that leads inside, whatever else it leads to', async () => {
    const resolve = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ];
    expect(await send(`https://evil.example.test:${port}/`, { resolve })).toMatchObject({
      ok: false,
      error: 'address',
      statusCode: null,
    });
    for (const address of ['169.254.169.254', '10.0.0.1', '::1', '::ffff:127.0.0.1', 'fe80::1']) {
      const one = async () => [{ address, family: address.includes(':') ? 6 : 4 }];
      expect(await send('https://evil.example.test/', { resolve: one }), address).toMatchObject({
        error: 'address',
      });
    }
    expect(received).toHaveLength(0);
  });

  it('refuses an address that is not allowed any more', async () => {
    delete process.env.WEBHOOK_INTERNAL_HOSTS;
    expect(await send(address())).toMatchObject({ ok: false, error: 'url' });
    expect(await send(`https://127.0.0.1:${port}/`)).toMatchObject({ ok: false, error: 'url' });
    expect(received).toHaveLength(0);
  });

  it('looks a name up once and connects to that very address', async () => {
    let lookups = 0;
    // the system could not find this name: only the checked address works
    const resolve = async () => {
      lookups += 1;
      return [{ address: '127.0.0.1', family: 4 }];
    };
    expect(await send(address('/', 'hooks.test'), { resolve })).toMatchObject({ ok: true });
    expect(lookups).toBe(1);
    expect(received[0].headers.host).toBe(`hooks.test:${port}`);
  });

  it('does not follow a redirect', async () => {
    respond = (res) => res.writeHead(302, { Location: address('/elsewhere') }).end();
    expect(await send(address())).toMatchObject({ ok: false, error: 'redirect', statusCode: 302 });
    expect(received).toHaveLength(1);
  });

  it('gives up on a slow answer and does not read a long one', async () => {
    respond = () => {};
    const slow = await send(address(), { timeoutMs: 200 });
    expect(slow).toMatchObject({ ok: false, error: 'timeout', statusCode: null });
    const never = () => new Promise<never>(() => {});
    expect(
      await send(address('/', 'hooks.test'), { timeoutMs: 200, resolve: never }),
    ).toMatchObject({ error: 'timeout' });

    let written = 0;
    const closed = new Promise<void>((resolve) => {
      respond = (res) => {
        res.writeHead(200);
        const timer = setInterval(() => {
          res.write('x'.repeat(10_000));
          written += 10_000;
        }, 5);
        res.on('close', () => {
          clearInterval(timer);
          resolve();
        });
      };
    });
    expect(await send(address())).toMatchObject({ ok: true });
    await closed;
    expect(written).toBeLessThan(1_000_000);
  });

  it('names a refused connection and a name that does not exist', async () => {
    expect(await send('http://127.0.0.1:1/')).toMatchObject({ error: 'refused' });
    const resolve = () => Promise.reject(new Error('ENOTFOUND'));
    expect(await send('https://gone.example.test/', { resolve })).toMatchObject({ error: 'dns' });
    // http where https is spoken
    expect(await send(`https://127.0.0.1:${port}/`)).toMatchObject({ ok: false, statusCode: null });
  });
});

describe('the webhook pages', () => {
  async function world() {
    const s = await setup({ rows: 1 });
    const params = { projectId: s.project.id };
    const cookie = await cookieFor(s.pm, s.org.id);
    const path = `/projects/${s.project.id}/webhooks`;
    return { ...s, params, cookie, path, one: { ...params, webhookId: s.hook } };
  }

  it('are for admins and project managers of the organisation', async () => {
    const { org, project, people, reviewer, params, path, one } = await world();
    const other = await createOrg();
    const stranger = await createMember(other.id, 'ADMIN');
    for (const [who, orgId, status] of [
      [people[0], org.id, 403],
      [reviewer, org.id, 403],
      [stranger, other.id, 404],
    ] as const) {
      const cookie = await cookieFor(who, orgId);
      const get = makeRequest(path, { cookie });
      expect(statusOf(await run(listLoader, get, params))).toBe(status);
      expect(statusOf(await run(oneLoader, get, one))).toBe(status);
      const form = { url: address(), events: 'task.completed', intent: 'delete' };
      expect(statusOf(await run(listAction, makeRequest(path, { cookie, form }), params))).toBe(
        status,
      );
      expect(statusOf(await run(oneAction, makeRequest(path, { cookie, form }), one))).toBe(status);
    }
    expect(await prisma.webhook.count({ where: { projectId: project.id } })).toBe(1);
  });

  it('do not open or change a webhook through another project', async () => {
    const { org, cookie, hook } = await world();
    const elsewhere = await createTestProject(org.id);
    const params = { projectId: elsewhere.id, webhookId: hook };
    expect(statusOf(await run(oneLoader, makeRequest('/', { cookie }), params))).toBe(404);
    for (const intent of ['off', 'on', 'test', 'secret', 'delete', 'save']) {
      const form = { intent, url: address(), events: 'task.completed' };
      expect(statusOf(await run(oneAction, makeRequest('/', { cookie, form }), params))).toBe(404);
    }
    expect(await hookRow(hook)).toMatchObject({ enabled: true });
    expect(await prisma.webhookMessage.count()).toBe(0);
  });

  it('show a new secret once and never again', async () => {
    const { project, params, cookie, path } = await world();
    const form = { url: address('/new?token=abc'), events: ['task.completed', 'batch.completed'] };
    const result = await run(listAction, makeRequest(path, { cookie, form }), params);
    const { made } = payload<{ made: { id: string; secret: string } }>(result);
    expect(made.secret).toMatch(/^whsec_/);
    const row = await hookRow(made.id);
    for (const [loader, at] of [
      [listLoader, params],
      [oneLoader, { ...params, webhookId: made.id }],
    ] as const) {
      const shown = JSON.stringify(await run(loader, makeRequest(path, { cookie }), at));
      expect(shown).not.toContain(made.secret);
      expect(shown).not.toContain(row.secret);
    }
    // the trail names the host, not the key in the address and not the secret
    const trail = JSON.stringify(
      await prisma.activity.findMany({ where: { projectId: project.id } }),
    );
    expect(trail).toContain('webhook.created');
    expect(trail).toContain(`127.0.0.1:${port}`);
    expect(trail).not.toMatch(/abc|whsec|\/new/);
  });

  it('refuse an address inside the network and keep what was typed', async () => {
    const { params, cookie, path } = await world();
    const form = { url: 'https://169.254.169.254/latest', events: 'task.completed' };
    const result = await run(listAction, makeRequest(path, { cookie, form }), params);
    expect(statusOf(result)).toBe(400);
    expect(payload(result)).toMatchObject({
      errors: { url: expect.stringMatching(/inside a network/) },
      values: { url: form.url },
    });
    expect(await prisma.webhook.count()).toBe(1);
  });

  it('allow ten webhooks in a project', async () => {
    const { project, pm, params, cookie, path } = await world();
    for (let i = 0; i < 9; i++) {
      await createWebhook(project, { url: address(`/${i}`), events: ALL }, pm.id);
    }
    const form = { url: address('/eleven'), events: 'task.completed' };
    const result = await run(listAction, makeRequest(path, { cookie, form }), params);
    expect(statusOf(result)).toBe(409);
    expect(await prisma.webhook.count()).toBe(10);
  });

  it('record what changed, and nothing for a save that changes nothing', async () => {
    const { project, cookie, one } = await world();
    const post = (form: Record<string, string | string[]>) =>
      run(oneAction, makeRequest('/', { cookie, form }), one);
    await post({ intent: 'save', url: address(), events: ALL });
    await post({ intent: 'save', url: address('/b'), events: ['task.completed'] });
    await post({ intent: 'off' });
    await post({ intent: 'off' });
    await post({ intent: 'on' });
    await post({ intent: 'secret' });
    expect(locationOf(await post({ intent: 'delete' }))).toBe(`/projects/${project.id}/webhooks`);
    const trail = await prisma.activity.findMany({
      where: { projectId: project.id },
      select: { action: true, detail: true },
    });
    const host = `127.0.0.1:${port}`;
    expect(trail.map((t) => describeActivity(t.action, t.detail)).sort()).toEqual(
      [
        `made a webhook to ${host} for ${ALL.join(', ')}`,
        `changed the webhook to ${host}: its address and its events to task.completed`,
        `turned the webhook to ${host} off`,
        `turned the webhook to ${host} on`,
        `made a new secret for the webhook to ${host}`,
        `deleted the webhook to ${host}`,
      ].sort(),
    );
    expect(await prisma.webhook.count()).toBe(0);
  });

  it('send a test and then a message again', async () => {
    const { project, people, hook, cookie, one } = await world();
    const post = (form: Record<string, string>) =>
      run(oneAction, makeRequest('/', { cookie, form }), one);
    expect(payload(await post({ intent: 'test' })).message).toMatch(/^Sending a test/);
    expect(payload(await post({ intent: 'test' })).message).toMatch(/on its way already/);
    await runDueJobs();
    expect(events()).toEqual(['test']);
    await submitWork(project, people[0].id, yes);
    await prisma.webhookMessage.updateMany({
      where: { webhookId: hook, event: 'task.completed' },
      data: { state: 'FAILED' },
    });
    const failed = await prisma.webhookMessage.findFirstOrThrow({ where: { state: 'FAILED' } });
    expect(statusOf(await post({ intent: 'again', messageId: failed.id }))).toBe(200);
    expect(statusOf(await post({ intent: 'again', messageId: failed.id }))).toBe(409);
    expect(statusOf(await post({ intent: 'nope' }))).toBe(400);
  });

  it('are not copied with a project', async () => {
    const { project, pm } = await world();
    const copy = await duplicateProject(project, pm.id);
    expect(await prisma.webhook.count({ where: { projectId: copy.id } })).toBe(0);
  });
});
