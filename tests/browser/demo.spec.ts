import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';

import type { Page } from '@playwright/test';

import { browserTestDatabase, demoTestDatabase } from './database';
import { expect, expectNoSidewaysScrolling, ready, test, Watch } from './fixtures';

/**
 * The public demo, on a server and a database of its own: it runs on no
 * installation that holds anything else. The pages are opened with the headers
 * of the demo, so a script or a picture that its rules stop shows up here.
 */

const port = Number(process.env.E2E_PORT ?? 4424) + 1000;
const base = `http://localhost:${port}`;
let server: ChildProcess | undefined;
let log = '';

const env = (database: string) => ({
  ...process.env,
  NODE_ENV: 'production',
  PORT: String(port),
  DATABASE_URL: database,
  SESSION_SECRET: 'only-for-the-browser-tests-0123456789',
  COOKIE_SECURE: 'false',
  JOBS_IN_WEB: 'true',
  PUBLIC_DEMO: 'true',
  TRUST_PROXY: 'false',
  FILES_DIR: '',
  S3_ENDPOINT: '',
  S3_BUCKET: '',
});

function start(database: string): ChildProcess {
  const child = spawn('node', ['docker/server.mjs'], { env: env(database) });
  log = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (part: Buffer) => (log += part.toString()));
  }
  return child;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(240_000);
  const { url } = demoTestDatabase();
  await promisify(execFile)('npx', ['tsx', 'tests/browser/prepare.ts'], {
    env: { ...process.env, E2E_DATABASE_URL: url, E2E_WITHOUT_DATA: 'true' },
  });
  server = start(url);
  await expect
    .poll(
      () =>
        fetch(`${base}/healthz`).then(
          (answer) => answer.status,
          () => 0,
        ),
      { timeout: 60_000 },
    )
    .toBe(200);
});

test.afterAll(() => {
  server?.kill();
});

/** Presses "Try it" until one of the demos that are being made is ready. */
async function tryIt(page: Page) {
  await page.goto(`${base}/`);
  await expect(page).toHaveURL(`${base}/try`);
  await ready(page);
  await expectNoSidewaysScrolling(page);
  await expect(async () => {
    await page.getByRole('button', { name: 'Try it' }).click();
    await expect(page.getByRole('region', { name: 'Demo' })).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 120_000 });
}

const as = (page: Page, role: string) =>
  page.getByRole('region', { name: 'Demo' }).getByRole('button', { name: role });

test('two visitors, each with a demo of their own', async ({ browser }) => {
  test.setTimeout(240_000);
  const context = await browser.newContext();
  const page = await context.newPage();
  await tryIt(page);
  // from here on nothing may go wrong: the page before says 503 until one is ready
  const watch = new Watch(context, 'A visitor');

  await expect(as(page, 'Project manager')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  // the ring that app.css gives everything cannot be seen on the dark bar
  await as(page, 'Annotator').press('Shift+Tab');
  await expect(as(page, 'Project manager')).toBeFocused();
  await expect(as(page, 'Project manager')).toHaveCSS('outline-color', /rgb\(255, 255, 255\)|#fff/);
  await expectNoSidewaysScrolling(page);

  // the pictures of the demo data are from this site, so its rules let them in
  await page.goto(`${base}/projects`);
  await ready(page);
  await page.getByRole('link', { name: 'Street scene objects' }).click();
  await expect(page).toHaveURL(/\/projects\/[^/]+$/);
  const project = page.url();

  await page.goto(`${project}/webhooks`);
  await expect(page.getByText('Webhooks are off in this demo.')).toBeVisible();
  await page.goto(`${base}/account`);
  await expect(page.getByText('Passwords are off in this demo.')).toBeVisible();
  await expectNoSidewaysScrolling(page);

  for (const role of ['Reviewer', 'Client', 'Annotator']) {
    await ready(page);
    await as(page, role).click();
    await expect(as(page, role)).toHaveAttribute('aria-pressed', 'true');
  }
  await expect(page.getByRole('link', { name: 'My work' })).toBeVisible();
  await page.goto(project);
  await ready(page);
  await page
    .getByRole('button', { name: /^(Start|Continue|Resume) / })
    .first()
    .click();
  await expect(page).toHaveURL(/\/work\//);
  const picture = page.locator('img').first();
  await expect
    .poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  await expectNoSidewaysScrolling(page);

  // somebody else: neither the address nor an organisation of the same name helps
  const other = await browser.newContext();
  const stranger = await other.newPage();
  await stranger.goto(project);
  await expect(stranger).toHaveURL(`${base}/try`);
  await ready(stranger);
  await tryIt(stranger);
  expect((await stranger.goto(project))?.status()).toBe(404);
  await other.close();

  await ready(page);
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'End the demo' }).click();
  await expect(page.getByRole('button', { name: 'Try it' })).toBeVisible();
  await watch.settled();
  expect(watch.problems).toEqual([]);
  await page.goto(project);
  await expect(page).toHaveURL(`${base}/try`);
  await context.close();
});

test('pages stay out of search engines, and large bodies are not read', async ({ request }) => {
  const page = await request.get(`${base}/try`);
  expect(page.headers()['x-robots-tag']).toBe('noindex, nofollow');
  expect(page.headers()['content-security-policy']).toContain("img-src 'self'");
  const post = (size: number) =>
    request.post(`${base}/try`, { data: Buffer.alloc(size), failOnStatusCode: false });
  expect((await post(6 * 1024 * 1024)).status()).toBe(413);
  // a body that does not say how long it is
  const chunks = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('intent=start'));
      controller.close();
    },
  });
  const answer = await fetch(`${base}/try`, {
    method: 'POST',
    body: chunks,
    duplex: 'half',
  } as RequestInit);
  expect(answer.status).toBe(411);
});

test('it does not start on an installation of somebody', async () => {
  const child = start(browserTestDatabase().url);
  const code = await new Promise((resolve) => child.once('exit', resolve));
  expect(code).not.toBe(0);
  expect(log).toContain('PUBLIC_DEMO=true needs a database of its own');
});

test('without PUBLIC_DEMO there is no such page', async ({ page }) => {
  expect((await page.goto('/try'))?.status()).toBe(404);
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});
