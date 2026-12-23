import type { Page } from '@playwright/test';

import { drag, near, pictureReady } from './boxes';
import { expect, open, PEOPLE, ready, test } from './fixtures';
import {
  createProject,
  exportTasks,
  launch,
  projectName,
  startLabeling,
  startProject,
  startReviewing,
} from './project';

/** Boxes on a picture, with the pointer itself: jsdom has no layout to drag in. */

const box = (page: Page, name: RegExp) => page.getByRole('button', { name });

/** "a" gets ready and Enter approves, once the page has been there a moment. */
const approve = (page: Page) =>
  expect(async () => {
    await page.keyboard.press('a');
    const armed = page.getByText('Press Enter to approve this submission.');
    await expect(armed).toBeVisible({ timeout: 1_000 });
    await page.keyboard.press('Enter');
    await expect(page.getByText('You are all caught up.')).toBeVisible();
  }).toPass();

test('a box is drawn, moved and resized with the pointer', async ({ as }) => {
  const manager = await as('PROJECT_MANAGER');
  const annotator = await as('ANNOTATOR');
  const reviewer = await as('REVIEWER');
  const name = projectName('Boxes by hand');
  await startProject(manager, name, 'bbox');
  const project = await createProject(manager, name);
  await launch(
    manager,
    project,
    [{ id: 'street', image_url: '/demo/street-1.svg' }],
    [PEOPLE.ANNOTATOR, PEOPLE.REVIEWER],
  );
  await startLabeling(annotator, project);
  await pictureReady(annotator);

  await test.step('draw', async () => {
    // a press that hardly moves is a click and draws nothing
    await drag(annotator, [300, 60], [301, 61]);
    await drag(annotator, [100, 100], [200, 180]);
    await expect(box(annotator, /^car, box 1 of 1, at (99|100|101), /)).toBeVisible();
    await expect(box(annotator, /^car, box 1 of 1/)).toBeFocused();
  });

  await test.step('move', async () => {
    await drag(annotator, [150, 140], [250, 200]);
    await expect(
      box(annotator, /^car, box 1 of 1, at (199|200|201), (159|160|161), /),
    ).toBeVisible();
  });

  await test.step('resize by a corner and by a side', async () => {
    await drag(annotator, [300, 240], [340, 280]);
    await drag(annotator, [200, 220], [180, 220]);
    await expect(
      box(annotator, /^car, box 1 of 1, at (179|180|181), (159|160|161), (159|160|161) by /),
    ).toBeVisible();
  });

  await test.step('undo and redo', async () => {
    await annotator.keyboard.press('Control+z');
    await expect(box(annotator, /^car, box 1 of 1, at (199|200|201), /)).toBeVisible();
    await annotator.keyboard.press('Control+Shift+z');
    await expect(box(annotator, /^car, box 1 of 1, at (179|180|181), /)).toBeVisible();
  });

  await test.step('draw while zoomed in', async () => {
    await annotator.getByRole('button', { name: 'Zoom in' }).click();
    await expect(annotator.getByLabel('Zoom', { exact: true })).not.toHaveText('100%');
    await annotator.getByRole('button', { name: /^2 ?person$/ }).click();
    await drag(annotator, [380, 150], [430, 260]);
    await expect(box(annotator, /^person, box 2 of 2, at (379|380|381), /)).toBeVisible();
  });

  await test.step('the boxes are still there after a reload', async () => {
    // at once: what was not on the server yet is kept by the browser
    await annotator.reload();
    await ready(annotator);
    await expect(annotator.getByText('Draft restored')).toBeVisible();
    await expect(box(annotator, /^person, box 2 of 2/)).toBeVisible();
  });

  await annotator.getByRole('button', { name: 'Submit and next' }).click();
  await expect(annotator.getByRole('heading', { level: 1, name })).toBeVisible();

  await test.step('a reviewer can look but not draw', async () => {
    await startReviewing(reviewer, project);
    await expect(reviewer.getByLabel('Zoom', { exact: true })).toBeVisible();
    await drag(reviewer, [20, 20], [90, 90]);
    await expect(reviewer.getByText('2 boxes')).toBeVisible();
    await approve(reviewer);
  });

  const [task] = await exportTasks(manager, project);
  expect(task.annotations[0].answer).toEqual({
    imageWidth: 640,
    imageHeight: 400,
    boxes: [
      near({ x: 180, y: 160, w: 160, h: 120, label: 'car' }),
      near({ x: 380, y: 150, w: 50, h: 110, label: 'person' }),
    ],
  });
});

test('a box is placed with the keyboard alone', async ({ as }) => {
  const manager = await as('PROJECT_MANAGER');
  const annotator = await as('ANNOTATOR');
  const name = projectName('Boxes by keys');
  await startProject(manager, name, 'bbox');
  const project = await createProject(manager, name);
  await launch(manager, project, [{ image_url: '/demo/street-1.svg' }], [PEOPLE.ANNOTATOR]);
  await startLabeling(annotator, project);
  await pictureReady(annotator);

  await annotator.keyboard.press('n');
  const added = box(annotator, /^car, box 1 of 1/);
  await expect(added).toBeFocused();
  const [, x, y] = /at (\d+), (\d+), /.exec((await added.getAttribute('aria-label')) ?? '')!;
  await annotator.keyboard.press('Shift+ArrowRight');
  await annotator.keyboard.press('ArrowDown');
  await expect(
    box(annotator, new RegExp(`^car, box 1 of 1, at ${Number(x) + 10}, ${Number(y) + 1}, `)),
  ).toBeFocused();
  await annotator.keyboard.press('3');
  await expect(box(annotator, /^bicycle, box 1 of 1/)).toBeFocused();
  await annotator.keyboard.press('Control+Enter');
  await expect(annotator.getByRole('heading', { level: 1, name })).toBeVisible();

  await open(manager, `${project}/review`);
  await expect(manager.getByText('1 submission waiting, oldest first.')).toBeVisible();
});

test('what is asked about a box is answered beside it and exported with it', async ({ as }) => {
  const manager = await as('PROJECT_MANAGER');
  const annotator = await as('ANNOTATOR');
  const reviewer = await as('REVIEWER');
  const name = projectName('Boxes with attributes');
  await startProject(manager, name, 'bbox');
  await manager.locator('summary', { hasText: 'Questions about each car' }).click();
  for (const question of ['Paint', 'Plate']) {
    await manager.getByRole('button', { name: '+ Add a question' }).first().click();
    await expect(manager.getByLabel(/^Question \d about car$/).last()).toBeFocused();
    await manager.keyboard.type(question);
  }
  await manager.getByLabel('Answer to Paint').selectOption('One of several');
  await manager.getByLabel('Choices of Paint').fill('blue\norange');
  await manager.getByLabel('Has to be answered').first().check();
  await manager.getByLabel('Answer to Plate').selectOption('A short text');
  const project = await createProject(manager, name);
  await launch(
    manager,
    project,
    [{ image_url: '/demo/street-1.svg' }],
    [PEOPLE.ANNOTATOR, PEOPLE.REVIEWER],
  );
  await startLabeling(annotator, project);
  await pictureReady(annotator);
  const questions = annotator.getByRole('group', { name: /^Questions about / });

  await test.step('asked after drawing, answered with the keyboard', async () => {
    await drag(annotator, [40, 255], [150, 325]);
    await expect(questions).toBeInViewport({ ratio: 1 });
    await expect(questions.getByRole('radio', { name: 'blue' })).toBeFocused();
    await annotator.keyboard.press('2');
    await expect(questions.getByLabel('Plate')).toBeFocused();
    await annotator.keyboard.type('n 12');
    await annotator.keyboard.press('Enter');
    await expect(questions).toBeHidden();
    await expect(box(annotator, /^car, box 1 of 1, /)).toBeFocused();
  });

  await test.step('nothing is asked about a person', async () => {
    await annotator.keyboard.press('Escape');
    await annotator.getByRole('button', { name: /^2 ?person$/ }).click();
    await drag(annotator, [580, 200], [608, 278]);
    await expect(box(annotator, /^person, box 2 of 2, /)).toBeFocused();
    await expect(questions).toBeHidden();
  });

  await test.step('one that is left open is pointed out and can be answered from the list', async () => {
    await annotator.getByRole('button', { name: /^1 ?car$/ }).click();
    await drag(annotator, [234, 180], [344, 250]);
    await expect(questions).toBeVisible();
    await annotator.keyboard.press('Escape');
    await expect(questions).toBeHidden();
    await expect(annotator.getByText(/^One box still needs an answer: /)).toBeVisible();
    await annotator.getByRole('button', { name: /^Questions about box 3, car/ }).click();
    await questions.getByText('blue').click();
    await annotator.keyboard.press('Escape');
    await expect(annotator.getByText(/^One box still needs an answer: /)).toBeHidden();
    await annotator.getByRole('button', { name: 'Submit and next' }).click();
    await expect(annotator.getByRole('heading', { level: 1, name })).toBeVisible();
  });

  await test.step('a reviewer reads them', async () => {
    await startReviewing(reviewer, project);
    await expect(reviewer.getByText('Paint: orange, Plate: n 12').first()).toBeVisible();
    await approve(reviewer);
  });

  const [task] = await exportTasks(manager, project);
  expect(task.annotations[0].answer).toMatchObject({
    boxes: [
      { label: 'car', attributes: { paint: 'orange', plate: 'n 12' } },
      { label: 'person' },
      { label: 'car', attributes: { paint: 'blue' } },
    ],
  });
});
