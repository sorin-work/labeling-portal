import type { ReactNode } from 'react';
import { Link } from 'react-router';

import { BudgetBadge, DueBadge } from '~/components/limit-badges';
import { Badge, cx } from '~/components/ui';
import type { Forecast } from '~/domain/forecast';
import { formatCents } from '~/domain/payouts';
import {
  budgetShare,
  FIRST_DESC,
  groupRows,
  noEndText,
  noteText,
  NUMBER_COLUMNS,
  shareDone,
  sumsOf,
  type GroupChoice,
  type NumberColumn,
  type NumbersView,
  type ProjectNumbers,
  type SortColumn,
  type Sums,
} from '~/domain/project-numbers';
import { formatDate, STATUS_TONES, titleCase } from '~/lib/format';

import { WeekLine } from './week-line';

const count = (n: number) => n.toLocaleString('en-US');
/** Rounded down where it says how much is done, as on the Progress tab: 99.6% is not done. */
const down = (share: number) => `${Math.floor(share * 100)}%`;
const pct = (share: number) => `${Math.round(share * 100)}%`;

const none = (
  <span className="text-slate-500">
    <span aria-hidden>–</span>
    <span className="sr-only">none</span>
  </span>
);

/** Columns of numbers, which stand on the right. */
const NUMERIC: ReadonlySet<NumberColumn> = new Set<NumberColumn>([
  'progress',
  'pace',
  'agreement',
  'gold',
  'waiting',
  'cost',
  'budget',
]);

/** The columns with words in them need room to break their lines well. */
const WIDTH: Partial<Record<NumberColumn, string>> = {
  weeks: 'min-w-28',
  end: 'min-w-36',
  budget: 'min-w-32',
  attention: 'min-w-44',
};

const small = 'block text-xs text-slate-600';

/** A day that is not broken over two lines. */
const Day = ({ day }: { day: string }) => (
  <span className="whitespace-nowrap">{formatDate(day)}</span>
);

function End({ forecast }: { forecast: Forecast }) {
  if (forecast.kind === 'done') return 'Done';
  if (forecast.kind === 'none') return noEndText(forecast);
  return forecast.latest === null ? (
    <>
      <Day day={forecast.earliest} /> or later
    </>
  ) : (
    <>
      <Day day={forecast.earliest} /> to <Day day={forecast.latest} />
    </>
  );
}

function Done({ of }: { of: Pick<Sums, 'tasks' | 'complete'> }) {
  const share = shareDone(of);
  if (share === null) return none;
  return (
    <>
      {down(share)}
      <span className={cx(small, 'whitespace-nowrap')}>
        {count(of.complete)} of {count(of.tasks)}
      </span>
    </>
  );
}

function cellOf(row: ProjectNumbers, key: NumberColumn, today: string): ReactNode {
  switch (key) {
    case 'progress':
      return <Done of={row} />;
    case 'pace':
      return count(row.pace);
    case 'weeks':
      return <WeekLine weeks={row.weeks} />;
    case 'end':
      return (
        <>
          <End forecast={row.forecast} />
          {row.dueDate !== null && row.due !== null && (
            <span className={cx(small, 'mt-0.5')}>
              Due <Day day={row.dueDate} />{' '}
              {row.forecast.kind !== 'done' && (
                <DueBadge state={row.due} today={today} due={row.dueDate} />
              )}
            </span>
          )}
        </>
      );
    case 'agreement':
      if (row.agreement.value === null) return none;
      return row.agreement.kind === 'kappa' ? (
        <>
          {row.agreement.value.toFixed(2)}
          <span className={small}>kappa</span>
        </>
      ) : (
        <>
          {pct(row.agreement.value)}
          <span className={small}>mean</span>
        </>
      );
    case 'gold':
      return row.gold.accuracy === null ? (
        none
      ) : (
        <>
          {pct(row.gold.accuracy)}
          <span className={cx(small, 'whitespace-nowrap')}>
            {count(row.gold.answers)} {row.gold.answers === 1 ? 'answer' : 'answers'}
          </span>
        </>
      );
    case 'waiting':
      return count(row.waiting);
    case 'cost':
      return row.money === null ? none : formatCents(row.money.soFarCents);
    case 'budget': {
      const share = row.money && budgetShare(row.money);
      if (!row.money || share === null) return none;
      const { soFarCents, budgetCents, budget } = row.money;
      return (
        <>
          {down(share)} of {formatCents(budgetCents!)}
          {budget !== null && (
            <span className="block whitespace-nowrap">
              <BudgetBadge state={budget} over={soFarCents > budgetCents!} />
            </span>
          )}
        </>
      );
    }
    case 'attention':
      return row.attention.length === 0 ? (
        none
      ) : (
        <ul className="space-y-0.5">
          {row.attention.map((note) => (
            <li key={note.kind}>
              <Link
                to={`/projects/${row.id}${note.path}`}
                className="text-indigo-700 hover:underline"
              >
                {noteText(note)}
                <span className="sr-only"> in {row.name}</span>
              </Link>
            </li>
          ))}
        </ul>
      );
  }
}

/** What several projects come to; empty where adding up says nothing. */
function sumOf(sums: Sums, key: NumberColumn): ReactNode {
  switch (key) {
    case 'progress':
      return <Done of={sums} />;
    case 'pace':
      return count(sums.pace);
    case 'weeks':
      return <WeekLine weeks={sums.weeks} />;
    case 'end':
    case 'agreement':
    case 'gold':
      return null;
    case 'waiting':
      return count(sums.waiting);
    case 'cost':
      return sums.money && formatCents(sums.money.soFarCents);
    case 'budget': {
      const share = sums.money && budgetShare(sums.money);
      return share === null ? null : `${down(share)} of ${formatCents(sums.money!.budgetCents!)}`;
    }
    case 'attention':
      return sums.attention === 0 ? null : count(sums.attention);
  }
}

const cell = 'border-t border-slate-100 px-3 py-2 align-top';
// stays when the table is moved sideways, and leaves room for the rest on a phone
const nameCell =
  'sticky left-0 w-36 min-w-36 max-w-36 wrap-anywhere text-left sm:w-60 sm:min-w-60 sm:max-w-60';

const NO_NAME: Record<Exclude<GroupChoice, 'none'>, string> = {
  client: 'No client',
  label: 'No label',
};

const projectsText = (n: number) => `${count(n)} ${n === 1 ? 'project' : 'projects'}`;

/** The projects as rows, under their client or label if asked for, with what they add up to. */
export function NumbersTable({
  rows,
  columns,
  view,
  today,
  sortHref,
}: {
  /** sorted */
  rows: ProjectNumbers[];
  columns: NumberColumn[];
  view: NumbersView;
  /** in UTC, by the server's clock */
  today: string;
  sortHref: (sort: NumbersView['sort']) => string;
}) {
  const { sort, group } = view;
  const side = (key: NumberColumn) => (NUMERIC.has(key) ? 'text-right tabular-nums' : 'text-left');

  const header = (key: SortColumn, label: string) => {
    const active = sort.key === key;
    return (
      <Link
        to={sortHref({ key, desc: active ? !sort.desc : FIRST_DESC[key] })}
        preventScrollReset
        className={cx(
          'inline-flex items-center gap-1 text-slate-600 hover:text-indigo-700',
          // the arrow goes before the word where numbers end under it
          key !== 'name' && NUMERIC.has(key) && 'flex-row-reverse',
        )}
      >
        {label}
        <span aria-hidden className="w-2 text-slate-500">
          {active ? (sort.desc ? '↓' : '↑') : ''}
        </span>
      </Link>
    );
  };
  const ariaSort = (key: SortColumn) =>
    sort.key !== key
      ? ('none' as const)
      : sort.desc
        ? ('descending' as const)
        : ('ascending' as const);
  const headCell = 'bg-slate-50 px-3 py-2 align-bottom font-medium';

  const sumRow = (sums: Sums, tone: string) =>
    columns.map((key) => (
      <td key={key} className={cx(cell, side(key), tone, 'font-medium')}>
        {sumOf(sums, key)}
      </td>
    ));
  const projectRow = (row: ProjectNumbers) => (
    <tr key={row.id}>
      <th scope="row" className={cx(cell, nameCell, 'bg-white font-normal')}>
        <Link
          to={`/projects/${row.id}/progress`}
          className="font-medium text-indigo-700 hover:underline"
        >
          {row.name}
        </Link>
        <span className="mt-1 flex flex-wrap gap-1">
          <Badge tone={STATUS_TONES[row.status]}>{titleCase(row.status)}</Badge>
          {group !== 'client' && row.clientName && <Badge tone="sky">{row.clientName}</Badge>}
          {row.ownLabels.map((label) => (
            <Badge key={label} tone="indigo">
              {label}
            </Badge>
          ))}
        </span>
      </th>
      {columns.map((key) => (
        <td key={key} className={cx(cell, side(key), WIDTH[key])}>
          {cellOf(row, key, today)}
        </td>
      ))}
    </tr>
  );

  return (
    <div
      // a region that scrolls has to take focus, or the arrow keys cannot move it
      tabIndex={0}
      role="region"
      aria-label="Projects"
      className="relative scroll-pl-40 overflow-x-auto rounded-lg bg-white shadow-sm ring-1 ring-slate-200 sm:scroll-pl-64"
    >
      <table className="w-full border-separate border-spacing-0 text-sm">
        <caption className="sr-only">
          The numbers of each project. The headers with a link sort the table.
        </caption>
        <thead className="text-xs text-slate-600">
          <tr>
            <th scope="col" aria-sort={ariaSort('name')} className={cx(headCell, nameCell, 'z-10')}>
              {header('name', 'Project')}
            </th>
            {columns.map((key) => (
              <th
                key={key}
                scope="col"
                aria-sort={key === 'weeks' ? undefined : ariaSort(key)}
                className={cx(headCell, side(key))}
              >
                {key === 'weeks' ? NUMBER_COLUMNS[key] : header(key, NUMBER_COLUMNS[key])}
              </th>
            ))}
          </tr>
        </thead>
        {group === 'none' ? (
          <tbody>{rows.map(projectRow)}</tbody>
        ) : (
          groupRows(rows, group).map(({ name, rows: list, sums }) => (
            <tbody key={name ?? ''}>
              <tr>
                <th scope="rowgroup" className={cx(cell, nameCell, 'bg-slate-100 font-semibold')}>
                  {name ?? NO_NAME[group]}
                  <span className={cx(small, 'font-normal')}>{projectsText(list.length)}</span>
                </th>
                {sumRow(sums, 'bg-slate-100')}
              </tr>
              {list.map(projectRow)}
            </tbody>
          ))
        )}
        {rows.length > 1 && (
          <tfoot>
            <tr>
              <th scope="row" className={cx(cell, nameCell, 'bg-slate-50 font-semibold')}>
                Together
                <span className={cx(small, 'font-normal')}>{projectsText(rows.length)}</span>
              </th>
              {sumRow(sumsOf(rows), 'bg-slate-50')}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
