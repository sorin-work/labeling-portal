import { Link } from 'react-router';

import { formatCount, tasksWord } from '~/components/dataset-versions';
import { Badge } from '~/components/ui';
import { writeSlice, type RunSlice } from '~/domain/model-run-slices';
import { wilson } from '~/domain/quality-audit';
import { shareText } from '~/domain/model-runs';
import type { RunTruth } from '~/models/model-runs.server';

export type RunState = 'READING' | 'READY' | 'FAILED';

const STATES = {
  READING: { label: 'Being read', tone: 'sky' },
  READY: { label: 'Ready', tone: 'emerald' },
  FAILED: { label: 'Failed', tone: 'rose' },
} as const;

export function RunStateBadge({ state }: { state: RunState }) {
  return <Badge tone={STATES[state].tone}>{STATES[state].label}</Badge>;
}

export const answersWord = (n: number) => `${formatCount(n)} answer${n === 1 ? '' : 's'}`;

/** The way in, from the quality page. */
export function ModelRunsLink({ projectId }: { projectId: string }) {
  return (
    <p className="text-sm text-slate-600">
      How good is a model on these tasks?{' '}
      <Link
        to={`/projects/${projectId}/quality/runs`}
        className="font-medium text-indigo-700 hover:underline"
      >
        Model runs
      </Link>{' '}
      compare its answers with the labels.
    </p>
  );
}

/** What a run is compared with, in a few words. */
export function truthName(truth: RunTruth): string {
  switch (truth.scope) {
    case 'PROJECT':
      return 'the finished tasks of the project';
    case 'BATCH':
      return `the finished tasks of “${truth.batch?.name ?? 'a batch'}”`;
    case 'VERSION':
      return truth.version
        ? `version ${truth.version.number}, “${truth.version.name}”`
        : 'a version of the dataset';
  }
}

/** Whether the numbers can still change, which they do unless a version is behind them. */
export function truthNote(truth: RunTruth): string {
  if (truth.scope === 'VERSION') {
    return truth.version && !truth.version.deleted
      ? 'A version never changes, so neither do these numbers.'
      : 'That version was deleted. The numbers are as they were, but its results can no longer be shown.';
  }
  if (truth.scope === 'BATCH' && truth.batch?.id === null) {
    return 'That batch was deleted, and the answers to its tasks went with it.';
  }
  return 'The results are the ones of right now: when one of them is corrected or another task is finished, the numbers change.';
}

/** A share of tasks with the range the true value lies in, 95 times out of 100. */
export function rangeText(n: number, of: number): string | null {
  const range = wilson(n, of);
  return range && `${shareText(range.low)} to ${shareText(range.high)}`;
}

/** A number that leads to its tasks; 0 leads nowhere and is only a number. */
export function CountLink({
  n,
  base,
  slice,
  label,
}: {
  n: number;
  /** the address of the run */
  base: string;
  slice: RunSlice;
  /** what the number counts, for people who hear the link alone */
  label: string;
}) {
  if (n === 0) return <span className="text-slate-500">0</span>;
  return (
    <Link
      to={sliceHref(base, slice)}
      aria-label={`${formatCount(n)} ${label}`}
      className="text-indigo-700 underline decoration-indigo-300 underline-offset-2 hover:decoration-indigo-700"
    >
      {formatCount(n)}
    </Link>
  );
}

export const sliceHref = (base: string, slice: RunSlice) =>
  `${base}/tasks?${new URLSearchParams({ of: writeSlice(slice) })}`;

export { formatCount, tasksWord };

export const cellClass = 'px-3 py-2 text-right tabular-nums';
export const headClass = 'px-3 py-2 text-right font-medium';
export const tableClass =
  'overflow-x-auto rounded-lg bg-white text-sm shadow-sm ring-1 ring-slate-200';
