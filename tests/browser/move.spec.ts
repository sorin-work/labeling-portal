import path from 'node:path';

import { expect, expectNoSidewaysScrolling, open, ready, test } from './fixtures';
import { projectName } from './project';

const fixture = (name: string) => path.join(import.meta.dirname, '../fixtures/moving', name);

test('labels from Label Studio become finished tasks of a new project', async ({ as }) => {
  const page = await as('PROJECT_MANAGER');
  await open(page, '/projects');
  await page.getByRole('link', { name: 'Move work over from another tool' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Move work over' })).toBeVisible();
  await ready(page);

  await page
    .getByLabel('File', { exact: true })
    .setInputFiles(fixture('label-studio-entities.json'));
  await page.getByRole('button', { name: 'Look at the file' }).click();
  await expect(page.getByRole('heading', { name: 'Label Studio, named entities' })).toBeFocused();
  await expect(page.getByText('2 tasks with an answer, 2 without one.')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Problems' }).getByRole('listitem')).toHaveCount(2);
  await expectNoSidewaysScrolling(page);

  // a change needs another look, with the file still in the form
  await page.getByRole('radio', { name: 'Leave them out' }).check();
  await page.getByRole('button', { name: 'Look at the file again' }).click();
  await expect(page.getByText('2 tasks with an answer, 2 left out.')).toBeVisible();

  const name = projectName('moved over');
  await page.getByLabel('Name of the new project').fill(name);
  await page.getByRole('button', { name: 'Create the project with 2 tasks' }).click();
  await expect(page.getByText('Moved over from Label Studio: 2 tasks')).toBeVisible();
  await expect(page.getByText(/^Created the project and moved 2 tasks over/)).toBeVisible();
  await page.getByText(/^What did not come over/).click();
  await expect(page.getByText(/is not “Mira Holm”/)).toBeVisible();
  await expectNoSidewaysScrolling(page);

  await page.getByRole('link', { name: 'Mira Holm moved to Lund.' }).click();
  await expect(page.getByText('From Label Studio')).toBeVisible();
  await expectNoSidewaysScrolling(page);

  // the export has them, though nobody here labeled anything
  await page.getByRole('link', { name: 'Export', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
});
