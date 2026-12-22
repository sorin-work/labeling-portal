import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { ErrorCategoryEditor } from '~/components/error-category-editor';
import type { ErrorCategory } from '~/domain/error-categories';
import MyWork, { type loader as myWorkLoader } from '~/routes/my-work';
import Review from '~/routes/review';

import { expectAccessible } from './axe';
import { renderPage } from './render';
import { review } from './review-fixture';

type Posted = Array<Record<string, FormDataEntryValue[]>>;

const keep =
  (posted: Posted, answer: unknown = { error: null }) =>
  async ({ request }: { request: Request }) => {
    const form = await request.formData();
    posted.push(Object.fromEntries([...form.keys()].map((k) => [k, form.getAll(k)])));
    return answer;
  };

function openReview(more: Partial<ReturnType<typeof review>> = {}, kind = 'ner' as const) {
  const posted: Posted = [];
  renderPage({
    path: '/review/:assignmentId',
    url: '/review/a1',
    Component: Review,
    loaderData: { ...review(kind), ...more },
    action: keep(posted),
  });
  return posted;
}

const press = (key: string) =>
  act(() => {
    fireEvent.keyDown(document.activeElement ?? document.body, { key });
  });
const ticked = () =>
  screen
    .getAllByRole<HTMLInputElement>('checkbox')
    .filter((box) => box.checked)
    .map((box) => box.value);
const group = () => screen.findByRole('group', { name: /What was wrong/ });

describe('picking what was wrong on the review page', () => {
  it('goes there with "w", picks with the numbers and goes on to the feedback', async () => {
    const posted = openReview();
    await group();
    press('3');
    expect(ticked()).toEqual([]);
    press('w');
    press('2');
    press('4');
    press('2');
    press('1');
    expect(ticked()).toEqual(['wrong_choice', 'boundary']);
    // the score from before is as it was
    expect(screen.getByRole<HTMLInputElement>('radio', { name: '3' }).checked).toBe(true);
    press('s');
    const feedback = screen.getByLabelText(/Feedback for the annotator/);
    expect(document.activeElement).toBe(feedback);
    fireEvent.change(feedback, { target: { value: 'Look again.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send back' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({
      intent: ['send_back'],
      category: ['wrong_choice', 'boundary'],
      qaScore: ['3'],
    });
  });

  it('gives the numbers back to the score once it is left', async () => {
    openReview();
    await group();
    press('w');
    press('1');
    press('Escape');
    press('5');
    expect(ticked()).toEqual(['wrong_choice']);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: '5' }).checked).toBe(true);
  });

  it('is reached during a fix with "s", and its numbers never touch the answer', async () => {
    openReview({}, 'text_classification' as never);
    await group();
    press('e');
    press('s');
    press('2');
    expect(ticked()).toContain('missed');
    // label 2 is "negative", and the answer still says "positive"
    expect(screen.queryByRole('radio', { name: /negative/, checked: true })).toBeNull();
    press('Escape');
    // that left the categories and not the fix
    expect(screen.getByRole('button', { name: 'Save fix' })).toBeTruthy();
    press('Escape');
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy();
  });

  it('is offered on a spot check too, and is gone where the list is empty', async () => {
    openReview({ spotCheck: true, hold: null });
    fireEvent.click(within(await group()).getByRole('checkbox', { name: /Something was missed/ }));
    expect(ticked()).toEqual(['missed']);
    await expectAccessible();
  });

  it('is gone where the project has no categories', async () => {
    openReview({ categories: [] });
    await screen.findByRole('button', { name: 'Approve' });
    press('w');
    expect(document.activeElement).toBe(document.body);
    expect(screen.queryByRole('group', { name: /What was wrong/ })).toBeNull();
  });

  it('says when one is needed, without axe violations', async () => {
    openReview({ categoryRequired: true });
    expect((await group()).textContent).toMatch(/needed/);
    press('w');
    press('1');
    await expectAccessible();
  });
});

describe('the editor of the list', () => {
  const LIST: ErrorCategory[] = [
    { key: 'missed', label: 'Missed' },
    { key: 'other', label: 'Other', needsNote: true },
    { key: 'short', label: 'Too short', removed: true },
  ];
  function openEditor(list = LIST, answer: unknown = null) {
    const posted: Posted = [];
    let result: unknown = null;
    renderPage({
      path: '/settings',
      url: '/settings',
      loaderData: null,
      action: async (args) => (result = await keep(posted, answer)(args)),
      Component: ({ actionData }: { actionData: unknown }) => (
        <>
          <h1>Settings</h1>
          <ErrorCategoryEditor
            categories={list}
            required={false}
            result={actionData ?? result}
            busy={false}
          />
        </>
      ),
    });
    return posted;
  }
  const rowsOf = (posted: Posted) => JSON.parse(String(posted[0].categories[0])) as unknown;

  it('is worked with the keyboard alone', async () => {
    const user = userEvent.setup();
    const posted = openEditor();
    const name = await screen.findByRole('textbox', { name: 'Name of category 1' });
    await user.clear(name);
    await user.type(name, 'Entity not marked');
    act(() => screen.getByRole('button', { name: 'Move down: Entity not marked' }).focus());
    await user.keyboard('{Enter}');
    expect(screen.getByText('Entity not marked is number 2 now.')).toBeTruthy();
    // a new row takes the cursor to its name
    act(() => screen.getByRole('button', { name: 'Add a category' }).focus());
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('textbox', { name: 'Name of category 3' }),
      ),
    );
    await user.keyboard('Wrong type');
    // removing one leaves the cursor on a button that is still there
    act(() => screen.getByRole('button', { name: 'Remove: Other' }).focus());
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add a category' })),
    );
    await user.click(screen.getByRole('button', { name: 'Bring back: Too short' }));
    await user.click(screen.getByRole('checkbox', { name: /Require a category/ }));
    await expectAccessible();
    await user.click(screen.getByRole('button', { name: 'Save the categories' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ intent: ['error-categories'], categoryRequired: ['on'] });
    expect(rowsOf(posted)).toEqual([
      { key: 'missed', label: 'Entity not marked', needsNote: false },
      { label: 'Wrong type', needsNote: false },
      { key: 'short', label: 'Too short', needsNote: false },
    ]);
  });

  it('shows what is wrong with a row next to it, and keeps what was typed', async () => {
    const user = userEvent.setup();
    openEditor(LIST, { categoryErrors: { rows: { 1: 'Give the category a name.' } } });
    await user.clear(await screen.findByRole('textbox', { name: 'Name of category 2' }));
    await user.click(screen.getByRole('button', { name: 'Save the categories' }));
    const wrong = await screen.findByText('Give the category a name.');
    const field = screen.getByRole('textbox', { name: 'Name of category 2' });
    expect(field.getAttribute('aria-describedby')).toBe(wrong.id);
    expect(field).toHaveProperty('value', '');
    await expectAccessible();
  });
});

describe('My work', () => {
  it('shows the categories with the feedback, and adds them up', async () => {
    const data: Awaited<ReturnType<typeof myWorkLoader>> = {
      found: [
        {
          projectId: 'p1',
          projectName: 'News',
          categories: [{ key: 'missed', label: 'Missed entity', count: 4 }],
        },
      ],
      foundDays: 90,
      returnedOnly: false,
      returned: 1,
      page: { page: 1, pageCount: 1, pageSize: 25, skip: 0, take: 25, total: 1 },
      items: [
        {
          id: 'a1',
          projectName: 'News',
          ref: 'abc',
          preview: 'Ada Lovelace was…',
          submittedAt: new Date('2026-11-20T10:00:00Z'),
          activeSeconds: 40,
          reviewStatus: 'SENT_BACK',
          takenBack: false,
          goldScore: null,
          feedback: 'The place is missing.',
          qaScore: 2,
          dispute: null,
          categories: ['Missed entity'],
        },
      ],
    };
    renderPage({ path: '/my-work', url: '/my-work', Component: MyWork, loaderData: data });
    const list = await screen.findByRole('list', { name: 'What was wrong' });
    expect(list.textContent).toBe('Missed entity');
    expect(screen.getByRole('heading', { name: 'What reviewers found' })).toBeTruthy();
    expect(screen.getByText('(4)')).toBeTruthy();
    await expectAccessible();
  });
});
