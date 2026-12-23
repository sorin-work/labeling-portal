import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { readTaskView } from '~/domain/task-filters';
import { STAGE_KEYS } from '~/domain/task-stage';
import ProjectTasks, { type loader } from '~/routes/project-tasks';

import { expectAccessible } from './axe';
import { renderPage } from './render';

type Data = Awaited<ReturnType<typeof loader>>;
type Row = Data['rows'][number];

const now = new Date('2026-12-20T10:00:00Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);

function row(n: number, more: Partial<Row> = {}): Row {
  return {
    id: `t${n}`,
    position: n,
    externalId: null,
    preview: `Text of task ${n}`,
    batch: { id: 'b1', name: 'Batch 1', paused: false },
    status: 'OPEN',
    stage: 'in_review',
    rest: [],
    isGold: false,
    goldRetired: false,
    isQualification: false,
    submitted: 1,
    needed: 1,
    working: 0,
    reviews: [{ status: 'PENDING', count: 1 }],
    annotators: ['Ana'],
    reviewers: [],
    result: null,
    agreement: null,
    completedAt: null,
    changedAt: now,
    fields: {},
    ...more,
  };
}

const picture = (n: number) => ({ src: `https://pictures.example/${n}.jpg`, more: 0, boxes: null });

function page(query: string, more: Partial<Data> = {}): Data {
  const manages = { move: [], gold: [], practice: true, export: [] };
  return {
    projectId: 'p1',
    view: readTaskView(new URLSearchParams(query)),
    views: [],
    viewId: null,
    run: null,
    displays: ['table', 'board', 'gallery'],
    board: null,
    gallery: null,
    now,
    rows: [],
    count: { count: 0, more: false },
    next: null,
    previous: null,
    first: true,
    fields: ['text'],
    batches: [{ id: 'b1', name: 'Batch 1' }],
    annotators: [],
    labels: ['car', 'person'],
    labelPaths: null,
    manages: true,
    actions: manages,
    ...more,
  };
}

const show = (data: Data) =>
  renderPage({
    path: '/projects/:projectId/tasks',
    url: '/projects/p1/tasks',
    Component: ProjectTasks,
    loaderData: data,
  });

function board(query = 'show=board&batch=b1', unstaged = 0): Data {
  const first: Record<string, Array<{ row: Row; since: Date }>> = {
    in_review: [
      { row: row(7, { rest: [{ stage: 'complete', count: 2 }] }), since: daysAgo(12) },
      { row: row(8), since: daysAgo(3) },
    ],
    complete: [{ row: row(1, { stage: 'complete', status: 'COMPLETE' }), since: daysAgo(4) }],
  };
  return page(query, {
    count: { count: 1235, more: false },
    board: {
      columns: STAGE_KEYS.map((stage) => ({
        stage,
        count: stage === 'in_review' ? 1234 : (first[stage]?.length ?? 0),
        first: first[stage] ?? [],
      })),
      unstaged,
    },
  });
}

describe('the board of tasks', () => {
  it('says per stage how many tasks wait and for how long, and has nothing to select', async () => {
    show(board(undefined, 3));
    const review = within(await screen.findByRole('region', { name: 'In review, 1,234 tasks' }));
    expect(review.getByText('Oldest: 12 days')).toBeTruthy();
    expect(review.getByText('handed in 12 days ago')).toBeTruthy();
    expect(review.getByText('Also: 2 accepted')).toBeTruthy();
    const all = review.getByRole('link', { name: /Show all 1,234/ }).getAttribute('href')!;
    const target = readTaskView(new URL(all, 'http://x').searchParams);
    // the table, with this stage added to the filters of the board
    expect(target).toMatchObject({
      show: 'table',
      filter: { stages: ['in_review'], batches: ['b1'] },
    });
    const complete = within(screen.getByRole('region', { name: 'Complete, 1 task' }));
    expect(complete.getByText('Last one 4 days ago')).toBeTruthy();
    const open = within(screen.getByRole('region', { name: 'Open, 0 tasks' }));
    expect(open.getByText('No tasks')).toBeTruthy();
    expect(screen.getByText(/3 gold tasks or test questions are not on the board/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Select all/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Columns' })).toBeNull();
    await expectAccessible();
  });

  it('keeps being a board when the filters are applied', async () => {
    const { container } = show(board());
    const nav = within(await screen.findByRole('navigation', { name: 'How to show the tasks' }));
    expect(nav.getByRole('link', { name: 'Board' }).getAttribute('aria-current')).toBe('true');
    expect(nav.getByRole('link', { name: 'Table' }).getAttribute('href')).toContain('batch=b1');
    const form = container.querySelector<HTMLFormElement>('form[role=search]')!;
    expect(new FormData(form).get('show')).toBe('board');
  });
});

describe('the gallery of tasks', () => {
  const boxes = { list: [{ x: 1, y: 2, w: 30, h: 40, label: 'person' }], width: 640, height: 400 };
  const gallery = () =>
    page('show=gallery', {
      count: { count: 60, more: false },
      rows: [
        row(1, { stage: 'complete', status: 'COMPLETE', result: 'person', agreement: 1 }),
        row(2),
        row(3),
        row(4),
      ],
      gallery: {
        captions: false,
        pictures: {
          t1: { ...picture(1), boxes },
          t2: picture(2),
          t3: { src: null, more: 0, boxes: null },
          t4: { ...picture(4), more: 2 },
        },
      },
    });

  it('loads pictures late, draws the boxes of the result and says what is missing', async () => {
    show(gallery());
    const drawn = await screen.findByRole('img', {
      name: 'Picture of task 1, with the boxes of its result',
    });
    expect(drawn.getAttribute('loading')).toBe('lazy');
    const svg = drawn.parentElement!.querySelector('svg')!;
    expect(svg.getAttribute('viewBox')).toBe('0 0 640 400');
    expect(svg.querySelectorAll('rect')).toHaveLength(2);
    expect(screen.getByText('This task has no picture')).toBeTruthy();
    expect(screen.getByText('+2')).toBeTruthy();
    fireEvent.error(screen.getByRole('img', { name: 'Picture of task 2' }));
    expect(screen.getByText('The picture did not load')).toBeTruthy();
    // a page full of pictures does not shout about each of them
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('link', { name: 'Task 2' })).toBeTruthy();
    await expectAccessible();
    await userEvent.click(screen.getByRole('button', { name: 'Filters' }));
    expect(screen.getByRole('combobox', { name: 'Order by' })).toBeTruthy();
    await expectAccessible();
  });

  it('is picked from like the table', async () => {
    const user = userEvent.setup();
    show(gallery());
    (await screen.findByRole('checkbox', { name: 'Select task 1' })).focus();
    await user.keyboard(' {Shift>}{ArrowRight}{ArrowDown}{/Shift}{ArrowLeft}');
    expect(screen.getByText('3 tasks selected')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Select task 2' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select all tasks on this page' }));
    expect(screen.getByText('4 tasks selected')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Move to another batch' })).toBeTruthy();
  });
});
