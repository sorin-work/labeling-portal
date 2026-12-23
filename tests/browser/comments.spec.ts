import { expect, expectNoSidewaysScrolling, open, PEOPLE, test } from './fixtures';
import { createProject, launch, projectName, startLabeling, startProject } from './project';

test('an annotator asks about a task and gets an answer', async ({ as }) => {
  const manager = await as('PROJECT_MANAGER');
  const annotator = await as('ANNOTATOR');
  const reviewer = await as('REVIEWER');
  const name = projectName('Questions');
  await startProject(manager, name, 'text_classification');
  const project = await createProject(manager, name);
  await launch(
    manager,
    project,
    [{ text: 'It is a kettle.' }],
    [PEOPLE.ANNOTATOR, PEOPLE.REVIEWER],
  );

  await startLabeling(annotator, project);
  const panel = annotator.getByRole('region', { name: 'Comments' });
  await panel.getByRole('button', { name: 'Ask a question' }).click();
  await panel.getByLabel('Your question').fill('Is a plain description neutral?');
  await panel.getByRole('button', { name: 'Ask and keep the task' }).click();
  // the box closes once it is posted; until then its text is on the page too
  await expect(panel.getByLabel('Your question')).toBeHidden();
  await expect(panel.getByText('Is a plain description neutral?')).toBeVisible();

  await open(reviewer, `${project}/comments`);
  await expect(reviewer.getByText('Waits for an answer')).toBeVisible();
  await reviewer
    .getByRole('listitem')
    .filter({ hasText: 'Is a plain description neutral?' })
    .getByRole('link')
    .click();
  const thread = reviewer.getByRole('region', { name: 'Comments' });
  await thread.getByRole('button', { name: /^Reply to the thread by/ }).click();
  await thread.getByLabel('Your reply').fill('Yes, pick neutral.');
  await thread.getByRole('button', { name: 'Reply', exact: true }).click();
  await expect(thread.getByLabel('Your reply')).toBeHidden();
  await expect(thread.getByText('Yes, pick neutral.')).toBeVisible();
  await expectNoSidewaysScrolling(reviewer);

  // the annotator still holds the task, and finds the answer beside it
  await open(annotator, project);
  await annotator.getByRole('button', { name: 'Continue' }).click();
  await expect(panel.getByText('Yes, pick neutral.')).toBeVisible();
});
