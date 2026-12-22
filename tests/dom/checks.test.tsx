import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { data } from 'react-router';
import { describe, expect, it } from 'vitest';

import { NO_CHOICE } from '~/domain/work-layout';
import { CheckEditor } from '~/components/check-editor';
import type { Check } from '~/domain/checks';
import Work from '~/routes/work';

import { expectAccessible } from './axe';
import { KINDS } from './fixtures';
import { renderPage } from './render';

const RATIONALE = 'A names a prime number and B does not.';
const LENGTH: Check = {
  id: 'len',
  rule: 'text_length',
  severity: 'warning',
  settings: { min: 50 },
};

type Post = Record<string, string>;

function renderWork(list: Check[], answerTo: (post: Post) => unknown) {
  const posts: Post[] = [];
  const { schema, data: task } = KINDS.pairwise;
  renderPage({
    path: '/work/:assignmentId',
    url: '/work/a1',
    Component: Work,
    loaderData: {
      userTag: 'tag-u1',
      view: { project: { layout: 'STANDARD', locked: false }, choice: NO_CHOICE },
      instructionsChanged: false,
      firstTask: false,
      takeBack: null,
      assignment: {
        id: 'a1',
        claimedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
        extensionsLeft: 3,
        extensionPayNote: null,
        draft: {
          preference: 'A',
          scores: { a: { helpful: 4, correct: 5 }, b: { helpful: 2, correct: 1 } },
          rationale: RATIONALE,
        },
        draftNote: null,
        draftSeconds: 100,
      },
      project: { id: 'p1', name: 'Reviews' },
      instructionsHtml: '',
      schema,
      checks: { list, timeLimitMinutes: 30, secondsBefore: 0 },
      task: { ref: 'ref-a1', batch: 'Batch 1', data: task },
      doneToday: 3,
      suggestion: null,
    },
    action: async ({ request }) => {
      const post = Object.fromEntries(await request.formData()) as Post;
      posts.push(post);
      return answerTo(post);
    },
  });
  return posts;
}

const refuse = (...findings: Array<{ key: string; severity: string; message: string }>) =>
  data(
    { error: null, refused: findings.map((f) => ({ id: f.key, rule: 'text_length', ...f })) },
    { status: 422 },
  );

describe('checks on the work page', () => {
  it('shows what the page finds before the server has answered', async () => {
    const user = userEvent.setup();
    renderWork([LENGTH], () => new Promise(() => {}));
    await user.click(await screen.findByRole('button', { name: 'Submit and next' }));
    const panel = await screen.findByRole('group', {
      name: 'Please check this before you hand it in',
    });
    expect(panel.textContent).toContain('has 38 characters; at least 50 are expected.');
    expect(document.activeElement).toBe(panel);
    // it waits for the server, which decides
    expect(within(panel).getByRole('button', { name: 'Hand in anyway' })).toHaveProperty(
      'disabled',
      true,
    );
    await expectAccessible();
  });

  it('confirms exactly the warnings that are on the page, and shows new ones', async () => {
    const user = userEvent.setup();
    const posts = renderWork([], (post) =>
      post.intent === 'submit'
        ? refuse({ key: 'last:one', severity: 'warning', message: 'Same as before.' })
        : refuse(
            { key: 'last:one', severity: 'warning', message: 'Same as before.' },
            { key: 'len:two', severity: 'warning', message: 'Too short.' },
          ),
    );
    await user.click(await screen.findByRole('button', { name: 'Submit and next' }));
    await user.click(await screen.findByRole('button', { name: 'Hand in anyway' }));
    await screen.findByText('Too short.');
    expect(posts[0].seenWarnings).toBeUndefined();
    expect(posts[1]).toMatchObject({ intent: 'submit-anyway', seenWarnings: '["last:one"]' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Hand in anyway' })).toHaveProperty(
        'disabled',
        false,
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Hand in anyway' }));
    await waitFor(() => expect(posts).toHaveLength(3));
    expect(posts[2].seenWarnings).toBe('["last:one","len:two"]');
  });

  it('offers no way past a block, and says when the list is about an older answer', async () => {
    const user = userEvent.setup();
    renderWork([], () => refuse({ key: 'b', severity: 'block', message: 'Too fast.' }));
    await user.click(await screen.findByRole('button', { name: 'Submit and next' }));
    const panel = await screen.findByRole('group', { name: 'This cannot be handed in yet' });
    expect(within(panel).queryByRole('button')).toBeNull();
    await user.type(screen.getByRole('textbox', { name: 'Rationale' }), ' More.');
    expect(panel.textContent).toContain('You have changed your answer since.');
  });
});

describe('the check editor', () => {
  function renderEditor(checks: Check[], answerTo: () => unknown = () => null) {
    const posts: Post[] = [];
    renderPage({
      path: '/settings',
      url: '/settings',
      Component: ({ actionData }: { actionData: unknown }) => (
        <CheckEditor
          checks={checks}
          idle={{}}
          schema={KINDS.pairwise.schema}
          result={actionData}
          busy={false}
        />
      ),
      loaderData: null,
      action: async ({ request }) => {
        posts.push(Object.fromEntries(await request.formData()) as Post);
        return answerTo();
      },
    });
    return posts;
  }

  it('adds a rule, sets its values and saves them, without any JSON to write', async () => {
    const user = userEvent.setup();
    const posts = renderEditor([]);
    await user.selectOptions(
      await screen.findByLabelText('Add a rule'),
      'Words that must not be used',
    );
    await user.click(screen.getByRole('button', { name: 'Add' }));
    const added = screen.getByRole('group', { name: '1. Words that must not be used' });
    expect(document.activeElement).toBe(added);
    await user.type(within(added).getByLabelText('Words or phrases'), 'n/a{enter}both good');
    await user.click(within(added).getByRole('radio', { name: /^Block/ }));
    expect(screen.getByText('Not saved yet.')).toBeTruthy();
    await expectAccessible();
    await user.click(screen.getByRole('button', { name: 'Save the checks' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].intent).toBe('checks');
    expect(JSON.parse(posts[0].checks)).toMatchObject([
      { rule: 'banned_words', severity: 'block', settings: { words: ['n/a', 'both good'] } },
    ]);
  });

  it('shows an error at its check until that check is edited, and removes a check', async () => {
    const user = userEvent.setup();
    renderEditor([LENGTH, { ...LENGTH, id: 'two' }], () => ({
      checkErrors: { checks: { 1: 'The minimum is above the maximum' } },
    }));
    await user.click(await screen.findByRole('button', { name: 'Save the checks' }));
    const second = screen.getByRole('group', { name: '2. Text too short or too long' });
    await within(second).findByText('The minimum is above the maximum');
    await user.click(screen.getByRole('button', { name: /^Remove check 1/ }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add' }));
    // it is the first now, and still the one with the error
    const left = screen.getByRole('group', { name: '1. Text too short or too long' });
    expect(within(left).getByText('The minimum is above the maximum')).toBeTruthy();
    await user.type(within(left).getByLabelText('At most (characters)'), '90');
    expect(within(left).queryByText('The minimum is above the maximum')).toBeNull();
  });
});
