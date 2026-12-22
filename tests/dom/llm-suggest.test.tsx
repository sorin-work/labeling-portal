import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { LlmBatchLine } from '~/components/llm-suggest-form';
import { SuggestionComparison } from '~/components/suggestion-comparison';
import { NO_SUGGESTER, type SuggestionGroup } from '~/domain/llm-suggest';
import BatchSuggestions, { type loader as runLoader } from '~/routes/batch-suggestions';
import ProjectLlmSuggest, { type loader } from '~/routes/project-llm-suggest';

import { expectAccessible } from './axe';
import { renderPage } from './render';

type SettingsData = Awaited<ReturnType<typeof loader>>;
type RunData = Awaited<ReturnType<typeof runLoader>>;

const at = new Date('2026-12-20T10:00:00Z');
const use = { calls: 12, inputTokens: 12_345, outputTokens: 678 };

const settings = (over: Partial<SettingsData> = {}): SettingsData => ({
  projectId: 'p1',
  hasKey: true,
  notPossible: null,
  enabled: false,
  dailyLimit: 1000,
  values: { ...NO_SUGGESTER, holdoutPercent: '10', dailyLimit: '1000' },
  usage: { today: use, total: use },
  batches: [
    { id: 'b1', name: 'March reviews', lastRun: 'STOPPED' },
    { id: 'b2', name: 'April reviews', lastRun: null },
  ],
  ...over,
});

const openSettings = (loaderData: SettingsData) =>
  renderPage({
    path: '/projects/:projectId/llm-suggestions',
    url: '/projects/p1/llm-suggestions',
    Component: ProjectLlmSuggest,
    loaderData,
    inProject: true,
  });

const plan: NonNullable<RunData['plan']> = {
  tasks: 100,
  heldOut: 10,
  estimate: { requests: 90, inputTokens: 120_000, outputTokens: 27_000, perRequest: 1634 },
  cost: 1.02,
  measured: false,
  leftOut: { handedOut: 4, suggested: 0 },
  leftToday: 1000,
};
const last: NonNullable<RunData['last']> = {
  id: 'r1',
  state: 'STOPPED',
  working: false,
  note: 'It reached its token limit.',
  model: 'claude-opus-5-6',
  holdoutPercent: 10,
  startedBy: 'Mona',
  createdAt: at,
  finishedAt: at,
  tokenLimit: 50_000,
  inputTokens: 40_000,
  outputTokens: 9_000,
  calls: 30,
  cost: 0.34,
  suggested: 25,
  heldOut: 3,
  rejected: 4,
  failed: 1,
  dropped: 0,
};
const runPage = (over: Partial<RunData> = {}): RunData => ({
  projectId: 'p1',
  batch: { id: 'b1', name: 'March reviews', paused: false },
  model: 'claude-opus-5-6',
  again: false,
  refused: null,
  plan,
  canRedo: 0,
  last: null,
  rest: null,
  earlier: [],
  reasons: [],
  ...over,
});
const openRun = (loaderData: RunData) =>
  renderPage({
    path: '/projects/:projectId/batches/:batchId/suggestions',
    url: '/projects/p1/batches/b1/suggestions',
    Component: BatchSuggestions,
    loaderData,
    inProject: true,
  });

describe('the settings of the suggestions', () => {
  it('says at the switch what goes to an outside service', async () => {
    openSettings(settings());
    const enable = await screen.findByRole('checkbox', { name: /Allow runs/ });
    const words = document.getElementById(enable.getAttribute('aria-describedby')!)?.textContent;
    expect(words).toMatch(/are sent to an outside service/);
    expect(words).toMatch(/Nothing is sent until you start a run/);
    expect(screen.getByRole('link', { name: 'March reviews' })).toBeTruthy();
    await expectAccessible();
  });

  it('cannot be switched on without a key, and says why pictures are left out', async () => {
    const { unmount } = openSettings(settings({ hasKey: false }));
    expect(
      (await screen.findByRole<HTMLInputElement>('checkbox', { name: /Allow runs/ })).disabled,
    ).toBe(true);
    unmount();
    openSettings(settings({ notPossible: 'Pictures are not sent.', batches: [] }));
    await screen.findByText(/cannot suggest answers in this project. Pictures are not sent/);
    expect(screen.queryByRole('checkbox', { name: /Allow runs/ })).toBeNull();
  });
});

describe('the page of a run', () => {
  it('asks with the number of tasks, the tokens, the price and a limit', async () => {
    openRun(runPage());
    await screen.findByRole('button', { name: 'Send 90 tasks and start' });
    expect(screen.getByText('147,000', { exact: false })).toBeTruthy();
    expect(screen.getByText(/\$1\.02/)).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>(/Stop at this many tokens/).value).toBe(
      '221,000',
    );
    expect(screen.getByText(/4 tasks that somebody has been handed/)).toBeTruthy();
    await expectAccessible();
  });

  it('says when the daily limit will cut the run short', async () => {
    openRun(runPage({ plan: { ...plan, leftToday: 20 } }));
    await screen.findByText(/leaves 20 requests today/);
  });

  it('shows how a stopped run stands, why answers were not kept, and how to go on', async () => {
    openRun(
      runPage({
        last,
        rest: { ...plan, tasks: 67, heldOut: 7, estimate: { ...plan.estimate, requests: 60 } },
        plan: null,
        batch: { id: 'b1', name: 'March reviews', paused: true },
        reasons: [
          { reason: 'The model could not decide', count: 4, taskId: 't9', position: 9 },
          { reason: 'The model declined to answer', count: 1, taskId: 't2', position: 2 },
        ],
      }),
    );
    await screen.findByText('It reached its token limit.');
    expect(screen.getByRole('button', { name: 'Send 60 tasks and go on' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'such as task #9' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'task #2' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /and start/ })).toBeNull();
    expect(screen.getByRole('progressbar', { name: 'Tasks dealt with' })).toBeTruthy();
    await expectAccessible();
  });

  it('offers only to stop while a run goes', async () => {
    openRun(
      runPage({
        last: { ...last, state: 'RUNNING', working: true, note: null, finishedAt: null },
        rest: plan,
        plan: null,
        refused: { code: 'running', text: 'A run over this batch is going already.' },
      }),
    );
    await screen.findByRole('button', { name: 'Stop' });
    expect(screen.queryByRole('button', { name: /^Send/ })).toBeNull();
    expect(screen.queryByText(/going already/)).toBeNull();
  });

  it('says why no run can start', async () => {
    openRun(runPage({ plan: null, refused: { code: 'off', text: 'Switched off.' } }));
    await screen.findByText('Switched off.');
    expect(screen.queryByRole('button', { name: /^Send/ })).toBeNull();
  });
});

describe('the line on the batch page', () => {
  it('warns about gold tasks that stand out', async () => {
    renderPage({
      path: '/',
      url: '/',
      Component: () => (
        <LlmBatchLine
          projectId="p1"
          batchId="b1"
          model={{ state: 'DONE', note: null, goldStandsOut: 2 }}
        />
      ),
      loaderData: {},
    });
    await screen.findByText(/2 gold tasks have no suggestion here/);
    expect(screen.getByRole('link', { name: 'Open the run' })).toBeTruthy();
  });

  it('is absent when no model has to do with the batch', () => {
    const { container } = render(<LlmBatchLine projectId="p1" batchId="b1" model={null} />);
    expect(container.innerHTML).toBe('');
  });
});

describe('the comparison', () => {
  const group = (of: number, over: Partial<SuggestionGroup> = {}): SuggestionGroup => ({
    tasks: of,
    submissions: of,
    agreement: { value: 0.9, of },
    gold: { value: 0.8, of },
    seconds: { value: 65, of },
    corrected: { value: null, of: 0 },
    ...over,
  });

  it('shows each figure with its cases and a word of caution', () => {
    render(<SuggestionComparison withOne={group(90)} without={group(10)} />);
    expect(screen.getAllByText('90%')).toHaveLength(2);
    expect(screen.getByText(/Too little to go by yet for agreement between/)).toBeTruthy();
    expect(screen.getAllByText('–')).toHaveLength(2);
  });

  it('warns when people lean on the suggestion', () => {
    render(
      <SuggestionComparison
        withOne={group(200)}
        without={group(100, { agreement: { value: 0.7, of: 100 } })}
      />,
    );
    expect(screen.getByText(/what agreeing with the suggestion looks like/)).toBeTruthy();
  });

  it('says that nothing can be compared without a second group', () => {
    render(<SuggestionComparison withOne={group(200)} without={group(0)} />);
    expect(screen.getByText(/No task was kept without a suggestion/)).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
