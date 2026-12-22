import { expect, expectNoSidewaysScrolling, open, ready, test } from './fixtures';

test('two versions of a dataset are compared, answer by answer', async ({ as }) => {
  const page = await as('PROJECT_MANAGER');
  await open(page, '/projects?q=sentiment');
  await page.getByRole('link', { name: 'Product review sentiment' }).first().click();
  // the instructions on the page have a heading of the same name
  const title = page.getByRole('heading', { level: 1, name: 'Product review sentiment' });
  await expect(title.first()).toBeVisible();
  await page.getByRole('link', { name: 'Export', exact: true }).click();
  await expect(page.getByLabel('From version')).toBeVisible();
  await ready(page);
  await page.getByRole('button', { name: 'Compare' }).click();
  await expect(page).toHaveURL(/\/export\/compare\?from=\d+&to=\d+/);
  await expect(page.getByRole('heading', { name: 'From version 1 to version 2' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Label changed (3)' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Task #1' }).first()).toBeVisible();
  await expectNoSidewaysScrolling(page);
});
