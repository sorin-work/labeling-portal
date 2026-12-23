import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';

import { browserTestDatabase } from './database';
import { expect, expectNoSidewaysScrolling, open, ready, test } from './fixtures';

/**
 * A portal that starts without the demo data: a server of its own, on an empty
 * database beside the one of the other tests, as behind a proxy.
 */

let server: ChildProcess;
let address = '';
let log = '';

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

test.beforeAll(async () => {
  const url = new URL(browserTestDatabase().url);
  url.pathname = url.pathname.replace(/_e2e$/, '_empty_e2e');
  execFileSync('npx', ['tsx', 'tests/browser/prepare.ts'], {
    env: { ...process.env, E2E_DATABASE_URL: url.href, E2E_WITHOUT_DATA: 'true' },
    stdio: 'pipe',
  });
  const port = await freePort();
  address = `http://localhost:${port}`;
  server = spawn(process.execPath, ['docker/server.mjs'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      DATABASE_URL: url.href,
      SESSION_SECRET: 'only-for-the-first-start-0123456789',
      COOKIE_SECURE: 'false',
      TRUST_PROXY: 'true',
      JOBS_IN_WEB: 'false',
      PUBLIC_URL: '',
      PUBLIC_DEMO: '',
      SMTP_URL: '',
      ANTHROPIC_API_KEY: '',
      FILES_DIR: '',
      S3_ENDPOINT: '',
      S3_BUCKET: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [server.stdout!, server.stderr!]) {
    stream.on('data', (chunk: Buffer) => (log += chunk.toString()));
  }
  await expect.poll(() => log, { timeout: 60_000 }).toMatch(/enter this code: \S+\n/);
});
test.afterAll(() => {
  server?.kill();
});

test('the first organisation is set up with the code from the log', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: address });
  const page = await context.newPage();
  // somebody else has the page open at the same time
  const late = await context.newPage();
  for (const one of [page, late]) {
    await open(one, '/projects');
    await expect(one).toHaveURL(`${address}/setup`);
  }
  await expectNoSidewaysScrolling(page);

  const fill = async (at: typeof page, code: string, email: string) => {
    await at.getByLabel("Code from the server's log").fill(code);
    await at.getByLabel('Name of the organisation').fill('Acme Labeling');
    await at.getByLabel('Your name').fill('Ada Admin');
    await at.getByLabel('Email').fill(email);
    await at.getByLabel('Password', { exact: true }).fill('long-enough');
    await at.getByLabel('Repeat the password').fill('long-enough');
    await at.getByRole('button', { name: 'Set up' }).click();
  };
  await fill(page, 'nope-nope-nope', 'ada@example.com');
  await expect(page.getByText('That is not the code in the log.')).toBeVisible();
  // the rest is still there
  await expect(page.getByLabel('Email')).toHaveValue('ada@example.com');

  const code = /enter this code: (\S+)/.exec(log)![1];
  await fill(page, code, 'ada@example.com');
  await expect(page.getByRole('heading', { name: 'First steps' })).toBeVisible();
  await expectNoSidewaysScrolling(page);

  await fill(late, code, 'eve@example.com');
  await expect(late.getByRole('heading', { name: 'The portal is set up already' })).toBeVisible();
  await expectNoSidewaysScrolling(late);

  // what a page sends in the background, as the proxy of an https address passes
  // it on: the app takes it for its own and only finds the choice wrong
  const answer = await context.request.post('/layout-choice', {
    headers: { 'X-Forwarded-Proto': 'https', Origin: address.replace('http:', 'https:') },
    form: { kind: 'none' },
  });
  expect(answer.status()).toBe(400);

  await page.getByRole('link', { name: 'Start a project from a template' }).click();
  await expect(page.getByRole('heading', { name: 'New project' })).toBeVisible();
  await open(page, '/');
  await page.getByRole('button', { name: 'Put this list away' }).click();
  await expect(page.getByText('The list of first steps is put away.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'First steps' })).toBeHidden();
  await page.reload();
  await ready(page);
  await expect(page.getByRole('heading', { name: 'First steps' })).toBeHidden();
  await context.close();
});
