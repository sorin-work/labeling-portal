import { expect, expectNoSidewaysScrolling, open, PEOPLE, pick, test } from './fixtures';
import {
  createProject,
  exportTasks,
  launch,
  projectName,
  startLabeling,
  startProject,
  startReviewing,
} from './project';

/** Two review stages: the reviewers first, a manager after them. */
test('work goes through two review stages, and back to the first', async ({ as }) => {
  const manager = await as('PROJECT_MANAGER');
  const annotator = await as('ANNOTATOR');
  const reviewer = await as('REVIEWER');
  const name = projectName('Two stages');
  await startProject(manager, name, 'text_classification');
  const project = await createProject(manager, name);

  await test.step('a manager sets the stages up', async () => {
    await open(manager, `${project}/settings`);
    const stages = manager.getByRole('group', { name: 'Review stages', exact: true });
    await stages.getByRole('button', { name: 'Add a stage' }).click();
    await stages.getByRole('button', { name: 'Add a stage' }).click();
    const second = stages.getByRole('group', { name: 'Stage 2' });
    await second.getByLabel('Name').fill('Final look');
    await second.getByLabel('Who works on it').selectOption('Admins and project managers');
    await second.getByLabel(/returns it to$/).selectOption('The stage before: First review');
    await stages.getByRole('button', { name: 'Save the review stages' }).click();
    await expect(stages.getByText('Not saved yet.')).toBeHidden();
  });
  await launch(
    manager,
    project,
    [{ id: 'mail-1', text: 'Thank you, that was quick!' }],
    [PEOPLE.ANNOTATOR, PEOPLE.REVIEWER],
  );

  await startLabeling(annotator, project);
  await pick(annotator, 'radio', /positive$/);
  await annotator.keyboard.press('Control+Enter');
  await expect(annotator.getByRole('heading', { level: 1, name })).toBeVisible();

  const caughtUp = 'You are all caught up.';
  await test.step('the first stage lets it through', async () => {
    await startReviewing(reviewer, project);
    await expect(reviewer.getByText('Stage 1 of 2: First review')).toBeVisible();
    await reviewer.getByRole('button', { name: 'Approve' }).click();
    await expect(reviewer.getByText(caughtUp)).toBeVisible();
    // approved once is not accepted
    expect(await exportTasks(manager, project)).toEqual([]);
  });

  await test.step('the second returns it to the first', async () => {
    await startReviewing(manager, project);
    await expect(manager.getByText('Stage 2 of 2: Final look')).toBeVisible();
    await expectNoSidewaysScrolling(manager);
    await manager.getByLabel(/^Note or feedback/).fill('Is this not about the delivery?');
    await manager.getByRole('button', { name: 'Send back to First review' }).click();
    await expect(manager.getByText(caughtUp)).toBeVisible();
  });

  await test.step('the first sees why and lets it through again', async () => {
    await startReviewing(reviewer, project);
    await expect(reviewer.getByText('Is this not about the delivery?').first()).toBeVisible();
    await reviewer.getByRole('button', { name: 'Approve' }).click();
    await expect(reviewer.getByText(caughtUp)).toBeVisible();
  });

  await test.step('the second accepts it', async () => {
    await startReviewing(manager, project);
    await manager.getByRole('button', { name: 'Approve' }).click();
    await expect(manager.getByText(caughtUp)).toBeVisible();
    const [task] = await exportTasks(manager, project);
    expect(task).toMatchObject({
      external_id: 'mail-1',
      status: 'complete',
      annotations: [{ answer: { labels: ['positive'] }, review_status: 'approved' }],
    });
  });
});
