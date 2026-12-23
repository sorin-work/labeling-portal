import { expect, expectNoSidewaysScrolling, open, ready, test } from './fixtures';

/** The browser tests run without a storage for files, so this is what a server without one says. */
test('exports on a schedule are listed, and need a storage to be written', async ({ as }) => {
  const page = await as('PROJECT_MANAGER');
  await open(page, '/projects?q=sentiment');
  await page.getByRole('link', { name: 'Product review sentiment' }).first().click();
  await page.getByRole('link', { name: 'Export', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Exports on a schedule' });
  await expect(panel.getByText('no storage for files')).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Schedule an export' })).toHaveCount(0);
  await panel.getByRole('link', { name: 'For the training team' }).click();
  await expect(page.getByRole('heading', { name: 'What was written' })).toBeVisible();
  await ready(page);
  await expect(page.getByText('The file storage answered 503 (SlowDown).')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Write a file now' })).toHaveCount(0);

  // the times follow what is picked
  const when = page.getByRole('group', { name: 'When' });
  await when.locator('select[name=days]').selectOption('never');
  await expect(when.getByRole('listitem')).toHaveCount(0);
  await when.locator('select[name=days]').selectOption('month');
  await expect(when.getByRole('listitem')).toHaveCount(3);
  await when.locator('select[name=days]').selectOption('workdays');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/Written from Monday to Friday at 06:00 UTC/)).toBeVisible();
  await expectNoSidewaysScrolling(page);

  await open(page, `${new URL(page.url()).pathname.replace(/[^/]+$/, 'new')}`);
  await expect(page.getByRole('heading', { name: 'New export on a schedule' })).toBeVisible();
  await expect(page.getByText('no storage for files')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Schedule the export' })).toHaveCount(0);
  await expectNoSidewaysScrolling(page);
});
