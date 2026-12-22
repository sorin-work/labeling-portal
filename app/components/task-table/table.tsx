import { useEffect, useRef, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router';

import { Badge, cx } from '~/components/ui';
import {
  STATE_COLUMNS,
  type ColumnKey,
  type SortKey,
  type StateColumn,
  type TaskSort,
} from '~/domain/task-filters';
import { formatDateTime, REVIEW_BADGES, TASK_STATUS_BADGES } from '~/lib/format';
import type { TaskRow } from '~/models/task-query.server';

export type RowSelection = {
  picked: ReadonlySet<string>;
  /** all that the filter finds is selected, on every page */
  everything: boolean;
  /** how many can be picked one by one */
  max: number;
  onChange: (picked: ReadonlySet<string>) => void;
};

/** The columns a header sorts by, and the way the first press sorts. */
const SORTS: Partial<Record<ColumnKey, { key: SortKey; desc: boolean }>> = {
  id: { key: 'id', desc: false },
  status: { key: 'status', desc: false },
  agreement: { key: 'agreement', desc: false },
  completed: { key: 'completed', desc: true },
  changed: { key: 'changed', desc: true },
};

function columnName(key: ColumnKey): string {
  return Object.hasOwn(STATE_COLUMNS, key) ? STATE_COLUMNS[key as StateColumn] : key.slice(5);
}

const none = <span className="text-slate-500">–</span>;

/** Text on one line. What does not fit is cut, and the pointer shows the rest. */
function Line({ text, className }: { text: string; className?: string }) {
  if (!text) return none;
  return (
    <span className={cx('block max-w-72 truncate', className)} title={text}>
      {text}
    </span>
  );
}

function cellOf(row: TaskRow, key: ColumnKey): ReactNode {
  switch (key as StateColumn) {
    case 'id':
      return <Line text={row.externalId ?? ''} className="font-mono text-xs" />;
    case 'task':
      return <Line text={row.preview} />;
    case 'batch':
      return <Line text={`${row.batch.name}${row.batch.paused ? ' (paused)' : ''}`} />;
    case 'status':
      if (row.isQualification) return <Badge tone="sky">Qualification</Badge>;
      if (row.isGold)
        return <Badge tone="amber">{row.goldRetired ? 'Gold, retired' : 'Gold'}</Badge>;
      return (
        <Badge tone={TASK_STATUS_BADGES[row.status].tone}>
          {TASK_STATUS_BADGES[row.status].label}
        </Badge>
      );
    case 'answers':
      return (
        <>
          {row.needed === null ? row.submitted : `${row.submitted} of ${row.needed}`}
          {row.working > 0 && <span className="text-slate-500">, {row.working} working</span>}
        </>
      );
    case 'review':
      if (row.reviews.length === 0) return none;
      return (
        <span className="flex gap-1">
          {row.reviews.map(({ status, count }) => (
            <Badge key={status} tone={REVIEW_BADGES[status].tone}>
              {count > 1 ? `${count} × ` : ''}
              {REVIEW_BADGES[status].label}
            </Badge>
          ))}
        </span>
      );
    case 'annotators':
      return <Line text={row.annotators.join(', ')} />;
    case 'reviewers':
      return <Line text={row.reviewers.join(', ')} />;
    case 'result':
      return <Line text={row.result ?? ''} />;
    case 'agreement':
      return row.agreement === null ? none : `${Math.round(row.agreement * 100)}%`;
    case 'completed':
      return row.completedAt ? formatDateTime(row.completedAt) : none;
    case 'changed':
      return formatDateTime(row.changedAt);
    default:
      return <Line text={row.fields[key.slice(5)] ?? ''} />;
  }
}

/** The header of the selection column: picks or lets go of the rows on this page. */
function PageCheckbox({
  state,
  disabled,
  onChange,
}: {
  state: 'none' | 'some' | 'all';
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={state === 'all'}
      disabled={disabled}
      onChange={(event) => onChange(event.target.checked)}
      aria-label="Select all tasks on this page"
    />
  );
}

/**
 * The tasks as a table. The rows are given and nothing here knows how they
 * were found. It scrolls inside itself, so the header row and the task's
 * number stay in view and the page never gets wider than the screen.
 *
 * Rows are picked with their checkboxes. From one of those the up and down
 * arrows go to the next row's, and with Shift they take the row along, as a
 * click with Shift does for all rows in between. These keys only work on the
 * checkboxes, which is why they are not in the page-wide key map.
 */
export function TaskTable({
  projectId,
  rows,
  columns,
  sort,
  sortHref,
  selection,
}: {
  projectId: string;
  rows: TaskRow[];
  columns: ColumnKey[];
  sort: TaskSort;
  sortHref: (sort: TaskSort) => string;
  /** null for people who have nothing to do with a selection */
  selection: RowSelection | null;
}) {
  const body = useRef<HTMLTableSectionElement>(null);
  const lastRow = useRef<number | null>(null);

  const pick = (indexes: number[], on: boolean) => {
    if (!selection) return;
    const next = new Set(selection.picked);
    for (const i of indexes) {
      if (!on) next.delete(rows[i].id);
      else if (next.size < selection.max) next.add(rows[i].id);
    }
    selection.onChange(next);
  };
  const onRow = (index: number) => (event: ChangeEvent<HTMLInputElement>) => {
    const from = lastRow.current;
    const range = (event.nativeEvent as MouseEvent).shiftKey && from !== null && from < rows.length;
    const [a, b] = range ? [Math.min(from, index), Math.max(from, index)] : [index, index];
    lastRow.current = index;
    pick(
      Array.from({ length: b - a + 1 }, (_, i) => a + i),
      event.target.checked,
    );
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTableSectionElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const boxes = [...(body.current?.querySelectorAll<HTMLInputElement>('input') ?? [])];
    const at = boxes.indexOf(event.target as HTMLInputElement);
    const to = at + (event.key === 'ArrowDown' ? 1 : -1);
    if (at < 0) return;
    event.preventDefault();
    if (!boxes[to]) return;
    boxes[to].focus();
    if (event.shiftKey) {
      pick([to], boxes[at].checked);
      lastRow.current = to;
    }
  };

  const chosen = rows.filter((r) => selection?.everything || selection?.picked.has(r.id)).length;
  const header = (key: SortKey | null, label: string, first: boolean) => {
    if (!key) return label;
    const active = sort.key === key;
    const desc = active ? !sort.desc : first;
    return (
      <Link
        to={sortHref({ key, desc })}
        preventScrollReset
        className="inline-flex items-center gap-1 text-slate-600 hover:text-indigo-700"
      >
        {label}
        <span aria-hidden className="w-2 text-slate-500">
          {active ? (sort.desc ? '↓' : '↑') : ''}
        </span>
      </Link>
    );
  };
  const ariaSort = (key: SortKey | undefined) =>
    key === undefined
      ? undefined
      : sort.key === key
        ? sort.desc
          ? ('descending' as const)
          : ('ascending' as const)
        : ('none' as const);
  // the number is next to the checkbox and both stay when the table is moved sideways
  const headCell = 'sticky top-0 bg-slate-50 px-3 py-2 font-medium';

  return (
    <div
      // a region that scrolls has to take focus, or the arrow keys cannot move it
      tabIndex={0}
      role="region"
      aria-label="Tasks"
      className="relative max-h-[75vh] scroll-pl-28 scroll-pt-10 overflow-auto rounded-lg bg-white shadow-sm ring-1 ring-slate-200"
    >
      <table className="w-full border-separate border-spacing-0 whitespace-nowrap text-sm">
        <caption className="sr-only">
          Tasks of the project. The headers with a link sort the table.
          {selection &&
            ' On the checkboxes the up and down arrows go from row to row, with Shift they select on the way.'}
        </caption>
        <thead className="text-left text-xs text-slate-600">
          <tr>
            {selection && (
              <th scope="col" className={cx(headCell, 'left-0 z-20 w-10 min-w-10')}>
                <PageCheckbox
                  state={chosen === 0 ? 'none' : chosen === rows.length ? 'all' : 'some'}
                  disabled={selection.everything}
                  onChange={(on) =>
                    pick(
                      rows.map((_, i) => i),
                      on,
                    )
                  }
                />
              </th>
            )}
            <th
              scope="col"
              aria-sort={ariaSort('position')}
              className={cx(headCell, 'z-20', selection ? 'left-10' : 'left-0')}
            >
              {header('position', '#', false)}
            </th>
            {columns.map((key) => (
              <th
                key={key}
                scope="col"
                aria-sort={ariaSort(SORTS[key]?.key)}
                className={cx(headCell, 'z-10')}
              >
                {header(SORTS[key]?.key ?? null, columnName(key), SORTS[key]?.desc ?? false)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody ref={body} onKeyDown={onKeyDown}>
          {rows.map((row, i) => {
            const on = !!selection && (selection.everything || selection.picked.has(row.id));
            const tone = on ? 'bg-indigo-50' : 'bg-white';
            return (
              <tr key={row.id} className={tone}>
                {selection && (
                  <td className={cx('sticky left-0 border-t border-slate-100 px-3 py-2', tone)}>
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={selection.everything}
                      onChange={onRow(i)}
                      aria-label={`Select task ${row.position}`}
                    />
                  </td>
                )}
                <th
                  scope="row"
                  className={cx(
                    'sticky border-t border-slate-100 px-3 py-2 text-left font-normal',
                    selection ? 'left-10' : 'left-0',
                    tone,
                  )}
                >
                  <Link
                    to={`/projects/${projectId}/tasks/${row.id}`}
                    className="font-medium text-indigo-700 hover:underline"
                    aria-label={`Task ${row.position}`}
                  >
                    {row.position}
                  </Link>
                </th>
                {columns.map((key) => (
                  <td key={key} className="border-t border-slate-100 px-3 py-2">
                    {cellOf(row, key)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
