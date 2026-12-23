import { request as httpRequest } from 'node:http';

import type { RouteConfigEntry } from '@react-router/dev/routes';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { JOB_KIND_NAMES } from '~/domain/job-kinds';
import { hashToken, newToken } from '~/lib/tokens.server';
import { enqueueJob, processDueJobs } from '~/lib/jobs.server';
import { runDueJobs } from '~/models/jobs.server';

import routes from '../../app/routes';
import { startApp, type AppServer } from './app-server';
import { clientWorld, type ClientWorld } from './client-world';
import { cookieFor, createMember, prisma, resetDb, createOrg } from './helpers';

/**
 * What the server writes to its log, and what `/metrics` says: every line and
 * every number is caught while real requests with marked values come in, good
 * ones and ones that break, and none of the marks may be in there.
 */

const TOKEN = 'metrics-token-of-the-tests';
/** In everything a request can carry. */
const MARK = 'xq7zmark';

let app: AppServer;
let printed: string[] = [];
const env = { ...process.env };

/** Everything written, whichever way: `console`, or straight to the two streams. */
function listen() {
  printed = [];
  const keep = (...args: unknown[]) => {
    // an error as Node would print it, with its message and all it holds
    printed.push(
      args
        .map((a) =>
          a instanceof Error
            ? `${a.stack} ${JSON.stringify(a)}`
            : typeof a === 'string'
              ? a
              : JSON.stringify(a),
        )
        .join(' '),
    );
  };
  for (const name of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, name).mockImplementation(keep);
  }
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, 'write').mockImplementation((text) => {
      keep(String(text));
      return true;
    });
  }
}

type Line = Record<string, unknown> & { event: string; level: string; id?: string };
const lines = (): Line[] => printed.map((text) => JSON.parse(text) as Line);

/** The line of a request is written once its last byte is out, a moment after the answer. */
async function lineOf(id: string | null): Promise<Line> {
  return vi.waitFor(() => {
    const found = lines().find((line) => line.event === 'request' && line.id === id);
    if (!found) throw new Error(`no line for ${id}`);
    return found;
  });
}

const metrics = async () =>
  (await fetch(`${app.url}/metrics`, { headers: { Authorization: `Bearer ${TOKEN}` } })).text();

beforeAll(async () => {
  app = await startApp();
}, 120_000);
afterAll(() => app.stop());

beforeEach(() => {
  process.env.LOG_FORMAT = 'json';
  process.env.METRICS_TOKEN = TOKEN;
  delete process.env.TRUST_PROXY;
  listen();
});
afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...env };
});

describe('a request', () => {
  beforeEach(async () => {
    await resetDb();
    // with no organisation every page leads to /setup
    await createOrg();
  });

  it('is one line with its id, which is in the answer too', async () => {
    const answer = await fetch(`${app.url}/login?next=/${MARK}`);
    expect(answer.status).toBe(200);
    const id = answer.headers.get('X-Request-Id');
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    await answer.text();
    expect(await lineOf(id)).toEqual({
      time: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
      level: 'info',
      event: 'request',
      id,
      method: 'GET',
      route: '/login',
      status: 200,
      ms: expect.any(Number),
    });
    expect(lines()).toHaveLength(1);
  });

  it('that breaks leads from the page to the place in the code', async () => {
    const cookie = await signedIn();
    // PostgreSQL takes no text with a zero byte
    const answer = await fetch(`${app.url}/projects/${MARK}%00`, { headers: { Cookie: cookie } });
    expect(answer.status).toBe(500);
    const id = answer.headers.get('X-Request-Id');
    const page = await answer.text();
    expect(page).toContain('Something went wrong');
    // on the page to read out, and in a tag for the browser
    expect(page.split(id!).length - 1).toBeGreaterThanOrEqual(2);
    expect(await lineOf(id)).toMatchObject({
      level: 'error',
      route: '/projects/:projectId',
      status: 500,
    });
    const errors = lines().filter((line) => line.event === 'error');
    expect(errors.length).toBeGreaterThan(0);
    for (const error of errors) {
      expect(error).toMatchObject({ id, what: 'a request broke', error: /./ });
      expect((error.stack as string[]).join('\n')).toMatch(/projects\.server\.ts:\d+/);
    }
    expect(printed.join('\n')).not.toContain(MARK);
  });

  it('for the data of a page has the route of the page', async () => {
    const cookie = await signedIn();
    const answer = await fetch(`${app.url}/projects/${MARK}%00.data`, {
      headers: { Cookie: cookie },
    });
    await answer.text();
    expect(await lineOf(answer.headers.get('X-Request-Id'))).toMatchObject({
      route: '/projects/:projectId',
      status: 500,
    });
    expect(printed.join('\n')).not.toContain(MARK);
  });

  it('with an address nobody can read is refused without printing it', async () => {
    const status = await rawGet(`/${MARK}/%E0%A4%A`);
    expect(status).toBe(400);
    await vi.waitFor(() => expect(lines()).toHaveLength(1));
    expect(lines()[0]).toMatchObject({ route: '*', status: 400 });
    expect(printed.join('\n')).not.toContain(MARK);
  });

  it('takes the id of a proxy it is told to trust, if it is one', async () => {
    const ask = async (given: string) => {
      const answer = await fetch(`${app.url}/healthz`, { headers: { 'X-Request-Id': given } });
      return answer.headers.get('X-Request-Id');
    };
    const id = '0b0e4a52-6d5c-4a4e-9f0e-5a4c0f3b8f11';
    // anybody can send a header
    expect(await ask(id)).not.toBe(id);
    process.env.TRUST_PROXY = 'true';
    expect(await ask(id)).toBe(id);
    expect(await ask('ann@example.com')).toMatch(/^[0-9a-f]{12}$/);
    expect(await ask('a'.repeat(65))).toMatch(/^[0-9a-f]{12}$/);
  });

  it('whose client leaves is a line too', async () => {
    await prisma.$executeRaw`SELECT 1`;
    await new Promise<void>((resolve) => {
      const req = httpRequest(`${app.url}/login`, {
        method: 'POST',
        headers: { 'Content-Length': '10' },
      });
      req.on('error', () => resolve());
      req.on('close', () => resolve());
      req.write('a');
      setTimeout(() => req.destroy(), 100);
    });
    await vi.waitFor(() =>
      expect(lines().find((l) => l.event === 'request')).toMatchObject({
        route: '/login',
        cut: true,
      }),
    );
  });
});

describe('a job', () => {
  beforeEach(resetDb);

  it('is one line, and one that breaks says where without what', async () => {
    const now = new Date('2026-12-23T12:00:00Z');
    const { id } = await enqueueJob(prisma, {
      kind: 'prelabel',
      payload: { batchId: MARK },
      runAt: now,
      maxAttempts: 2,
    });
    const handlers = {
      prelabel: {
        run: async () => {
          await prisma.user.create({ data: { email: `${MARK}@example.com` } as never });
        },
      },
    };
    await processDueJobs(handlers, now, { clock: () => now });
    await processDueJobs(handlers, new Date(now.getTime() + 60_000), { clock: () => now });
    expect(lines()).toMatchObject([
      { event: 'error', level: 'warn', job: id, what: 'a job broke and is tried again' },
      { event: 'job', job: id, kind: 'prelabel', result: 'again', attempt: 1 },
      { event: 'error', level: 'error', job: id, what: 'a job gave up' },
      { event: 'job', job: id, kind: 'prelabel', result: 'failed', attempt: 2 },
    ]);
    expect(lines()[0]).toMatchObject({ error: 'PrismaClientValidationError' });
    expect(printed.join('\n')).not.toContain(MARK);
  });
});

/**
 * The walk: every route, as an admin, with a mark in whatever can be sent. Some
 * answer, many refuse and some break. That is the point.
 */
describe('everything written', () => {
  type Entry = { path: string };
  const flatten = (entries: RouteConfigEntry[], parent = ''): Entry[] =>
    entries.flatMap((entry) => {
      const path = [parent, entry.path].filter(Boolean).join('/');
      return [
        ...(entry.path || entry.index ? [{ path: `/${path}` }] : []),
        ...flatten(entry.children ?? [], path),
      ];
    });
  const paths = [...new Set(flatten(routes as RouteConfigEntry[]).map((r) => r.path))];

  let w: ClientWorld;
  beforeAll(async () => {
    await resetDb();
    w = await clientWorld();
  });

  it('holds nobody, no text and no address, whatever comes in', async () => {
    const admin = await createMember(w.org.id, 'ADMIN', {
      name: `Name ${MARK}`,
      email: `${MARK}@example.com`,
    });
    await prisma.project.update({
      where: { id: w.project.id },
      data: { name: `Project ${MARK}`, instructions: `Do ${MARK}` },
    });
    await prisma.$executeRaw`UPDATE "Task" SET data = jsonb_build_object('text', ${`Task ${MARK}`}::text)`;
    const cookie = await cookieFor(admin, w.org.id);
    const token = newToken();
    await prisma.apiToken.create({
      data: {
        orgId: w.org.id,
        userId: admin.id,
        name: MARK,
        prefix: 'lp_test',
        tokenHash: hashToken(token),
        scopes: ['READ', 'IMPORT', 'MANAGE'],
      },
    });

    const fill = (path: string, value: (name: string) => string) =>
      path.replace(/:(\w+)|\*/g, (_, name: string | undefined) =>
        encodeURIComponent(value(name ?? '*')),
      );
    const seen = new Map<number, number>();
    const send = async (path: string, init: RequestInit = {}) => {
      const answer = await fetch(`${app.url}${path}`, {
        ...init,
        redirect: 'manual',
        headers: {
          Cookie: cookie,
          Authorization: `Bearer ${token}`,
          'User-Agent': MARK,
          Referer: `${app.url}/${MARK}`,
          'X-Request-Id': `${MARK}-${MARK}`,
          'X-Forwarded-For': MARK,
          ...init.headers,
        },
      });
      await answer.arrayBuffer();
      seen.set(answer.status, (seen.get(answer.status) ?? 0) + 1);
    };
    const form = () => {
      const body = new FormData();
      for (const name of ['intent', 'name', 'email', 'password', 'text', 'answer', 'feedback'])
        body.set(name, `${MARK}\u0000`);
      body.set('file', new File([`text\n${MARK}`], `${MARK}.csv`));
      return body;
    };
    const search = `?q=${MARK}&token=${MARK}&next=/${MARK}&page=${MARK}`;
    const walks = paths.map((path) => async () => {
      // pages with real rows in them, their data, and ids that are none or that break
      const real = fill(path, (name) => w.params[name] ?? MARK);
      await send(`${real}${search}`);
      await send(`${real === '/' ? '/_root' : real}.data${search}`);
      await send(fill(path, () => MARK));
      await send(fill(path, () => `${MARK}\u0000`));
      await send(`${fill(path, () => `${MARK}\u0000`)}${search}`, {
        method: 'POST',
        body: form(),
      });
      await send(real, {
        method: 'PUT',
        body: `{"${MARK}": "${MARK}`,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    for (let i = 0; i < walks.length; i += 6) {
      await Promise.all(walks.slice(i, i + 6).map((walk) => walk()));
    }
    // signing in and asking for a link, by somebody who is and somebody who is not there
    for (const path of ['/login', '/forgot-password']) {
      for (const email of [`${MARK}@example.com`, `not-${MARK}@example.com`]) {
        await send(path, {
          method: 'POST',
          body: new URLSearchParams({ email, password: MARK }),
        });
      }
    }
    // and a job of every kind, with real ids and marks where there are none
    process.env.SMTP_URL = 'smtp://127.0.0.1:1';
    process.env.MAIL_FROM = `${MARK}@example.com`;
    process.env.PUBLIC_URL = `https://${MARK}.example`;
    for (const kind of JOB_KIND_NAMES) {
      const payload = {
        ...{ orgId: w.org.id, userId: admin.id, projectId: w.project.id, batchId: w.batchId },
        ...{ email: `${MARK}@example.com`, at: new Date().toISOString(), when: 'NOW' },
        ...{ messageId: MARK, versionId: MARK, automationId: MARK, resultId: MARK, runId: MARK },
      };
      await enqueueJob(prisma, { kind, payload, maxAttempts: 2 });
      await enqueueJob(prisma, { kind, payload: { ...payload, projectId: `${MARK}\u0001` } });
    }
    for (let i = 0; i < 5; i += 1) await runDueJobs(new Date(Date.now() + i * 3600_000));

    // it has to have broken somewhere, or it proves nothing
    expect(seen.get(200) ?? 0).toBeGreaterThan(50);
    expect(seen.get(500) ?? 0).toBeGreaterThan(20);
    const requests = [...seen.values()].reduce((a, b) => a + b, 0);
    await vi.waitFor(() =>
      expect(lines().filter((line) => line.event === 'request')).toHaveLength(requests),
    );
    const all = lines();
    expect(all.filter((line) => line.event === 'error').length).toBeGreaterThan(20);
    expect(all.filter((line) => line.event === 'job').length).toBeGreaterThan(40);

    const numbers = await metrics();
    expect(numbers).toContain('route="/projects/:projectId/tasks/:taskId"');
    const people = [admin, w.ann, w.ben, w.rita, w.pm, w.client];
    const secrets = [
      MARK,
      token,
      cookie.split('=')[1],
      '@staff.test',
      'internal-',
      'the first text',
      '127.0.0.1',
      w.project.id,
      ...people.flatMap((person) => [person.id, person.name, person.email]),
    ];
    const text = [...printed, numbers].join('\n').toLowerCase();
    const found = secrets.filter((secret) => text.includes(secret.toLowerCase()));
    const where = printed.filter((line) =>
      found.some((secret) => line.toLowerCase().includes(secret.toLowerCase())),
    );
    expect({ found, where: where.slice(0, 3) }).toEqual({ found: [], where: [] });

    // the labels are patterns out of the table of routes, however many addresses there were
    const labels = new Set([...numbers.matchAll(/route="([^"]*)"/g)].map((m) => m[1]));
    const known = new Set([...paths, '*', '/api/*']);
    expect([...labels].filter((label) => !known.has(label))).toEqual([]);
  }, 300_000);
});

async function signedIn(): Promise<string> {
  const org = await prisma.organization.create({ data: { name: 'Org', slug: 'org' } });
  const admin = await createMember(org.id, 'ADMIN');
  return cookieFor(admin, org.id);
}

/** A GET with the path as it is, which `fetch` would not send. */
function rawGet(path: string): Promise<number> {
  const { hostname, port } = new URL(app.url);
  return new Promise((resolve, reject) => {
    httpRequest({ hostname, port, path }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    })
      .on('error', reject)
      .end();
  });
}
