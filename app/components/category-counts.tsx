import type { ReactNode } from 'react';
import { Link } from 'react-router';

import type { CategoryTable } from '~/domain/error-categories';

const TH = 'px-4 py-2 font-medium';

function Counts({
  title,
  first,
  columns,
  rows,
}: {
  title: string;
  first: string;
  columns: CategoryTable['columns'];
  rows: Array<{ id: string; name: ReactNode; counts: number[]; total: number }>;
}) {
  return (
    <div className="overflow-x-auto rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
      <table className="w-full text-sm" aria-label={title}>
        <thead className="bg-slate-50 text-left text-xs text-slate-500">
          <tr>
            <th scope="col" className={TH}>
              {first}
            </th>
            {columns.map((c) => (
              <th
                key={c.key}
                scope="col"
                className={`${TH} min-w-24 max-w-48 text-right break-words`}
              >
                {c.label}
                {c.removed && <span className="font-normal"> (removed)</span>}
              </th>
            ))}
            <th scope="col" className={`${TH} text-right`}>
              In all
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row" className="whitespace-nowrap px-4 py-2 text-left font-medium">
                {row.name}
              </th>
              {row.counts.map((count, i) => (
                <td key={columns[i].key} className="px-4 py-2 text-right">
                  {count === 0 ? <span className="text-slate-500">0</span> : count}
                </td>
              ))}
              <td className="px-4 py-2 text-right font-medium">{row.total}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The quality page's counts of what was wrong, by annotator and by week. */
export function CategoryCounts({
  table,
  decisions,
  named,
  spotChecks,
  projectId,
}: {
  table: CategoryTable;
  decisions: number;
  named: number;
  spotChecks: number;
  projectId: string;
}) {
  // nothing was ever sent back or fixed: there is nothing to explain either
  if (decisions === 0) return null;
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
        What was wrong
      </h2>
      <p className="text-sm text-slate-600">
        {named === 0
          ? `Reviewers found something wrong ${decisions === 1 ? 'once' : `${decisions} times`} and picked no category yet. The list is in the project's settings.`
          : `How often reviewers picked each category for work they sent back or fixed. ${named} of ${decisions} such decisions ${named === 1 ? 'names' : 'name'} at least one${spotChecks > 0 ? `, ${spotChecks} of them from a spot check` : ''}. A decision can name several, and one that a dispute overturned does not count.`}
      </p>
      {named > 0 && (
        <>
          <Counts
            title="What was wrong, by annotator"
            first="Annotator"
            columns={table.columns}
            rows={table.annotators.map((a) => ({
              id: a.userId,
              name: (
                <Link
                  to={`/projects/${projectId}/annotators/${a.userId}`}
                  className="hover:text-indigo-700"
                >
                  {a.name}
                </Link>
              ),
              counts: a.counts,
              total: a.total,
            }))}
          />
          {table.weeks.length === 0 ? (
            <p className="text-sm text-slate-500">None of them is from the last twelve weeks.</p>
          ) : (
            <Counts
              title="What was wrong, by week"
              first="Week from"
              columns={table.columns}
              rows={table.weeks.map((w) => ({
                id: w.week,
                name: <time dateTime={w.week}>{w.week}</time>,
                counts: w.counts,
                total: w.total,
              }))}
            />
          )}
          <p className="text-xs text-slate-500">
            By annotator over the whole project, by week for the last twelve weeks. A week starts on
            Monday in UTC and holds the decisions made in it, not the work handed in.
          </p>
        </>
      )}
    </section>
  );
}
