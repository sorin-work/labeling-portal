import type { Locator, Page } from '@playwright/test';

import { expect, expectNoSidewaysScrolling, PEOPLE, pick, test } from './fixtures';
import {
  createProject,
  exportTasks,
  launch,
  projectName,
  startLabeling,
  startProject,
} from './project';

/** A form put together by dragging, and one with the keyboard alone. */

const cards = (page: Page) => page.getByRole('list', { name: 'The page' }).getByRole('listitem');
/** The names on the cards, from top to bottom. */
const order = (page: Page) => cards(page).locator('button[data-part="card"]');
const part = (page: Page, name: string) =>
  page.getByRole('toolbar', { name: 'Add a component' }).getByRole('button', { name, exact: true });
/** Drops something above or below the card at `index`: a card is split in its middle. */
async function dropAt(page: Page, what: Locator, index: number, side: 'above' | 'below') {
  const card = cards(page).nth(index);
  const { height } = (await card.boundingBox())!;
  await what.dragTo(card, { targetPosition: { x: 60, y: side === 'above' ? 4 : height - 4 } });
}
const properties = (page: Page) => page.getByRole('region', { name: /^Properties/ });

test('a form is built by dragging, and an annotator fills it in', async ({ as }) => {
  const manager = await as('PROJECT_MANAGER');
  const annotator = await as('ANNOTATOR');
  const name = projectName('Form by hand');
  await startProject(manager, name, 'form');

  await part(manager, 'Task data').dragTo(manager.getByText('The page is empty'));
  await expect(cards(manager)).toHaveCount(1);
  await properties(manager).getByLabel('Column').fill('question');

  await dropAt(manager, part(manager, 'Yes or no'), 0, 'below');
  await expect(cards(manager)).toHaveCount(2);
  await properties(manager).getByLabel('Question', { exact: true }).fill('Is it polite?');

  await dropAt(manager, part(manager, 'Heading'), 0, 'above');
  await expect(cards(manager)).toHaveCount(3);
  await properties(manager).getByLabel('Text', { exact: true }).fill('Read this first');
  await expect(order(manager)).toHaveText([/^Read this first/, /^question/, /^Is it polite\?/]);

  // the question goes to the top by its card
  await dropAt(manager, cards(manager).nth(2), 0, 'above');
  await expect(order(manager)).toHaveText([/^Is it polite\?/, /^Read this first/, /^question/]);
  await manager.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await expect(order(manager)).toHaveText([/^Read this first/, /^question/, /^Is it polite\?/]);
  await expect(manager.getByText('Custom form schema looks good.')).toBeVisible();
  await expectNoSidewaysScrolling(manager);

  const project = await createProject(manager, name);
  await launch(
    manager,
    project,
    [{ id: 'mail-1', question: 'Where is my parcel?' }],
    [PEOPLE.ANNOTATOR],
  );
  await startLabeling(annotator, project);
  await expect(annotator.getByRole('heading', { name: 'Read this first' })).toBeVisible();
  await expect(annotator.getByText('Where is my parcel?')).toBeVisible();
  await pick(annotator.getByRole('radiogroup', { name: 'Is it polite?' }), 'radio', 'Yes');
  await annotator.getByRole('button', { name: 'Submit and next' }).click();
  await expect(annotator.getByRole('heading', { level: 1, name })).toBeVisible();
  // nobody has reviewed it, so there is nothing in the export yet
  expect(await exportTasks(manager, project)).toEqual([]);
});

test('a form is built with the keyboard alone', async ({ as }) => {
  const page = await as('PROJECT_MANAGER');
  const name = projectName('Form by keys');
  await startProject(page, name, 'form');
  const press = (key: string) => page.keyboard.press(key);

  // the parts are one stop: the arrows go through them, Enter adds one
  await part(page, 'Task data').focus();
  await press('Enter');
  await expect(cards(page)).toHaveCount(1);
  await part(page, 'Task data').focus();
  await press('End');
  await expect(part(page, 'Number')).toBeFocused();
  await press('Enter');
  await expect(cards(page)).toHaveCount(2);

  // up to the first card and down again, then swap the two
  await order(page).nth(1).focus();
  await press('ArrowUp');
  await expect(order(page).first()).toBeFocused();
  await press('Shift+ArrowDown');
  await expect(order(page).nth(1)).toBeFocused();
  await expect(order(page)).toHaveText([/Number$/, /Task data$/]);

  // Enter goes to the properties of a card
  await press('Home');
  await expect(order(page).first()).toBeFocused();
  await press('Enter');
  await expect(properties(page).getByLabel('Question', { exact: true })).toBeFocused();
  await press('Control+a');
  await page.keyboard.type('How many people?');
  await expect(order(page).first()).toHaveText(/^How many people\?/);

  // a copy, taken away again, and undone
  await order(page).first().focus();
  await press('d');
  await expect(cards(page)).toHaveCount(3);
  await press('Delete');
  await expect(cards(page)).toHaveCount(2);
  await press('Control+z');
  await expect(cards(page)).toHaveCount(3);
  await press('Control+Shift+z');
  await expect(cards(page)).toHaveCount(2);

  await expect(page.getByText('Custom form schema looks good.')).toBeVisible();
  await page.getByRole('button', { name: 'Create project' }).focus();
  await press('Enter');
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await expect(page.getByText('How many people?')).toBeVisible();
});
