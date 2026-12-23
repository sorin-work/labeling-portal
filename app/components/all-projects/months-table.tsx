import { Link } from 'react-router';

import { formatCents } from '~/domain/payouts';
import { hoursOf, type MonthNumbers } from '~/domain/project-numbers';
import { currentMonth } from '~/lib/dates';
import { formatMonth } from '~/lib/format';

const count = (n: number) => n.toLocaleString('en-US');
const th = 'px-3 py-2 font-medium';
const num = 'px-3 py-2 text-right tabular-nums';

/** What the organisation did, month by month. */
export function MonthsTable({
  months,
  thisMonth,
  money,
}: {
  months: MonthNumbers[];
  /** YYYY-MM by the server's clock */
  thisMonth: string;
  money: boolean;
}) {
  return (
    <div
      tabIndex={0}
      role="region"
      aria-label="Months"
      className="relative overflow-x-auto rounded-lg bg-white shadow-sm ring-1 ring-slate-200"
    >
      <table className="w-full text-sm">
        <caption className="sr-only">What the organisation did in each month</caption>
        <thead className="bg-slate-50 text-xs text-slate-600">
          <tr>
            <th scope="col" className={`${th} text-left`}>
              Month
            </th>
            {['Tasks done', 'Answers', 'Hours', ...(money ? ['Cost'] : []), 'People active'].map(
              (label) => (
                <th key={label} scope="col" className={`${th} text-right`}>
                  {label}
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {months.map((row) => {
            const { from, to } = currentMonth(new Date(`${row.month}-01T00:00:00Z`));
            return (
              <tr key={row.month}>
                <th scope="row" className="px-3 py-2 text-left font-normal">
                  {formatMonth(row.month)}
                  {row.month === thisMonth && ' (so far)'}
                </th>
                <td className={num}>{count(row.tasks)}</td>
                <td className={num}>{count(row.answers)}</td>
                <td className={num}>{hoursOf(row.seconds).toLocaleString('en-US')}</td>
                {money && (
                  <td className={num}>
                    <Link
                      to={`/payouts?from=${from}&to=${to}`}
                      className="text-indigo-700 hover:underline"
                    >
                      {formatCents(row.costCents ?? 0)}
                      <span className="sr-only">, pay report of {formatMonth(row.month)}</span>
                    </Link>
                  </td>
                )}
                <td className={num}>{count(row.people)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
