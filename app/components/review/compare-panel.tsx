import type { Ref } from 'react';
import { Link } from 'react-router';

import type { TaskSchema } from '~/domain/task-schema';
import type { CompareOption, Comparison } from '~/models/review-view.server';

import { Card, cx } from '../ui';

import { DiffView } from './diff-view';

/** The `compare` value that opens nothing, not even what opens by itself. */
export const COMPARE_NOTHING = 'none';

/**
 * The submission next to something else: an earlier version, the suggestion,
 * or somebody else's answer. The options are links, so what is open is in the
 * address, and other people's answers are not on the page until one of them
 * is followed.
 */
export function ComparePanel({
  schema,
  data,
  options,
  open,
  hrefFor,
  headingRef,
  onClose,
}: {
  schema: TaskSchema;
  data: Record<string, unknown>;
  options: CompareOption[];
  open: Comparison | null;
  hrefFor: (compare: string) => string;
  headingRef: Ref<HTMLHeadingElement>;
  onClose: () => void;
}) {
  if (options.length === 0) return null;
  const own = options.filter((o) => o.kind !== 'answer');
  const others = options.filter((o) => o.kind === 'answer');
  const links = (list: CompareOption[]) => (
    <ul className="flex flex-wrap gap-2">
      {list.map((option) => {
        const current = option.value === open?.value;
        return (
          <li key={option.value}>
            <Link
              to={hrefFor(option.value)}
              preventScrollReset
              aria-current={current ? 'true' : undefined}
              className={cx(
                'inline-block rounded-md px-2.5 py-1 text-sm ring-1',
                current
                  ? 'bg-indigo-50 font-medium text-indigo-800 ring-indigo-600'
                  : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50',
              )}
            >
              {option.label}
              {current && <span aria-hidden> ✓</span>}
            </Link>
          </li>
        );
      })}
    </ul>
  );

  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 ref={headingRef} tabIndex={-1} className="text-base font-semibold">
          Compare
        </h2>
        {open && (
          <Link
            to={hrefFor(COMPARE_NOTHING)}
            preventScrollReset
            onClick={onClose}
            className="text-sm text-slate-600 hover:text-slate-900"
          >
            Close the comparison
          </Link>
        )}
      </div>
      {own.length > 0 && links(own)}
      {others.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-sm text-slate-600">
            Other accepted answers to this task. They stay closed until you open one, so that you
            can judge this one first.
          </p>
          {links(others)}
        </div>
      )}
      {/* says what a followed link brought, since focus stays on the link */}
      <p role="status" className={cx(open ? 'text-sm font-medium' : 'sr-only')}>
        {open && `${open.headline}. ${open.label}. ${open.note ?? ''}`}
      </p>
      {open && <DiffView schema={schema} data={data} diff={open.diff} kind={open.kind} />}
    </Card>
  );
}
