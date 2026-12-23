import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { diffAnswers } from '~/domain/answer-diff';
import { writeSlice } from '~/domain/model-run-slices';
import { partResult, runParts, type CellCount } from '~/domain/model-runs';
import type { TaskSchema } from '~/domain/task-schema';
import ModelRunCompare, { type loader as compareLoader } from '~/routes/model-run-compare';
import ModelRunPage, { type loader as runLoader } from '~/routes/model-run';
import ModelRunTasks, { type loader as tasksLoader } from '~/routes/model-run-tasks';
import ModelRuns, { type loader as listLoader } from '~/routes/model-runs';

import { expectAccessible } from './axe';
import { KINDS } from './fixtures';
import { renderPage } from './render';

type Data<L extends (...args: never[]) => unknown> = Awaited<ReturnType<L>>;
type RunData = Data<typeof runLoader>;

const attr = (element: Element, name: string) => element.getAttribute(name);
const at = new Date('2026-12-20T10:00:00Z');
const truth: RunData['truth'] = { scope: 'PROJECT', batch: null, version: null };

const labelsOf = (n: number): TaskSchema => ({
  kind: 'text_classification',
  textField: 'text',
  labels: Array.from({ length: n }, (_, i) => `topic ${i + 1}`),
  multiple: false,
});

/** Every label is found 5 times and taken for the next one i + 1 times. */
function mixed(n: number) {
  const schema = labelsOf(n);
  const counts: CellCount[] = Array.from({ length: n }, (_, i) => [
    { p: 'label', t: `topic ${i + 1}`, m: `topic ${i + 1}`, off: false, n: 5 },
    { p: 'label', t: `topic ${i + 1}`, m: `topic ${((i + 1) % n) + 1}`, off: false, n: i + 1 },
  ]).flat();
  return runParts(schema).map((part) => partResult(part, counts));
}

function runPage(change: Partial<RunData> = {}, run: Partial<RunData['run']> = {}) {
  const loaderData: RunData = {
    projectId: 'p1',
    canChange: true,
    run: {
      id: 'r1',
      name: 'cedar-1',
      note: '',
      state: 'READY',
      error: null,
      fileName: 'answers.jsonl',
      lines: 100,
      done: 100,
      taken: 100,
      createdAt: at,
      createdBy: 'Pia',
      refused: {},
      problems: [],
      ...run,
    },
    truth,
    about: 'A task is right when the model gave the label of the result.',
    behind: false,
    results: {
      answers: 100,
      judged: 90,
      right: 60,
      score: 0.7,
      agreed: 12,
      missing: 3,
      parts: mixed(3),
    },
    ...change,
  };
  return renderPage({
    path: 'quality/runs/:modelRunId',
    url: '/projects/p1/quality/runs/r1',
    Component: ModelRunPage,
    loaderData,
    inProject: true,
  });
}

describe('the page of a run', () => {
  it('leads from each number to its tasks', async () => {
    const { container } = runPage();
    const wrong = await screen.findByRole('link', { name: '30 the model got wrong' });
    expect(attr(wrong, 'href')).toEqual(
      `/projects/p1/quality/runs/r1/tasks?${new URLSearchParams({ of: '["wrong"]' })}`,
    );
    expect(screen.getAllByText('67%').length).toBeGreaterThan(0);
    expect(attr(screen.getByRole('link', { name: '3 topic 3 taken for topic 1' }), 'href')).toEqual(
      expect.stringContaining(
        new URLSearchParams({
          of: writeSlice({ of: 'cell', part: 'label', truth: 'topic 3', model: 'topic 1' }),
        }).toString(),
      ),
    );
    await expectAccessible(container);
  });

  it('lists the labels of a large tree a hundred at a time', { timeout: 30_000 }, async () => {
    const user = userEvent.setup();
    runPage({
      results: {
        answers: 0,
        judged: 9,
        right: 1,
        score: 0.1,
        agreed: 0,
        missing: 0,
        parts: mixed(130),
      },
    });
    const table = await screen.findByRole('table', { name: 'Label, label by label' });
    expect(within(table).getAllByRole('row')).toHaveLength(101);
    await user.click(screen.getByRole('button', { name: 'Show all 130 labels' }));
    expect(within(table).getAllByRole('row')).toHaveLength(131);
  });

  it('stays readable with sixty labels', { timeout: 30_000 }, async () => {
    const user = userEvent.setup();
    const { container } = runPage({
      results: {
        answers: 0,
        judged: 9,
        right: 1,
        score: 0.1,
        agreed: 0,
        missing: 0,
        parts: mixed(60),
      },
    });
    const table = await screen.findByRole('table', { name: 'Label, label by label' });
    // one line per label, and no table sixty columns wide
    expect(within(table).getAllByRole('row')).toHaveLength(61);
    expect(screen.getAllByRole('table')).toHaveLength(1);
    expect(within(table).getAllByRole('columnheader')).toHaveLength(9);
    await user.selectOptions(screen.getByLabelText('Order'), 'Most missed first');
    expect(within(table).getAllByRole('rowheader')[0].textContent).toBe('topic 60');
    // the most frequent mix-ups, and the others when asked for
    const often = screen.getByRole('heading', { name: 'Most often taken for something else' });
    const list = within(often.parentElement!);
    expect(list.getAllByRole('listitem')).toHaveLength(15);
    await user.click(list.getByRole('button', { name: 'Show all 60' }));
    expect(list.getAllByRole('listitem')).toHaveLength(60);
    await expectAccessible(container);
  });

  it('says how many lines were left out, and which', async () => {
    runPage(
      {},
      {
        refused: { unknown: 2, invalid: 1 },
        problems: [{ line: 7, kind: 'unknown', detail: 'row-99' }],
      },
    );
    expect(await screen.findByText('3 of 100 lines were left out')).toBeTruthy();
    expect(screen.getByText('2 with an id that no task has')).toBeTruthy();
    expect(screen.getByText('Line 7')).toBeTruthy();
  });

  it('shows how far the reading is, and what went wrong', async () => {
    const { container, unmount } = runPage({ results: null }, { state: 'READING', done: 40 });
    const bar = await screen.findByRole('progressbar', { name: 'Lines read' });
    expect(attr(bar, 'aria-valuenow')).toEqual('40');
    await expectAccessible(container);
    unmount();
    runPage({ results: null }, { state: 'FAILED', error: 'The database was away.' });
    expect(await screen.findByText('The database was away.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('has a table for every part of every kind', { timeout: 30_000 }, async () => {
    for (const { schema } of Object.values(KINDS)) {
      const parts = runParts(schema as TaskSchema);
      const counts = parts.map((part): CellCount => {
        const value = part.values[0]?.value ?? '*';
        return { p: part.key, t: value, m: value, off: false, n: 2 };
      });
      const { container, unmount } = runPage({
        results: {
          answers: 2,
          judged: 2,
          right: 2,
          score: 1,
          agreed: 0,
          missing: 0,
          parts: parts.map((part) => partResult(part, counts)),
        },
      });
      for (const part of parts) {
        expect(await screen.findByRole('heading', { name: part.title })).toBeTruthy();
      }
      await expectAccessible(container);
      unmount();
    }
  });
});

describe('the list of runs', () => {
  const line = (id: string): Data<typeof listLoader>['runs'][number] => ({
    id,
    name: `model ${id}`,
    state: 'READY',
    lines: 10,
    done: 10,
    truth,
    createdAt: at,
    createdBy: 'Pia',
    old: false,
    numbers: { answers: 10, judged: 10, right: 7, score: 0.7, agreed: 1 },
  });

  it('lets two to four be compared', async () => {
    const user = userEvent.setup();
    const { container } = renderPage({
      path: 'quality/runs',
      url: '/projects/p1/quality/runs',
      Component: ModelRuns,
      loaderData: {
        projectId: 'p1',
        canUpload: true,
        impossible: null,
        behind: false,
        runs: ['1', '2', '3', '4', '5'].map(line),
      } satisfies Data<typeof listLoader>,
      inProject: true,
    });
    const compare = await screen.findByRole('button', { name: 'Compare the ticked runs' });
    expect(compare).toHaveProperty('disabled', true);
    for (const n of [1, 2, 3, 4]) await user.click(screen.getByLabelText(`Compare model ${n}`));
    expect(compare).toHaveProperty('disabled', false);
    expect(screen.getByLabelText('Compare model 5')).toHaveProperty('disabled', true);
    await expectAccessible(container);
  });
});

describe('the tasks of a slice', () => {
  it('shows both answers, and offers to move everything to a new batch', async () => {
    const user = userEvent.setup();
    const asked: Array<Record<string, string>> = [];
    const schema = labelsOf(3);
    const loaderData: Data<typeof tasksLoader> = {
      projectId: 'p1',
      run: { id: 'r1', name: 'cedar-1' },
      truth,
      behind: false,
      words: 'the model got wrong',
      filter: 'run=%5B%22r1%22%2C%5B%22wrong%22%5D%5D',
      of: '["wrong"]',
      count: { count: 30, more: false },
      rows: [
        {
          id: 't1',
          number: 4,
          batch: 'May',
          preview: 'Where is my parcel?',
          picture: null,
          people: 2,
          agreed: true,
          right: false,
          diff: {
            ...diffAnswers(schema, {}, { labels: ['topic 1'] }, { labels: ['topic 2'] }),
            data: {},
          },
          result: null,
          model: null,
          others: [{ id: 'r2', name: 'oak', right: true, text: 'topic 1' }],
        },
      ],
      schema,
      next: null,
      previous: null,
      first: true,
      actions: { move: [], gold: [], practice: true, export: [] },
    };
    const { container } = renderPage({
      path: 'quality/runs/:modelRunId/tasks',
      url: '/projects/p1/quality/runs/r1/tasks',
      Component: ModelRunTasks,
      loaderData,
      inProject: true,
      more: [],
    });
    expect(await screen.findByRole('heading', { name: 'Tasks the model got wrong' })).toBeTruthy();
    expect(screen.getByText(/topic 2 from the model, topic 1 in the result/)).toBeTruthy();
    expect(screen.getByText('2 people agreed')).toBeTruthy();
    expect(attr(screen.getByRole('link', { name: 'Open in the task table' }), 'href')).toEqual(
      `/projects/p1/tasks?${loaderData.filter}`,
    );
    await expectAccessible(container);

    await user.click(screen.getByRole('button', { name: 'Select all 30 tasks' }));
    await user.click(screen.getByRole('button', { name: 'Move to another batch' }));
    const dialog = within(screen.getByRole('dialog'));
    await user.selectOptions(dialog.getByLabelText(/^Move to/), 'A new batch');
    await user.type(dialog.getByLabelText('Name of the new batch'), 'Second look');
    const form = dialog.getByLabelText(/^Move to/).closest('form')!;
    // it goes to the action of the task table, with the slice as its filter
    expect(attr(form, 'action')).toEqual('/projects/p1/tasks');
    asked.push(Object.fromEntries(new FormData(form)) as Record<string, string>);
    expect(asked[0]).toMatchObject({
      select: 'filter',
      run: '["r1",["wrong"]]',
      target: 'new',
      newBatch: 'Second look',
    });
    await expectAccessible(container);
  });
});

describe('runs side by side', () => {
  it('says on how many tasks, and marks the better one in words too', async () => {
    const run = (id: string, right: number, of: number) => ({
      id,
      name: id,
      truth,
      judged: 50,
      right,
      score: right / 40,
      parts: mixed(of),
    });
    const { container } = renderPage({
      path: 'quality/runs/compare',
      url: '/projects/p1/quality/runs/compare?run=cedar&run=oak',
      Component: ModelRunCompare,
      loaderData: {
        projectId: 'p1',
        behind: false,
        compared: {
          tasks: 40,
          differing: 2,
          allRight: 20,
          allWrong: 4,
          beats: [
            [0, 10],
            [6, 0],
          ],
          runs: [run('cedar', 30, 3), run('oak', 26, 3)],
        },
      } satisfies Data<typeof compareLoader>['data'],
      inProject: true,
    });
    expect(await screen.findByText('40 tasks')).toBeTruthy();
    expect(screen.getByText(/2 tasks more are left out/)).toBeTruthy();
    const right = screen.getByRole('rowheader', { name: 'Tasks right' });
    expect(right.parentElement!.textContent).toBe('Tasks right75% (best)65%');
    expect(
      attr(screen.getByRole('link', { name: '10 right by cedar and wrong by oak' }), 'href'),
    ).toEqual(expect.stringContaining('/runs/cedar/tasks'));
    await expectAccessible(container);
  });

  it('asks for the runs when there are none', async () => {
    renderPage({
      path: 'quality/runs/compare',
      url: '/projects/p1/quality/runs/compare',
      Component: ModelRunCompare,
      loaderData: { projectId: 'p1', behind: false, compared: null },
      inProject: true,
    });
    expect(await screen.findByText('Choose the runs first')).toBeTruthy();
  });
});
