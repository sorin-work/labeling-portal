import type { Page } from '@playwright/test';

import { expect, expectNoSidewaysScrolling, open, PEOPLE, test } from './fixtures';
import {
  createProject,
  launch,
  projectName,
  startLabeling,
  startProject,
  startReviewing,
} from './project';

const field = (page: Page) => page.getByRole('combobox', { name: 'Search, or go to a page' });

/** Opens the search with the keys, types and waits for the result that has to be first. */
async function search(page: Page, text: string, first: RegExp) {
  await page.keyboard.press('Control+k');
  await expect(field(page)).toBeFocused();
  await page.keyboard.type(text);
  const results = page.getByRole('listbox', { name: 'Results' });
  await expect(results.getByRole('option', { selected: true })).toHaveText(first);
}

test('one field leads to projects, tasks and work, and pauses a project', async ({ as }) => {
  const manager = await as('PROJECT_MANAGER');
  const annotator = await as('ANNOTATOR');
  const name = projectName('Lighthouses');
  await startProject(manager, name, 'text_classification');
  const project = await createProject(manager, name);
  await launch(manager, project, [{ text: 'It is lit.' }], [PEOPLE.ANNOTATOR]);

  // an annotator starts from the dashboard and never touches the mouse
  await open(annotator, '/');
  await search(annotator, `next task ${name}`, /^Next task/);
  await annotator.keyboard.press('Enter');
  await expect(annotator.getByRole('button', { name: 'Submit and next' })).toBeVisible();

  // what they are writing is still there after a look at the list, and so is the cursor
  const panel = annotator.getByRole('region', { name: 'Comments' });
  await panel.getByRole('button', { name: 'Ask a question' }).click();
  const question = panel.getByLabel('Your question');
  await question.pressSequentially('Is this lit?');
  await annotator.keyboard.press('ArrowLeft');
  await search(annotator, 'instructions', /^Instructions/);
  await annotator.keyboard.press('Escape');
  await expect(question).toBeFocused();
  await annotator.keyboard.type(' or not');
  await expect(question).toHaveValue('Is this lit or not?');

  // the reference they would quote finds the task for the manager, not for a colleague
  const ref = /ref\s+([0-9A-Z]{6})/.exec(await annotator.locator('main').innerText())![1];
  await open(manager, '/');
  await search(manager, ref, new RegExp(`^Submission ${ref}`));
  await manager.keyboard.press('Enter');
  await expect(manager).toHaveURL(new RegExp(`${project}/tasks/[a-z0-9]+$`));
  await expect(manager.getByRole('heading', { name: /^Task #1/ })).toBeVisible();
  await expect(manager.getByText(`ref ${ref}`)).toBeVisible();
  await expect(manager.locator('main')).toBeFocused();

  // from the task: this project's own pages, and what can be done to it
  await search(manager, 'quality', /^Quality/);
  await manager.keyboard.press('Enter');
  await expect(manager).toHaveURL(`${project}/quality`);
  await search(manager, 'pause', /^Pause this project/);
  await manager.keyboard.press('Enter');
  await expect(manager.getByText('Press Enter again, or click again')).toBeVisible();
  await manager.keyboard.press('Enter');
  await expect(manager.getByText('Paused: nobody can claim new tasks.')).toBeVisible();

  // the project and the pages of before are offered from elsewhere, until they sign out
  await open(manager, '/teams');
  await manager.keyboard.press('Control+k');
  const last = manager.getByRole('group', { name: 'Opened last' });
  await expect(last.getByRole('option', { name })).not.toHaveCount(0);
  await manager.keyboard.press('Escape');
  await manager.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(manager.getByLabel('Password')).toBeVisible();
  expect(await manager.evaluate(() => JSON.stringify(localStorage))).not.toContain(name);
});

test('an approval that waits for Enter is called off by the search', async ({ as }) => {
  const manager = await as('PROJECT_MANAGER');
  const annotator = await as('ANNOTATOR');
  const reviewer = await as('REVIEWER');
  const name = projectName('Called off');
  await startProject(manager, name, 'text_classification');
  const project = await createProject(manager, name);
  await launch(manager, project, [{ text: 'It is dark.' }], [PEOPLE.ANNOTATOR, PEOPLE.REVIEWER]);
  await startLabeling(annotator, project);
  await annotator.keyboard.press('1');
  await expect(annotator.getByRole('radio').first()).toBeChecked();
  await annotator.getByRole('button', { name: 'Submit and next' }).click();
  await expect(annotator.getByRole('heading', { level: 1, name })).toBeVisible();

  await startReviewing(reviewer, project);
  const armed = reviewer.getByText('Press Enter to approve this submission.');
  // the key counts once the page has been there a moment
  await expect(async () => {
    await reviewer.keyboard.press('a');
    await expect(armed).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await reviewer.keyboard.press('Control+k');
  await expect(field(reviewer)).toBeFocused();
  await expect(armed).toBeHidden();
  await reviewer.keyboard.press('Escape');
  await expect(field(reviewer)).toBeHidden();
  await reviewer.keyboard.press('Enter');
  await reviewer.keyboard.press('Escape');
  await reviewer.reload();
  await expect(reviewer.getByRole('heading', { name: /^Answer by / })).toBeVisible();
});

test('the search works with a finger on a phone', async ({ as }) => {
  const client = await as('CLIENT');
  await client.setViewportSize({ width: 375, height: 700 });
  await open(client, '/client');
  await client.getByRole('button', { name: 'Search' }).click();
  await expect(field(client)).toBeFocused();
  await expect(client.getByRole('option', { name: 'Account' })).toBeVisible();
  await expectNoSidewaysScrolling(client);
  await field(client).fill('acc');
  await client.getByRole('option', { name: 'Account' }).click();
  await expect(client.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible();
  await expect(client.getByRole('dialog')).toBeHidden();
});
