import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { addDays } from '~/domain/forecast';
import ProjectProgress, { type loader } from '~/routes/project-progress';

import { expectAccessible } from './axe';
import { renderPage } from './render';

type Data = Awaited<ReturnType<typeof loader>>;

const TODAY = '2026-12-22';

const page: Data = {
  project: { id: 'p1', payMode: 'PER_TASK' },
  canManage: true,
  today: TODAY,
  days: Array.from({ length: 29 }, (_, i) => ({
    day: addDays(TODAY, i - 28),
    handedIn: i % 7 === 0 ? 0 : 1000 + i,
    accepted: i,
    seconds: 600,
    gold: 2,
    paused: i === 3,
  })),
  backlog: {
    tasks: 1000,
    complete: 995,
    unclaimed: 4,
    inProgress: 1,
    pendingReview: 3,
    sentBack: 2,
    adjudication: 1,
  },
  left: { tasks: 1000, toHandIn: 5, toAccept: 10, expectedExtras: 2, adjudication: 1 },
  forecast: {
    kind: 'range',
    earliest: '2026-12-31',
    latest: '2027-01-04',
    openEnd: null,
    stage: 'review',
    fastest: 40,
    slowest: 28,
    days: 14,
    margin: 0.1,
    daysOff: [0, 6],
  },
  dueDate: '2027-01-02',
  due: 'part',
  wait: {
    decisions: 12,
    medianSeconds: 5400,
    p90Seconds: 260_000,
    oldestAt: new Date('2026-12-21T10:00:00Z'),
    oldestSeconds: 100_000,
  },
  pace: { people: 1, shown: [{ userId: 'u1', name: 'Ann', submitted: 57, medianSeconds: 61 }] },
  money: {
    soFarCents: 123_456,
    workCents: 122_000,
    reviewCents: 2_456,
    practiceCents: 0,
    lineCents: -1_000,
    waitingCents: 300,
    sentBackCents: 200,
    toFinish: { kind: 'range', lowCents: 10_500, highCents: 20_500 },
    reviewsToFinish: { lowCents: 0, highCents: 0 },
    budgetCents: 140_000,
    budget: 'within',
  },
  reportFrom: '2026-11-01',
};

function show(loaderData: Data) {
  return renderPage({
    path: '/projects/:projectId/progress',
    url: '/projects/p1/progress',
    Component: ProjectProgress,
    loaderData,
    inProject: true,
  });
}

describe('the progress page', () => {
  it('has the numbers of its charts in tables, and no axe violations', async () => {
    show(page);
    await screen.findByText('31 Dec 2026 to 4 Jan 2027');
    await expectAccessible();

    const perDay = screen.getByRole('table', { name: 'Answers per day', hidden: true });
    const rows = within(perDay).getAllByRole('row', { hidden: true });
    expect(rows).toHaveLength(30);
    expect(rows[1].textContent).toBe('22 Dec 2026 (so far)0282');
    expect(rows[2].textContent).toBe('21 Dec 20261,027272');
    expect(rows[26].textContent).toContain('(not running)');

    const cost = screen.getByRole('table', { name: /^Cost so far/ });
    // the total stands above the table, its three parts in it
    expect(screen.getByText('$1,234.56')).toBeTruthy();
    expect(cost.textContent).toContain('$1,220.00');
    expect(cost.textContent).toContain('pay for reviews$24.56');
    expect(cost.textContent).toContain('bonuses and corrections for this project-$10.00');
    expect(cost.textContent).toContain('$5.00');
    expect(cost.textContent).toContain('about $100 to $200');
    expect(cost.textContent).toContain('Inside the budget');
    expect(screen.getByText('about $1,330 to $1,440')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Pay report of this project' }).getAttribute('href'),
    ).toBe('/payouts?from=2026-11-01&to=2026-12-22&project=p1');

    expect(screen.getByText('May be late')).toBeTruthy();
    expect(screen.getByText(/more answers from extra annotators/)).toBeTruthy();
    const stages = screen.getByRole('table', { name: 'Answers left, by stage' });
    expect(within(stages).getByRole('row', { name: /Waiting for review/ }).textContent).toMatch(
      /3$/,
    );
  });

  it('reads out the day under the pointer for both series', async () => {
    const { container } = show(page);
    await screen.findByText('Handed in', { selector: 'span' });
    const plot = container.querySelector('main svg')!.parentElement!;
    plot.getBoundingClientRect = () => ({ left: 0, width: 290 }) as DOMRect;
    fireEvent.pointerMove(plot, { clientX: 275 });
    expect(screen.getByText('1,027', { selector: 'span' })).toBeTruthy();
    expect(screen.getAllByText(/on Mon,? 21 Dec/)).toHaveLength(2);
    fireEvent.pointerLeave(plot);
    expect(screen.queryByText(/on Mon,? 21 Dec/)).toBeNull();
  });

  it('shows no money and no settings to a reviewer', async () => {
    show({ ...page, money: null, canManage: false });
    await screen.findByText('31 Dec 2026 to 4 Jan 2027');
    expect(screen.queryByText(/\$|budget|Pay report/i)).toBeNull();
    expect(within(screen.getByRole('main')).getByText(/^Due 2 Jan 2027/)).toBeTruthy();
  });

  it('says why there is no forecast, for an empty project', async () => {
    show({
      ...page,
      days: page.days.map((d) => ({ ...d, handedIn: 0, accepted: 0, gold: 0 })),
      forecast: { kind: 'none', reason: 'new', days: 1 },
      dueDate: null,
      due: null,
      pace: { people: 0, shown: [] },
      wait: {
        decisions: 0,
        medianSeconds: null,
        p90Seconds: null,
        oldestAt: null,
        oldestSeconds: null,
      },
      money: {
        soFarCents: 0,
        workCents: 0,
        reviewCents: 0,
        practiceCents: 0,
        lineCents: 0,
        waitingCents: 0,
        sentBackCents: 0,
        toFinish: { kind: 'none', reason: 'Too little was handed in.' },
        reviewsToFinish: null,
        budgetCents: null,
        budget: null,
      },
    });
    await screen.findByText(/There is 1 full day of work/);
    expect(screen.getByText('No due date.')).toBeTruthy();
    expect(screen.getByText(/^Nothing was handed in or accepted/)).toBeTruthy();
    expect(screen.getByText('not known')).toBeTruthy();
    await expectAccessible();
  });
});
