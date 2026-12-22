import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { MAX_MODELS, modelResults, type ModelAnswer } from '~/domain/model-results';
import type { FieldFilter } from '~/domain/task-filters';
import NewBatch, { type loader as importLoader } from '~/routes/batch-new';
import ProjectResults, { type loader } from '~/routes/project-results';

import { expectAccessible } from './axe';
import { renderPage } from './render';

type Data = Awaited<ReturnType<typeof loader>>;

let made = 0;
const tasks = (a: string | null, b: string | null, preference: 'A' | 'B' | 'tie', times: number) =>
  Array.from({ length: times }, (): ModelAnswer => ({
    taskId: `t${made++}`,
    a,
    b,
    preference,
    scores: { a: { help: 4 }, b: { help: 2 } },
  }));

const DIMENSIONS = [
  { key: 'help', label: 'Helpfulness' },
  { key: 'tone', label: 'Tone' },
];

function open(answers: ModelAnswer[], filter: FieldFilter | null = null, more: Partial<Data> = {}) {
  const data: Data = {
    projectId: 'p1',
    filter,
    fields: ['topic', 'source'],
    values: filter ? ['code', 'poems'] : [],
    found: {
      columns: { a: 'model_a', b: 'model_b' },
      dimensions: DIMENSIONS,
      results: modelResults(
        answers,
        DIMENSIONS.map((d) => d.key),
      ),
    },
    ...more,
  };
  return renderPage({
    path: 'results',
    url: '/projects/p1/results',
    Component: ProjectResults,
    loaderData: data,
    inProject: true,
  });
}

const cells = (row: HTMLElement) =>
  within(row)
    .getAllByRole('cell')
    .map((cell) => cell.textContent);

describe('the results by model', () => {
  it('show the order with its ranges, the pairs and the mean scores', async () => {
    open([
      ...tasks('cedar', 'maple', 'A', 70),
      ...tasks('maple', 'cedar', 'A', 30),
      ...tasks('maple', 'cedar', 'tie', 10),
      ...tasks('cedar', 'willow', 'A', 5),
    ]);
    const order = await screen.findByRole('table', { name: 'Order of the models' });
    const [, first, second, third] = within(order).getAllByRole('row');
    expect(within(first).getByRole('rowheader')).toHaveTextContent('cedar');
    expect(cells(first).slice(2)).toEqual(['75', '30', '10', '115', '65%']);
    expect(cells(first)[0]).toContain('in 95% of the draws');
    expect(within(second).getByRole('rowheader')).toHaveTextContent('maple');
    expect(third).toHaveTextContent('willowlost every time');
    expect(cells(third)[0]).toContain('too few tasks');

    const pairs = screen.getByRole('table', { name: /each pair/ });
    expect(cells(within(pairs).getAllByRole('row')[1])).toEqual(['70', '30', '10', '70%', '110']);
    const scores = screen.getByRole('table', { name: 'Mean score of each model' });
    // nobody scored the tone
    expect(cells(within(scores).getAllByRole('row')[1])[1]).toBe('–');
    await expectAccessible();
  });

  it('warn of a pull to one side, and name the models it touches', async () => {
    open(tasks('cedar', 'maple', 'A', 80).concat(tasks('cedar', 'maple', 'B', 20)));
    expect(await screen.findByText(/People lean towards response A/)).toHaveTextContent(
      'mostly on one side: cedar, maple',
    );
  });

  it('keep models that never met apart, and say what was left out', async () => {
    open([
      ...tasks('cedar', 'maple', 'A', 25),
      ...tasks('oak', 'willow', 'B', 22),
      ...tasks(null, 'oak', 'A', 1),
      ...tasks('oak', 'oak', 'tie', 2),
    ]);
    expect(await screen.findByText(/2 groups that were never compared/)).toBeVisible();
    expect(screen.getAllByRole('table', { name: /Group \d: order/ })).toHaveLength(2);
    expect(screen.getByText(/1 answer is to tasks whose row does not name/)).toBeVisible();
    expect(screen.getByText(/2 answers compare a model with itself/)).toBeVisible();
    await expectAccessible();
  });

  it('say so when the column cannot hold models', async () => {
    open(Array.from({ length: MAX_MODELS + 5 }, (_, i) => tasks('x', `m${i}`, 'A', 1)).flat());
    expect(await screen.findByText(/hold 46 different names/)).toBeVisible();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('link', { name: /Download/ })).toBeNull();
  });

  it('keep the filter in the form and in the downloads', async () => {
    open(tasks('cedar', 'maple', 'A', 3), { field: 'topic', op: 'is', value: 'code' });
    expect(await screen.findByLabelText('Only tasks where')).toHaveValue('topic');
    expect(screen.getByLabelText('Value')).toHaveValue('code');
    expect(screen.getByRole('link', { name: 'Download the pairs (CSV)' })).toHaveAttribute(
      'href',
      '/projects/p1/results.csv?field=topic&op=is&value=code&table=pairs',
    );
    expect(screen.getByRole('link', { name: 'All tasks' })).toBeVisible();
    await expectAccessible();
  });

  it('have an empty state for each way to have nothing', async () => {
    const { unmount } = open([]);
    expect(await screen.findByText('No accepted answers yet')).toBeVisible();
    unmount();
    const other = open([], { field: 'topic', op: 'is', value: 'x' });
    expect(await screen.findByText('No answers to such tasks')).toBeVisible();
    other.unmount();
    open([], null, { found: null, fields: [] });
    expect(await screen.findByRole('link', { name: 'Name them in the settings' })).toHaveAttribute(
      'href',
      '/projects/p1/settings',
    );
    await expectAccessible();
  });

  it('explain how to read them', async () => {
    open(tasks('cedar', 'maple', 'A', 3));
    fireEvent.click(await screen.findByText('How to read this'));
    expect(screen.getByText(/half a win for each side/)).toBeVisible();
  });
});

describe('the import page', () => {
  const data: Awaited<ReturnType<typeof importLoader>> = {
    projectId: 'p1',
    fields: ['prompt'],
    about: null,
    models: { a: 'model_a', b: 'model_b' },
    audience: { teams: [], tags: [], people: [] },
  };
  const page = (models: typeof data.models) =>
    renderPage({
      path: 'batches/new',
      url: '/projects/p1/batches/new',
      Component: NewBatch,
      loaderData: { ...data, models },
      inProject: true,
    });

  it('says that the columns are hidden from whoever judges', async () => {
    const { unmount } = page(data.models);
    expect(await screen.findByText(/hidden from annotators and reviewers/)).toHaveTextContent(
      'model_a and model_b say which model wrote each side',
    );
    unmount();
    page(null);
    await screen.findByText('Every row needs these fields:');
    expect(screen.queryByText(/hidden from annotators/)).toBeNull();
  });
});
