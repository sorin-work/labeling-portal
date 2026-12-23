import type { Page } from '@playwright/test';

import { TestSmtp } from '../integration/smtp-server';
import { expect, expectNoSidewaysScrolling, open, path, ready, test } from './fixtures';
import { MAIL_PORT } from './mail-port';

/**
 * The two links that come by mail, with a mail server of the test in place of
 * a real one. The person is made here, so no other test loses its session.
 */

const smtp = new TestSmtp();
test.beforeAll(async () => {
  await smtp.start(MAIL_PORT);
});
test.afterAll(() => smtp.stop());

const EMAIL = 'invited@example.com';

/** The address in the newest of this many mails to the person. */
async function linkOf(mails: number): Promise<string> {
  const mine = () => smtp.mails.filter((mail) => mail.to.includes(EMAIL));
  await expect.poll(() => mine().length, { timeout: 60_000 }).toBe(mails);
  const link = /https?:\S+\/set-password\?token=\S+/.exec(mine().at(-1)!.text);
  return path(link![0]);
}

async function setPassword(page: Page, password: string) {
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Repeat the password').fill(password);
  await page.getByRole('button', { name: 'Set the password' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await ready(page);
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
}

test('an invitation and a forgotten password come by mail', async ({ as, browser }) => {
  const admin = await as('ADMIN');
  await open(admin, '/people');
  await admin.getByLabel('Name', { exact: true }).fill('Ines Vogel');
  await admin.getByLabel('Email', { exact: true }).fill(EMAIL);
  await expect(admin.getByRole('radio', { name: /Mail them an invitation/ })).toBeChecked();
  await admin.getByRole('button', { name: 'Add person' }).click();
  const invitation = await linkOf(1);

  const context = await browser.newContext();
  const page = await context.newPage();
  await open(page, invitation);
  await expect(page.getByRole('heading', { name: 'Welcome' })).toBeVisible();
  await expectNoSidewaysScrolling(page);
  await setPassword(page, 'the first password');

  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await expect(page.getByRole('heading', { name: 'Forgot your password?' })).toBeVisible();
  await ready(page);
  await expectNoSidewaysScrolling(page);
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByRole('button', { name: 'Send the link' }).click();
  await expect(page.getByText('If that email has an account here')).toBeVisible();
  const reset = await linkOf(2);
  await open(page, reset);
  await expect(page.getByRole('heading', { name: 'Set a new password' })).toBeVisible();
  await setPassword(page, 'the second password');

  // a link works once
  await open(page, invitation);
  await expect(page.getByRole('heading', { name: 'This link does not work' })).toBeVisible();
  await expectNoSidewaysScrolling(page);
  await context.close();
});
