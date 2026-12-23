import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { data } from 'react-router';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';

import type { DuplicateReport } from '~/domain/duplicates';
import ImportPage, { type loader as importLoader } from '~/routes/batch-new';

import { expectAccessible } from './axe';
import { renderPage } from './render';

afterEach(cleanup);

const loaderData: Awaited<ReturnType<typeof importLoader>> = {
  projectId: 'p1',
  fields: ['text'],
  compares: ['text'],
  about: null,
  models: null,
  audience: { teams: [], tags: [], people: [] },
  compared: null,
  takesFiles: false,
};

const report: DuplicateReport = {
  rows: 10,
  inProject: 2,
  inFile: 1,
  leftOut: 0,
  complete: true,
  unit: 'line',
  examples: [
    { line: 4, preview: 'The same text', task: { id: 't9', position: 9, batch: 'May' } },
    { line: 6, preview: 'Twice', sameAsLine: 5 },
  ],
};

/**
 * Opens the page with an action that always answers with `answer`. Returns
 * what each sent form says about duplicates, null for the first time. It is
 * read from the button, since a multipart body of jsdom cannot be read back.
 */
function show(answer: DuplicateReport, over: Partial<typeof loaderData> = {}) {
  const posted: Array<string | null> = [];
  renderPage({
    path: '/projects/:projectId/batches/new',
    url: '/projects/p1/batches/new',
    Component: ImportPage,
    loaderData: { ...loaderData, ...over },
    inProject: true,
    action: () => data({ error: 'There already.', duplicates: answer }, { status: 409 }),
  });
  const onSubmit = (event: SubmitEvent) => {
    // vitest cannot turn a file field of jsdom into a request, so it stays behind
    screen.getByLabelText('File').removeAttribute('name');
    const button = event.submitter as HTMLButtonElement | null;
    posted.push(button?.name === 'duplicates' ? button.value : null);
  };
  document.addEventListener('submit', onSubmit, true);
  onTestFinished(() => document.removeEventListener('submit', onSubmit, true));
  return posted;
}

async function send(user: ReturnType<typeof userEvent.setup>) {
  // jsdom does not count a file that a test chose
  (await screen.findByLabelText('File')).removeAttribute('required');
  await user.click(screen.getByRole('button', { name: 'Import' }));
}

describe('the question about rows that are there already', () => {
  it('takes the place of the button, says how many and where, and is answered in the same form', async () => {
    const user = userEvent.setup();
    const posted = show(report);
    await send(user);
    const heading = await screen.findByRole('heading', { name: '3 of 10 rows are there already' });
    // the button that was pressed is gone; the focus is on what replaced it
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.queryByRole('button', { name: 'Import' })).toBeNull();
    const box = within(screen.getByRole('region', { name: '3 of 10 rows are there already' }));
    expect(box.getByRole('link', { name: /task #9/ }).getAttribute('href')).toBe(
      '/projects/p1/tasks/t9',
    );
    expect(box.getByText(/the same as line 5/)).toBeTruthy();
    expect(box.getByText('and 1 more')).toBeTruthy();
    await expectAccessible();

    // Enter in a field answers nothing
    await user.type(screen.getByLabelText('Batch name'), 'May{Enter}');
    expect(posted).toEqual([null]);
    await user.click(box.getByRole('button', { name: 'Leave them out, import 7 rows' }));
    await waitFor(() => expect(posted).toEqual([null, 'skip']));
    // while the first answer is on its way the buttons take no second one
    const takeIn = await screen.findByRole('button', { name: 'Take them in, import all 10 rows' });
    await waitFor(() => expect(takeIn).toHaveProperty('disabled', false));
    await user.click(takeIn);
    await waitFor(() => expect(posted).toEqual([null, 'skip', 'import']));
  });

  it('goes away with "Stop" and with another file', async () => {
    const user = userEvent.setup();
    const posted = show(report);
    await send(user);
    await user.click(await screen.findByRole('button', { name: 'Stop, import nothing' }));
    expect(screen.queryByRole('region', { name: /there already/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('File'));

    await user.click(screen.getByRole('button', { name: 'Import' }));
    await screen.findByRole('button', { name: /^Leave them out/ });
    fireEvent.change(screen.getByLabelText('File'));
    expect(screen.queryByRole('button', { name: /^Leave them out/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Import' })).toBeTruthy();
    expect(posted).toEqual([null, null]);
  });

  it('offers nothing to leave out when that is everything, and says when it knows a part', async () => {
    const user = userEvent.setup();
    show({ ...report, rows: 3, complete: false }, { compared: { done: 1200, tasks: 5000 } });
    await screen.findByText(/1,200 of 5,000 tasks can be compared/);
    await send(user);
    await screen.findByRole('heading', { name: 'All 3 rows of this file are there already' });
    expect(screen.queryByRole('button', { name: /^Leave them out/ })).toBeNull();
    expect(screen.getByText(/Only a part of the project could be compared so far/)).toBeTruthy();
    await expectAccessible();
  });
});
