import { render, screen, within } from '@testing-library/react';
import { createRoutesStub } from 'react-router';
import { describe, expect, it } from 'vitest';

import { FlaggedByCheck, LlmCheckPanel } from '~/components/llm-check-panel';
import { NO_CHECK } from '~/domain/llm-check';
import ProjectLlmCheck, { type loader } from '~/routes/project-llm-check';

import { expectAccessible } from './axe';
import { renderPage } from './render';

type PageData = Awaited<ReturnType<typeof loader>>;

const at = new Date('2026-12-20T10:00:00Z');
const use = { calls: 12, inputTokens: 12_345, outputTokens: 678 };

function settings(over: Partial<PageData> = {}): PageData {
  return {
    projectId: 'p1',
    hasKey: true,
    isImage: false,
    enabled: false,
    dailyLimit: NO_CHECK.dailyLimit,
    values: {
      enabled: false,
      rules: 'Every person is marked',
      model: NO_CHECK.model,
      samplePercent: '100',
      onFail: 'SHOW',
      dailyLimit: '200',
    },
    usage: {
      today: use,
      thirtyDays: use,
      total: use,
      checked: 9,
      waiting: 0,
      notChecked: [{ why: 'The service did not answer in time.', count: 3 }],
    },
    trial: null,
    ...over,
  };
}

const open = (loaderData: PageData) =>
  renderPage({
    path: '/projects/:projectId/llm-check',
    url: '/projects/p1/llm-check',
    Component: ProjectLlmCheck,
    loaderData,
    inProject: true,
  });

const row = {
  taskId: 't1',
  position: 3,
  preview: 'Ada Lovelace was',
  answer: '1 PERSON',
  feedback: '',
};
const check = { note: null, verdicts: [], model: null, finishedAt: at, flagged: false };

describe('the settings of the language model check', () => {
  it('says at the switch that work goes to an outside service', async () => {
    open(settings());
    const enable = await screen.findByRole('checkbox', { name: /Check submissions/ });
    expect(document.getElementById(enable.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /the task and the answer are sent to an outside service/,
    );
    expect(screen.getByText('3: The service did not answer in time.')).toBeTruthy();
    await expectAccessible();
  });

  it('cannot be switched on or tried without a key', async () => {
    open(settings({ hasKey: false }));
    const enable = await screen.findByRole('checkbox', { name: /Check submissions/ });
    expect(enable).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: /Try it/ })).toHaveProperty('disabled', true);
    expect(screen.getByText('ANTHROPIC_API_KEY')).toBeTruthy();
    await expectAccessible();
  });

  it('shows a try beside what the reviewers decided', async () => {
    const verdict = (v: 'pass' | 'fail') => [{ rule: 'One', verdict: v, reason: `Says ${v}.` }];
    open(
      settings({
        trial: {
          createdAt: at,
          model: 'claude-opus-5-6',
          rules: ['One'],
          running: false,
          rows: [
            {
              ...row,
              id: 'a',
              reviewer: 'SEND_BACK',
              feedback: 'Missed one.',
              check: { ...check, state: 'DONE', verdicts: verdict('fail') },
            },
            {
              ...row,
              id: 'b',
              reviewer: 'APPROVE',
              check: { ...check, state: 'DONE', verdicts: verdict('pass') },
            },
            {
              ...row,
              id: 'c',
              reviewer: 'APPROVE',
              check: { ...check, state: 'NOT_CHECKED', note: 'The model declined.' },
            },
          ],
        },
      }),
    );
    expect(
      await screen.findByText(
        'A rule failed on 1 of 1 submission the reviewers sent back or corrected, and on 0 of 1 they approved.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Not checked. The model declined.')).toBeTruthy();
    await expectAccessible();
  });
});

describe('what a reviewer sees', () => {
  it('nothing without a check, and never silence about an answer that was not checked', () => {
    const { container, rerender } = render(<LlmCheckPanel check={null} />);
    expect(container.textContent).toBe('');
    rerender(<LlmCheckPanel check={{ ...check, state: 'NONE' }} />);
    expect(container.textContent).toContain('Not checked');
    rerender(<LlmCheckPanel check={{ ...check, state: 'WAITING' }} />);
    expect(container.textContent).toContain('not done yet');
    rerender(
      <LlmCheckPanel check={{ ...check, state: 'NOT_CHECKED', note: 'The reply was cut off.' }} />,
    );
    expect(container.textContent).toContain('Not checked. The reply was cut off.');
  });

  it('failed rules first, and text of the model as text', () => {
    render(
      <LlmCheckPanel
        check={{
          ...check,
          state: 'DONE',
          verdicts: [
            { rule: 'First', verdict: 'pass', reason: 'Fine.' },
            { rule: 'Second', verdict: 'fail', reason: '<b>not markup</b>' },
          ],
        }}
      />,
    );
    const items = screen.getAllByRole('listitem');
    expect(within(items[0]).getByText('Second')).toBeTruthy();
    expect(within(items[0]).getByText('<b>not markup</b>')).toBeTruthy();
  });

  it('a list of accepted work to spot check, or no list', () => {
    const item = { id: 'a1', annotator: 'Ann', position: 4, externalId: null, failed: ['One'] };
    const page = (total: number) => {
      const Stub = createRoutesStub([
        {
          path: '/',
          Component: () => <FlaggedByCheck flagged={{ total, items: total ? [item] : [] }} />,
        },
      ]);
      return render(<Stub />);
    };
    expect(page(0).container.textContent).toBe('');
    page(3);
    expect(screen.getByRole('link', { name: 'Spot check task #4' }).getAttribute('href')).toBe(
      '/review/a1',
    );
    expect(screen.getByText(/And 2 more/)).toBeTruthy();
  });
});
