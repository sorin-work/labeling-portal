import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { StatusItem } from '~/domain/server-status';
import { statusFacts } from '~/models/server-status.server';
import { loader } from '~/routes/server-status';

import {
  cookieFor,
  createMember,
  createOrg,
  createTasks,
  createTestProject,
  makeRequest,
  payload,
  prisma,
  resetDb,
  run,
  statusOf,
} from './helpers';

const env = { ...process.env };
const ago = (hours: number) => new Date(Date.now() - hours * 3600_000);

beforeEach(async () => {
  await resetDb();
  process.env.SMTP_URL = 'smtp://127.0.0.1:1';
  process.env.MAIL_FROM = 'labels@example.test';
  process.env.PUBLIC_URL = 'https://labels.example.test';
  // only looked at; nothing is called in a test
  process.env.ANTHROPIC_API_KEY = 'a-key-of-the-tests';
});
afterEach(() => {
  process.env = { ...env };
});

/** An organisation with one of everything that can go wrong. */
async function trouble(name: string) {
  const org = await createOrg(name);
  const admin = await createMember(org.id, 'ADMIN');
  const project = await createTestProject(org.id, { name: `${name} project` });
  const [task] = await createTasks(project.id, [{ text: 'a' }]);
  const webhook = await prisma.webhook.create({
    data: {
      projectId: project.id,
      url: `https://${name.toLowerCase()}.example/secret-path`,
      secret: 's',
      events: [],
      failingSince: ago(3),
    },
  });
  const failed = { failedAt: ago(1), attempts: 5, lastError: `left by ${name}` };
  const run_ = await prisma.llmSuggestionRun.create({
    data: {
      projectId: project.id,
      batchId: task.batchId,
      state: 'FAILED',
      stopReason: 'billing',
      model: 'claude-opus-5-6',
      guidance: '',
      holdoutPercent: 0,
      tokenLimit: 1,
    },
  });
  await prisma.job.createMany({
    data: [
      { kind: 'prelabel', payload: { batchId: task.batchId }, runAt: ago(2), ...failed },
      { kind: 'work-signs', payload: { projectId: project.id }, runAt: ago(2), ...failed },
      { kind: 'llm-suggest', payload: { runId: run_.id, slice: 1 }, runAt: ago(2), ...failed },
      // these have lines of their own
      { kind: 'webhook', payload: { messageId: 'm' }, runAt: ago(2), ...failed },
      { kind: 'mail-reset', payload: { email: `${name}@example.test` }, runAt: ago(2), ...failed },
      {
        kind: 'mail-invite',
        payload: { orgId: org.id, userId: admin.id },
        runAt: ago(-1),
        createdAt: ago(4),
        lastError: 'The mail server could not be reached.',
      },
    ],
  });
  return { org, admin, project, webhook, cookie: await cookieFor(admin, org.id) };
}

async function open(cookie: string) {
  const { items } = payload<{ items: StatusItem[] }>(
    await run(loader, makeRequest('/server', { cookie })),
  );
  return new Map(items.map((item) => [item.id, item]));
}

describe('the page about the server', () => {
  it('is for admins', async () => {
    const org = await createOrg();
    for (const role of ['PROJECT_MANAGER', 'REVIEWER', 'ANNOTATOR', 'CLIENT'] as const) {
      const cookie = await cookieFor(await createMember(org.id, role), org.id);
      expect(statusOf(await run(loader, makeRequest('/server', { cookie }))), role).toBe(403);
    }
    expect(statusOf(await run(loader, makeRequest('/server')))).toBe(302);
  });

  it('tells an admin about their own organisation and never about another', async () => {
    const [north, south] = [await trouble('North'), await trouble('South')];
    for (const [own, other] of [
      [north, south],
      [south, north],
    ]) {
      const items = await open(own.cookie);
      expect(items.get('failed-jobs')?.list).toHaveLength(3);
      expect(items.get('webhooks')?.list).toHaveLength(1);
      expect(items.get('llm')?.says).toContain('credit');
      expect(items.get('mail')?.says).toMatch(/^Mail has not gone out since .*be reached\.$/);
      const said = JSON.stringify([...items.values()]);
      expect(said).toContain(own.project.id);
      expect(said).not.toContain(other.project.id);
      expect(said).not.toContain(other.project.name);
      expect(said).not.toContain(other.org.name);
      expect(said.toLowerCase()).not.toContain(`${other.org.name.toLowerCase()}.example`);
      // neither the address of a webhook nor what a job left behind
      expect(said).not.toContain('secret-path');
      expect(said).not.toContain('left by');
    }
    const quiet = await createOrg('Quiet');
    const cookie = await cookieFor(await createMember(quiet.id, 'ADMIN'), quiet.id);
    const items = await open(cookie);
    expect(items.has('failed-jobs')).toBe(false);
    expect(items.has('webhooks')).toBe(false);
    expect(items.get('mail')?.state).toBe('fine');
  });

  it('forgets a daily job that failed once a later one has worked', async () => {
    const org = await createOrg();
    const daily = { kind: 'forecast', payload: {}, createdAt: ago(20) };
    const { id } = await prisma.job.create({
      data: { ...daily, runAt: ago(20), failedAt: ago(19) },
    });
    const failed = async () => (await statusFacts(org.id)).jobs.failed;
    expect(await failed()).toMatchObject([{ id, kind: 'forecast', project: null }]);
    await prisma.job.create({ data: { ...daily, runAt: ago(1), doneAt: ago(1) } });
    expect(await failed()).toEqual([]);
  });

  it('knows a mail server that is down from one address that was refused', async () => {
    const org = await createOrg();
    const mail = (data: object) =>
      prisma.job.create({
        data: { kind: 'mail-invite', payload: { orgId: org.id }, runAt: ago(1), ...data },
      });
    const facts = async () => {
      const { mail } = await statusFacts(org.id);
      if (!mail.on) throw new Error('mail is off');
      return mail;
    };
    // failed at its first of ten tries: the address is the problem
    const refused = { failedAt: ago(5), attempts: 1, maxAttempts: 10, lastError: 'refused' };
    await mail({ createdAt: ago(5), ...refused });
    expect(await facts()).toMatchObject({ since: null, last: { error: 'refused' } });

    const down = { lastError: 'no answer', attempts: 2, maxAttempts: 10 };
    const first = await mail({ createdAt: ago(4), ...down });
    await mail({ createdAt: ago(2), ...down });
    expect((await facts()).since).toEqual(first.createdAt);
    // one went out in between
    await mail({ createdAt: ago(3), doneAt: ago(3) });
    expect((await facts()).since?.getTime()).toBeGreaterThan(ago(2.5).getTime());
    await mail({ createdAt: ago(1), doneAt: ago(1) });
    expect((await facts()).since).toBeNull();
  });

  it('forgets trouble with the language model once a call has worked', async () => {
    const { org, project } = await trouble('North');
    const found = async () => (await statusFacts(org.id)).llm.trouble;
    expect(await found()).toMatchObject({ error: 'billing', project: { id: project.id } });
    const { id: _id, ...failed } = await prisma.llmSuggestionRun.findFirstOrThrow();
    const finishedAt = new Date(failed.createdAt.getTime() + 60_000);
    await prisma.llmSuggestionRun.create({
      data: { ...failed, state: 'DONE', stopReason: null, finishedAt },
    });
    expect(await found()).toBeNull();
  });

  it('sees jobs that nobody does, whoever they are for', async () => {
    const org = await createOrg();
    const cookie = await cookieFor(await createMember(org.id, 'ADMIN'), org.id);
    expect((await open(cookie)).get('jobs')?.state).toBe('fine');
    await prisma.job.create({ data: { kind: 'prelabel', payload: {}, runAt: ago(20) } });
    process.env.JOBS_IN_WEB = 'false';
    expect((await open(cookie)).get('jobs')).toMatchObject({
      state: 'look',
      says: expect.stringMatching(/^Nothing has worked on them since/),
      todo: expect.stringContaining('worker'),
    });
  });
});
