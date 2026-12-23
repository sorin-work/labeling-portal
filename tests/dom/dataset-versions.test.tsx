import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { answersSideBySide } from '~/domain/dataset-versions';
import { exportFormatsFor } from '~/domain/export';
import { paginate } from '~/lib/pagination';
import DatasetCompare, { type loader as compareLoader } from '~/routes/dataset-compare';
import DatasetVersionPage, { type loader as versionLoader } from '~/routes/dataset-version';
import DatasetVersionNew, { type loader as newLoader } from '~/routes/dataset-version-new';
import ProjectExport, { type loader as exportLoader } from '~/routes/project-export';

import { expectAccessible } from './axe';
import { KINDS } from './fixtures';
import { renderPage } from './render';

type Data<L extends (...args: never[]) => unknown> = Awaited<ReturnType<L>>;

const at = new Date('2026-11-20T10:00:00Z');
const formats = exportFormatsFor('text_classification').map(({ name, label, hint, needs }) => ({
  name,
  label,
  hint,
  detailed: needs === 'annotations',
}));

const line = {
  number: 1,
  name: 'First',
  state: 'READY' as const,
  filter: '',
  total: 1200,
  done: 1200,
  gaps: 0,
  takenAt: at,
  createdAt: at,
  createdBy: 'Pia',
  deleted: null,
};

function exportPage(dataset: Partial<Data<typeof exportLoader>['dataset']>) {
  const loaderData: Data<typeof exportLoader> = {
    projectId: 'p1',
    formats,
    entities: false,
    alignment: null,
    complete: 1200,
    total: 2000,
    batches: [{ id: 'b1', name: 'May' }],
    dataset: { canMake: true, versions: [], comparable: [], page: paginate(0, 1, 10), ...dataset },
    scheduled: { exports: [], storage: false },
  };
  return renderPage({
    path: 'export',
    url: '/projects/p1/export',
    Component: ProjectExport,
    loaderData,
    inProject: true,
  });
}

function versionPage(
  version: Partial<Data<typeof versionLoader>['version']> = {},
  more: Partial<Data<typeof versionLoader>> = {},
  action?: (args: { request: Request }) => unknown,
) {
  const loaderData: Data<typeof versionLoader> = {
    projectId: 'p1',
    can: { change: true, delete: true },
    version: {
      id: 'v3',
      number: 3,
      name: 'May delivery',
      note: 'For the pilot',
      state: 'READY',
      filter: 'Batch: May',
      total: 1200,
      done: 1200,
      error: null,
      takenAt: at,
      createdAt: at,
      createdBy: 'Pia',
      ...version,
    },
    parts: [
      { part: 'train', percent: 80, tasks: 960, present: 959 },
      { part: 'validation', percent: 10, tasks: 121, present: 120 },
      { part: 'test', percent: 10, tasks: 119, present: 119 },
    ],
    gaps: { count: 2, numbers: '#4, #9' },
    schema: '{"kind":"text_classification"}',
    schemaChanges: ['Label added: mixed'],
    formats,
    comparable: [
      { number: 3, name: 'May delivery' },
      { number: 1, name: 'First' },
    ],
    ...more,
  };
  return renderPage({
    path: 'export/versions/:number',
    url: '/projects/p1/export/versions/3',
    Component: DatasetVersionPage,
    loaderData,
    action,
    inProject: true,
  });
}

function comparePage(more: Partial<Data<typeof compareLoader>> = {}) {
  const { schema, data } = KINDS.text_classification;
  const about = { takenAt: at, total: 1200, filter: '' };
  const loaderData: Data<typeof compareLoader> = {
    projectId: 'p1',
    from: { number: 1, name: 'First', ...about },
    to: { number: 3, name: 'May delivery', ...about, filter: 'Batch: May' },
    counts: { changes: { changed: 1, added: 1, gone: 0, details: 0 }, same: 1198, gaps: 1 },
    show: 'changed',
    page: paginate(1, 1, 25),
    comparable: [
      { number: 3, name: 'May delivery' },
      { number: 1, name: 'First' },
    ],
    schemaChanges: ['Label added: mixed'],
    rows: [
      {
        taskId: 't1',
        position: 7,
        externalId: 'row-7',
        preview: 'The delivery was quick',
        lines: answersSideBySide(schema, data, { labels: ['positive'] }, { labels: ['neutral'] }),
        more: 0,
        labelled: { from: true, to: true },
        details: [],
      },
    ],
    ...more,
  };
  return renderPage({
    path: 'export/compare',
    url: '/projects/p1/export/compare?from=1&to=3',
    Component: DatasetCompare,
    loaderData,
    inProject: true,
  });
}

describe('the versions on the export page', () => {
  it('says when there is none, and offers to make one', async () => {
    const { container } = exportPage({});
    expect(await screen.findByText('There is no version yet.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Make a version' }).getAttribute('href')).toBe(
      '/projects/p1/export/versions/new',
    );
    expect(screen.queryByRole('button', { name: 'Compare' })).toBeNull();
    await expectAccessible(container);
  });

  it('lists what is ready, being made, failed and deleted', async () => {
    const { container } = exportPage({
      canMake: false,
      page: paginate(4, 1, 10),
      versions: [
        { ...line, number: 4, name: 'Fourth', state: 'MAKING', done: 300, takenAt: null },
        { ...line, number: 3, name: 'Third', state: 'FAILED' },
        { ...line, number: 2, name: 'Second', deleted: { at, by: 'Ada' } },
        { ...line, gaps: 2, filter: 'Batch: May' },
      ],
    });
    const list = within(await screen.findByRole('region', { name: 'Versions of the dataset' }));
    expect(
      list.getByRole('progressbar', { name: 'Tasks written' }).getAttribute('aria-valuenow'),
    ).toBe('300');
    expect(list.getByText('300 of 1,200 tasks')).toBeTruthy();
    expect(list.getByText('Failed')).toBeTruthy();
    expect(list.getByText(/Version 2, “Second”, was deleted by Ada/)).toBeTruthy();
    expect(list.queryByRole('link', { name: /Second/ })).toBeNull();
    expect(list.getByText('1,200 tasks, 2 of them deleted since')).toBeTruthy();
    expect(list.queryByRole('link', { name: 'Make a version' })).toBeNull();
    await expectAccessible(container);
  });
});

describe('making a version', () => {
  const newPage = (more: Partial<Data<typeof newLoader>> = {}) => {
    const loaderData: Data<typeof newLoader> = {
      projectId: 'p1',
      tasks: 1200,
      filter: '',
      filtered: false,
      rest: [],
      batches: [
        { id: 'b1', name: 'May' },
        { id: 'b2', name: 'June' },
      ],
      batch: '',
      fixed: null,
      name: 'Labels of 20 Nov 2026',
      note: '',
      shares: [
        { part: 'train', value: '80' },
        { part: 'validation', value: '10' },
        { part: 'test', value: '10' },
      ],
      requestKey: '0b0f0a3e-5d1c-4c1e-9d3a-2f6f1d1c7a10',
      ...more,
    };
    return renderPage({
      path: 'export/versions/new',
      url: '/projects/p1/export/versions/new',
      Component: DatasetVersionNew,
      loaderData,
      inProject: true,
    });
  };

  it('asks for the shares the first time, and for a new count after another batch', async () => {
    const { container } = newPage();
    expect(((await screen.findByLabelText('Train (%)')) as HTMLInputElement).value).toBe('80');
    expect(screen.getByText('1,200 tasks now.').getAttribute('role')).toBe('status');
    await expectAccessible(container);
    await userEvent.selectOptions(screen.getByLabelText('Batch'), 'June');
    expect(screen.getByRole('status').textContent).toContain('Count again');
    expect(
      (screen.getByRole('button', { name: 'Make the version' }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it('shows the shares once they are fixed, and does not send what would be empty', async () => {
    const { container } = newPage({
      tasks: 0,
      filter: 'Batch: May or June',
      filtered: true,
      rest: [
        ['batch', 'b1'],
        ['batch', 'b2'],
      ],
      batches: null,
      fixed: { since: 1, text: '80% train, 10% validation, 10% test' },
    });
    expect(await screen.findByText('No finished task matches.')).toBeTruthy();
    expect(screen.queryByLabelText('Train (%)')).toBeNull();
    expect(screen.getByText('80% train, 10% validation, 10% test')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Make the version' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await expectAccessible(container);
  });
});

describe('the page of a version', () => {
  it('has the parts, the gaps and the download', async () => {
    const { container } = versionPage();
    expect(await screen.findByRole('heading', { name: 'Version 3: May delivery' })).toBeTruthy();
    const row = within(screen.getByRole('table')).getByRole('row', { name: /Validation/ });
    expect(row.textContent).toContain('Validation10%121');
    expect(screen.getByText(/2 tasks of this version were deleted since/).textContent).toContain(
      '#4, #9.',
    );
    const form = screen.getByRole('button', { name: 'Download' }).closest('form')!;
    expect(form.getAttribute('action')).toBe('/projects/p1/export/versions/3/download');
    expect(form.getAttribute('method')).toBe('get');
    // the older one is what it is compared with first
    expect((screen.getByLabelText('From version') as HTMLInputElement).value).toBe('1');
    expect((screen.getByLabelText('To version') as HTMLInputElement).value).toBe('3');
    await expectAccessible(container);
  });

  it('asks before it deletes', async () => {
    const sent: string[] = [];
    versionPage({}, {}, async ({ request }) => {
      sent.push(String((await request.formData()).get('intent')));
      return null;
    });
    const button = await screen.findByRole('button', { name: 'Delete version 3' });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await userEvent.click(button);
    expect(sent).toEqual([]);
    confirm.mockReturnValue(true);
    await userEvent.click(button);
    expect(sent).toEqual(['delete']);
    confirm.mockRestore();
  });

  it('offers no download before it is ready, and a new attempt after a failure', async () => {
    const none = { parts: [], gaps: null, schemaChanges: [] };
    const making = versionPage({ state: 'MAKING', done: 500, takenAt: null }, none);
    expect((await screen.findByRole('progressbar')).getAttribute('aria-valuenow')).toBe('500');
    expect(screen.queryByRole('button', { name: 'Download' })).toBeNull();
    await expectAccessible(making.container);
    making.unmount();
    versionPage(
      { state: 'FAILED', error: 'no space left', takenAt: null },
      { ...none, can: { change: true, delete: false } },
    );
    expect(await screen.findByText(/no space left/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Make it again/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull();
    expect(screen.getByText('Only an admin or Pia can delete this version.')).toBeTruthy();
  });
});

describe('comparing', () => {
  it('shows the answers of both next to each other', async () => {
    const { container } = comparePage();
    const table = await screen.findByRole('table', { name: 'Task #7 in both versions' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((th) => th.textContent),
    ).toEqual(['Version 1', 'Version 3']);
    expect(
      within(table)
        .getAllByRole('cell')
        .map((td) => td.textContent),
    ).toEqual(['Label−positive', 'Label+neutral']);
    expect(
      screen.getByRole('link', { name: 'Label changed (1)' }).getAttribute('aria-current'),
    ).toBe('page');
    expect(screen.getByRole('link', { name: 'Added (1)' }).getAttribute('href')).toBe(
      '/projects/p1/export/compare?from=1&to=3&show=added',
    );
    expect(screen.getByText(/different filters/)).toBeTruthy();
    expect(screen.getByText(/1,198 tasks are the same in both/).textContent).toContain(
      '1 task in both was deleted since and cannot be compared.',
    );
    await expectAccessible(container);
  });

  it('names a task that was deleted, without what it said', async () => {
    const { container } = comparePage({
      show: 'gone',
      rows: [
        {
          taskId: 't9',
          position: 9,
          externalId: null,
          preview: null,
          lines: [],
          more: 0,
          labelled: { from: false, to: false },
          details: [],
        },
      ],
    });
    expect((await screen.findByText(/was deleted since, with its answers/)).textContent).toContain(
      'Task #9',
    );
    expect(screen.queryByRole('link', { name: 'Task #9' })).toBeNull();
    await expectAccessible(container);
  });

  it('says so when nothing differs', async () => {
    comparePage({
      rows: [],
      page: paginate(0, 1, 25),
      counts: { changes: { changed: 0, added: 0, gone: 0, details: 0 }, same: 5, gaps: 0 },
    });
    expect(await screen.findByText('No task has another label.')).toBeTruthy();
  });
});
