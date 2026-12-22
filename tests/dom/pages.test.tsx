import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, redirect } from 'react-router';
import { describe, expect, it } from 'vitest';

import { NO_CHOICE } from '~/domain/work-layout';
import Work, { type loader as workLoader } from '~/routes/work';

import { expectAccessible } from './axe';
import { KIND_NAMES, KINDS, type Kind } from './fixtures';
import { renderPage } from './render';

function workData(kind: Kind, id = 'a1'): Awaited<ReturnType<typeof workLoader>> {
  const { schema, data } = KINDS[kind];
  return {
    userTag: 'tag-u1',
    view: { project: { layout: 'STANDARD', locked: false }, choice: NO_CHOICE },
    instructionsChanged: false,
    firstTask: false,
    takeBack: null,
    assignment: {
      id,
      claimedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      extensionsLeft: 3,
      extensionPayNote: null,
      draft: null,
      draftNote: null,
      draftSeconds: 0,
    },
    project: { id: 'p1', name: 'Reviews' },
    instructionsHtml: '<p>Read the task and label it.</p>',
    schema,
    checks: { list: [], timeLimitMinutes: 30, secondsBefore: 0 },
    task: { ref: `ref-${id}`, batch: 'Batch 1', data },
    doneToday: id === 'a1' ? 3 : 4,
    suggestion: null,
  };
}

describe('work page', () => {
  for (const kind of KIND_NAMES) {
    it(`for ${kind} has no axe violations`, async () => {
      renderPage({
        path: '/work/:assignmentId',
        url: '/work/a1',
        Component: Work,
        loaderData: workData(kind),
      });
      await screen.findByText('Submit and next');
      await expectAccessible();
    });
  }

  it('says that the next task is there and puts focus on it', async () => {
    const user = userEvent.setup();
    renderPage({
      path: '/work/:assignmentId',
      url: '/work/a1',
      Component: Work,
      loaderData: (params: { assignmentId?: string }) => workData('ner', params.assignmentId),
      action: () => redirect('/work/a2'),
    });
    await user.click(await screen.findByRole('button', { name: 'Submit and next' }));
    await screen.findByText('ref ref-a2');
    expect((await screen.findByText(/^Next task loaded/)).textContent).toBe(
      'Next task loaded, reference ref-a2. 4 done today.',
    );
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Task' }));
  });

  it('hands nothing in while the image has failed, and leaves Skip', async () => {
    renderPage({
      path: '/work/:assignmentId',
      url: '/work/a1',
      Component: Work,
      loaderData: workData('image_classification'),
    });
    const submit = await screen.findByRole('button', { name: 'Submit and next' });
    await userEvent.setup().keyboard('1');
    expect(submit).toHaveProperty('disabled', false);
    act(() => {
      screen.getByRole('img', { name: 'The image to classify' }).dispatchEvent(new Event('error'));
    });
    expect(submit).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Skip…' })).toHaveProperty('disabled', false);
  });

  it('shows a suggestion as a suggestion, and hands in nothing until it is taken', async () => {
    const user = userEvent.setup();
    const posted: string[] = [];
    renderPage({
      path: '/work/:assignmentId',
      url: '/work/a1',
      Component: Work,
      loaderData: {
        ...workData('text_classification'),
        suggestion: { answer: { labels: ['negative'] }, text: 'negative', taken: false },
      },
      action: async ({ request }: { request: Request }) => {
        posted.push(String((await request.formData()).get('intent')));
        return { error: null };
      },
    });
    const submit = await screen.findByRole('button', { name: 'Submit and next' });
    expect(screen.getByText(/^Suggestion/).closest('div')?.textContent).toContain('negative');
    // nothing is filled in: no label is picked and submit is off
    expect(screen.getAllByRole('radio').some((r) => (r as HTMLInputElement).checked)).toBe(false);
    expect(submit).toHaveProperty('disabled', true);
    await expectAccessible();

    await user.click(screen.getByRole('button', { name: 'Start from the suggestion' }));
    expect(screen.getByRole('radio', { name: /negative/ })).toHaveProperty('checked', true);
    expect(submit).toHaveProperty('disabled', false);
    // the server is told, and keeps it; the submit form carries no flag
    await waitFor(() => expect(posted).toEqual(['take-suggestion']));
    expect(document.querySelector('input[name=fromSuggestion]')).toBeNull();
    expect(screen.getByText(/You started from the suggestion/)).toBeTruthy();
  });

  it('opens the skip form and gives focus back when it closes', async () => {
    const user = userEvent.setup();
    renderPage({
      path: '/work/:assignmentId',
      url: '/work/a1',
      Component: Work,
      loaderData: workData('text_classification'),
    });
    const skip = await screen.findByRole('button', { name: 'Skip…' });
    await user.click(skip);
    expect(document.activeElement).toBe(screen.getAllByRole('radio', { name: /Instructions/ })[0]);
    await expectAccessible();
    await user.keyboard('{Escape}');
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.activeElement).toBe(skip);
  });
});

describe('the app layout', () => {
  it('puts focus at the start of the content after a navigation', async () => {
    const user = userEvent.setup();
    renderPage({
      path: '/one',
      url: '/one',
      Component: () => <Link to="/two">To page two</Link>,
      loaderData: null,
      more: [{ path: '/two', Component: () => <h1>Page two</h1> }],
    });
    await user.click(await screen.findByRole('link', { name: 'To page two' }));
    await screen.findByText('Page two');
    expect(document.activeElement).toBe(screen.getByRole('main'));
    await expectAccessible();
  });
});
