import { Link } from 'react-router';

import { withFilter, type ReviewFilter } from '~/domain/review-queue';
import type { StageCount } from '~/models/review-stages.server';

import { Alert, cx } from '../ui';

/**
 * What waits in each review stage, above the queue. A stage is a link that
 * narrows the queue to it. Work nobody there may take is named, since it
 * would wait for ever: everyone on the stage did it or decided on it before.
 */
export function StageOverview({
  stages,
  filter,
  canManage,
  queueHref,
  settingsHref,
}: {
  stages: StageCount[];
  filter: ReviewFilter;
  canManage: boolean;
  /** the queue without filters */
  queueHref: string;
  settingsHref: string;
}) {
  const stuck = stages.filter((s) => s.stuck > 0);
  const { stage: open, ...others } = filter;
  return (
    <section aria-label="Review stages" className="space-y-3">
      <ol className="flex flex-wrap gap-2 text-sm">
        {stages.map((stage, i) => (
          <li key={stage.key} className="min-w-0 max-w-full">
            <Link
              to={withFilter(
                queueHref,
                open === stage.key ? others : { ...others, stage: stage.key },
              )}
              aria-current={open === stage.key ? 'true' : undefined}
              className={cx(
                'block rounded-md px-3 py-2 ring-1',
                open === stage.key
                  ? 'bg-indigo-50 ring-2 ring-indigo-600'
                  : 'bg-white ring-slate-300 hover:bg-slate-50',
              )}
            >
              <span className="block break-words font-medium">
                {i + 1}. {stage.name}
              </span>
              <span className="block text-slate-600">
                {stage.waiting} waiting{!stage.mine && ', for others'}
              </span>
            </Link>
          </li>
        ))}
      </ol>
      {stuck.map((stage) => (
        <Alert key={stage.key} tone="error">
          {stage.stuck === 1
            ? `Nobody can take 1 submission in “${stage.name}”`
            : `Nobody can take ${stage.stuck} submissions in “${stage.name}”`}
          : everyone who works on that stage did the work or decided on it in another stage.{' '}
          {canManage ? (
            <Link to={settingsHref} className="font-medium underline">
              Change who works on it
            </Link>
          ) : (
            'Tell a project manager.'
          )}
        </Alert>
      ))}
    </section>
  );
}
