import { defineConfig, devices } from '@playwright/test';

import { browserTestDatabase } from './tests/browser/database';
import { MAIL_PORT } from './tests/browser/mail-port';

const port = Number(process.env.E2E_PORT ?? 4424);
const baseURL = `http://localhost:${port}`;

/**
 * The tests that need a real browser. They run against the production build
 * with a database of their own, which is emptied and gets the demo data at the
 * start of every run (`tests/browser/prepare.ts`). `npm run test:browser`
 * builds first. How they are put together is in docs/browser-tests.md.
 */
export default defineConfig({
  testDir: 'tests/browser',
  outputDir: 'test-results',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  // never run again until it passes: a test that fails now and then is fixed or taken out
  retries: 0,
  // everything goes through one server and one database, so more workers than
  // this only wait for each other
  workers: 4,
  // long enough for a busy machine; a test takes a few seconds
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI
    ? [['list'], ['github'], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'never' }]],
  use: {
    ...devices['Desktop Chrome'],
    baseURL,
    viewport: { width: 1440, height: 900 },
    // Far from the server's, on purpose. A date that is not written in UTC, or
    // a number in the browser's own format, is then not what the server sent,
    // and React reports it.
    timezoneId: 'Pacific/Auckland',
    locale: 'de-DE',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    // First, on the demo data as it was put in. The other tests come after it
    // as its teardown and not as something that depends on it, so that they
    // also run when a page has failed.
    { name: 'pages', testMatch: 'pages.spec.ts', teardown: 'path' },
    { name: 'path', testIgnore: 'pages.spec.ts' },
  ],
  webServer: {
    command: 'npx tsx tests/browser/prepare.ts && node docker/server.mjs',
    url: `${baseURL}/healthz`,
    // a server that is already there may be on somebody's own database
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      NODE_ENV: 'production',
      PORT: String(port),
      E2E_DATABASE_URL: browserTestDatabase().url,
      DATABASE_URL: browserTestDatabase().url,
      SESSION_SECRET: 'only-for-the-browser-tests-0123456789',
      TOTP_KEY: 'only-for-the-browser-tests-0123456789',
      COOKIE_SECURE: 'false',
      JOBS_IN_WEB: 'true',
      SHOW_DEMO_LOGINS: 'false',
      // nothing of these leaves the machine, whatever is in .env
      ANTHROPIC_API_KEY: '',
      PUBLIC_URL: baseURL,
      // mail.spec.ts listens here; before that a mail waits for its next try
      SMTP_URL: `smtp://127.0.0.1:${MAIL_PORT}`,
      MAIL_FROM: 'portal@example.com',
      SMTP_ALLOW_PLAIN: 'true',
      FILES_DIR: '',
      S3_ENDPOINT: '',
      S3_BUCKET: '',
      WEBHOOK_INTERNAL_HOSTS: '',
      INTERNAL_IMAGE_HOSTS: '',
      TRUST_PROXY: 'false',
      // demo.spec.ts starts a server with it
      PUBLIC_DEMO: '',
    },
  },
});
