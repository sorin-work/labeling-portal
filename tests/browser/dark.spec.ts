import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import type { Page } from '@playwright/test';
import type { AxeResults } from 'axe-core';

import { expect, open, test } from './fixtures';

/**
 * The main pages in dark, looked at with axe: here the colours are the ones the
 * browser worked out, on what they really lie on. The unit tests check every
 * colour in the code; this finds what only comes together on a page.
 */

const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

/**
 * A link inside a sentence is told from it by its colour alone until the pointer
 * is on it. That is so in light too (1.06:1 there, 1.08:1 here), so it is not
 * a question of the theme.
 */
const RULES = { 'link-in-text-block': { enabled: false } };

/** What axe finds on the page, in a line for each element. */
async function violations(page: Page): Promise<string[]> {
  await page.evaluate(axe);
  const found = await page.evaluate(
    (rules) =>
      (window as unknown as { axe: { run: (options: object) => Promise<AxeResults> } }).axe.run({
        rules,
      }),
    RULES,
  );
  return found.violations.flatMap(({ id, nodes }) =>
    nodes.map(({ html, any }) => `${id}: ${html.slice(0, 120)} ${any[0]?.message ?? ''}`),
  );
}

async function look(page: Page, addresses: string[]) {
  await page.emulateMedia({ colorScheme: 'dark' });
  for (const address of addresses) {
    await open(page, address);
    await expect(page.locator('main').first()).toBeVisible();
    expect.soft(await violations(page), `${address} in dark`).toEqual([]);
  }
}

/** The address of the first link with this text. */
async function hrefOf(page: Page, at: string, name: string | RegExp): Promise<string> {
  await open(page, at);
  const link = page.getByRole('main').getByRole('link', { name }).first();
  return (await link.getAttribute('href'))!;
}

test('the pages of a project in dark', async ({ as }) => {
  const page = await as('PROJECT_MANAGER');
  const project = await hrefOf(page, '/projects', 'Product review sentiment');
  const parts = [
    '',
    '/progress',
    '/quality',
    '/tasks',
    '/tasks?show=board',
    '/settings',
    '/export',
  ];
  await look(
    page,
    parts.map((part) => project + part),
  );
});

test('tasks with entities, boxes and pictures in dark', async ({ as }) => {
  const page = await as('ADMIN');
  const addresses: string[] = [];
  for (const name of ['News entity tagging', 'Street scene objects']) {
    const project = await hrefOf(page, '/projects', name);
    addresses.push(await hrefOf(page, `${project}/tasks`, /^(Task )?#?1$/));
    if (name.startsWith('Street')) addresses.push(`${project}/tasks?show=gallery`);
  }
  await look(page, [...addresses, '/payouts', '/people', '/server']);
});

test('the pages of a reviewer, an annotator and a client in dark', async ({ as }) => {
  const reviewer = await as('REVIEWER');
  const project = await hrefOf(reviewer, '/projects', 'Assistant response comparison');
  await look(reviewer, ['/', `${project}/review`]);
  await look(await as('ANNOTATOR'), ['/', '/my-work', '/earnings', '/account']);
  const client = await as('CLIENT');
  await look(client, ['/client', await hrefOf(client, '/client', /./)]);
});

test('somebody chooses dark, and the server sends it', async ({ as, browser, baseURL }) => {
  const page = await as('CLIENT');
  const ground = (of: Page) =>
    of.evaluate(() => getComputedStyle(document.body).backgroundColor) as Promise<string>;
  await page.emulateMedia({ colorScheme: 'light' });
  await open(page, '/account');
  const light = await ground(page);
  const saved = () => page.waitForResponse((r) => r.url().endsWith('/theme') && r.ok());

  await Promise.all([saved(), page.getByRole('radio', { name: 'Dark' }).check()]);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'DARK');
  const dark = await ground(page);
  expect(dark).not.toBe(light);

  // before any script: another browser of theirs, with scripts off
  const context = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
    colorScheme: 'light',
    storageState: await page.context().storageState(),
  });
  const plain = await context.newPage();
  for (const address of ['/client', '/not-a-page']) {
    await plain.goto(address);
    await expect(plain.locator('html')).toHaveAttribute('data-theme', 'DARK');
    await expect(plain.locator('meta[name=theme-color]')).toHaveCount(1);
    await expect(plain.locator('body')).toHaveCSS('background-color', dark);
  }
  // on paper it is light
  await plain.emulateMedia({ media: 'print' });
  await expect(plain.locator('body')).toHaveCSS('background-color', light);
  await context.close();

  // and back, from the search, on the page they are on
  await open(page, '/notifications');
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox').fill('theme');
  await Promise.all([
    saved(),
    page.getByRole('option', { name: 'Light or dark as my system has it' }).click(),
  ]);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'SYSTEM');
  await expect(page.locator('body')).toHaveCSS('background-color', light);
  await expect(page).toHaveURL(/\/notifications$/);
});

test('the sign-in page follows the system', async ({ page }) => {
  await look(page, ['/login', '/forgot-password']);
  const dark = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('body')).not.toHaveCSS('background-color', dark);
});
