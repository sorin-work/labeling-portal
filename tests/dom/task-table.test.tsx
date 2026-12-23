import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { DEFAULT_COLUMNS, readTaskView } from '~/domain/task-filters';
import ProjectTasks, { type loader } from '~/routes/project-tasks';

import { expectAccessible } from './axe';
import { renderPage } from './render';

type Data = Awaited<ReturnType<typeof loader>>;

const at = new Date('2026-12-01T10:00:00Z');

function row(n: number, more: Partial<Data['rows'][number]> = {}): Data['rows'][number] {
  return {
    id: `t${n}`,
    position: n,
    externalId: `row-${n}`,
    preview: `Text of task ${n}`,
    batch: { id: 'b1', name: 'Batch 1', paused: false },
    status: 'OPEN',
    stage: 'open',
    rest: [{ stage: 'in_review', count: 1 }],
    isGold: false,
    goldRetired: false,
    isQualification: false,
    submitted: 1,
    needed: 2,
    working: 1,
    reviews: [{ status: 'PENDING', count: 1 }],
    annotators: ['Ana'],
    reviewers: [],
    result: null,
    agreement: null,
    completedAt: null,
    changedAt: at,
    fields: { lang: 'en' },
    ...more,
  };
}

function page(query = '', more: Partial<Data> = {}): Data {
  return {
    projectId: 'p1',
    view: readTaskView(new URLSearchParams(query)),
    views: [
      {
        id: 'v1',
        name: 'Open ones',
        query: 'status=OPEN',
        shared: true,
        mine: false,
        owner: 'Priya',
        version: at.toISOString(),
        mayChange: true,
      },
    ],
    viewId: null,
    run: null,
    displays: ['table', 'board'],
    board: null,
    gallery: null,
    now: at,
    rows: [row(1), row(2, { isGold: true, needed: null }), row(3), row(4)],
    count: { count: 120, more: false },
    next: '["position",4,4,"t4"]',
    previous: null,
    first: true,
    fields: ['text', 'lang'],
    batches: [{ id: 'b1', name: 'Batch 1' }],
    annotators: [{ id: 'u1', name: 'Ana' }],
    labels: ['positive'],
    labelPaths: null,
    manages: true,
    actions: {
      move: [
        { id: 'b1', name: 'Batch 1', pausedAt: null, audience: null },
        { id: 'b2', name: 'Batch 2', pausedAt: at, audience: null },
      ],
      gold: [{ id: 'b1', name: 'Batch 1', audience: null }],
      practice: true,
      export: [{ name: 'jsonl', label: 'JSON Lines', hint: 'One task per line.' }],
    },
    ...more,
  };
}

function show(
  data: Data,
  action?: (args: { request: Request }) => unknown,
  url = '/projects/p1/tasks',
) {
  return renderPage({
    path: '/projects/:projectId/tasks',
    url,
    Component: ProjectTasks,
    loaderData: data,
    action,
    inProject: true,
  });
}

const box = (n: number) => screen.getByRole('checkbox', { name: `Select task ${n}` });

describe('the task table', () => {
  it('has no axe violations, with the filters and the columns open too', async () => {
    const user = userEvent.setup();
    show(page('status=OPEN&col=task&col=data.lang&sort=agreement&dir=desc', { viewId: 'v1' }));
    await screen.findByRole('table');
    await expectAccessible();
    await user.click(screen.getByRole('button', { name: 'Filters (1)' }));
    await expectAccessible();
    await user.click(screen.getByRole('button', { name: 'Columns' }));
    await expectAccessible();
    await user.click(screen.getByRole('button', { name: 'Edit view' }));
    await expectAccessible();
  });

  it('says how it is sorted, and the headers sort by link', async () => {
    show(page('sort=agreement'));
    const table = within(await screen.findByRole('table'));
    const agreement = table.getByRole('columnheader', { name: /Agreement/ });
    expect(agreement.getAttribute('aria-sort')).toBe('ascending');
    expect(within(agreement).getByRole('link').getAttribute('href')).toContain('dir=desc');
    expect(table.getByRole('columnheader', { name: /Status/ }).getAttribute('aria-sort')).toBe(
      'none',
    );
    expect(table.getByRole('columnheader', { name: 'Batch' }).hasAttribute('aria-sort')).toBe(
      false,
    );
    expect(table.getAllByRole('columnheader')).toHaveLength(DEFAULT_COLUMNS.length + 2);
  });

  it('selects rows from the keyboard', async () => {
    const user = userEvent.setup();
    show(page());
    await screen.findByRole('table');
    box(1).focus();
    await user.keyboard(' ');
    await user.keyboard('{Shift>}{ArrowDown}{ArrowDown}{/Shift}{ArrowDown}');
    expect(document.activeElement).toBe(box(4));
    expect(screen.getByText('3 tasks selected')).toBeTruthy();
    expect((box(4) as HTMLInputElement).checked).toBe(false);
    const all = screen.getByRole<HTMLInputElement>('checkbox', { name: /on this page/ });
    expect(all.indeterminate).toBe(true);
    await user.click(all);
    expect(screen.getByText('4 tasks selected')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(screen.queryByRole('button', { name: 'Use as gold' })).toBeNull();
  });

  it('asks with the number before it moves everything the filter finds, and again when it changed', async () => {
    const user = userEvent.setup();
    const sent: Array<Record<string, string>> = [];
    const plan = (tasks: number, digest: string) => ({
      tasks,
      target: 'Batch 2',
      from: [{ name: 'Batch 1', tasks }],
      leftOut: [{ tasks: 2, why: 'qualification questions' }],
      notes: ['“Batch 2” is paused.'],
      digest,
    });
    show(page('status=OPEN'), async ({ request }) => {
      const form = Object.fromEntries(await request.formData()) as Record<string, string>;
      sent.push(form);
      if (form.intent === 'plan-move') return { plan: plan(120, 'd1') };
      if (form.digest === 'd1') return { plan: plan(119, 'd2'), changed: true };
      return { done: 'Moved 119 tasks to “Batch 2”.' };
    });
    await user.click(await screen.findByRole('button', { name: 'Select all 120 tasks' }));
    await user.click(screen.getByRole('button', { name: 'Move to another batch' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move to another batch' });
    await user.selectOptions(within(dialog).getByLabelText('Move to'), 'b2');
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));
    await user.click(await within(dialog).findByRole('button', { name: 'Move 120 tasks' }));
    const again = await within(dialog).findByRole('button', { name: 'Move 119 tasks' });
    expect(within(dialog).getByText(/Nothing was done yet/)).toBeTruthy();
    await expectAccessible();
    await user.click(again);
    await screen.findByText('Moved 119 tasks to “Batch 2”.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent.map((s) => s.intent)).toEqual(['plan-move', 'move', 'move']);
    expect(sent[2]).toMatchObject({ select: 'filter', status: 'OPEN', target: 'b2', digest: 'd2' });
  });

  it('closes the dialog with Escape and gives focus back', async () => {
    const user = userEvent.setup();
    show(page());
    await user.click(await screen.findByRole('checkbox', { name: 'Select task 1' }));
    const button = screen.getByRole('button', { name: 'Export' });
    await user.click(button);
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it('gives reviewers the table without anything to select', async () => {
    show(
      page('', {
        manages: false,
        actions: { move: null, gold: null, practice: false, export: null },
      }),
    );
    await screen.findByRole('table');
    expect(screen.queryByRole('checkbox', { name: 'Select task 1' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Select all/ })).toBeNull();
    await expectAccessible();
  });

  it('tells no tasks from no matches', async () => {
    const none = { rows: [], count: { count: 0, more: false }, next: null };
    const { unmount } = show(page('', none));
    await screen.findByText('No tasks yet');
    unmount();
    show(page('q=zebra', none));
    await screen.findByText('No tasks match these filters');
    await expectAccessible();
  });
});
