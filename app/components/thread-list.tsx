import type { ThreadStatus } from '@prisma/client';
import { Link } from 'react-router';

import { formatDateTime } from '~/lib/format';

import { cx } from './ui';

/** Open or resolved, for the two pages that list threads. */
export function StatusTabs({ status }: { status: ThreadStatus }) {
  const tabs = [
    { to: '?', label: 'Open', on: status === 'OPEN' },
    { to: '?status=resolved', label: 'Resolved', on: status === 'RESOLVED' },
  ];
  return (
    <div className="flex gap-1">
      {tabs.map((tab) => (
        <Link
          key={tab.to}
          to={tab.to}
          aria-current={tab.on ? 'page' : undefined}
          className={cx(
            'rounded-md px-3 py-1 text-sm',
            tab.on ? 'bg-indigo-50 font-medium text-indigo-700' : 'text-slate-600',
          )}
        >
          {tab.label}
        </Link>
      ))}
    </div>
  );
}

/** What a thread points at, the last thing said in it, and how far it is. */
export function ThreadLines({
  thread,
}: {
  thread: {
    status: ThreadStatus;
    anchorText: string;
    comments: number;
    lastAt: Date;
    resolvedBy: string | null;
    last?: { author: string; text: string | null };
    toClients?: boolean;
  };
}) {
  return (
    <>
      <p className="truncate text-xs text-slate-500">{thread.anchorText}</p>
      {thread.last && (
        <p className="mt-1 break-words text-slate-700">
          <span className="font-medium">{thread.last.author}:</span>{' '}
          {thread.last.text ?? <span className="italic">removed by a manager</span>}
        </p>
      )}
      <p className="mt-0.5 text-xs text-slate-500">
        {thread.comments} comment{thread.comments === 1 ? '' : 's'}, the last on{' '}
        {formatDateTime(thread.lastAt)}
        {thread.toClients && ' · the client reads it'}
        {thread.status === 'RESOLVED' && ` · resolved by ${thread.resolvedBy ?? 'someone'}`}
      </p>
    </>
  );
}
