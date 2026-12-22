import { KIND_LABELS, type SchemaKind } from '~/domain/task-schema';

import { expect, expectNoSidewaysScrolling, open, PEOPLE, pick, test } from './fixtures';
import { KINDS } from './kinds';
import {
  createProject,
  exportTasks,
  launch,
  projectName,
  startLabeling,
  startProject,
  startReviewing,
} from './project';

/**
 * The way every piece of work takes, once for each labeling kind: a manager
 * sets the project up, an annotator labels a task, a reviewer sends it back,
 * the annotator revises it, the reviewer approves it, and it is in the export.
 */
for (const kind of Object.keys(KINDS) as SchemaKind[]) {
  test(`${KIND_LABELS[kind]}: label, send back, revise, approve, export`, async ({ as }) => {
    const { row, label, revise, answer } = KINDS[kind];
    const manager = await as('PROJECT_MANAGER');
    const annotator = await as('ANNOTATOR');
    const reviewer = await as('REVIEWER');
    const name = projectName(KIND_LABELS[kind]);

    await startProject(manager, name, kind);
    if (kind === 'form') {
      await manager.getByRole('button', { name: 'Start from an example' }).click();
    }
    const project = await createProject(manager, name);
    await launch(manager, project, [{ id: 'task-1', ...row }], [PEOPLE.ANNOTATOR, PEOPLE.REVIEWER]);

    await startLabeling(annotator, project);
    await expectNoSidewaysScrolling(annotator);
    await label(annotator);
    await annotator.getByRole('button', { name: 'Submit and next' }).click();
    await expect(annotator.getByRole('heading', { level: 1, name })).toBeVisible();

    await startReviewing(reviewer, project);
    await expectNoSidewaysScrolling(reviewer);
    const decision = reviewer.getByRole('region', { name: 'Decision' });
    await pick(decision, 'radio', '2');
    await reviewer.getByLabel(/^Feedback for the annotator/).fill('Please look at this again.');
    await reviewer.getByRole('button', { name: 'Send back' }).click();
    await expect(reviewer.getByText('You are all caught up.')).toBeVisible();

    await open(annotator, '/my-work?filter=returned');
    await annotator
      .getByRole('listitem')
      .filter({ hasText: name })
      .getByRole('button', { name: 'Revise' })
      .click();
    await expect(annotator.getByRole('heading', { name: `Revise: ${name}` })).toBeVisible();
    await expect(annotator.getByText('Please look at this again.')).toBeVisible();
    await expectNoSidewaysScrolling(annotator);
    await revise(annotator);
    await annotator.getByRole('button', { name: 'Resubmit for review' }).click();
    await expect(annotator.getByRole('heading', { name: 'My work' })).toBeVisible();

    await startReviewing(reviewer, project);
    await expect(reviewer.getByRole('button', { name: /since it was sent back$/ })).toBeVisible();
    await expectNoSidewaysScrolling(reviewer);
    await pick(decision, 'radio', '5');
    await reviewer.getByRole('button', { name: 'Approve' }).click();
    await expect(reviewer.getByText('You are all caught up.')).toBeVisible();

    const tasks = await exportTasks(manager, project);
    expect(tasks).toEqual([
      expect.objectContaining({
        external_id: 'task-1',
        status: 'complete',
        data: expect.objectContaining(row),
        annotations: [expect.objectContaining({ answer, review_status: 'approved', qa_score: 5 })],
      }),
    ]);
  });
}
