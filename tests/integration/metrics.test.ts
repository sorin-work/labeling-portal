import { Prisma } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { JOB_KIND_NAMES } from '~/domain/job-kinds';
import { setLlmProvider, llmProvider, type LlmRequest } from '~/lib/llm.server';
import { metricsAnswer, serveWorkerMetrics } from '~/models/metrics.server';
import { loader } from '~/routes/metrics';

import {
  cookieFor,
  createMember,
  createOrg,
  createTestProject,
  makeRequest,
  prisma,
  resetDb,
  run,
} from './helpers';

const TOKEN = 'metrics-token-of-the-tests';
const now = new Date('2026-12-23T12:00:00Z');
const ago = (hours: number) => new Date(now.getTime() - hours * 3600_000);
const env = { ...process.env };

beforeEach(async () => {
  await resetDb();
  process.env.METRICS_TOKEN = TOKEN;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  process.env = { ...env };
  vi.restoreAllMocks();
});

const ask = async (authorization?: string) =>
  (await run(
    loader,
    makeRequest('/metrics', authorization ? { headers: { Authorization: authorization } } : {}),
  )) as Response;

/** The numbers as `name{labels}` with their value. */
async function read(at = now): Promise<Map<string, number>> {
  const { status, body } = await metricsAnswer(`Bearer ${TOKEN}`, { database: true, now: at });
  expect(status).toBe(200);
  return new Map(
    body
      .split('\n')
      .filter((line) => line && !line.startsWith('#'))
      .map((line): [string, number] => {
        const at = line.lastIndexOf(' ');
        return [line.slice(0, at), Number(line.slice(at + 1))];
      }),
  );
}

const job = (data: Partial<Prisma.JobCreateManyInput>): Prisma.JobCreateManyInput => ({
  kind: 'webhook',
  payload: {},
  runAt: ago(1),
  ...data,
});

describe('who may read the numbers', () => {
  it('nobody without a token in the environment', async () => {
    delete process.env.METRICS_TOKEN;
    expect((await ask(`Bearer ${TOKEN}`)).status).toBe(404);
    expect((await ask('Bearer ')).status).toBe(404);
    // one that is easily guessed, or that everybody can read in the repository
    for (const weak of ['short', 'change-me-to-something-long']) {
      process.env.METRICS_TOKEN = weak;
      expect((await ask(`Bearer ${weak}`)).status).toBe(404);
    }
  });

  it('only who has that token, and no admin', async () => {
    const org = await createOrg();
    const admin = await createMember(org.id, 'ADMIN');
    const cookie = await cookieFor(admin, org.id);
    const wrong = [undefined, 'Bearer', 'Bearer x', `Bearer ${TOKEN}x`, `Basic ${TOKEN}`, TOKEN];
    for (const header of wrong) {
      const answer = await ask(header);
      expect(answer.status, header).toBe(401);
      expect(answer.headers.get('WWW-Authenticate')).toBe('Bearer');
      expect(await answer.text()).not.toContain('labeling_');
    }
    const session = (await run(loader, makeRequest('/metrics', { cookie }))) as Response;
    expect(session.status).toBe(401);
    // the token in the address would be in logs
    const inAddress = (await run(loader, makeRequest(`/metrics?token=${TOKEN}`))) as Response;
    expect(inAddress.status).toBe(401);

    const answer = await ask(`Bearer ${TOKEN}`);
    expect(answer.status).toBe(200);
    expect(answer.headers.get('Content-Type')).toBe('text/plain; version=0.0.4; charset=utf-8');
    expect(answer.headers.get('Cache-Control')).toBe('no-store');
    expect(await answer.text()).toContain('labeling_database_up 1');
  });
});

describe('the numbers of the database', () => {
  it('count the jobs of each kind', async () => {
    await prisma.job.createMany({
      data: [
        job({ runAt: ago(5) }),
        job({ runAt: ago(2), attempts: 1, lastError: 'it broke' }),
        // for later, so not late
        job({ runAt: ago(-3) }),
        // held by a process, and one whose process went away
        job({ runAt: ago(20), lockedUntil: ago(-1), lockedBy: 'a' }),
        job({ kind: 'forecast', runAt: ago(9), lockedUntil: ago(1), lockedBy: 'a' }),
        job({ kind: 'forecast', doneAt: ago(1), runAt: ago(30) }),
        job({ kind: 'mail-notices', failedAt: ago(23), lastError: 'no' }),
        job({ kind: 'mail-notices', failedAt: ago(25), lastError: 'no' }),
        // of another version of the app
        job({ kind: 'from-the-future', runAt: ago(1) }),
      ],
    });
    const numbers = await read();
    expect(numbers.get('labeling_jobs_waiting{kind="webhook"}')).toBe(3);
    expect(numbers.get('labeling_jobs_retrying{kind="webhook"}')).toBe(1);
    expect(numbers.get('labeling_jobs_running{kind="webhook"}')).toBe(1);
    expect(numbers.get('labeling_jobs_oldest_due_seconds{kind="webhook"}')).toBe(5 * 3600);
    expect(numbers.get('labeling_jobs_oldest_due_seconds{kind="forecast"}')).toBe(9 * 3600);
    expect(numbers.get('labeling_jobs_failed_last_day{kind="mail-notices"}')).toBe(1);
    expect(numbers.get('labeling_jobs_waiting{kind="other"}')).toBe(1);
    // the kinds with nothing are there as well, so an alert has something to look at
    for (const kind of JOB_KIND_NAMES) {
      expect(numbers.has(`labeling_jobs_waiting{kind="${kind}"}`)).toBe(true);
      expect(numbers.has(`labeling_job_runs_total{kind="${kind}",result="failed"}`)).toBe(true);
    }
  });

  it('count webhooks that do not arrive, without tests', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id);
    const webhook = (data: object) =>
      prisma.webhook.create({
        data: { projectId: project.id, url: 'https://x.example', secret: 's', events: [], ...data },
      });
    const failing = await webhook({ failingSince: ago(1) });
    await webhook({ enabled: false, gaveUpAt: ago(1), failingSince: ago(25) });
    await webhook({ enabled: false });
    await webhook({});
    const message = (data: object) => ({
      webhookId: failing.id,
      event: 'task.completed',
      payload: {},
      state: 'FAILED' as const,
      finishedAt: ago(1),
      ...data,
    });
    await prisma.webhookMessage.createMany({
      data: [
        message({}),
        message({ event: 'test' }),
        message({ state: 'DELIVERED' }),
        message({ finishedAt: ago(30) }),
      ],
    });
    const numbers = await read();
    expect(numbers.get('labeling_webhooks_failing')).toBe(1);
    expect(numbers.get('labeling_webhooks_turned_off')).toBe(1);
    expect(numbers.get('labeling_webhook_messages_failed_last_day')).toBe(1);
  });

  it('say how old the newest good dump is, and nothing without the backup service', async () => {
    expect((await read()).has('labeling_backup_age_seconds')).toBe(false);
    expect((await read()).has('labeling_backup_late')).toBe(false);
    const dump = { startedAt: ago(40), intervalSeconds: 86_400 };
    await prisma.backupRun.create({ data: { ...dump, finishedAt: ago(40), ok: true, file: 'a' } });
    await prisma.backupRun.create({ data: { ...dump, finishedAt: ago(1), ok: false } });
    const numbers = await read();
    expect(numbers.get('labeling_backup_age_seconds')).toBe(40 * 3600);
    expect(numbers.get('labeling_backup_late')).toBe(1);
    expect(numbers.get('labeling_backup_failed')).toBe(1);
  });

  it('are left out when the database does not answer in time, and the rest is there', async () => {
    let free!: () => void;
    const held = new Promise<void>((resolve) => (free = resolve));
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const blocker = prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`LOCK TABLE "Job" IN ACCESS EXCLUSIVE MODE`;
        locked();
        await held;
      },
      { timeout: 20_000 },
    );
    await isLocked;
    const began = performance.now();
    // Prometheus and somebody who looks at the same moment
    const both = await Promise.all([read(), read()]);
    expect(performance.now() - began).toBeLessThan(6000);
    free();
    await blocker;
    for (const numbers of both) {
      expect(numbers.get('labeling_database_up')).toBe(0);
      expect(numbers.has('labeling_jobs_waiting{kind="webhook"}')).toBe(false);
      expect(numbers.has('labeling_errors_total')).toBe(true);
    }
    expect((await read()).get('labeling_database_up')).toBe(1);
  });

  it('read a few rows out of many finished ones', async () => {
    // finished jobs are kept, one per import and per checked submission
    await prisma.$executeRaw`
      INSERT INTO "Job" (id, kind, payload, "runAt", "doneAt", "failedAt", "createdAt")
      SELECT 'j' || g, 'llm-check', '{}', ts, CASE WHEN g % 100 <> 0 THEN ts END,
        CASE WHEN g % 100 = 0 THEN ts END, ts
      FROM (
        SELECT g, '2026-12-01'::timestamp + g * interval '10 seconds' AS ts
        FROM generate_series(1, 50000) g
      ) s`;
    await prisma.job.createMany({ data: Array.from({ length: 20 }, () => job({})) });
    await prisma.$executeRaw`ANALYZE "Job"`;
    const plans: string[] = [];
    for (const where of [
      Prisma.sql`"doneAt" IS NULL AND "failedAt" IS NULL`,
      Prisma.sql`"failedAt" > '2026-12-06'`,
    ]) {
      const rows = await prisma.$queryRaw<Array<{ 'QUERY PLAN': string }>>`
        EXPLAIN SELECT kind, count(*), min("runAt") FROM "Job" WHERE ${where} GROUP BY kind`;
      plans.push(rows.map((r) => r['QUERY PLAN']).join('\n'));
    }
    expect(plans[0]).toContain('Job_open_runAt_idx');
    expect(plans[1]).toContain('Job_failedAt_idx');
    expect(plans.join()).not.toContain('Seq Scan');
    expect((await read()).get('labeling_jobs_waiting{kind="webhook"}')).toBe(20);
  });
});

describe('the numbers of a process', () => {
  it('count calls to the language model by a model out of the list', async () => {
    const usage = { inputTokens: 100, outputTokens: 7 };
    setLlmProvider({
      complete: async ({ model }) =>
        model === 'made-up'
          ? {
              ok: false,
              error: 'bad_request',
              model: null,
              usage: { inputTokens: 0, outputTokens: 0 },
            }
          : { ok: true, value: {}, model, usage },
    });
    const before = await read();
    const call = (model: string) => llmProvider()!.complete({ model } as LlmRequest);
    await call('claude-opus-5-6');
    await call('made-up');
    setLlmProvider(undefined);
    const after = await read();
    const up = (name: string) => (after.get(name) ?? 0) - (before.get(name) ?? 0);
    expect(up('labeling_llm_calls_total{model="claude-opus-5-6",result="ok"}')).toBe(1);
    expect(up('labeling_llm_tokens_total{model="claude-opus-5-6",direction="input"}')).toBe(100);
    expect(up('labeling_llm_calls_total{model="other",result="bad_request"}')).toBe(1);
  });

  it('are served by the worker as well, without those of the database', async () => {
    const server = serveWorkerMetrics(0);
    try {
      const port = await vi.waitFor(() => {
        const found = server?.port();
        if (!found) throw new Error('not listening yet');
        return found;
      });
      const url = `http://127.0.0.1:${port}`;
      expect((await fetch(`${url}/metrics`)).status).toBe(401);
      expect((await fetch(`${url}/anything`)).status).toBe(404);
      const headers = { Authorization: `Bearer ${TOKEN}` };
      const text = await (await fetch(`${url}/metrics`, { headers })).text();
      expect(text).toContain('labeling_job_runs_total');
      expect(text).not.toContain('labeling_database_up');
    } finally {
      await server?.close();
    }
    delete process.env.METRICS_TOKEN;
    expect(serveWorkerMetrics(0)).toBeNull();
  });
});
