import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { ReviewStagesForm } from '~/components/review-stages-form';
import type { ReviewStage } from '~/domain/review-stages';
import type { SaveStagesResult, StageView } from '~/models/review-stages.server';
import ProjectReview from '~/routes/project-review';
import Review from '~/routes/review';

import { expectAccessible } from './axe';
import { renderPage } from './render';
import { review } from './review-fixture';

const TWO: ReviewStage[] = [
  {
    key: 'first',
    name: 'First review',
    who: { kind: 'reviewers' },
    share: 100,
    sendBack: 'annotator',
  },
  { key: 'expert', name: 'Expert', who: { kind: 'managers' }, share: 50, sendBack: 'previous' },
];
const PEOPLE = [
  { userId: 'u8', role: 'PROJECT_MANAGER', name: 'Priya' },
  { userId: 'u9', role: 'REVIEWER', name: 'Rita' },
];

function form(saved: ReviewStage[] | null, result?: Extract<SaveStagesResult, { ok: false }>) {
  const posts: FormData[] = [];
  renderPage({
    path: '/settings',
    url: '/settings',
    loaderData: null,
    Component: ({ actionData }: { actionData?: typeof result }) => (
      <>
        <h1>Settings</h1>
        <ReviewStagesForm
          saved={saved}
          base={JSON.stringify(saved)}
          people={PEOPLE}
          reviewRequired
          samplePercent={100}
          result={actionData ?? undefined}
          busy={false}
        />
      </>
    ),
    action: async ({ request }) => {
      posts.push(await request.formData());
      return result ?? null;
    },
  });
  return posts;
}

describe('the settings of the review stages', () => {
  it('starts without stages, adds them, and puts the cursor in the new one', async () => {
    const user = userEvent.setup();
    const posts = form(null);
    await screen.findByText(/No stages: one review/);
    await user.click(screen.getByRole('button', { name: 'Add a stage' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Name')));
    expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('First review');
    await user.click(screen.getByRole('button', { name: 'Add a stage' }));

    const second = within(screen.getByRole('group', { name: 'Stage 2' }));
    await user.clear(second.getByLabelText('Name'));
    await user.type(second.getByLabelText('Name'), 'Expert');
    await user.selectOptions(second.getByLabelText('Who works on it'), 'people');
    await user.click(second.getByRole('checkbox', { name: 'Rita' }));
    await expectAccessible();
    await user.click(screen.getByRole('button', { name: 'Save the review stages' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(Object.fromEntries(posts[0])).toMatchObject({
      intent: 'stages',
      base: 'null',
      stages: '2',
      'name.1': 'Expert',
      'who.1': 'people',
      'people.1': 'u9',
      'share.1': '100',
      'sendBack.1': 'annotator',
    });
  });

  it('moves and removes stages with the keys that go with them', async () => {
    const user = userEvent.setup();
    const posts = form(TWO);
    await user.click(await screen.findByRole('button', { name: 'Move Expert up' }));
    expect(screen.getByText('Not saved yet.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save the review stages' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].get('key.0')).toBe('expert');
    expect(posts[0].get('key.1')).toBe('first');

    await user.click(screen.getByRole('button', { name: 'Remove Expert' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add a stage' })),
    );
    expect(screen.queryByRole('group', { name: 'Stage 2' })).toBeNull();
  });

  it('shows what a save would do, and forgets it when the list is edited', async () => {
    const user = userEvent.setup();
    const posts = form(TWO, {
      ok: false,
      plan: {
        moves: [
          {
            from: 'expert',
            to: 'first',
            fromName: 'Expert',
            toName: 'First review',
            waiting: 2,
            sentBack: 0,
          },
        ],
        unstaffed: null,
        agree: 'this plan',
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Remove Expert' }));
    await user.click(screen.getByRole('button', { name: 'Save the review stages' }));
    const plan = await screen.findByRole('alert');
    expect(plan.textContent).toContain('2 submissions waiting in “Expert” move to “First review”.');
    await waitFor(() => expect(document.activeElement).toBe(plan));
    await expectAccessible();
    await user.click(screen.getByRole('button', { name: 'Save it like this' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[0].get('agree')).toBeNull();
    expect(posts[1].get('agree')).toBe('this plan');

    await user.type(screen.getByLabelText('Name'), '!');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save the review stages' })).toBeTruthy();
  });
});

const VIEW: StageView = {
  steps: [
    {
      key: 'first',
      name: 'First review',
      who: 'everyone',
      state: 'done',
      share: null,
      decided: { decision: 'APPROVE', reviewer: 'Rob', qaScore: 4 },
    },
    {
      key: 'expert',
      name: 'Expert',
      who: 'admins and project managers',
      state: 'here',
      share: 50,
      decided: null,
    },
  ],
  here: {
    key: 'expert',
    name: 'Expert',
    number: 2,
    sendBack: 'previous',
    sendsBackTo: 'First review',
    approving: 'This is the last stage: approving accepts the work.',
    who: 'admins and project managers',
    refusal: null,
  },
};

const reviewPage = (stages: StageView, more: object = {}) =>
  renderPage({
    path: '/review/:assignmentId',
    url: '/review/a1',
    Component: Review,
    loaderData: { ...review('text_classification'), stages, ...more },
  });

describe('the review page in a project with stages', () => {
  it('says which stage it is, what the earlier one decided and where a decision leads', async () => {
    reviewPage(VIEW);
    expect(await screen.findByText('Stage 2 of 2: Expert')).toBeTruthy();
    expect(screen.getByText(/approved by Rob, score 4/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Send back to First review/ })).toBeTruthy();
    expect(screen.getByText(/approving accepts the work/).textContent).toMatch(
      /the annotator does not see your note/,
    );
    await expectAccessible();
  });

  it('has no decision form for someone who may not decide there', async () => {
    reviewPage({ ...VIEW, here: { ...VIEW.here!, refusal: 'other_stage' } }, { hold: null });
    expect(await screen.findByText(/That stage is for admins and project managers/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });
});

describe('the queue', () => {
  it('counts per stage and names work nobody can take', async () => {
    renderPage({
      path: '/review',
      url: '/review',
      Component: ProjectReview,
      loaderData: {
        projectId: 'p1',
        filter: { stage: 'expert' },
        facets: { annotators: [], batches: [], samples: [], stages: [] },
        stages: [
          { key: 'first', name: 'First review', waiting: 3, mine: true, stuck: 0, people: [] },
          { key: 'expert', name: 'Expert', waiting: 1, mine: false, stuck: 1, people: ['Rita'] },
        ],
        pending: [],
        done: null,
        page: { page: 1, pages: 1, total: 0 },
        canRelease: true,
        flagged: { total: 0, items: [] },
      },
    });
    const stages = within(await screen.findByRole('region', { name: 'Review stages' }));
    expect(
      stages.getByRole('link', { name: /First review\s*3 waiting/ }).getAttribute('href'),
    ).toContain('stage=first');
    expect(
      stages
        .getByRole('link', { name: /Expert\s*1 waiting, for others/ })
        .getAttribute('aria-current'),
    ).toBe('true');
    expect(stages.getByText(/Nobody can take 1 submission in “Expert”/)).toBeTruthy();
  });
});
