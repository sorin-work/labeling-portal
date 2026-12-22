import { totp } from '~/domain/totp';

import {
  expect,
  expectNoSidewaysScrolling,
  open,
  PASSWORD,
  PEOPLE,
  signIn,
  test,
} from './fixtures';

/**
 * Without the watch of the other tests: a wrong password and a page that is
 * not there answer with a status of 400 or more, as they should.
 */

test('a wrong password is refused, and the right one goes where the link led', async ({ page }) => {
  await open(page, '/projects?q=street');
  await expect(page).toHaveURL(/\/login\?next=/);
  await expectNoSidewaysScrolling(page);
  await page.getByLabel('Email').fill(PEOPLE.PROJECT_MANAGER.email);
  await page.getByLabel('Password').fill('not the password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('That email and password do not match.')).toBeVisible();

  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/projects/);

  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByLabel('Password')).toBeVisible();
  await open(page, '/projects');
  await expect(page).toHaveURL(/\/login/);
});

test('two-step sign-in asks for a second code', async ({ page }) => {
  // an account that no other test signs in with
  const email = 'annotator3@example.com';
  await signIn(page, email);
  await open(page, '/account');
  await page.getByRole('button', { name: 'Set up', exact: true }).click();
  const secret = await page
    .locator('p', { hasText: /^Key: / })
    .locator('code')
    .innerText();
  await page.getByLabel('Your password').fill(PASSWORD);
  await page.getByLabel('Code from the app').fill(totp(secret.replace(/\s/g, ''), new Date()));
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByText('Two-step sign-in is on.').first()).toBeVisible();
  const recovery = await page
    .getByRole('listitem')
    .getByText(/^\w{4}-\w{4}-\w{4}$/)
    .first()
    .innerText();
  await expectNoSidewaysScrolling(page);

  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Second step' })).toBeVisible();
  await expectNoSidewaysScrolling(page);
  // the code from before was used, and the next one is up to half a minute away
  await page.getByLabel('Code').fill(recovery);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
});

test('an address that is not there says so', async ({ page }) => {
  const answer = await page.goto('/nothing-here');
  expect(answer?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expectNoSidewaysScrolling(page);
});
