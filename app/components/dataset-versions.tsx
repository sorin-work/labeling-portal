import { useEffect } from 'react';
import { Form, Link, useRevalidator } from 'react-router';

import { formatDateTime } from '~/lib/format';

import { Pagination } from './pagination';
import { Badge, Button } from './ui';
import type { PageInfo } from '~/lib/pagination';

const numbers = new Intl.NumberFormat('en-GB');
export const formatCount = (value: number) => numbers.format(value);
export const tasksWord = (value: number) => `${formatCount(value)} task${value === 1 ? '' : 's'}`;

export const selectClass =
  'block w-full min-w-0 rounded-md border-0 bg-white py-2 pl-2 pr-8 text-sm ring-1 ring-slate-300';
export const linkButtonClass =
  'inline-flex items-center rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white shadow-sm hover:bg-indigo-500';

export type VersionState = 'MAKING' | 'READY' | 'FAILED';

export type VersionLine = {
  number: number;
  name: string;
  state: VersionState;
  filter: string;
  total: number;
  done: number;
  /** tasks deleted since */
  gaps: number;
  takenAt: Date | string | null;
  createdAt: Date | string;
  createdBy: string;
  deleted: { at: Date | string; by: string } | null;
};

const STATES = {
  MAKING: { label: 'Being made', tone: 'sky' },
  READY: { label: 'Ready', tone: 'emerald' },
  FAILED: { label: 'Failed', tone: 'rose' },
} as const;

export function StateBadge({ state }: { state: VersionState }) {
  return <Badge tone={STATES[state].tone}>{STATES[state].label}</Badge>;
}

const REFRESH_MS = 2000;

/** Asks for the page's data again every other second while a version is being made. */
export function useRefreshWhile(going: boolean) {
  const { revalidate } = useRevalidator();
  useEffect(() => {
    if (!going) return;
    const timer = window.setInterval(() => void revalidate(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [going, revalidate]);
}

export function MakingProgress({
  done,
  total,
  unit = 'task',
}: {
  done: number;
  total: number;
  /** what is counted: the tasks of a version, or the lines of a file */
  unit?: 'task' | 'line';
}) {
  // the tasks are counted again when the work begins
  const all = Math.max(done, total);
  return (
    <div>
      <div
        role="progressbar"
        aria-label={unit === 'task' ? 'Tasks written' : 'Lines read'}
        aria-valuemin={0}
        aria-valuemax={all}
        aria-valuenow={done}
        className="h-2 overflow-hidden rounded-full bg-slate-200"
      >
        <div
          className="h-full bg-indigo-600"
          style={{ width: `${all === 0 ? 0 : (done / all) * 100}%` }}
        />
      </div>
      <p className="mt-1 text-xs text-slate-600">
        {formatCount(done)} of{' '}
        {unit === 'task' ? tasksWord(all) : `${formatCount(all)} line${all === 1 ? '' : 's'}`}
      </p>
    </div>
  );
}

/** Two versions to compare, as a form that writes the address of the comparison. */
export function CompareForm({
  projectId,
  versions,
  from,
  to,
}: {
  projectId: string;
  versions: Array<{ number: number; name: string }>;
  from: number;
  to: number;
}) {
  const picker = (name: string, label: string, value: number) => (
    <label className="min-w-0 flex-1 basis-40 text-sm">
      <span className="mb-1 block font-medium">{label}</span>
      <select name={name} defaultValue={value} className={selectClass}>
        {versions.map((v) => (
          <option key={v.number} value={v.number}>
            {v.number}: {v.name}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <Form
      method="get"
      action={`/projects/${projectId}/export/compare`}
      key={`${from}-${to}`}
      className="flex flex-wrap items-end gap-3"
    >
      {picker('from', 'From version', from)}
      {picker('to', 'To version', to)}
      <Button variant="secondary">Compare</Button>
    </Form>
  );
}

/** The versions on the export page: what there is, how to make one, and two to compare. */
export function VersionsPanel({
  projectId,
  canMake,
  versions,
  comparable,
  page,
}: {
  projectId: string;
  canMake: boolean;
  versions: VersionLine[];
  comparable: Array<{ number: number; name: string }>;
  page: PageInfo;
}) {
  useRefreshWhile(versions.some((v) => v.state === 'MAKING' && !v.deleted));
  const base = `/projects/${projectId}/export`;
  return (
    <section aria-labelledby="dataset-versions" className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-xl min-w-0">
          <h2 id="dataset-versions" className="text-lg font-semibold">
            Versions of the dataset
          </h2>
          <p className="text-sm text-slate-600">
            A version keeps the results of the finished tasks as they are at one moment, under a
            number. Nothing done later changes it, so you can always say which labels a model was
            trained on.
          </p>
        </div>
        {canMake && (
          <Link to={`${base}/versions/new`} className={linkButtonClass}>
            Make a version
          </Link>
        )}
      </div>
      {versions.length === 0 ? (
        <p className="rounded-lg border-2 border-dashed border-slate-200 px-4 py-8 text-center text-sm text-slate-600">
          There is no version yet.
        </p>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-lg bg-white text-sm shadow-sm ring-1 ring-slate-200">
          {versions.map((version) =>
            version.deleted ? (
              <li key={version.number} className="px-4 py-2 break-words text-slate-500">
                Version {version.number}, “{version.name}”, was deleted by {version.deleted.by} on{' '}
                {formatDateTime(version.deleted.at)}
              </li>
            ) : (
              <li key={version.number} className="space-y-1 px-4 py-3">
                <div className="flex flex-wrap items-start gap-2">
                  <Link
                    to={`${base}/versions/${version.number}`}
                    className="min-w-0 flex-1 font-medium break-words hover:text-indigo-700"
                  >
                    <span className="text-slate-500">Version {version.number}</span> {version.name}
                  </Link>
                  <StateBadge state={version.state} />
                </div>
                {version.state === 'MAKING' ? (
                  <MakingProgress done={version.done} total={version.total} />
                ) : (
                  version.state === 'READY' && (
                    <p className="text-slate-600">
                      {tasksWord(version.total)}
                      {version.gaps > 0 && `, ${formatCount(version.gaps)} of them deleted since`}
                    </p>
                  )
                )}
                {version.filter && <p className="break-words text-slate-600">{version.filter}</p>}
                <p className="text-xs text-slate-500">
                  {version.createdBy}, {formatDateTime(version.takenAt ?? version.createdAt)}
                </p>
              </li>
            ),
          )}
        </ul>
      )}
      <Pagination info={page} />
      {comparable.length > 1 && (
        <CompareForm
          projectId={projectId}
          versions={comparable}
          from={comparable[1].number}
          to={comparable[0].number}
        />
      )}
    </section>
  );
}
