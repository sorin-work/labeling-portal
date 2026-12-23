import { expect, expectNoSidewaysScrolling, open, PEOPLE, pick, test } from './fixtures';
import { createProject, launch, projectName, startProject } from './project';

/** Pages that are there once somebody has set something up; no demo data leads to them. */

test('a qualification test is taken before the first task', async ({ as }) => {
  const manager = await as('PROJECT_MANAGER');
  const annotator = await as('ANNOTATOR');
  const name = projectName('Qualification');
  await startProject(manager, name, 'text_classification');
  await manager
    .getByRole('checkbox', { name: 'Annotators must pass a test before they can work' })
    .check();
  const project = await createProject(manager, name);
  const rows = [
    { text: 'I love it.', _gold: 'positive' },
    { text: 'It broke at once.', _gold: 'negative' },
  ];
  await launch(manager, project, rows, [PEOPLE.ANNOTATOR], { qualification: true });

  await open(annotator, project);
  await annotator.getByRole('button', { name: 'Take the test' }).click();
  await expect(annotator.getByRole('heading', { name: 'Qualification test' })).toBeVisible();
  await expectNoSidewaysScrolling(annotator);
  const questions = annotator.getByRole('group', { name: /^Pick one label/ });
  await pick(questions.nth(0), 'radio', /positive$/);
  await pick(questions.nth(1), 'radio', /negative$/);
  await expect(annotator.getByText('2 of 2 answered')).toBeVisible();
  await annotator.getByRole('button', { name: 'Submit test' }).click();
  await expect(annotator.getByText('You passed the qualification test.')).toBeVisible();
  await expect(annotator.getByRole('button', { name: 'Start labeling' })).toBeVisible();
});

test('a webhook is added and has a page of its own', async ({ as }) => {
  const page = await as('PROJECT_MANAGER');
  const name = projectName('Webhook');
  await startProject(page, name, 'text_classification');
  const project = await createProject(page, name);
  await open(page, `${project}/webhooks`);
  // nothing happens in this project, so nothing is ever sent there
  await page.getByLabel('Address').fill('https://example.com/labels');
  await page.getByRole('button', { name: 'Add the webhook' }).click();
  await expect(page.getByText('The secret that signs the requests.')).toBeVisible();
  await expectNoSidewaysScrolling(page);
  await page.getByRole('link', { name: /^Open the new webhook/ }).click();
  await expect(page.getByRole('heading', { name: 'https://example.com/labels' })).toBeVisible();
  await expectNoSidewaysScrolling(page);
});
