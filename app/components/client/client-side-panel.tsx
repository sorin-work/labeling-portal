import { Link } from 'react-router';

import { CLIENT_STATE_BADGES, clientBatchState } from '~/domain/client-access';
import { formatDateTime } from '~/lib/format';
import type { ClientSideOfBatch } from '~/models/client-batches.server';

import { Badge, Card } from '../ui';

/** On a batch's page: what the client decided about it and what changed after that. */
export function ClientSidePanel({
  projectId,
  side,
}: {
  projectId: string;
  side: ClientSideOfBatch;
}) {
  const state = clientBatchState(side);
  const badge = CLIENT_STATE_BADGES[state];
  const accepted = state === 'accepted' || state === 'accepted_changed';
  return (
    <Card className="mb-4 space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold">The client</h2>
        <Badge tone={badge.tone}>{badge.label}</Badge>
        {side.open > 0 && (
          <Link
            to={`/projects/${projectId}/client-returns`}
            className="text-indigo-700 hover:underline"
          >
            {side.open === 1 ? '1 task' : `${side.open} tasks`} to look at again
          </Link>
        )}
      </div>
      {accepted && (
        <p className="text-slate-600">
          An accepted batch is not locked: a dispute, a correction or an adjudication can still
          change a result, and the client is told. Tasks can no longer be moved into it or out of
          it.
        </p>
      )}
      {state === 'accepted_changed' && side.changedTasks.length > 0 && (
        <p className="text-slate-600">
          Changed since:{' '}
          {side.changedTasks.map((task, i) => (
            <span key={task.id}>
              {i > 0 && ', '}
              <Link
                to={`/projects/${projectId}/tasks/${task.id}`}
                className="text-indigo-700 hover:underline"
              >
                #{task.position}
              </Link>
            </span>
          ))}
          {side.changed > side.changedTasks.length &&
            ` and ${side.changed - side.changedTasks.length} more`}
          .
        </p>
      )}
      {side.verdicts.length > 0 && (
        <ul className="space-y-2 border-t border-slate-100 pt-3">
          {side.verdicts.map((v) => (
            <li key={v.id}>
              <span className="font-medium">{v.by}</span>{' '}
              {v.decision === 'ACCEPTED'
                ? 'accepted the batch'
                : `sent back ${v.tasks === 1 ? '1 task' : `${v.tasks} tasks`}`}{' '}
              <span className="text-slate-600">· {formatDateTime(v.createdAt)}</span>
              {v.comment && (
                <p className="break-words whitespace-pre-wrap text-slate-700">{v.comment}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
