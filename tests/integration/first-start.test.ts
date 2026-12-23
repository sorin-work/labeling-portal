import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setupCode } from '~/domain/setup';
import { sessionSecret } from '~/lib/env.server';
import { action as dashboardAction, loader as dashboardLoader } from '~/routes/dashboard';
import { loader as forgotLoader } from '~/routes/forgot-password';
import { action as loginAction, loader as loginLoader } from '~/routes/login';
import { action as setupAction, loader as setupLoader } from '~/routes/setup';
import { createOrganization } from '~/models/organizations.server';
import type { StartListData } from '~/models/start-list.server';

import {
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
} from './helpers';

const code = () => setupCode(sessionSecret());
const FORM = {
  organisation: ' Acme Labeling ',
  name: 'Ada Admin',
  email: ' Ada@Example.test ',
  password: 'long-enough',
  confirm: 'long-enough',
};
type Form = Partial<typeof FORM> & { code?: string };

const send = (form: Form = {}, clientAddress = '203.0.113.1') =>
  run(
    setupAction,
    makeRequest('/setup', { form: { code: code(), ...FORM, ...form } }),
    {},
    { clientAddress },
  );
const errorsOf = (result: unknown) =>
  payload<{ errors?: Record<string, string>; error?: string }>(result);
const show = () => run(setupLoader, makeRequest('/setup'));

const env = { ...process.env };
beforeEach(async () => {
  await resetDb();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  process.env = { ...env };
  vi.restoreAllMocks();
});

describe('with no organisation', () => {
  it('every page leads to the setup, over the sign-in page', async () => {
    expect(locationOf(await run(dashboardLoader, makeRequest('/')))).toBe('/login');
    expect(locationOf(await run(loginLoader, makeRequest('/login')))).toBe('/setup');
    expect(statusOf(await show())).toBe(200);

    process.env.SMTP_URL = 'smtp://127.0.0.1:1';
    process.env.MAIL_FROM = 'labels@example.test';
    process.env.PUBLIC_URL = 'https://labels.example.test';
    expect(locationOf(await run(forgotLoader, makeRequest('/forgot-password')))).toBe('/setup');
  });

  it('makes the organisation and its admin, and signs them in', async () => {
    const result = await send();
    expect(statusOf(result)).toBe(302);
    expect(locationOf(result)).toBe('/');
    const org = await prisma.organization.findFirstOrThrow({
      include: { memberships: { include: { user: true } }, activity: true },
    });
    expect(org).toMatchObject({ name: 'Acme Labeling', slug: 'acme-labeling', startList: true });
    expect(org.memberships).toHaveLength(1);
    expect(org.memberships[0]).toMatchObject({
      role: 'ADMIN',
      user: { name: 'Ada Admin', email: 'ada@example.test' },
    });
    expect(org.activity).toMatchObject([
      { action: 'org.created', actorName: 'Ada Admin', detail: { name: 'Acme Labeling' } },
    ]);

    const cookie = (result as Response).headers.get('Set-Cookie')!.split(';')[0];
    expect(statusOf(await run(dashboardLoader, makeRequest('/', { cookie })))).toBe(200);
    const signIn = { email: 'ada@example.test', password: 'long-enough' };
    expect(locationOf(await run(loginAction, makeRequest('/login', { form: signIn })))).toBe('/');
  });

  it('refuses a wrong code, makes nothing and does not say the right one', async () => {
    for (const wrong of ['nope-nope-nope', code().slice(0, -1)]) {
      const result = await send({ code: wrong });
      expect(statusOf(result)).toBe(403);
      expect(errorsOf(result).errors).toEqual({ code: 'That is not the code in the log.' });
      expect(JSON.stringify(result)).not.toContain(code());
    }
    expect(statusOf(await send({ code: ' ' }))).toBe(400);
    expect(JSON.stringify(payload(await show()))).not.toContain(code());
    expect(await prisma.organization.count()).toBe(0);
    expect(await prisma.user.count()).toBe(0);
  });

  it('limits wrong codes per address, a burst included, and right ones do not count', async () => {
    for (let i = 0; i < 12; i++) {
      expect(statusOf(await send({ confirm: 'something else' }))).toBe(400);
    }
    const statuses = await Promise.all(
      Array.from({ length: 15 }, () => send({ code: 'nope' }).then(statusOf)),
    );
    expect(statuses.filter((s) => s === 403)).toHaveLength(10);
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);
    const locked = await send();
    expect(statusOf(locked)).toBe(429);
    expect(errorsOf(locked).error).toMatch(/Too many attempts/);
    // the owner is somewhere else
    expect(statusOf(await send({}, '198.51.100.7'))).toBe(302);
  });

  it('says what is wrong with the rest of the form', async () => {
    const result = await send({ organisation: ' ', email: 'ada', password: 'short', confirm: 'x' });
    expect(statusOf(result)).toBe(400);
    expect(Object.keys(errorsOf(result).errors!).sort()).toEqual([
      'confirm',
      'email',
      'organisation',
      'password',
    ]);
    expect(errorsOf(await send({ confirm: 'long-enougH' })).errors).toEqual({
      confirm: 'The passwords do not match.',
    });
    expect(await prisma.organization.count()).toBe(0);
  });

  it('does not take over an account that is left from an organisation before', async () => {
    const org = await createOrg();
    const user = await createMember(org.id, 'ADMIN', { email: 'ada@example.test' });
    await prisma.organization.delete({ where: { id: org.id } });
    const result = await send();
    expect(errorsOf(result).errors?.email).toMatch(/account with this address/);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toEqual(user);
    expect(await prisma.organization.count()).toBe(0);
  });

  it('makes one organisation of forms sent at once, and tells the others', async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        send({ organisation: `Org ${i}`, email: `a${i}@example.test` }),
      ),
    );
    expect(results.map(statusOf).sort()).toEqual([302, 404, 404, 404, 404, 404]);
    expect(await prisma.organization.count()).toBe(1);
    expect(await prisma.user.count()).toBe(1);
  });
});

describe('with an organisation', () => {
  it('has no setup, and no page leads there', async () => {
    await createOrg();
    expect(statusOf(await show())).toBe(404);
    expect(statusOf(await send())).toBe(404);
    expect(statusOf(await send({ code: 'nope' }))).toBe(404);
    expect(statusOf(await run(loginLoader, makeRequest('/login')))).toBe(200);
    expect(await prisma.organization.count()).toBe(1);
    expect(await prisma.rateLimitHit.count()).toBe(0);
  });

  it('is what a public demo counts as', async () => {
    process.env.PUBLIC_DEMO = 'true';
    expect(statusOf(await show())).toBe(404);
    expect(statusOf(await send())).toBe(404);
    // the way in is the demo's own page, not /setup
    expect(locationOf(await run(loginLoader, makeRequest('/login')))).toBe('/try');
    expect(await prisma.organization.count()).toBe(0);
  });
});

describe('the log', () => {
  // the module remembers that it has written the line
  const start = async () => {
    vi.resetModules();
    return (await import('~/models/setup.server')).announceSetup;
  };
  const lines = () => vi.mocked(console.log).mock.calls.map(([line]) => String(line));

  it('has the code once per start, the same at every start', async () => {
    process.env.PUBLIC_URL = 'https://labels.example.test';
    const announce = await start();
    await Promise.all([announce(), announce()]);
    await announce();
    await (
      await start()
    )();
    expect(lines()).toEqual([
      expect.stringContaining('Open https://labels.example.test/setup'),
      expect.stringContaining('Open https://labels.example.test/setup'),
    ]);
    for (const line of lines()) expect(line).toContain(`enter this code: ${code()}`);
  });

  it('says nothing once there is an organisation, or on a public demo', async () => {
    process.env.PUBLIC_DEMO = 'true';
    await (
      await start()
    )();
    delete process.env.PUBLIC_DEMO;
    await createOrg();
    await (
      await start()
    )();
    expect(lines()).toEqual([]);
  });
});

it('gives an organisation a slug of its own when the name is taken', async () => {
  const make = (email: string) =>
    prisma.$transaction((tx) =>
      createOrganization(tx, { name: 'Acme', admin: { name: 'Ada', email, passwordHash: 'x' } }),
    );
  const first = await make('one@example.test');
  const second = await make('two@example.test');
  expect(first.org).toMatchObject({ slug: 'acme', startList: false });
  expect(second.org.slug).toMatch(/^acme-[0-9a-f]{8}$/);
});

describe('the first steps', () => {
  async function setup() {
    const org = await createOrg();
    await prisma.organization.update({ where: { id: org.id }, data: { startList: true } });
    const admin = await createMember(org.id, 'ADMIN');
    return { org, admin, cookie: await cookieFor(admin, org.id) };
  }
  const stepsOf = async (cookie: string) =>
    payload<{ firstSteps: StartListData | null }>(
      await run(dashboardLoader, makeRequest('/', { cookie })),
    ).firstSteps;
  const away = (cookie: string, intent = 'start-list-away') =>
    run(dashboardAction, makeRequest('/?index', { cookie, form: { intent } }));

  it('are ticked by what the organisation has', async () => {
    const { org, cookie } = await setup();
    // of another organisation, which counts for nothing
    const other = await createOrg();
    await createMember(other.id, 'ANNOTATOR');
    await createTasks((await createTestProject(other.id)).id, [{ text: 'a' }]);
    expect(await stepsOf(cookie)).toEqual({
      people: false,
      project: false,
      import: false,
      into: null,
    });

    await createMember(org.id, 'ANNOTATOR');
    const project = await createTestProject(org.id, { name: 'Reviews' });
    expect(await stepsOf(cookie)).toEqual({
      people: true,
      project: true,
      import: false,
      into: { id: project.id, name: 'Reviews' },
    });

    await createTasks(project.id, [{ text: 'a' }]);
    await prisma.project.update({ where: { id: project.id }, data: { status: 'ARCHIVED' } });
    expect(await stepsOf(cookie)).toEqual({
      people: true,
      project: true,
      import: true,
      into: null,
    });
  });

  it('are for admins, who put them away for all of them', async () => {
    const { org, admin, cookie } = await setup();
    const second = await cookieFor(await createMember(org.id, 'ADMIN'), org.id);
    for (const role of ['PROJECT_MANAGER', 'REVIEWER', 'ANNOTATOR', 'CLIENT'] as const) {
      const theirs = await cookieFor(await createMember(org.id, role), org.id);
      if (role !== 'CLIENT') expect(await stepsOf(theirs)).toBeNull();
      expect(statusOf(await away(theirs))).toBe(403);
    }
    expect(locationOf(await away(''))).toMatch(/^\/login/);
    expect(statusOf(await away(cookie, 'something'))).toBe(400);
    expect(await stepsOf(second)).not.toBeNull();

    expect(locationOf(await away(cookie))).toBe('/');
    await away(second);
    expect(await stepsOf(cookie)).toBeNull();
    expect(await stepsOf(second)).toBeNull();
    expect(await prisma.activity.findMany({ where: { orgId: org.id } })).toMatchObject([
      { action: 'org.start_list', actorId: admin.id },
    ]);
  });

  it('are not shown to an organisation that did not start here', async () => {
    const org = await createOrg();
    const admin = await createMember(org.id, 'ADMIN');
    expect(await stepsOf(await cookieFor(admin, org.id))).toBeNull();
  });
});
