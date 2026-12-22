import { useEffect, useRef } from 'react';
import { Form, Link } from 'react-router';

import { isFiltered, withFilter, type ReviewFilter } from '~/domain/review-queue';
import { formatRelative } from '~/lib/format';
import type { FilterOption, QueueFacets, StripItem } from '~/models/review-view.server';

import { Button, cx } from '../ui';

function FilterSelect({
  name,
  label,
  all,
  options,
  value,
}: {
  name: keyof ReviewFilter;
  label: string;
  all: string;
  options: FilterOption[];
  value: string | undefined;
}) {
  // one choice is no choice, unless it is on
  if (options.length < 2 && !value) return null;
  return (
    <label className="flex max-w-full items-center gap-2 text-slate-600">
      {label}
      <select
        name={name}
        // the form keeps its state when a link changes the filter
        key={value ?? ''}
        defaultValue={value ?? ''}
        className="min-w-0 rounded-md border-0 bg-white py-1.5 pl-2 pr-8 text-sm text-slate-900 ring-1 ring-slate-300"
      >
        <option value="">{all}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label} ({o.count})
          </option>
        ))}
      </select>
    </label>
  );
}

export function hasFilters(facets: QueueFacets, filter: ReviewFilter): boolean {
  return (
    isFiltered(filter) || Object.values(facets).some((options) => options && options.length > 1)
  );
}

/** The filters of the queue, for the queue page and the strip. They go into the address. */
export function QueueFilters({
  facets,
  filter,
  keep = {},
}: {
  facets: QueueFacets;
  filter: ReviewFilter;
  /** other parameters of the address that must survive a change */
  keep?: Record<string, string>;
}) {
  if (!hasFilters(facets, filter)) return null;
  return (
    <Form
      className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm"
      onChange={(e) => e.currentTarget.requestSubmit()}
      preventScrollReset
    >
      {Object.entries(keep).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <FilterSelect
        name="annotator"
        label="Annotator"
        all="Everyone"
        options={facets.annotators}
        value={filter.annotator}
      />
      <FilterSelect
        name="batch"
        label="Batch"
        all="Every batch"
        options={facets.batches}
        value={filter.batch}
      />
      <FilterSelect
        name="sample"
        label="Why it is here"
        all="Any reason"
        options={facets.samples}
        value={filter.sample}
      />
      {facets.stages && (
        <FilterSelect
          name="stage"
          label="Stage"
          all="Every stage"
          options={facets.stages}
          value={filter.stage}
        />
      )}
      <noscript>
        <Button type="submit" variant="secondary">
          Filter
        </Button>
      </noscript>
    </Form>
  );
}

/**
 * The start of the review queue on the review page. Picking a submission
 * reserves it and lets go of the one held before, which is what "Review this
 * submission" on its page does.
 */
export function QueueStrip({
  projectId,
  currentId,
  strip,
  facets,
  filter,
  keep,
  busy,
  unsaved,
}: {
  projectId: string;
  currentId: string;
  strip: { total: number; items: StripItem[] };
  facets: QueueFacets;
  filter: ReviewFilter;
  keep: Record<string, string>;
  busy: boolean;
  /** the reviewer has written something that moving on would lose */
  unsaved: boolean;
}) {
  const more = strip.total - strip.items.length;
  const queue = withFilter(`/projects/${projectId}/review`, filter);
  // the one that is open may be further along than the strip is wide
  const list = useRef<HTMLOListElement>(null);
  const openItem = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!list.current || !openItem.current) return;
    const { offsetLeft, offsetWidth } = openItem.current;
    const beyond = offsetLeft + offsetWidth - list.current.offsetLeft - list.current.clientWidth;
    if (beyond > 0) list.current.scrollLeft = beyond + offsetWidth / 2;
  }, [currentId]);
  const itemClass = 'block h-full w-40 rounded-md px-3 py-2 text-left text-sm ring-1';
  return (
    <section aria-label="Review queue" className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <h2 className="font-semibold">
          {strip.total} waiting{facets.stages && ' for you'}
          {isFiltered(filter) && ' with these filters'}
        </h2>
        {facets.stages && (
          <p className="text-slate-600">
            In all: {facets.stages.map((s) => `${s.label} ${s.count}`).join(' · ')}
          </p>
        )}
        {hasFilters(facets, filter) && (
          <details open={isFiltered(filter)} className="min-w-0">
            <summary className="cursor-pointer text-slate-600">Filter</summary>
            <div className="mt-2">
              <QueueFilters facets={facets} filter={filter} keep={keep} />
            </div>
          </details>
        )}
      </div>
      {strip.items.length > 0 && (
        <Form
          method="post"
          onSubmit={(event) => {
            if (unsaved && !confirm('Leave this submission? What you wrote here is not saved.')) {
              event.preventDefault();
            }
          }}
        >
          <ol ref={list} className="flex gap-2 overflow-x-auto p-1">
            {strip.items.map((item) => {
              const current = item.id === currentId;
              const text = (
                <>
                  <span className="block truncate font-medium">{item.label}</span>
                  <span className="block truncate text-xs">{item.annotator}</span>
                  {item.stage && <span className="block truncate text-xs">{item.stage}</span>}
                  <span className="block truncate text-xs" suppressHydrationWarning>
                    {current
                      ? 'Open now'
                      : item.heldBy
                        ? `With ${item.heldBy}`
                        : [
                            item.mine && 'Yours',
                            item.returned ? 'returned' : item.revised && 'revised',
                            !item.revised &&
                              !item.returned &&
                              !item.mine &&
                              item.submittedAt &&
                              formatRelative(item.submittedAt),
                          ]
                            .filter(Boolean)
                            .join(', ')
                            .replace(/^r/, 'R')}
                  </span>
                </>
              );
              return (
                <li
                  key={item.id}
                  ref={current ? openItem : undefined}
                  aria-current={current ? 'true' : undefined}
                  className="shrink-0"
                >
                  {current || item.heldBy ? (
                    <div
                      className={cx(
                        itemClass,
                        current
                          ? 'bg-indigo-50 text-indigo-900 ring-2 ring-indigo-600'
                          : 'bg-slate-100 text-slate-600 ring-slate-200',
                      )}
                    >
                      {text}
                    </div>
                  ) : (
                    <button
                      name="intent"
                      value="hold"
                      formAction={withFilter(`/review/${item.id}`, filter)}
                      disabled={busy}
                      title="Reserves this submission for you and lets go of the one you have"
                      className={cx(
                        itemClass,
                        'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50 disabled:cursor-not-allowed',
                      )}
                    >
                      {text}
                    </button>
                  )}
                </li>
              );
            })}
            {more > 0 && (
              <li className="grid shrink-0 place-items-center px-3 text-sm">
                <Link to={queue} className="text-indigo-700 hover:underline">
                  {more} more
                </Link>
              </li>
            )}
          </ol>
        </Form>
      )}
    </section>
  );
}
