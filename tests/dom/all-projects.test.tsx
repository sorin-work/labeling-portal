import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { offeredColumns, readNumbersView, WEEKS } from '~/domain/project-numbers';
import ProjectsNumbers, { type loader } from '~/routes/projects-numbers';

import { expectAccessible } from './axe';
import { renderPage } from './render';

type Data = Awaited<ReturnType<typeof loader>>;
type Projects = Extract<Data, { by: 'project' }>;

const usual: Projects['rows'][number] = {
  id: 'p1',
  name: 'Ticket topics',
  status: 'ACTIVE',
  clientName: 'Acme',
  ownLabels: ['pilot', 'support'],
  tasks: 1000,
  complete: 996,
  pace: 1234,
  weeks: Array.from({ length: WEEKS }, (_, i) => i * 10),
  forecast: {
    kind: 'range',
    earliest: '2027-01-05',
    latest: null,
    openEnd: 'far',
    stage: 'review',
    fastest: 40,
    slowest: 28,
    days: 14,
    margin: 0.1,
    daysOff: [],
  },
  dueDate: '2027-01-02',
  due: 'past',
  agreement: { kind: 'kappa', value: 0.8 },
  gold: { accuracy: 0.9, answers: 12 },
  waiting: 4,
  money: { soFarCents: 9_340, budgetCents: 14_500, budget: 'within' },
  attention: [{ kind: 'stale-reviews', count: 3, path: '/review' }],
};

const table: Projects = {
  by: 'project',
  today: '2026-12-22',
  money: true,
  view: readNumbersView(new URLSearchParams('group=label')),
  columns: offeredColumns(true),
  rows: [
    usual,
    {
      ...usual,
      id: 'p2',
      name: 'New one',
      clientName: '',
      ownLabels: [],
      tasks: 0,
      complete: 0,
      pace: 0,
      weeks: Array<number>(WEEKS).fill(0),
      forecast: { kind: 'none', reason: 'no-tasks' },
      dueDate: null,
      due: null,
      agreement: { kind: 'mean', value: null },
      gold: { accuracy: null, answers: 0 },
      waiting: 0,
      money: { soFarCents: 0, budgetCents: null, budget: null },
      attention: [],
    },
  ],
  projects: 2,
  clients: ['Acme'],
  labels: ['pilot', 'support'],
};

const show = (loaderData: Data) =>
  renderPage({
    path: '/projects/numbers',
    url: '/projects/numbers',
    Component: ProjectsNumbers,
    loaderData,
  });

describe('the page over all projects', () => {
  it('has a row per project under each label, with sums, and no axe violations', async () => {
    show(table);
    const region = await screen.findByRole('region', { name: 'Projects' });
    await expectAccessible();
    // a region that scrolls can be reached and moved with the keys
    expect(region.getAttribute('tabindex')).toBe('0');
    const rows = within(region)
      .getAllByRole('row')
      .map((row) => row.querySelector('th')?.textContent ?? '');
    expect(
      rows.map((text) => /pilot1|support1|No label|Ticket|New|Together/.exec(text)?.[0]),
    ).toEqual([undefined, 'pilot1', 'Ticket', 'support1', 'Ticket', 'No label', 'New', 'Together']);
    // nearly done is not done, and a line has its numbers as text
    expect(within(region).getAllByText('99%').length).toBeGreaterThan(0);
    expect(
      within(region).getAllByText('Per week, the oldest first: 0, 10, 20, 30, 40, 50, 60, 70')[0],
    ).toBeTruthy();
    expect(within(region).getByText('No tasks yet')).toBeTruthy();
    expect(
      within(region)
        .getAllByRole('link', {
          name: /^3 waiting over a day for review ?in Ticket topics$/,
        })[0]
        .getAttribute('href'),
    ).toBe('/projects/p1/review');
  });

  it('leaves the sum of agreement, gold accuracy and end empty', async () => {
    show({ ...table, columns: ['end', 'agreement', 'gold', 'waiting'] });
    const region = await screen.findByRole('region', { name: 'Projects' });
    const sums = within(region).getAllByRole('row').at(-1)!;
    expect(
      within(sums)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['', '', '', '4']);
  });

  it('sorts by its headers, which say how it is sorted', async () => {
    show({
      ...table,
      view: readNumbersView(new URLSearchParams('client=Acme&sort=pace&dir=desc')),
    });
    const pace = await screen.findByRole('columnheader', { name: /Answers in 7 days/ });
    expect(pace.getAttribute('aria-sort')).toBe('descending');
    expect(within(pace).getByRole('link').getAttribute('href')).toBe(
      '/projects/numbers?client=Acme&sort=pace',
    );
    const waiting = screen.getByRole('link', { name: 'Waiting for review' });
    expect(waiting.getAttribute('href')).toBe(
      '/projects/numbers?client=Acme&sort=waiting&dir=desc',
    );
    // the file has the same projects in the same order
    expect(screen.getByRole('link', { name: 'Download CSV' }).getAttribute('href')).toBe(
      '/projects/numbers.csv?client=Acme&sort=pace&dir=desc',
    );
  });

  it('offers no column with money to who may not see it', async () => {
    show({ ...table, money: false, columns: offeredColumns(false) });
    await screen.findByRole('region', { name: 'Projects' });
    expect(screen.queryByText(/Cost so far|Budget used|\$/)).toBeNull();
  });

  it('says when there is nothing', async () => {
    show({ ...table, rows: [] });
    expect(await screen.findByText('No project matches')).toBeTruthy();
  });

  it('has the months, with a link to the pay report of each', async () => {
    const month = { month: '2026-12', tasks: 3, answers: 1500, seconds: 5400, people: 2 };
    show({
      by: 'month',
      today: '2026-12-22',
      money: true,
      all: false,
      months: [{ ...month, costCents: 1234 }],
    });
    expect(await screen.findByText('December 2026 (so far)')).toBeTruthy();
    await expectAccessible();
    expect(screen.getByRole('link', { name: /\$12\.34/ }).getAttribute('href')).toBe(
      '/payouts?from=2026-12-01&to=2026-12-31',
    );
    expect(screen.getByText('1.5')).toBeTruthy();
  });
});
