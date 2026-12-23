import { expect, expectNoSidewaysScrolling, open, ready, test } from './fixtures';

test('a model is compared with the labels, and what it got wrong goes to a new batch', async ({
  as,
}) => {
  const page = await as('PROJECT_MANAGER');
  await open(page, '/projects?q=sentiment');
  await page.getByRole('link', { name: 'Product review sentiment' }).first().click();
  await page.getByRole('link', { name: 'Quality', exact: true }).click();
  await page.getByRole('link', { name: 'Model runs' }).click();
  await expect(page.getByRole('link', { name: 'sentiment-small' })).toBeVisible();
  await ready(page);

  // the two of the demo side by side
  await page.getByLabel('Compare sentiment-small').check();
  await page.getByLabel('Compare sentiment-large').check();
  await page.getByRole('button', { name: 'Compare the ticked runs' }).click();
  await expect(page.getByRole('heading', { name: 'Model runs side by side' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Where they differ' })).toBeVisible();
  await expectNoSidewaysScrolling(page);

  // a run of our own: it calls everything positive
  await page.getByRole('link', { name: 'Model runs' }).click();
  await page.getByRole('link', { name: 'Upload answers' }).click();
  await ready(page);
  await page.getByLabel('Name', { exact: true }).fill('always-positive');
  const lines = Array.from({ length: 40 }, (_, i) =>
    JSON.stringify({ id: `rev-${String(i + 1).padStart(3, '0')}`, prediction: 'positive' }),
  );
  await page.getByLabel('File with the answers').setInputFiles({
    name: 'answers.jsonl',
    mimeType: 'application/jsonl',
    buffer: Buffer.from(lines.join('\n')),
  });
  await page.getByRole('button', { name: 'Upload and compare' }).click();
  await expect(page.getByRole('heading', { name: 'always-positive' })).toBeVisible();
  // the page follows the job by itself
  await expect(page.getByRole('heading', { name: 'Label', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await page
    .getByRole('link', { name: /neutral taken for positive/ })
    .first()
    .click();
  await expect(
    page.getByRole('heading', { name: 'Tasks with “neutral” that the model called “positive”' }),
  ).toBeVisible();
  await ready(page);
  await expectNoSidewaysScrolling(page);

  await page.getByRole('button', { name: /^Select all/ }).click();
  await page.getByRole('button', { name: 'Move to another batch' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Move to').selectOption({ label: 'A new batch' });
  await dialog.getByLabel('Name of the new batch').fill('Second look');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await dialog.getByRole('button', { name: /^Move \d+ tasks?$/ }).click();
  await expect(page.getByText(/^Moved \d+ tasks? to “Second look”/)).toBeVisible();
});
