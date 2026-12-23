import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { data } from 'react-router';
import { describe, expect, it } from 'vitest';

import { emptyDraft, toRuleDraft, type RuleErrors } from '~/domain/automations';
import ProjectAutomation, { type loader as oneLoader } from '~/routes/project-automation';
import ProjectAutomationNew, { type loader as newLoader } from '~/routes/project-automation-new';
import ProjectAutomations, { type loader as listLoader } from '~/routes/project-automations';

import { expectAccessible } from './axe';
import { renderPage } from './render';

type Data<L extends (...args: never[]) => unknown> = Awaited<ReturnType<L>>;

const at = new Date('2026-12-20T10:00:00Z');
const choices = {
  batches: [{ id: 'b1', name: 'March' }],
  annotators: [{ id: 'u2', name: 'Ann Annotator' }],
  recipients: [{ id: 'u1', name: 'Ada Admin' }],
  webhooks: [{ id: 'w1', name: 'https://hooks.example.test/in' }],
  exports: [{ id: 'e1', name: 'Monday file' }],
};
const names = {
  batches: { b1: 'March' },
  people: { u1: 'Ada Admin', u2: 'Ann Annotator' },
  webhooks: { w1: 'hooks.example.test' },
  exports: { e1: 'Monday file' },
};

const list: Data<typeof listLoader> = {
  projectId: 'p1',
  automations: [
    {
      id: 'a1',
      name: 'Finished batches',
      sentence: 'When a batch is done, then tell the admins and project managers.',
      enabled: true,
      turnedOffAt: null,
      turnedOffWhy: null,
      lastRun: null,
    },
    {
      id: 'a2',
      name: 'Spare batch',
      sentence: 'When fewer than 10 tasks are left to hand out, then pause a batch that is gone.',
      enabled: false,
      turnedOffAt: at,
      turnedOffWhy: 'The batch is not there any more',
      lastRun: {
        id: 'r1',
        state: 'FAILED',
        event: 'Fewer than 10 tasks are left to hand out',
        numbers: [],
        results: [],
        note: null,
        createdAt: at,
      },
    },
  ],
  proposals: {
    open: [
      {
        id: 'pr1',
        kind: 'review_all',
        userId: 'u2',
        userName: 'Ann Annotator',
        automationId: 'a3',
        automationName: 'Gold',
        createdAt: at,
        event: 'The gold accuracy of Ann Annotator dropped under 70%',
        numbers: ['gold accuracy 66.67% over 6 scored gold tasks'],
        own: false,
        today: ['gold accuracy 71.43% over 7 scored gold tasks'],
        unseen: 4,
      },
    ],
    decided: [],
  },
  holds: [{ userId: 'u3', name: 'Ben', reviewAllAt: null, offQueueAt: at }],
};

/** The form for a new automation, with what it posted. */
async function newForm(answer?: { errors: RuleErrors }) {
  const posts: FormData[] = [];
  const loaderData: Data<typeof newLoader> = {
    projectId: 'p1',
    choices,
    names,
    example: null,
    requestKey: '0-0-0-0-1',
  };
  renderPage({
    path: 'automations/new',
    url: '/projects/p1/automations/new',
    Component: ProjectAutomationNew,
    loaderData,
    inProject: true,
    action: (async ({ request }: { request: Request }) => {
      posts.push(await request.formData());
      return answer ? data(answer, { status: 400 }) : null;
    }) as never,
  });
  await screen.findByRole('heading', { name: 'New automation' });
  const rule = () => JSON.parse(String(posts.at(-1)?.get('rule')));
  return { posts, rule, user: userEvent.setup() };
}

describe('the list of automations', () => {
  const open = (loaderData = list) =>
    renderPage({
      path: 'automations',
      url: '/projects/p1/automations',
      Component: ProjectAutomations,
      loaderData,
      inProject: true,
    });

  it('shows proposals with their numbers, the rules and what is in force', async () => {
    const { container } = open();
    await screen.findByRole('heading', { name: 'Waiting for your decision' });
    expect(screen.getByText(/66.67% over 6 scored/)).toBeTruthy();
    expect(screen.getByText(/Now: gold accuracy 71.43%/)).toBeTruthy();
    expect(
      screen.getByRole('button', {
        name: 'Accept: Review all of the work of Ann Annotator from now on',
      }),
    ).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: 'Turn off Finished batches' })).toHaveProperty(
      'disabled',
      false,
    );
    expect(screen.getByText(/It turned itself off on/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Put Ben back on the queue' })).toHaveProperty(
      'disabled',
      false,
    );
    await expectAccessible(container);
  });

  it('offers no decision on a proposal about oneself', async () => {
    const [proposal] = list.proposals.open;
    open({ ...list, proposals: { open: [{ ...proposal, own: true }], decided: [] } });
    await screen.findByText(/another manager has to decide/);
    expect(screen.queryByRole('button', { name: /^Accept/ })).toBeNull();
  });

  it('says what an automation is when there is none', async () => {
    const { container } = open({
      projectId: 'p1',
      automations: [],
      proposals: { open: [], decided: [] },
      holds: [],
    });
    await screen.findByText('No automations yet');
    expect(screen.getByRole('link', { name: 'New automation' })).toBeTruthy();
    await expectAccessible(container);
  });
});

describe('the form of an automation', () => {
  it('makes a rule with the keyboard alone', async () => {
    const { rule, posts, user } = await newForm();
    screen.getByLabelText('What starts it').focus();
    await user.selectOptions(screen.getByLabelText('What starts it'), 'gold.accuracy');
    await user.tab();
    expect(document.activeElement).toBe(screen.getByLabelText('Percent of gold accuracy'));
    await user.clear(screen.getByLabelText('Percent of gold accuracy'));
    await user.keyboard('65');

    // the cursor goes into the new condition, and on into its fields
    screen.getByRole('button', { name: 'Add a condition' }).focus();
    await user.keyboard('{Enter}');
    const condition = screen.getByRole('group', { name: 'Condition 1' });
    await waitFor(() => expect(document.activeElement).toBe(condition));
    await user.tab();
    expect(document.activeElement).toBe(within(condition).getByLabelText('What to look at'));
    await user.selectOptions(within(condition).getByLabelText('Annotator'), 'u2');

    await user.selectOptions(screen.getByLabelText('What to add'), 'review_all');
    screen.getByRole('button', { name: 'Add' }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Action 2' })),
    );

    expect(
      screen.getByText(
        'When someone’s gold accuracy drops under 65%, with at least 5 gold tasks scored, if the annotator is Ann Annotator, then tell the admins and project managers, and propose to review all of their work.',
      ),
    ).toBeTruthy();
    screen.getByRole('button', { name: 'Save' }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(rule()).toEqual({
      trigger: { kind: 'gold.accuracy', under: '65', scored: '5' },
      conditions: [{ fact: 'person', op: 'is', value: 'u2' }],
      actions: [{ kind: 'notify', to: 'managers', message: '' }, { kind: 'review_all' }],
    });
    expect(posts[0].get('requestKey')).toBe('0-0-0-0-1');
    expect(posts[0].get('enabled')).toBe('on');
  });

  it('gives the cursor back to the button after a row was removed', async () => {
    const { user } = await newForm();
    await user.click(screen.getByRole('button', { name: 'Add a condition' }));
    await user.click(screen.getByRole('button', { name: 'Remove condition 1' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add a condition' })),
    );
  });

  it('takes out what does not fit another start, and says so', async () => {
    const { user } = await newForm();
    await user.selectOptions(screen.getByLabelText('What starts it'), 'submission.sent_back');
    await user.selectOptions(screen.getByLabelText('What to add'), 'take_off_queue');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.selectOptions(screen.getByLabelText('What starts it'), 'queue.low');
    expect(
      screen.getByText('One part of the rule did not fit this start and was taken out.'),
    ).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Action 2' })).toBeNull();
    // and nothing about a person can be added
    expect(
      within(screen.getByLabelText('What to add')).queryByRole('option', { name: /no new tasks/ }),
    ).toBeNull();
  });

  it('calls a webhook, but not about gold', async () => {
    const { user, rule, posts } = await newForm();
    await user.selectOptions(screen.getByLabelText('What to add'), 'webhook');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.selectOptions(screen.getByLabelText('Webhook'), 'w1');
    expect(screen.getByText(/and call the webhook to hooks.example.test\.$/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(rule().actions[1]).toEqual({ kind: 'webhook', webhook: 'w1' });
    await user.selectOptions(screen.getByLabelText('What starts it'), 'gold.accuracy');
    expect(screen.queryByLabelText('Webhook')).toBeNull();
  });

  it('shows an error at its row until the row is changed', async () => {
    const { user } = await newForm({
      errors: { conditions: {}, actions: { 1: 'That batch is not in the project any more' } },
    });
    await user.selectOptions(screen.getByLabelText('What to add'), 'batch_pause');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('That batch is not in the project');
    expect(screen.getByLabelText('Batch').getAttribute('aria-describedby')).toBe(alert.id);
    await expectAccessible(document.body);
    await user.selectOptions(screen.getByLabelText('Batch'), 'b1');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('one automation', () => {
  const one: Data<typeof oneLoader> = {
    projectId: 'p1',
    automation: {
      id: 'a1',
      name: 'Mornings',
      sentence: '',
      enabled: false,
      turnedOffAt: at,
      turnedOffWhy: 'There was nobody to tell: the reviewers of the project',
      createdByName: 'Ada Admin',
      createdAt: at,
    },
    readable: true,
    draft: toRuleDraft({
      trigger: { kind: 'time', at: '08:00', days: 'workdays' },
      conditions: [{ fact: 'toReview', op: 'at_least', value: 5 }],
      actions: [
        { kind: 'batch_priority', batch: 'gone', priority: 3 },
        { kind: 'notify', to: 'person:gone', message: 'Hello' },
      ],
    }),
    choices,
    names,
    page: { page: 1, pageCount: 1, pageSize: 25, skip: 0, take: 25, total: 1 },
    runs: [
      {
        id: 'r1',
        state: 'FAILED',
        event: 'It was 08:00 UTC on 2026-12-18',
        numbers: ['9 waiting for review'],
        results: [{ kind: 'notify', ok: false, text: 'There was nobody to tell' }],
        note: null,
        createdAt: at,
      },
    ],
  };

  it('shows the rule, what is gone from it, and the history', async () => {
    const { container } = renderPage({
      path: 'automations/:automationId',
      url: '/projects/p1/automations/a1',
      Component: ProjectAutomation,
      loaderData: one,
      inProject: true,
    });
    await screen.findByRole('heading', { name: 'Mornings' });
    expect(screen.getByLabelText('Time, in UTC')).toHaveProperty('value', '08:00');
    expect(screen.getByDisplayValue('(not there any more)')).toBe(screen.getByLabelText('Batch'));
    expect(screen.getByDisplayValue(/can no longer be told/)).toBe(
      screen.getByLabelText('Who is told'),
    );
    expect(screen.getByText(/It turned itself off on/)).toBeTruthy();
    expect(screen.getByText('9 waiting for review')).toBeTruthy();
    await expectAccessible(container);
  });

  it('says when a stored rule cannot be read', async () => {
    renderPage({
      path: 'automations/:automationId',
      url: '/projects/p1/automations/a1',
      Component: ProjectAutomation,
      loaderData: {
        ...one,
        readable: false,
        draft: emptyDraft(),
        automation: { ...one.automation, sentence: 'This automation can no longer be read.' },
        runs: [],
      },
      inProject: true,
    });
    await screen.findByText('This automation can no longer be read.');
    expect(screen.getByText('Has not run yet')).toBeTruthy();
  });
});
