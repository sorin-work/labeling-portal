import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Form, Link, useNavigate } from 'react-router';

import { Button, Input } from '~/components/ui';
import {
  DATE_FIELDS,
  DATE_LABELS,
  FIELD_OP_LABELS,
  FIELD_OPS,
  filterParts,
  MAX_COLUMNS,
  MAX_FIELD_FILTERS,
  PURPOSE_LABELS,
  readTaskView,
  REVIEW_STATUSES,
  SORT_KEYS,
  SORT_LABELS,
  STATE_COLUMNS,
  TASK_PURPOSES,
  TASK_STATUSES,
  writeTaskView,
  type TaskDisplay,
  type TaskView,
} from '~/domain/task-filters';
import { STAGE_KEYS, TASK_STAGES } from '~/domain/task-stage';
import { writeRunFilter } from '~/domain/model-run-slices';
import { REVIEW_BADGES, TASK_STATUS_BADGES } from '~/lib/format';

import { DisplaySwitch } from './display-switch';

type Option = { value: string; label: string };

/** A group of checkboxes. What is chosen but not on offer any more is listed too, or applying would drop it. */
function Checks({
  legend,
  name,
  options,
  chosen,
  search = false,
}: {
  legend: string;
  name: string;
  options: Option[];
  chosen: string[];
  /** a field that narrows down a list of hundreds */
  search?: boolean;
}) {
  const [query, setQuery] = useState('');
  const words = query
    .toLowerCase()
    .split(/[\s>]+/)
    .filter(Boolean);
  const listed = (label: string) => words.every((word) => label.toLowerCase().includes(word));
  const known = new Set(options.map((o) => o.value));
  const gone = chosen.filter((value) => !known.has(value));
  const all = [...options, ...gone.map((value) => ({ value, label: `${value} (not here)` }))];
  if (all.length === 0) return null;
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1 text-xs font-medium text-slate-600">{legend}</legend>
      {search && (
        <Input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={`Find in “${legend}”`}
          placeholder="Find"
          className="mb-1 py-1"
        />
      )}
      <div className="max-h-40 space-y-1 overflow-y-auto">
        {/* what is not listed is hidden and not taken out, so that it stays ticked */}
        {all.map((option) => (
          <label
            key={option.value}
            hidden={!listed(option.label)}
            className="flex items-start gap-2 text-sm [&[hidden]]:hidden"
          >
            <input
              type="checkbox"
              name={name}
              value={option.value}
              defaultChecked={chosen.includes(option.value)}
              className="mt-1"
            />
            <span className="min-w-0 break-words">{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const selectClass =
  'block w-full rounded-md border-0 py-2 pl-2 pr-8 text-sm shadow-sm ring-1 ring-slate-300';

function FieldConditions({ view, fields }: { view: TaskView; fields: string[] }) {
  const { filter } = view;
  const [rows, setRows] = useState(Math.min(MAX_FIELD_FILTERS, filter.fields.length + 1));
  return (
    <fieldset className="min-w-0 sm:col-span-2 lg:col-span-4">
      <legend className="mb-1 text-xs font-medium text-slate-600">
        Fields of the imported row (all have to hold)
      </legend>
      <div className="space-y-2">
        {Array.from({ length: rows }, (_, i) => {
          const row = filter.fields[i];
          return (
            <div key={i} className="grid gap-2 sm:grid-cols-[1fr_10rem_2fr]">
              <select
                name="field"
                defaultValue={row?.field ?? ''}
                aria-label={`Field of condition ${i + 1}`}
                className={selectClass}
              >
                <option value="">No condition</option>
                {fields.map((field) => (
                  <option key={field} value={field}>
                    {field}
                  </option>
                ))}
              </select>
              <select
                name="op"
                defaultValue={row?.op ?? 'contains'}
                aria-label={`Comparison of condition ${i + 1}`}
                className={selectClass}
              >
                {FIELD_OPS.map((op) => (
                  <option key={op} value={op}>
                    {FIELD_OP_LABELS[op]}
                  </option>
                ))}
              </select>
              <Input
                name="value"
                defaultValue={row?.value ?? ''}
                maxLength={200}
                aria-label={`Value of condition ${i + 1}`}
              />
            </div>
          );
        })}
      </div>
      {rows < MAX_FIELD_FILTERS && (
        <button
          type="button"
          onClick={() => setRows(rows + 1)}
          className="mt-2 text-sm text-indigo-700 hover:underline"
        >
          Add a condition
        </button>
      )}
    </fieldset>
  );
}

/**
 * Search, filters and columns, next to the switch between table, board and
 * gallery: one form that writes the address. Its fields
 * have the names the address uses, so what is sent is read by the same
 * reader as a link, and the address then comes out in its shortest form.
 */
export function TaskFilters({
  view,
  viewId,
  batches,
  annotators,
  labels,
  run,
  labelPaths = null,
  fields,
  displays,
  href,
}: {
  view: TaskView;
  /** the saved view the address came from; it stays named while its filters are changed */
  viewId: string | null;
  batches: Array<{ id: string; name: string }>;
  annotators: Array<{ id: string; name: string }>;
  labels: string[];
  /** the slice of a model run in the filter, in words */
  run: string | null;
  /** labels in a tree: the path of each, by its id */
  labelPaths?: Record<string, string> | null;
  fields: string[];
  /** the ways this project's tasks can be shown */
  displays: TaskDisplay[];
  href: (change: Partial<TaskView>) => string;
}) {
  const navigate = useNavigate();
  const ids = useId();
  const [open, setOpen] = useState<'filters' | 'columns' | null>(null);
  const { show, filter, sort, columns } = view;
  const nameIn = (list: Array<{ id: string; name: string }>) => (id: string) =>
    list.find((entry) => entry.id === id)?.name ?? 'one that is not in this project';
  const parts = filterParts(filter, {
    batch: nameIn(batches),
    annotator: nameIn(annotators),
    status: (status) => TASK_STATUS_BADGES[status].label,
    review: (status) => REVIEW_BADGES[status].label,
    run,
    label: (id) => labelPaths?.[id] ?? id,
  });

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const params = new URLSearchParams();
    for (const [key, value] of new FormData(event.currentTarget)) {
      if (typeof value === 'string') params.append(key, value);
    }
    const address = writeTaskView(readTaskView(params));
    if (viewId) address.set('view', viewId);
    void navigate(`?${address}`, { preventScrollReset: true });
  };
  const toggle = (panel: 'filters' | 'columns', label: ReactNode) => (
    <Button
      type="button"
      variant="secondary"
      aria-expanded={open === panel}
      aria-controls={`${ids}-${panel}`}
      onClick={() => setOpen(open === panel ? null : panel)}
    >
      {label}
    </Button>
  );
  // the fields start over from the address whenever it changes, whoever changed it
  const address = writeTaskView(view).toString();

  return (
    <div className="mb-3">
      <Form method="get" onSubmit={onSubmit} role="search" aria-label="Tasks">
        {viewId && <input type="hidden" name="view" value={viewId} />}
        <input type="hidden" name="show" value={show} />
        {/* comes from the page of a run and has no field here; its label below takes it off */}
        {filter.run && <input type="hidden" name="run" value={writeRunFilter(filter.run)} />}
        {/* the table is sorted by its headers; the gallery has none, so its form asks */}
        {show !== 'gallery' && (
          <>
            <input type="hidden" name="sort" value={sort.key} />
            {sort.desc && <input type="hidden" name="dir" value="desc" />}
          </>
        )}
        <div className="flex flex-wrap gap-2">
          <div className="min-w-48 flex-1 sm:max-w-sm">
            <Input
              key={address}
              type="search"
              name="q"
              defaultValue={filter.q}
              maxLength={200}
              placeholder="Id, text, reference or #number"
              aria-label="Search tasks"
            />
          </div>
          <Button variant="secondary">Search</Button>
          {toggle('filters', `Filters${parts.length ? ` (${parts.length})` : ''}`)}
          {show === 'table' && toggle('columns', 'Columns')}
          <div className="sm:ml-auto">
            <DisplaySwitch displays={displays} current={show} href={href} />
          </div>
        </div>
        {/* a closed panel is hidden and not gone: its fields belong to the form */}
        <div
          id={`${ids}-filters`}
          hidden={open !== 'filters'}
          className="mt-2 rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200"
        >
          <div key={address} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Checks
              legend="Batch"
              name="batch"
              options={batches.map((b) => ({ value: b.id, label: b.name }))}
              chosen={filter.batches}
            />
            <Checks
              legend="Status"
              name="status"
              options={TASK_STATUSES.map((s) => ({
                value: s,
                label: TASK_STATUS_BADGES[s].label,
              }))}
              chosen={filter.status}
            />
            <Checks
              legend="Stage"
              name="stage"
              options={STAGE_KEYS.map((s) => ({ value: s, label: TASK_STAGES[s].label }))}
              chosen={filter.stages}
            />
            <Checks
              legend="Kind"
              name="purpose"
              options={TASK_PURPOSES.map((p) => ({ value: p, label: PURPOSE_LABELS[p] }))}
              chosen={filter.purpose}
            />
            <Checks
              legend="Has an answer that is"
              name="review"
              options={REVIEW_STATUSES.map((s) => ({ value: s, label: REVIEW_BADGES[s].label }))}
              chosen={filter.review}
            />
            <Checks
              legend="Annotator"
              name="annotator"
              options={annotators.map((a) => ({ value: a.id, label: a.name }))}
              chosen={filter.annotators}
            />
            <Checks
              legend="Result has"
              name="label"
              options={labels.map((l) => ({ value: l, label: labelPaths?.[l] ?? l }))}
              chosen={filter.labels}
              search={labelPaths !== null}
            />
            <fieldset className="min-w-0">
              <legend className="mb-1 text-xs font-medium text-slate-600">Agreement in %</legend>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  name="min"
                  min={0}
                  max={100}
                  defaultValue={filter.agreementMin ?? ''}
                  aria-label="Agreement of at least, in percent"
                />
                <span className="text-sm text-slate-600">to</span>
                <Input
                  type="number"
                  name="max"
                  min={0}
                  max={100}
                  defaultValue={filter.agreementMax ?? ''}
                  aria-label="Agreement of at most, in percent"
                />
              </div>
            </fieldset>
            <fieldset className="min-w-0">
              <legend className="mb-1 text-xs font-medium text-slate-600">Days (UTC)</legend>
              <div className="space-y-2">
                <select
                  name="date"
                  defaultValue={filter.dateField}
                  aria-label="Which day"
                  className={selectClass}
                >
                  {DATE_FIELDS.map((field) => (
                    <option key={field} value={field}>
                      {DATE_LABELS[field]}
                    </option>
                  ))}
                </select>
                <Input type="date" name="from" defaultValue={filter.from ?? ''} aria-label="From" />
                <Input type="date" name="to" defaultValue={filter.to ?? ''} aria-label="To" />
              </div>
            </fieldset>
            {show === 'gallery' && (
              <fieldset className="min-w-0">
                <legend className="mb-1 text-xs font-medium text-slate-600">Order</legend>
                <div className="space-y-2">
                  <select
                    name="sort"
                    defaultValue={sort.key}
                    aria-label="Order by"
                    className={selectClass}
                  >
                    {SORT_KEYS.map((key) => (
                      <option key={key} value={key}>
                        {SORT_LABELS[key]}
                      </option>
                    ))}
                  </select>
                  <select
                    name="dir"
                    defaultValue={sort.desc ? 'desc' : 'asc'}
                    aria-label="Direction"
                    className={selectClass}
                  >
                    <option value="asc">Lowest or earliest first</option>
                    <option value="desc">Highest or latest first</option>
                  </select>
                </div>
              </fieldset>
            )}
            <FieldConditions view={view} fields={fields} />
          </div>
          <div className="mt-4">
            <Button>Apply filters</Button>
          </div>
        </div>
        <div
          id={`${ids}-columns`}
          hidden={open !== 'columns' || show !== 'table'}
          className="mt-2 rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200"
        >
          <div key={address} className="grid gap-4 sm:grid-cols-2">
            <Checks
              legend="About the task"
              name="col"
              options={Object.entries(STATE_COLUMNS).map(([value, label]) => ({ value, label }))}
              chosen={columns.filter((c) => !c.startsWith('data.'))}
            />
            <Checks
              legend="Fields of the imported row"
              name="col"
              options={fields.map((field) => ({ value: `data.${field}`, label: field }))}
              chosen={columns.filter((c) => c.startsWith('data.'))}
            />
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button>Show these columns</Button>
            <span className="text-xs text-slate-500">
              At most {MAX_COLUMNS}. None ticked shows the usual ones.
            </span>
          </div>
        </div>
      </Form>
      {parts.length > 0 && (
        <ul className="mt-2 flex flex-wrap items-center gap-2 text-sm" aria-label="Filters in use">
          {parts.map((part, i) => (
            <li
              key={i}
              className="flex max-w-full items-center gap-1 rounded-full bg-indigo-50 py-0.5 pl-3 pr-1 text-indigo-700"
            >
              <span className="min-w-0 truncate" title={part.label}>
                {part.label}
              </span>
              <Link
                to={href({ filter: part.without })}
                preventScrollReset
                aria-label={`Remove the filter ${part.label}`}
                className="rounded-full px-1.5 hover:bg-indigo-100"
              >
                ×
              </Link>
            </li>
          ))}
          <li>
            <Link
              to={href({ filter: readTaskView(new URLSearchParams()).filter })}
              preventScrollReset
              className="text-indigo-700 hover:underline"
            >
              Clear all filters
            </Link>
          </li>
        </ul>
      )}
    </div>
  );
}
