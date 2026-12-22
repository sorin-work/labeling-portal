import { Link } from 'react-router';

import { restInWords, TASK_STAGES, waited, type TaskStage } from '~/domain/task-stage';
import type { TaskRow } from '~/models/task-query.server';

export type BoardData = {
  columns: Array<{
    stage: TaskStage;
    count: number;
    first: Array<{ row: TaskRow; since: Date }>;
  }>;
  /** gold tasks and test questions the filter finds, which are at no stage */
  unstaged: number;
};

const number = (n: number) => n.toLocaleString('en-US');

/**
 * The tasks by what they wait for, one column per stage. It is there to show
 * where work piles up, so a column has its number, its longest wait and the
 * tasks that wait longest; all of them are in the table behind "Show all".
 * Nothing can be dragged: a task moves when somebody works on it.
 */
export function TaskBoard({
  projectId,
  board,
  now,
  stageHref,
}: {
  projectId: string;
  board: BoardData;
  /** the server's clock, so that server and browser say the same ages */
  now: Date;
  /** the table with the tasks of one column */
  stageHref: (stage: TaskStage) => string;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
      {board.columns.map(({ stage, count, first }) => {
        const { label, waitsFor, since: began } = TASK_STAGES[stage];
        const top = first[0];
        return (
          <section
            key={stage}
            aria-label={`${label}, ${number(count)} task${count === 1 ? '' : 's'}`}
            className="flex min-w-0 flex-col rounded-lg bg-slate-100 p-3"
          >
            <h3 className="flex items-baseline justify-between gap-2 text-sm font-semibold">
              {label}
              <span className="text-lg tabular-nums">{number(count)}</span>
            </h3>
            <p className="text-xs text-slate-600 xl:min-h-12">{waitsFor}</p>
            <p className="mb-2 mt-1 text-xs font-medium text-slate-700">
              {!top
                ? 'No tasks'
                : stage === 'complete'
                  ? `Last one ${waited(top.since, now)} ago`
                  : `Oldest: ${waited(top.since, now)}`}
            </p>
            {top && (
              <>
                <ul className="space-y-2">
                  {first.map(({ row, since }) => (
                    <li
                      key={row.id}
                      className="rounded-md bg-white p-2 text-xs text-slate-600 shadow-sm ring-1 ring-slate-200"
                    >
                      <Link
                        to={`/projects/${projectId}/tasks/${row.id}`}
                        className="text-sm font-medium text-indigo-700 hover:underline"
                      >
                        Task {row.position}
                      </Link>
                      <p className="line-clamp-2 break-words text-slate-800">{row.preview}</p>
                      <p className="mt-1">
                        {began} {waited(since, now)} ago
                      </p>
                      {row.rest.length > 0 && (
                        <p className="mt-1 font-medium text-slate-700">
                          Also: {restInWords(row.rest)}
                        </p>
                      )}
                      {row.batch.paused && stage !== 'complete' && (
                        <p className="mt-1 text-amber-800">Its batch is paused</p>
                      )}
                    </li>
                  ))}
                </ul>
                <Link
                  to={stageHref(stage)}
                  className="mt-3 text-sm text-indigo-700 hover:underline"
                  aria-label={`Show all ${number(count)} in the table: ${label}`}
                >
                  Show all {number(count)}
                </Link>
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}
