import type { RunView } from '~/models/automations.server';

import { formatDateTime } from '~/lib/format';

import { Badge } from './ui';

export const RUN_BADGES: Record<
  RunView['state'],
  { label: string; tone: 'emerald' | 'slate' | 'rose' | 'sky' }
> = {
  WAITING: { label: 'Waiting', tone: 'sky' },
  DONE: { label: 'Done', tone: 'emerald' },
  NOT_MET: { label: 'Nothing to do', tone: 'slate' },
  FAILED: { label: 'Failed', tone: 'rose' },
  SKIPPED: { label: 'Skipped', tone: 'slate' },
};

/** One firing: what happened, the numbers, and what was done or why not. */
export function AutomationRunItem({ run }: { run: RunView }) {
  const badge = RUN_BADGES[run.state];
  return (
    <li className="space-y-1 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Badge tone={badge.tone}>{badge.label}</Badge>
        <span className="min-w-0 break-words font-medium text-slate-800">{run.event}</span>
        <time
          dateTime={new Date(run.createdAt).toISOString()}
          className="text-xs text-slate-500 sm:ml-auto"
        >
          {formatDateTime(run.createdAt)}
        </time>
      </div>
      {run.numbers.length > 0 && <p className="text-slate-600">{run.numbers.join(', ')}</p>}
      {run.results.length > 0 && (
        <ul className="list-disc space-y-0.5 break-words pl-5 text-slate-700">
          {run.results.map((result, i) => (
            <li key={i}>
              {!result.ok && <strong className="text-rose-700">Failed: </strong>}
              {result.text}
            </li>
          ))}
        </ul>
      )}
      {run.note && <p className="break-words text-slate-700">{run.note}</p>}
    </li>
  );
}
