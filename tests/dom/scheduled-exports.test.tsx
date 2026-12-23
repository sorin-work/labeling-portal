import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { data } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runResult } from '~/components/scheduled-exports';
import { exportFormatsFor } from '~/domain/export';
import { paginate } from '~/lib/pagination';
import type { ShownRun } from '~/models/scheduled-exports.server';
import ProjectExport, { type loader as tabLoader } from '~/routes/project-export';
import ScheduledExport, { type loader as pageLoader } from '~/routes/scheduled-export';
import ScheduledExportNew, { type loader as newLoader } from '~/routes/scheduled-export-new';

import { expectAccessible } from './axe';
import { renderPage } from './render';

type Data<L extends (...args: never[]) => unknown> = Awaited<ReturnType<L>>;

const requestKey = '00000000-0000-4000-8000-000000000000';
const at = new Date('2026-12-21T06:00:00Z');
const formats = exportFormatsFor('ner').map(({ name, label, hint, needs }) => ({
  name,
  label,
  hint,
  annotations: needs === 'annotations',
}));

const form: Data<typeof newLoader>['form'] = {
  formats,
  batches: [
    { id: 'b1', name: 'March' },
    { id: 'b2', name: 'April' },
  ],
  batch: '',
  filter: '',
  filterText: '',
  tasks: { finished: 1200, all: 2000 },
  // a Wednesday
  now: new Date('2026-12-23T10:00:00Z'),
};

const run: ShownRun = {
  id: 'r1',
  state: 'DONE',
  cause: 'time',
  causeName: null,
  file: 'signs-2026-12-21-0600-new.jsonl',
  bytes: 3_440_000,
  tasks: 1204,
  takenBack: 3,
  error: null,
  createdAt: at,
  finishedAt: at,
  removed: false,
};

const schedule: Data<typeof pageLoader>['schedule'] = {
  id: 's1',
  name: 'For the training team',
  enabled: true,
  input: {
    name: 'For the training team',
    settings: {
      format: 'jsonl',
      content: 'new',
      query: '',
      annotators: 'pseudonym',
      versions: false,
    },
    times: { days: '1', dayOfMonth: 1, hour: 6 },
    keepDays: 30,
  },
  version: 'v1',
  sentence: 'JSON Lines with what is new since the last file.',
  madeBy: 'Pia',
  madeAt: at,
  failures: 0,
  next: [new Date('2026-12-28T06:00:00Z')],
  folder: 'exports/p1/s1/',
  underway: false,
  runs: [run],
  page: paginate(1, 1, 25),
};

function newPage(
  over: Partial<Data<typeof newLoader>> = {},
  action?: (args: { request: Request }) => unknown,
) {
  return renderPage({
    path: 'export/schedules/new',
    url: '/projects/p1/export/schedules/new',
    Component: ScheduledExportNew,
    loaderData: { projectId: 'p1', storage: true, form, requestKey, ...over } satisfies Data<
      typeof newLoader
    >,
    action,
    inProject: true,
  });
}

function onePage(
  over: Partial<Data<typeof pageLoader>['schedule']> = {},
  storage = true,
  action?: (args: { request: Request }) => unknown,
) {
  return renderPage({
    path: 'export/schedules/:scheduleId',
    url: '/projects/p1/export/schedules/s1',
    Component: ScheduledExport,
    loaderData: {
      projectId: 'p1',
      storage,
      schedule: { ...schedule, ...over },
      form,
      requestKey,
    } satisfies Data<typeof pageLoader>,
    action,
    inProject: true,
  });
}

afterEach(() => vi.restoreAllMocks());

describe('the form', () => {
  it('shows the next three times as the days and the hour change', async () => {
    const user = userEvent.setup();
    newPage();
    const when = within(await screen.findByRole('group', { name: 'When' }));
    const times = () => when.getAllByRole('listitem').map((li) => li.textContent);
    expect(times()).toEqual([
      'Monday, 28 Dec, 06:00 UTC',
      'Monday, 4 Jan, 06:00 UTC',
      'Monday, 11 Jan, 06:00 UTC',
    ]);
    await user.selectOptions(when.getByLabelText('Days'), 'month');
    await user.selectOptions(when.getByLabelText('Hour (UTC)'), '18');
    const day = when.getByLabelText('Day of the month');
    await user.clear(day);
    expect(when.getByRole('status').textContent).toContain('a number from 1 to 31');
    await user.type(day, '31');
    expect(times()[1]).toBe('Sunday, 31 Jan, 18:00 UTC');
    expect(times()[2]).toBe('Sunday, 28 Feb, 18:00 UTC');
    expect(when.getByRole('status').textContent).toContain('on its last day');
    await user.selectOptions(when.getByLabelText('Days'), 'never');
    expect(when.queryByLabelText('Hour (UTC)')).toBeNull();
    expect(when.getByRole('status').textContent).toContain('an automation');
    await expectAccessible();
  });

  it('asks how annotators are named only for formats that name them', async () => {
    const user = userEvent.setup();
    newPage();
    expect(await screen.findByRole('group', { name: 'Annotators' })).toBeTruthy();
    const labels = formats.find((f) => !f.annotations)!;
    await user.selectOptions(screen.getByLabelText('Format'), labels.name);
    expect(screen.queryByRole('group', { name: 'Annotators' })).toBeNull();
  });

  it('carries the filter it was opened with, and can leave it out', async () => {
    const user = userEvent.setup();
    const { container } = newPage({
      form: {
        ...form,
        filter: 'q=late',
        filterText: 'Search: “late”',
        tasks: { finished: 1, all: 3 },
      },
    });
    expect(await screen.findByText('1 finished task matches now.')).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: /^All tasks/ }));
    expect(screen.getByText('3 tasks match now.')).toBeTruthy();
    const hidden = () => container.querySelector<HTMLInputElement>('input[name=filter]')!.value;
    expect(hidden()).toBe('q=late');
    await user.click(screen.getByRole('button', { name: 'Leave the filter out' }));
    expect(hidden()).toBe('');
    expect(screen.queryByText(/Search: “late”/)).toBeNull();
  });

  it('says what is wrong next to the field', async () => {
    const user = userEvent.setup();
    newPage({}, () =>
      data(
        { errors: { name: 'Give the export a name.', times: 'Pick the hour.' }, error: null },
        { status: 400 },
      ),
    );
    await user.click(await screen.findByRole('button', { name: 'Schedule the export' }));
    expect((await screen.findByText('Give the export a name.')).getAttribute('role')).toBe('alert');
    expect(screen.getByText('Pick the hour.')).toBeTruthy();
    await expectAccessible();
  });

  it('is not there without a storage', async () => {
    newPage({ storage: false });
    expect(await screen.findByText(/no storage for files/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Schedule the export' })).toBeNull();
  });
});

describe('the page of one', () => {
  it('lists the files with their size, their tasks and what was taken back', async () => {
    onePage({
      runs: [
        run,
        { ...run, id: 'r2', state: 'FAILED', error: 'The folder for files is full', bytes: null },
        { ...run, id: 'r3', file: 'old.jsonl', removed: true, takenBack: 0 },
      ],
    });
    const list = within(await screen.findByRole('region', { name: 'What was written' }));
    expect(list.getByRole('link', { name: run.file }).getAttribute('href')).toBe(
      '/projects/p1/export/files/r1',
    );
    expect(list.getByRole('link', { name: 'What was taken back' }).getAttribute('href')).toBe(
      '/projects/p1/export/files/r1?part=taken-back',
    );
    expect(list.getByText('1,204 tasks, 3 tasks taken back, 3.4 MB')).toBeTruthy();
    expect(list.getByText('The folder for files is full.')).toBeTruthy();
    // a file that is gone is no link
    expect(list.queryByRole('link', { name: 'old.jsonl' })).toBeNull();
    await expectAccessible();
  });

  it('asks before it removes the export and before it starts over', async () => {
    const user = userEvent.setup();
    const sent = vi.fn(() => ({ errors: null, error: null }));
    onePage({}, true, sent);
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await user.click(await screen.findByRole('button', { name: 'Remove' }));
    await user.click(screen.getByRole('button', { name: 'Start over' }));
    expect(ask).toHaveBeenCalledTimes(2);
    expect(sent).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Write a file now' }));
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('says that files fail, and writes none without a storage', async () => {
    onePage({ failures: 2, enabled: false, next: [] }, false);
    expect(await screen.findByText(/The last 2 files could not be written/)).toBeTruthy();
    expect(screen.getByText(/no storage for files/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Write a file now' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Turn on' })).toBeNull();
  });
});

describe('the Export tab', () => {
  const tab = (scheduled: Data<typeof tabLoader>['scheduled']) =>
    renderPage({
      path: 'export',
      url: '/projects/p1/export',
      Component: ProjectExport,
      loaderData: {
        projectId: 'p1',
        formats,
        entities: false,
        alignment: null,
        complete: 1,
        total: 1,
        batches: [],
        dataset: { canMake: true, versions: [], comparable: [], page: paginate(0, 1, 10) },
        scheduled,
      } satisfies Data<typeof tabLoader>,
      inProject: true,
    });

  it('lists the exports with the next time and the last result', async () => {
    tab({
      storage: true,
      exports: [
        {
          id: 's1',
          name: 'For the training team',
          enabled: true,
          nextAt: new Date('2026-12-28T06:00:00Z'),
          times: { days: '1', dayOfMonth: 1, hour: 6 },
          content: 'new',
          format: 'JSON Lines',
          lastRun: run,
        },
      ],
    });
    const list = within(await screen.findByRole('region', { name: 'Exports on a schedule' }));
    expect(list.getByRole('link', { name: 'For the training team' }).getAttribute('href')).toBe(
      '/projects/p1/export/schedules/s1',
    );
    expect(list.getByText('Next: Monday, 28 Dec, 06:00 UTC')).toBeTruthy();
    expect(list.getByText(/on Mondays at 06:00 UTC/)).toBeTruthy();
    expect(list.getByRole('link', { name: 'Schedule an export' })).toBeTruthy();
    await expectAccessible();
  });

  it('offers none without a storage and says why', async () => {
    tab({ storage: false, exports: [] });
    expect(await screen.findByText(/no storage for files/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Schedule an export' })).toBeNull();
  });
});

describe('how a run went', () => {
  it.each([
    [{ takenBack: null }, '1,204 tasks, 3.4 MB'],
    [{ bytes: null, tasks: 0 }, 'Nothing was new, so there is no file.'],
    [{ state: 'WAITING' as const }, 'Waits for its turn.'],
    [{ state: 'RUNNING' as const }, 'The file is being written.'],
  ])('%j', (over, text) => expect(runResult({ ...run, ...over })).toBe(text));
});
