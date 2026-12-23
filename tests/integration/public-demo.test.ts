import { randomUUID } from 'node:crypto';

import type { RouteConfigEntry } from '@react-router/dev/routes';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEMO_AT_ONCE,
  DEMO_FORM_BYTES,
  DEMO_HOURS,
  DEMO_IMPORT_BYTES,
  DEMO_IMPORT_ROWS,
  DEMO_IMPORTS_ARE_SMALL,
  DEMO_IS_FULL,
  DEMO_OFF,
  DEMO_POSTS_PER_MINUTE,
  DEMO_READY,
  DEMO_ROLES,
  DEMO_STARTS_PER_HOUR,
  DEMO_TASKS,
  type DemoOff,
} from '~/domain/public-demo';
import { getCurrentUser } from '~/lib/auth.server';
import { fileStorage } from '~/lib/file-storage.server';
import { llmProvider, setLlmProvider } from '~/lib/llm.server';
import { mailSettings } from '~/lib/mail.server';
import { sendWebhook } from '~/lib/webhook-sender.server';
import { runDueJobs } from '~/models/jobs.server';
import { closePayRun } from '~/models/pay-runs.server';
import {
  endDemo,
  makeDemo,
  removeDemo,
  startDemo,
  startPublicDemo,
  tendDemos,
} from '~/models/public-demo.server';
import * as account from '~/routes/account';
import * as api from '~/routes/api-v1-projects';
import * as appLayout from '~/routes/app-layout';
import * as batchNew from '~/routes/batch-new';
import * as comments from '~/routes/comment-threads';
import * as dashboard from '~/routes/dashboard';
import * as login from '~/routes/login';
import * as logout from '~/routes/logout';
import * as people from '~/routes/people';
import * as sample from '~/routes/project-sample';
import * as move from '~/routes/project-move';
import * as projectWebhooks from '~/routes/project-webhooks';
import * as projects from '~/routes/projects';
import * as uploads from '~/routes/project-uploads';
import * as tryIt from '~/routes/try';

import routes from '../../app/routes';
import {
  cookieFor,
  createMember,
  createOrg,
  createTestProject,
  locationOf,
  makeRequest,
  payload,
  prisma,
  resetDb,
  run,
  statusOf,
} from './helpers';

const HOUR = 3600_000;

/** The number of rows of every table. */
async function counts(): Promise<Record<string, number>> {
  const tables = await prisma.$queryRaw<Array<{ name: string }>>`
    SELECT tablename AS name FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY 1`;
  const found: Record<string, number> = {};
  for (const { name } of tables) {
    const [row] = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM "${name}"`,
    );
    found[name] = row.n;
  }
  return found;
}

/** The tables in which a text is anywhere in a row. */
async function tablesWith(text: string): Promise<string[]> {
  const found: string[] = [];
  for (const name of Object.keys(await counts())) {
    const [row] = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM "${name}" t WHERE strpos(t::text, $1) > 0`,
      text,
    );
    if (row.n > 0) found.push(name);
  }
  return found;
}

const cookieOf = (result: unknown) => (result as Response).headers.get('Set-Cookie')!.split(';')[0];

const press = (form: Record<string, string>, cookie?: string, clientAddress = '203.0.113.9') =>
  run(tryIt.action, makeRequest('/try', { form, cookie }), {}, { clientAddress });

type Visitor = { cookie: string; orgId: string; userId: string };

async function visit(clientAddress?: string): Promise<Visitor> {
  const result = await press({ intent: 'start' }, undefined, clientAddress);
  expect(locationOf(result)).toBe('/');
  const cookie = cookieOf(result);
  const current = await getCurrentUser(makeRequest('/', { cookie }));
  return { cookie, orgId: current!.membership.orgId, userId: current!.user.id };
}

const inOrg = (orgId: string, name = 'Product review sentiment') =>
  prisma.project.findFirstOrThrow({ where: { orgId, name } });

/** The work, the tasks and the audit trail of organisations, as one hash each. */
const workOf = (orgIds: string[]) => prisma.$queryRaw`
  SELECT p."orgId", md5(string_agg(t::text, '|' ORDER BY t.id)) AS tasks,
    (SELECT md5(string_agg(a::text, '|' ORDER BY a.id)) FROM "Assignment" a
     JOIN "Project" q ON q.id = a."projectId" WHERE q."orgId" = p."orgId") AS work,
    (SELECT count(*)::int FROM "Activity" e WHERE e."orgId" = p."orgId") AS activity
  FROM "Task" t JOIN "Project" p ON p.id = t."projectId"
  WHERE p."orgId" = ANY(${orgIds}) GROUP BY p."orgId" ORDER BY 1`;

/** The cookie of the one role a visitor cannot take. */
async function adminCookie(orgId: string): Promise<string> {
  const admin = await prisma.membership.findFirstOrThrow({ where: { orgId, role: 'ADMIN' } });
  return cookieFor({ id: admin.userId }, orgId, 0);
}

const importRows = (
  projectId: string,
  cookie: string,
  file: string,
  more: Record<string, string> = {},
) =>
  run(
    batchNew.action,
    makeRequest(`/projects/${projectId}/batches/new`, {
      cookie,
      form: { file: new File([file], 'rows.jsonl'), name: 'Typed here', ...more },
    }),
    { projectId },
  );

/** The other way in for tasks: a file of another tool, looked at and not yet moved over. */
const lookAtMove = (
  cookie: string,
  file: string,
  name: string,
  more: Record<string, string> = {},
) =>
  run(
    move.action,
    makeRequest('/projects/move', {
      cookie,
      form: { file: new File([file], name), projectName: 'Moved', intent: 'move-read', ...more },
    }),
  );

beforeEach(() => vi.stubEnv('PUBLIC_DEMO', 'true'));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the demo', () => {
  let ada: Visitor;
  let bob: Visitor;

  beforeAll(async () => {
    vi.stubEnv('PUBLIC_DEMO', 'true');
    await resetDb();
    await tendDemos();
    ada = await visit('203.0.113.1');
    bob = await visit('203.0.113.2');
    vi.unstubAllEnvs();
  }, 240_000);

  it('gives every visitor an organisation of their own, as its project manager', async () => {
    expect(ada.orgId).not.toBe(bob.orgId);
    for (const who of [ada, bob]) {
      const layout = payload<{
        role: string;
        orgName: string;
        demo: { endsAt: Date; left: string };
      }>(await run(appLayout.loader, makeRequest('/', { cookie: who.cookie })));
      expect(layout).toMatchObject({ role: 'PROJECT_MANAGER', orgName: 'Harbor Data Labs' });
      expect(layout.demo.left).toBe(`about ${DEMO_HOURS} hours`);
      expect(await prisma.project.count({ where: { orgId: who.orgId } })).toBeGreaterThan(10);
      expect(statusOf(await run(dashboard.loader, makeRequest('/', { cookie: who.cookie })))).toBe(
        200,
      );
    }
    // a second press, and the page itself, go on with the demo that is there
    const again = await press({ intent: 'start' }, ada.cookie);
    expect(locationOf(again)).toBe('/');
    expect((again as Response).headers.get('Set-Cookie')).toBeNull();
    expect(locationOf(await run(tryIt.loader, makeRequest('/try', { cookie: ada.cookie })))).toBe(
      '/',
    );
  });

  it('lets nobody sign in with an address and a password', async () => {
    expect(locationOf(await run(login.loader, makeRequest('/login')))).toBe('/try');
    const { email, passwordHash } = await prisma.user.findUniqueOrThrow({
      where: { id: ada.userId },
    });
    expect(passwordHash).toBe('!');
    for (const password of ['!', 'labeling-demo']) {
      const tried = await run(login.action, makeRequest('/login', { form: { email, password } }));
      expect(locationOf(tried)).toBe('/try');
      expect((tried as Response).headers.get('Set-Cookie')).toBeNull();
    }
  });

  it('changes the role within the own organisation, and to no admin', async () => {
    const seen = new Set<string>();
    let { cookie } = ada;
    for (const role of [...DEMO_ROLES, 'PROJECT_MANAGER']) {
      cookie = cookieOf(await press({ intent: 'switch', role }, cookie));
      const current = await getCurrentUser(makeRequest('/', { cookie }));
      expect(current?.membership).toMatchObject({ role, orgId: ada.orgId });
      seen.add(current!.user.id);
    }
    expect(seen.size).toBe(DEMO_ROLES.length);
    for (const role of ['ADMIN', 'admin', '', 'pm']) {
      // an organisation in the form is nothing anybody reads
      expect(statusOf(await press({ intent: 'switch', role, orgId: bob.orgId }, cookie))).toBe(400);
    }
    // a stranger is nobody in any role
    expect(locationOf(await press({ intent: 'switch', role: 'CLIENT' }))).toMatch(/^\/login/);
    expect(locationOf(await press({ intent: 'end' }))).toMatch(/^\/login/);
  });

  it('shows a visitor nothing of another one, on any route', async () => {
    const project = await inOrg(ada.orgId);
    const of = { project: { orgId: ada.orgId } };
    const id = async (row: Promise<{ id: string } | null>, what: string) => {
      const found = await row;
      if (!found) throw new Error(`The demo data has no ${what}`);
      return found.id;
    };
    const one = { select: { id: true } } as const;
    const params: Record<string, string> = {
      projectId: project.id,
      number: '1',
      batchId: await id(
        prisma.batch.findFirst({ where: { projectId: project.id }, ...one }),
        'batch',
      ),
      taskId: await id(prisma.task.findFirst({ where: { projectId: project.id }, ...one }), 'task'),
      assignmentId: await id(prisma.assignment.findFirst({ where: of, ...one }), 'assignment'),
      auditId: await id(prisma.qualityAudit.findFirst({ where: of, ...one }), 'audit'),
      itemId: await id(prisma.qualityAuditItem.findFirst({ where: { audit: of }, ...one }), 'item'),
      threadId: await id(prisma.commentThread.findFirst({ where: of, ...one }), 'thread'),
      disputeId: await id(
        prisma.dispute.findFirst({ where: { assignment: of }, ...one }),
        'dispute',
      ),
      returnId: await id(prisma.clientReturn.findFirst({ where: of, ...one }), 'return'),
      automationId: await id(prisma.automation.findFirst({ where: of, ...one }), 'automation'),
      templateId: await id(
        prisma.projectTemplate.findFirst({ where: { orgId: ada.orgId }, ...one }),
        'template',
      ),
      userId: ada.userId,
      // there are none of these in a demo
      webhookId: 'none',
      runId: 'none',
      uploadId: 'none',
      sealed: 'none',
      '*': 'none',
    };
    const modules = import.meta.glob<{ loader?: (args: never) => unknown }>('../../app/routes/*');
    const walk = async (entries: readonly RouteConfigEntry[], parent = ''): Promise<string[]> => {
      const opened: string[] = [];
      for (const entry of entries) {
        const pattern = [parent, entry.path].filter(Boolean).join('/');
        const { loader } = await modules[`../../app/${entry.file}`]();
        if (loader && pattern.includes(':')) {
          const path = `/${pattern.replace(/:(\w+)/g, (_, name: string) => params[name])}`;
          for (const cookie of [bob.cookie, undefined]) {
            const result = await run(loader, makeRequest(path, { cookie }), params);
            const away =
              statusOf(result) >= 400 ||
              // to the sign-in, or from an address only a POST has to its page
              (locationOf(result) !== null && !(result as Response).headers.get('Set-Cookie'));
            if (!away) opened.push(`${pattern} ${cookie ? 'as another visitor' : 'as a stranger'}`);
          }
        }
        opened.push(...(await walk(entry.children ?? [], pattern)));
      }
      return opened;
    };
    expect(await walk(routes as RouteConfigEntry[])).toEqual([]);

    // and what they type stays theirs
    const text = 'Only Ada may read this';
    const written = await run(
      comments.action,
      makeRequest('/comment-threads', {
        cookie: ada.cookie,
        form: { intent: 'open', taskId: params.taskId, body: text, key: randomUUID() },
      }),
    );
    expect(statusOf(written)).toBeLessThan(400);
    for (const { loader } of [dashboard, projects]) {
      const page = await run(loader, makeRequest('/', { cookie: bob.cookie }));
      expect(JSON.stringify(payload(page))).not.toContain(text);
      expect(JSON.stringify(payload(page))).not.toContain(project.id);
    }
  }, 120_000);

  describe('what is off', () => {
    /** One try at each entry of the list, by the way a visitor would take, or an admin. */
    const TRIES: Record<DemoOff, () => Promise<void>> = {
      webhooks: async () => {
        const { id } = await inOrg(ada.orgId);
        const form = { url: 'https://hooks.example.com/in', events: 'task.completed' };
        const request = makeRequest(`/projects/${id}/webhooks`, { cookie: ada.cookie, form });
        expect(statusOf(await run(projectWebhooks.action, request, { projectId: id }))).toBe(403);
        expect(await prisma.webhook.count()).toBe(0);
        // and one that is there all the same reaches nothing
        const resolve = vi.fn();
        const sent = await sendWebhook({ url: form.url, headers: {}, body: '{}' }, { resolve });
        expect(sent.ok).toBe(false);
        expect(resolve).not.toHaveBeenCalled();
      },
      mail: async () => {
        vi.stubEnv('SMTP_URL', 'smtp://127.0.0.1:25');
        vi.stubEnv('MAIL_FROM', 'labels@example.com');
        vi.stubEnv('PUBLIC_URL', 'https://labels.example.com');
        expect(mailSettings()).toEqual({ on: false, reason: null });
        vi.stubEnv('PUBLIC_DEMO', 'false');
        expect(mailSettings().on).toBe(true);
      },
      tokens: async () => {
        const form = { intent: 'token-create', name: 'Mine', scope: 'read' };
        const request = makeRequest('/account', { cookie: ada.cookie, form });
        expect(statusOf(await run(account.action, request))).toBe(403);
        expect(await prisma.apiToken.count()).toBe(0);
        const headers = { Authorization: 'Bearer lp_whatever' };
        const called = await run(api.loader, makeRequest('/api/v1/projects', { headers }));
        expect(statusOf(called)).toBe(403);
      },
      model: async () => {
        setLlmProvider({ complete: vi.fn() });
        try {
          expect(llmProvider()).toBeNull();
          vi.stubEnv('PUBLIC_DEMO', 'false');
          expect(llmProvider()).not.toBeNull();
        } finally {
          setLlmProvider(undefined);
        }
      },
      outside_pictures: async () => {
        const { id } = await inOrg(ada.orgId, 'Street scene check');
        const row = (image_url: string) => JSON.stringify({ image_url });
        const refused = await importRows(id, ada.cookie, row('https://elsewhere.example/a.jpg'));
        expect(statusOf(refused)).toBe(400);
        expect(JSON.stringify(payload(refused))).toContain('must be a picture of this site');
        const taken = await importRows(id, ada.cookie, row('/demo/invoice-1.svg'));
        expect(locationOf(taken)).toContain('/batches/');
        // the example the page offers is one that it takes
        const address = `/projects/${id}/example?format=jsonl`;
        const example = await run(sample.loader, makeRequest(address, { cookie: ada.cookie }), {
          projectId: id,
        });
        const file = await (example as Response).text();
        const again = await importRows(id, ada.cookie, file, { duplicates: 'import' });
        expect(locationOf(again)).toContain('/batches/');
        // nor with a file of another tool, by its own address or by one that is typed in
        for (const file_name of ['https://elsewhere.example/a.jpg', 'a.jpg']) {
          const coco = JSON.stringify({
            images: [{ id: 1, file_name, width: 100, height: 100 }],
            categories: [{ id: 1, name: 'car' }],
            annotations: [{ id: 1, image_id: 1, category_id: 1, bbox: [1, 1, 10, 10] }],
          });
          const looked = await lookAtMove(ada.cookie, coco, 'coco.json', {
            pictures: 'https://elsewhere.example/{file}',
          });
          expect(payload(looked)).toMatchObject({
            preview: { leftOut: 1, problems: [{ message: DEMO_OFF.outside_pictures }] },
          });
        }
      },
      files: async () => {
        vi.stubEnv('FILES_DIR', '/tmp/not-used-by-the-demo');
        expect(fileStorage()).toBeNull();
        const { id } = await inOrg(ada.orgId, 'Street scene check');
        const request = makeRequest(`/projects/${id}/uploads`, {
          cookie: ada.cookie,
          body: JSON.stringify({ name: 'a.zip', bytes: 10 }),
        });
        expect(statusOf(await run(uploads.action, request, { projectId: id }))).toBe(400);
        expect(await prisma.fileUpload.count()).toBe(0);
      },
      large_imports: async () => {
        const { id } = await inOrg(ada.orgId);
        const rows = (n: number, text = 'x') =>
          Array.from({ length: n }, (_, i) =>
            JSON.stringify({ text: `${text} ${i}`, label: i % 2 ? 'positive' : 'negative' }),
          ).join('\n');
        for (const file of [rows(DEMO_IMPORT_ROWS + 1), rows(2, 'y'.repeat(DEMO_IMPORT_BYTES))]) {
          const refused = await importRows(id, ada.cookie, file);
          expect(statusOf(refused)).toBe(400);
          expect(payload(refused)).toMatchObject({ error: DEMO_IMPORTS_ARE_SMALL });
          const moved = await lookAtMove(ada.cookie, file, 'rows.jsonl');
          expect(payload(moved)).toMatchObject({ error: DEMO_IMPORTS_ARE_SMALL });
        }
        // many small ones do not make a large one either
        vi.spyOn(prisma.task, 'count').mockResolvedValueOnce(DEMO_TASKS as never);
        const full = await importRows(id, ada.cookie, rows(1, 'one more'));
        expect(payload(full)).toMatchObject({ error: DEMO_IS_FULL });
        expect(locationOf(await importRows(id, ada.cookie, rows(3)))).toContain('/batches/');
      },
      people: async () => {
        const cookie = await adminCookie(ada.orgId);
        const before = await prisma.membership.findMany({ orderBy: { id: 'asc' } });
        const users = await prisma.user.count();
        const forms: Array<Record<string, string>> = [
          {
            intent: 'add',
            name: 'Eve',
            email: 'eve@example.com',
            role: 'ADMIN',
            password: 'long enough',
          },
          { intent: 'role', userId: ada.userId, role: 'ADMIN' },
          { intent: 'remove', userId: ada.userId },
        ];
        for (const form of forms) {
          expect(statusOf(await run(people.action, makeRequest('/people', { cookie, form })))).toBe(
            403,
          );
          // nor as the visitor, who is no admin
          const asManager = makeRequest('/people', { cookie: ada.cookie, form });
          expect(statusOf(await run(people.action, asManager))).toBe(403);
        }
        expect(await prisma.membership.findMany({ orderBy: { id: 'asc' } })).toEqual(before);
        expect(await prisma.user.count()).toBe(users);
      },
      passwords: async () => {
        const own = {
          intent: 'password',
          current: '!',
          next: 'long enough',
          confirm: 'long enough',
        };
        const change = makeRequest('/account', { cookie: ada.cookie, form: own });
        expect(statusOf(await run(account.action, change))).toBe(403);
        const set = { intent: 'password', userId: ada.userId, password: 'long enough' };
        const byAdmin = makeRequest('/people', { cookie: await adminCookie(ada.orgId), form: set });
        expect(statusOf(await run(people.action, byAdmin))).toBe(403);
        expect(await prisma.user.count({ where: { passwordHash: { not: '!' } } })).toBe(0);
      },
      two_step: async () => {
        const setUp = makeRequest('/account', {
          cookie: ada.cookie,
          form: { intent: 'two-step-start' },
        });
        expect(statusOf(await run(account.action, setUp))).toBe(403);
        const rule = makeRequest('/people', {
          cookie: await adminCookie(ada.orgId),
          form: { intent: 'two-step-rule', required: 'on' },
        });
        expect(statusOf(await run(people.action, rule))).toBe(403);
        expect(await prisma.user.count({ where: { totpPending: { not: null } } })).toBe(0);
        expect(await prisma.organization.count({ where: { twoStepRequired: true } })).toBe(0);
      },
      sessions: async () => {
        const request = makeRequest('/account', {
          cookie: ada.cookie,
          form: { intent: 'sessions' },
        });
        expect(statusOf(await run(account.action, request))).toBe(403);
        expect(await getCurrentUser(makeRequest('/', { cookie: ada.cookie }))).not.toBeNull();
      },
    };

    it.each(Object.keys(DEMO_OFF) as DemoOff[])('%s', (what) => TRIES[what](), 60_000);
  });

  it('takes so much in a minute and so much at once', async () => {
    const post = (headers: Record<string, string> = {}) =>
      run(
        account.action,
        makeRequest('/account', { cookie: bob.cookie, form: { intent: 'nothing' }, headers }),
      );
    expect(statusOf(await post({ 'Content-Length': String(DEMO_FORM_BYTES + 1) }))).toBe(413);
    const answers = [];
    for (let i = 0; i <= DEMO_POSTS_PER_MINUTE; i += 1) answers.push(statusOf(await post()));
    expect(answers[0]).toBe(400);
    expect(answers.at(-1)).toBe(429);
    // reading goes on, and so does the other visitor
    expect(
      statusOf(await run(projects.loader, makeRequest('/projects', { cookie: bob.cookie }))),
    ).toBe(200);
    expect(statusOf(await press({ intent: 'switch', role: 'CLIENT' }, ada.cookie))).toBe(302);
    await prisma.rateLimitHit.deleteMany({ where: { name: 'demo-minute' } });
  });

  it('leaves no row when it is over, and touches no other one', async () => {
    const before = await counts();
    await prisma.rateLimitHit.deleteMany();
    const others = await workOf([ada.orgId, bob.orgId]);
    const cat = await visit('203.0.113.3');
    const project = await inOrg(cat.orgId);
    // work of all kinds, some of it with a job that waits
    expect(
      locationOf(
        await importRows(project.id, cat.cookie, JSON.stringify({ text: 'Cat was here' })),
      ),
    ).toContain('/batches/');
    const batch = await prisma.batch.findFirstOrThrow({ where: { project: { orgId: cat.orgId } } });
    await prisma.job.create({
      data: { kind: 'prelabel', payload: { batchId: batch.id }, runAt: new Date() },
    });
    const admin = await prisma.membership.findFirstOrThrow({
      where: { orgId: cat.orgId, role: 'ADMIN' },
    });
    const day = (ago: number) => new Date(Date.now() - ago * 24 * HOUR).toISOString().slice(0, 10);
    const range = { from: day(60), to: day(2) };
    expect(await closePayRun(cat.orgId, admin.userId, range, '')).toMatchObject({ ok: true });
    expect(await prisma.payRunLine.count()).toBeGreaterThan(0);
    const { slug } = await prisma.organization.findUniqueOrThrow({ where: { id: cat.orgId } });

    await press({ intent: 'end' }, cat.cookie);
    expect(await getCurrentUser(makeRequest('/', { cookie: cat.cookie }))).toBeNull();
    expect(await removeDemo(cat.orgId)).toBe(true);
    // a second run of the job finds nothing to do
    expect(await removeDemo(cat.orgId)).toBe(false);

    const after = await counts();
    // one of those that were ready is gone; the jobs that tend them are nobody's
    const one = await prisma.demoOrganization.count();
    expect(one).toBe(before.DemoOrganization - 1);
    for (const text of [cat.orgId, slug, cat.userId, project.id, batch.id, 'Cat was here']) {
      expect(await tablesWith(text), text).toEqual([]);
    }
    expect(after.PayRun).toBe(0);
    expect(after.PayRunLine).toBe(0);
    expect(after.User).toBe(after.Membership);
    expect(after.User).toBe(7 * after.Organization);
    // nothing of the others went with it
    for (const { cookie } of [ada, bob]) {
      expect(await getCurrentUser(makeRequest('/', { cookie }))).not.toBeNull();
    }
    expect(await workOf([ada.orgId, bob.orgId])).toEqual(others);
  }, 120_000);

  it('ends by itself after a day, and signing out ends it too', async () => {
    const { endsAt } = await prisma.demoOrganization.findUniqueOrThrow({
      where: { orgId: bob.orgId },
    });
    expect(endsAt!.getTime()).toBeLessThanOrEqual(Date.now() + DEMO_HOURS * HOUR);
    // over, but not removed yet
    await prisma.demoOrganization.update({
      where: { orgId: bob.orgId },
      data: { endsAt: new Date(Date.now() - 1000) },
    });
    const page = await run(projects.loader, makeRequest('/projects', { cookie: bob.cookie }));
    expect(locationOf(page)).toMatch(/^\/login/);
    const back = payload(await run(tryIt.loader, makeRequest('/try', { cookie: bob.cookie })));
    expect(back).toMatchObject({ ended: true });
    expect(payload(await run(tryIt.loader, makeRequest('/try')))).toMatchObject({ ended: false });

    await run(logout.action, makeRequest('/logout', { cookie: ada.cookie, form: {} }));
    expect(await getCurrentUser(makeRequest('/', { cookie: ada.cookie }))).toBeNull();

    // the job that was added with the end removes both and fills up again
    await runDueJobs();
    const left = await prisma.demoOrganization.findMany();
    expect(left.map((demo) => demo.orgId)).not.toContain(bob.orgId);
    expect(left.map((demo) => demo.orgId)).not.toContain(ada.orgId);
    expect(left.filter((demo) => demo.readyAt && !demo.startedAt)).toHaveLength(DEMO_READY);
    expect(await prisma.organization.count()).toBe(DEMO_READY);
  }, 240_000);

  it('replaces the ones that waited too long and drops what was left half made', async () => {
    const old = (await prisma.demoOrganization.findMany()).map((demo) => demo.orgId);
    await prisma.demoOrganization.update({
      where: { orgId: old[0] },
      data: { readyAt: new Date(Date.now() - 25 * HOUR) },
    });
    await prisma.demoOrganization.update({
      where: { orgId: old[1] },
      data: { readyAt: null, createdAt: new Date(Date.now() - HOUR) },
    });
    await tendDemos();
    const now = (await prisma.demoOrganization.findMany()).map((demo) => demo.orgId);
    expect(now).toHaveLength(DEMO_READY);
    expect(now).toContain(old[2]);
    expect(now).not.toContain(old[0]);
    expect(now).not.toContain(old[1]);
  }, 240_000);

  it('is gone without the variable, with what is left of it', async () => {
    const cookie = (await visit('203.0.113.4')).cookie;
    vi.stubEnv('PUBLIC_DEMO', undefined);
    // the organisation is there, and it would have everything switched on
    expect(await getCurrentUser(makeRequest('/', { cookie }))).toBeNull();
    expect(statusOf(await run(tryIt.loader, makeRequest('/try')))).toBe(404);
    expect(statusOf(await press({ intent: 'start' }))).toBe(404);
    expect(await startDemo()).toEqual({ ok: false, reason: 'off' });
    expect(statusOf(await run(login.loader, makeRequest('/login')))).toBe(200);
    await tendDemos();
    const after = await counts();
    // the jobs of the demo itself and the counts of the limits run out by themselves
    delete after.Job;
    delete after.RateLimitHit;
    expect(Object.entries(after).filter(([, n]) => n > 0)).toEqual([]);
  }, 120_000);
});

describe('starting one', () => {
  beforeEach(resetDb);
  afterAll(resetDb);

  /** Organisations that look like demos, without the seconds the data takes. */
  const fake = async (n: number, started: boolean) => {
    for (let i = 0; i < n; i += 1) {
      const slug = `demo-${started ? 's' : 'r'}${i}`;
      const org = await prisma.organization.create({
        data: { name: 'Demo', slug, demo: { create: {} } },
      });
      await prisma.user.create({
        data: {
          email: `pm@${slug}.example`,
          name: 'Priya',
          passwordHash: '!',
          memberships: { create: { orgId: org.id, role: 'PROJECT_MANAGER' } },
        },
      });
      const now = new Date();
      await prisma.demoOrganization.update({
        where: { orgId: org.id },
        data: {
          readyAt: now,
          ...(started ? { startedAt: now, endsAt: new Date(now.getTime() + HOUR) } : {}),
        },
      });
    }
  };

  it('hands each one out once, however many ask at the same time', async () => {
    await fake(3, false);
    const started = await Promise.all(Array.from({ length: 6 }, () => startDemo()));
    const got = started.flatMap((s) => (s.ok ? [s.orgId] : []));
    expect(new Set(got).size).toBe(3);
    expect(got).toHaveLength(3);
    expect(started.filter((s) => !s.ok)).toEqual(
      Array.from({ length: 3 }, () => ({ ok: false, reason: 'none_ready' })),
    );
    // whoever came too late is told to come back, and more are being made
    expect(statusOf(await press({ intent: 'start' }))).toBe(503);
    expect(await prisma.job.count({ where: { key: 'demo-tend', doneAt: null } })).toBe(1);
  });

  it('stops at the highest number', async () => {
    await fake(DEMO_AT_ONCE - 1, true);
    await fake(2, false);
    const both = await Promise.all([startDemo(), startDemo()]);
    expect(both.filter((s) => s.ok)).toHaveLength(1);
    expect(both.find((s) => !s.ok)).toEqual({ ok: false, reason: 'full' });
  });

  it('counts the starts of a client address', async () => {
    await fake(DEMO_STARTS_PER_HOUR + 1, false);
    // one IPv6 connection has more addresses than anybody could count
    for (let i = 0; i < DEMO_STARTS_PER_HOUR; i += 1) {
      const result = await press({ intent: 'start' }, undefined, `2001:db8:1:2::${i + 1}`);
      expect(locationOf(result)).toBe('/');
    }
    const refused = await press({ intent: 'start' }, undefined, '2001:db8:1:2:ffff::1');
    expect(statusOf(refused)).toBe(429);
    expect(locationOf(await press({ intent: 'start' }, undefined, '2001:db8:1:3::1'))).toBe('/');
  });

  it('does not run where somebody has an organisation of their own', async () => {
    await fake(1, false);
    const org = await createOrg('Acme');
    const admin = await createMember(org.id, 'ADMIN');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(startPublicDemo()).rejects.toThrow(/needs a database of its own/);
    expect(statusOf(await press({ intent: 'start' }))).toBe(503);
    await tendDemos();
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/needs a database of its own/));
    expect(await prisma.organization.count()).toBe(2);
    // nor is there a way into that organisation while the demo is on
    const cookie = await cookieFor(admin, org.id, 0);
    expect(await getCurrentUser(makeRequest('/', { cookie }))).toBeNull();
    vi.stubEnv('PUBLIC_DEMO', undefined);
    await expect(startPublicDemo()).resolves.toBeUndefined();
    expect(await getCurrentUser(makeRequest('/', { cookie }))).not.toBeNull();
    // what a demo left is removed, and nothing else
    await tendDemos();
    expect(await prisma.organization.findMany()).toMatchObject([{ id: org.id }]);
    expect(await prisma.user.findMany()).toMatchObject([{ id: admin.id }]);
  });

  it('opens none that nobody has started', async () => {
    await fake(1, false);
    const member = await prisma.membership.findFirstOrThrow();
    const cookie = await cookieFor({ id: member.userId }, member.orgId, 0);
    expect(await getCurrentUser(makeRequest('/', { cookie }))).toBeNull();
  });

  it('takes back one that could not be filled', async () => {
    vi.spyOn(prisma.task, 'createMany').mockRejectedValueOnce(new Error('disk full') as never);
    await expect(makeDemo()).rejects.toThrow('disk full');
    expect(await prisma.organization.count()).toBe(0);
    expect(await prisma.user.count()).toBe(0);
  }, 60_000);
});

describe('the guards of the database', () => {
  beforeEach(resetDb);

  /** An organisation with a closed run that has a line. */
  async function paid() {
    const org = await createOrg();
    const run = await prisma.payRun.create({
      data: {
        orgId: org.id,
        periodStart: new Date('2026-05-01'),
        periodEnd: new Date('2026-06-01'),
        closedById: 'x',
        closedByName: 'X',
        totalCents: 5,
        lines: {
          create: {
            userId: 'u',
            name: 'U',
            email: 'u@example.test',
            projectId: 'p',
            projectName: 'P',
            payMode: 'PER_TASK',
            rateCents: 5,
            tasks: 1,
            seconds: 1,
            amountCents: 5,
          },
        },
      },
    });
    return { org, run };
  }

  it('hold in an organisation that is no demo', async () => {
    const { org, run } = await paid();
    await expect(prisma.payRunLine.deleteMany()).rejects.toThrow(/closed pay run/);
    await expect(prisma.payRunLine.updateMany({ data: { tasks: 2 } })).rejects.toThrow();
    await expect(prisma.payRun.delete({ where: { id: run.id } })).rejects.toThrow();
    await expect(prisma.organization.delete({ where: { id: org.id } })).rejects.toThrow(
      /closed pay run/,
    );
    expect(await removeDemo(org.id)).toBe(false);
    expect(await prisma.payRunLine.count()).toBe(1);
  });

  it('let no organisation that is in use become a demo', async () => {
    const { org } = await paid();
    const mark = (orgId: string) => prisma.demoOrganization.create({ data: { orgId } });
    await expect(mark(org.id)).rejects.toThrow(/cannot become a demo/);
    const withPeople = await createOrg();
    await createMember(withPeople.id, 'ADMIN');
    await expect(mark(withPeople.id)).rejects.toThrow(/cannot become a demo/);
    const withProject = await createOrg();
    await createTestProject(withProject.id);
    await expect(mark(withProject.id)).rejects.toThrow(/cannot become a demo/);
    const empty = await createOrg();
    await mark(empty.id);
    await expect(
      prisma.demoOrganization.update({ where: { orgId: empty.id }, data: { orgId: org.id } }),
    ).rejects.toThrow(/cannot become a demo/);
  });

  it('keep the runs of a demo as they are until it goes', async () => {
    const org = await createOrg();
    await prisma.demoOrganization.create({ data: { orgId: org.id } });
    await paid();
    const own = await prisma.payRun.create({
      data: {
        orgId: org.id,
        periodStart: new Date('2026-05-01'),
        periodEnd: new Date('2026-06-01'),
        closedById: 'x',
        closedByName: 'X',
        totalCents: 0,
      },
    });
    await expect(prisma.payRun.delete({ where: { id: own.id } })).rejects.toThrow();
    await expect(
      prisma.payRun.update({ where: { id: own.id }, data: { totalCents: 1 } }),
    ).rejects.toThrow();
    await endDemo(org.id);
    expect(await removeDemo(org.id)).toBe(true);
    expect(await prisma.payRun.count({ where: { orgId: org.id } })).toBe(0);
    expect(await prisma.payRun.count()).toBe(1);
  });
});
