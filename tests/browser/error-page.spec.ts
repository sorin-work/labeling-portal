import { expect, open, PEOPLE, signIn, test } from './fixtures';

/**
 * The number on the error page is the one in the log. PostgreSQL takes no text
 * with a zero byte in it, so an address with one breaks a page for certain.
 */
const BROKEN = '/projects/%00';

test('an error page has the number of its request, after a load and after a link', async ({
  browser,
}) => {
  // a page of its own: those of `as` fail on every error, and this is one
  const page = await browser.newPage();
  await signIn(page, PEOPLE.ADMIN.email);
  const number = page.getByText(/tell whoever runs this portal/).locator('code');

  const answer = await page.goto(BROKEN);
  expect(answer?.status()).toBe(500);
  const id = answer!.headers()['x-request-id'];
  expect(id).toMatch(/^[0-9a-f]{12}$/);
  await expect(number).toHaveText(id);
  // still there once the browser has taken over
  await expect(page.locator('html[data-ready]')).toBeAttached();
  await expect(number).toHaveText(id);

  // inside the app only the data of the page is fetched, and the old page stays loaded
  await open(page, '/projects');
  const data = page.waitForResponse((response) => response.url().includes('.data'));
  await page.evaluate((to) => {
    const { __reactRouterDataRouter: router } = window as unknown as {
      __reactRouterDataRouter: { navigate: (to: string) => Promise<void> };
    };
    void router.navigate(to);
  }, BROKEN);
  const second = (await data).headers()['x-request-id'];
  expect(second).not.toBe(id);
  await expect(number).toHaveText(second);
  await page.context().close();
});

test('an admin finds out how the server is doing', async ({ as }) => {
  const page = await as('ADMIN');
  await open(page, '/');
  await page.getByRole('link', { name: 'How the server is doing' }).click();
  await expect(page.getByRole('heading', { name: 'Server', exact: true })).toBeVisible();
  // the browser tests have no backup service
  const backups = page.getByRole('listitem').filter({ hasText: 'Backups' });
  await expect(backups.getByText('Not set up')).toBeVisible();
});
