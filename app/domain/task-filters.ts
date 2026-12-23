import { z } from 'zod';

import { readRunFilter, writeRunFilter, type RunFilter } from './model-run-slices';
import { STAGE_KEYS, TASK_STAGES, type TaskStage } from './task-stage';

/**
 * What the task page shows, read from its address and written back: the
 * filters, the sort, the columns and whether it is a table, a board or a
 * gallery. This is the one reader. The page, the
 * saved views (which keep the address, not a structure of their own), the
 * bulk actions and the download all go through it, so "everything the filter
 * finds" means the same thing everywhere.
 *
 * Reading never fails: whatever is not a filter is dropped, and `write` gives
 * the address of what is left. `write(read(x))` is stable. Nothing here
 * builds SQL; `models/task-query.server.ts` does, with every value bound.
 */

export const TASK_STATUSES = ['OPEN', 'ADJUDICATION', 'COMPLETE'] as const;
export const REVIEW_STATUSES = [
  'PENDING',
  'APPROVED',
  'SENT_BACK',
  'FIXED',
  'NOT_REQUIRED',
] as const;
/** what a task is for: labels, checking annotators, or the qualification test */
export const TASK_PURPOSES = ['regular', 'gold', 'retired', 'qualification'] as const;
export const PURPOSE_LABELS: Record<TaskPurpose, string> = {
  regular: 'Regular',
  gold: 'Gold',
  retired: 'Gold, retired',
  qualification: 'Qualification test',
};
/** which day `from` and `to` are about */
export const DATE_FIELDS = ['changed', 'imported', 'submitted', 'completed'] as const;
export const DATE_LABELS: Record<DateField, string> = {
  changed: 'Last change',
  imported: 'Imported',
  submitted: 'Answered',
  completed: 'Completed',
};
export const FIELD_OPS = ['contains', 'is', 'not', 'empty', 'filled'] as const;
export const FIELD_OP_LABELS: Record<FieldOp, string> = {
  contains: 'contains',
  is: 'is exactly',
  not: 'is not',
  empty: 'is empty',
  filled: 'is filled in',
};

export type TaskPurpose = (typeof TASK_PURPOSES)[number];
export type DateField = (typeof DATE_FIELDS)[number];
export type FieldOp = (typeof FIELD_OPS)[number];
/** a condition on a field of the imported row; `empty` and `filled` take no value */
export type FieldFilter = { field: string; op: FieldOp; value: string };

export type TaskFilter = {
  /** external id, main field, the reference of a claim, or `#12` for a task number */
  q: string;
  batches: string[];
  status: Array<(typeof TASK_STATUSES)[number]>;
  /** what the task waits for; gold tasks and test questions are at no stage */
  stages: TaskStage[];
  purpose: TaskPurpose[];
  /** a submission in one of these states; with `annotators` or `submitted` days, the same submission */
  review: Array<(typeof REVIEW_STATUSES)[number]>;
  /** who answered the task or is working on it */
  annotators: string[];
  /** a label, entity type, box label or preference in the result (the consensus) */
  labels: string[];
  /** agreement in whole percent, both ends included */
  agreementMin: number | null;
  agreementMax: number | null;
  dateField: DateField;
  /** UTC days, both included */
  from: string | null;
  to: string | null;
  fields: FieldFilter[];
  /** the tasks behind a number of a model run; for managers alone (`viewWithoutModels`) */
  run: RunFilter | null;
};

export const SORT_KEYS = ['position', 'id', 'status', 'agreement', 'completed', 'changed'] as const;
export type SortKey = (typeof SORT_KEYS)[number];
export type TaskSort = { key: SortKey; desc: boolean };

export const SORT_LABELS: Record<SortKey, string> = {
  position: 'Task number',
  id: 'External id',
  status: 'Status',
  agreement: 'Agreement',
  completed: 'Completed',
  changed: 'Last change',
};

/** The columns about the task itself. The fields of the row are `data.<name>`. */
export const STATE_COLUMNS = {
  id: 'External id',
  task: 'Task',
  batch: 'Batch',
  status: 'Status',
  stage: 'Stage',
  answers: 'Answers',
  review: 'Review',
  annotators: 'Annotators',
  reviewers: 'Reviewers',
  result: 'Result',
  agreement: 'Agreement',
  completed: 'Completed',
  changed: 'Last change',
} as const;
export type StateColumn = keyof typeof STATE_COLUMNS;
/** a key of `STATE_COLUMNS`, or `data.` and the name of a field of the row */
export type ColumnKey = string;

export const DEFAULT_COLUMNS: readonly ColumnKey[] = [
  'task',
  'batch',
  'status',
  'answers',
  'agreement',
  'reviewers',
  'changed',
];
export const DEFAULT_SORT: TaskSort = { key: 'position', desc: false };

/** The ways to show the tasks, all of them with the same filters. */
export const TASK_DISPLAYS = { table: 'Table', board: 'Board', gallery: 'Gallery' } as const;
export type TaskDisplay = keyof typeof TASK_DISPLAYS;
export const DEFAULT_DISPLAY: TaskDisplay = 'table';

export type TaskView = {
  /** `show` in the address, since `view` names a saved view there */
  show: TaskDisplay;
  filter: TaskFilter;
  sort: TaskSort;
  columns: ColumnKey[];
};

const MAX_VALUES = 50;
const MAX_ID = 64;
export const MAX_FIELD_FILTERS = 5;
export const MAX_COLUMNS = 20;
const MAX_FIELD_NAME = 200;
const MAX_TEXT = 200;

/** Text for the database: PostgreSQL refuses a zero byte, whatever it is in. */
const text = (max: number) =>
  z
    .string()
    .transform((s) => s.replaceAll('\0', '').slice(0, max))
    .catch('');

/** The entries that fit, each once; the rest is dropped and not an error. */
function listOf<T extends string>(item: z.ZodType<T>, max = MAX_VALUES) {
  return z.array(z.unknown()).transform((values) => {
    const kept = values.flatMap((value) => {
      const parsed = item.safeParse(value);
      return parsed.success ? [parsed.data] : [];
    });
    return [...new Set(kept)].slice(0, max);
  });
}

const id = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(MAX_ID);
const percent = z
  .string()
  .regex(/^\s*\d{1,3}\s*$/)
  .transform(Number)
  .pipe(z.number().min(0).max(100))
  .nullable()
  .catch(null);
/** A day that exists, in years PostgreSQL and `Date` agree about. */
const day = z
  .string()
  .regex(/^(19[7-9]|2\d\d)\d-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  })
  .nullable()
  .catch(null);
const fieldName = z
  .string()
  .min(1)
  .max(MAX_FIELD_NAME)
  .refine((s) => !s.includes('\0'));

const column = z.string().refine((key) => {
  if (Object.hasOwn(STATE_COLUMNS, key)) return true;
  return key.startsWith('data.') && fieldName.safeParse(key.slice(5)).success;
});

const runFilter = z.string().nullable().transform(readRunFilter);

const filterSchema = z.object({
  q: text(MAX_TEXT).transform((s) => s.trim()),
  batches: listOf(id),
  status: listOf(z.enum(TASK_STATUSES)),
  stages: listOf(z.enum(STAGE_KEYS)),
  purpose: listOf(z.enum(TASK_PURPOSES)),
  review: listOf(z.enum(REVIEW_STATUSES)),
  annotators: listOf(id),
  // label names and the ids of a tree have at most 64 characters (`task-schema.ts`)
  labels: listOf(
    z
      .string()
      .min(1)
      .max(64)
      .refine((s) => !s.includes('\0')),
  ),
  agreementMin: percent,
  agreementMax: percent,
  dateField: z.enum(DATE_FIELDS).catch('changed'),
  from: day,
  to: day,
  fields: z
    .array(z.object({ field: z.unknown(), op: z.unknown(), value: z.unknown() }))
    .transform((rows) => {
      const kept: FieldFilter[] = [];
      for (const row of rows) {
        const field = fieldName.safeParse(row.field);
        const op = z.enum(FIELD_OPS).safeParse(row.op);
        if (!field.success || !op.success) continue;
        const bare = op.data === 'empty' || op.data === 'filled';
        const value = bare ? '' : text(MAX_TEXT).parse(row.value);
        // a row of the form that was never filled in
        if (!bare && value.trim() === '') continue;
        kept.push({ field: field.data, op: op.data, value });
      }
      return kept.slice(0, MAX_FIELD_FILTERS);
    }),
  run: runFilter,
});

/** Puts a range the right way round when both ends are there. */
function ordered<T extends string | number>(a: T | null, b: T | null): [T | null, T | null] {
  return a !== null && b !== null && a > b ? [b, a] : [a, b];
}

/** Reads a view from an address (or from a form's fields). */
export function readTaskView(params: URLSearchParams): TaskView {
  const names = params.getAll('field');
  const ops = params.getAll('op');
  const values = params.getAll('value');
  const filter: TaskFilter = filterSchema.parse({
    q: params.get('q') ?? '',
    batches: params.getAll('batch'),
    status: params.getAll('status'),
    stages: params.getAll('stage'),
    purpose: params.getAll('purpose'),
    review: params.getAll('review'),
    annotators: params.getAll('annotator'),
    labels: params.getAll('label'),
    agreementMin: params.get('min'),
    agreementMax: params.get('max'),
    dateField: params.get('date') ?? 'changed',
    from: params.get('from'),
    to: params.get('to'),
    fields: names.map((field, i) => ({ field, op: ops[i], value: values[i] ?? '' })),
    run: params.get('run'),
  });
  [filter.agreementMin, filter.agreementMax] = ordered(filter.agreementMin, filter.agreementMax);
  [filter.from, filter.to] = ordered(filter.from, filter.to);
  // which day is meant says nothing without a day
  if (!filter.from && !filter.to) filter.dateField = 'changed';

  const sortKey = z.enum(SORT_KEYS).safeParse(params.get('sort'));
  const sort: TaskSort = {
    key: sortKey.success ? sortKey.data : DEFAULT_SORT.key,
    desc: params.get('dir') === 'desc',
  };
  const columns = listOf(column, MAX_COLUMNS).parse(params.getAll('col'));
  const show = params.get('show') ?? '';
  return {
    show: Object.hasOwn(TASK_DISPLAYS, show) ? (show as TaskDisplay) : DEFAULT_DISPLAY,
    filter,
    sort,
    columns: columns.length ? columns : [...DEFAULT_COLUMNS],
  };
}

function writeFilter(params: URLSearchParams, filter: TaskFilter) {
  if (filter.q) params.set('q', filter.q);
  for (const [name, list] of [
    ['batch', filter.batches],
    ['status', filter.status],
    ['stage', filter.stages],
    ['purpose', filter.purpose],
    ['review', filter.review],
    ['annotator', filter.annotators],
    ['label', filter.labels],
  ] as const) {
    for (const value of list) params.append(name, value);
  }
  if (filter.agreementMin !== null) params.set('min', String(filter.agreementMin));
  if (filter.agreementMax !== null) params.set('max', String(filter.agreementMax));
  if (filter.from || filter.to) {
    if (filter.dateField !== 'changed') params.set('date', filter.dateField);
    if (filter.from) params.set('from', filter.from);
    if (filter.to) params.set('to', filter.to);
  }
  // three lists side by side, as a plain form sends its rows
  for (const { field, op, value } of filter.fields) {
    params.append('field', field);
    params.append('op', op);
    params.append('value', value);
  }
  if (filter.run) params.set('run', writeRunFilter(filter.run));
}

/** The filters alone: what a bulk action and the download are about. */
export function filterParams(filter: TaskFilter): URLSearchParams {
  const params = new URLSearchParams();
  writeFilter(params, filter);
  return params;
}

/** The shortest address of a view: what is as usual is left out. */
export function writeTaskView(view: TaskView): URLSearchParams {
  const params = filterParams(view.filter);
  if (view.show !== DEFAULT_DISPLAY) params.set('show', view.show);
  if (view.sort.key !== DEFAULT_SORT.key) params.set('sort', view.sort.key);
  if (view.sort.desc) params.set('dir', 'desc');
  if (view.columns.join('\0') !== DEFAULT_COLUMNS.join('\0')) {
    for (const key of view.columns) params.append('col', key);
  }
  return params;
}

export function isFiltered(filter: TaskFilter): boolean {
  return filterParams(filter).size > 0;
}

/** An address in its shortest form, for comparing views and for storing one. */
export function canonicalQuery(query: string): string {
  return writeTaskView(readTaskView(new URLSearchParams(query))).toString();
}

// Selections ------------------------------------------------------------------

/** The tasks an action is about: those that were picked, or all that a filter finds. */
export type TaskSelection =
  { kind: 'picked'; ids: string[] } | { kind: 'filter'; filter: TaskFilter };

/** Tasks that can be picked by hand at once. They travel in the address of a download. */
export const MAX_PICKED = 200;

/** Reads a selection that `selectionParams` wrote; null when there is none or nothing is picked. */
export function readSelection(params: URLSearchParams): TaskSelection | null {
  const kind = params.get('select');
  if (kind === 'filter') return { kind, filter: readTaskView(params).filter };
  if (kind !== 'picked') return null;
  const ids = listOf(id, MAX_PICKED).parse(params.getAll('task'));
  return ids.length ? { kind, ids } : null;
}

export function selectionParams(selection: TaskSelection): URLSearchParams {
  const params =
    selection.kind === 'filter' ? filterParams(selection.filter) : new URLSearchParams();
  params.set('select', selection.kind);
  if (selection.kind === 'picked') {
    for (const taskId of selection.ids) params.append('task', taskId);
  }
  return params;
}

// Saved views -------------------------------------------------------------------

export const MAX_VIEW_NAME = 60;

export function parseViewName(
  raw: unknown,
): { ok: true; name: string } | { ok: false; error: string } {
  const name = String(raw ?? '')
    .replaceAll('\0', '')
    .trim();
  if (!name) return { ok: false, error: 'Give the view a name.' };
  if (name.length > MAX_VIEW_NAME) {
    return { ok: false, error: `Keep the name under ${MAX_VIEW_NAME} characters.` };
  }
  return { ok: true, name };
}

/**
 * Who may change or delete a saved view. A private one belongs to its owner
 * and nobody else, admins included, sees it. A shared one belongs to the
 * project: every manager may change it, and its owner only while they are one.
 */
export function mayChangeView(view: { mine: boolean; shared: boolean }, manages: boolean): boolean {
  return view.shared ? manages : view.mine;
}

// Pages ---------------------------------------------------------------------

/**
 * A place in the sorted list: the sort value of a task, its number and its
 * id. A page starts after it (or ends before it), so tasks that come or go
 * meanwhile never make a page skip or repeat others, and page 700 costs what
 * page 2 costs.
 */
export type TaskCursor = { key: string | number | null; position: number; id: string };

const MAX_INT = 2 ** 31 - 1;
const position = z.number().int().min(-MAX_INT).max(MAX_INT);
const instant = z.iso.datetime().refine((s) => day.parse(s.slice(0, 10)) !== null);
const CURSOR_KEYS: Record<SortKey, z.ZodType<string | number | null>> = {
  position,
  id: z
    .string()
    .refine((s) => !s.includes('\0'))
    .nullable(),
  status: z.enum(TASK_STATUSES),
  agreement: z.number().nullable(),
  completed: instant.nullable(),
  changed: instant,
};

export function writeCursor(sort: TaskSort, cursor: TaskCursor): string {
  return JSON.stringify([sort.key, cursor.key, cursor.position, cursor.id]);
}

/** Reads a cursor of this sort. One of another sort, or no cursor at all, is null: the first page. */
export function readCursor(sort: TaskSort, raw: string | null): TaskCursor | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = z
    .tuple([z.literal(sort.key), CURSOR_KEYS[sort.key], position, id])
    .safeParse(value);
  if (!parsed.success) return null;
  return { key: parsed.data[1], position: parsed.data[2], id: parsed.data[3] };
}

/** The task number in `#12`, or null when the search is for something else. */
export function taskNumber(q: string): number | null {
  const match = /^#(\d{1,10})$/.exec(q.trim());
  const n = match ? Number(match[1]) : null;
  return n !== null && n <= MAX_INT ? n : null;
}

/** Task numbers as ranges for the audit trail: `#1–#40, #52`. */
export function numberRanges(numbers: number[], max = 40): string {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const ranges: string[] = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    ranges.push(j === i ? `#${sorted[i]}` : `#${sorted[i]}–#${sorted[j]}`);
    i = j + 1;
  }
  if (ranges.length <= max) return ranges.join(', ');
  return `${ranges.slice(0, max).join(', ')} and ${ranges.length - max} more ranges`;
}

// In words --------------------------------------------------------------------

/** One condition in words, with the filter as it is without it. */
export type FilterPart = { label: string; without: TaskFilter };

/** The conditions one by one, for the list above the table. `names` turns ids into names. */
export function filterParts(
  filter: TaskFilter,
  names: {
    batch: (id: string) => string;
    annotator: (id: string) => string;
    status: (status: TaskFilter['status'][number]) => string;
    review: (status: TaskFilter['review'][number]) => string;
    /** a slice of a model run (`runFilterWords` in models/model-runs.server.ts) */
    run: string | null;
    /** the path of a label, for a project whose labels are a tree */
    label?: (id: string) => string;
  },
): FilterPart[] {
  const parts: FilterPart[] = [];
  const add = (label: string, change: Partial<TaskFilter>) =>
    parts.push({ label, without: { ...filter, ...change } });
  const or = (list: string[]) => list.join(' or ');
  if (filter.q) add(`Search: “${filter.q}”`, { q: '' });
  if (filter.batches.length) add(`Batch: ${or(filter.batches.map(names.batch))}`, { batches: [] });
  if (filter.status.length) add(`Status: ${or(filter.status.map(names.status))}`, { status: [] });
  if (filter.stages.length) {
    add(`Stage: ${or(filter.stages.map((s) => TASK_STAGES[s].label))}`, { stages: [] });
  }
  if (filter.purpose.length) {
    add(`Kind: ${or(filter.purpose.map((p) => PURPOSE_LABELS[p]))}`, { purpose: [] });
  }
  if (filter.review.length) add(`Review: ${or(filter.review.map(names.review))}`, { review: [] });
  if (filter.annotators.length) {
    add(`Annotator: ${or(filter.annotators.map(names.annotator))}`, { annotators: [] });
  }
  if (filter.labels.length) {
    const labels = names.label ? filter.labels.map(names.label) : filter.labels;
    add(`Result has: ${or(labels)}`, { labels: [] });
  }
  const { agreementMin: min, agreementMax: max } = filter;
  if (min !== null || max !== null) {
    const range =
      min === null ? `up to ${max}%` : max === null ? `${min}% or more` : `${min}% to ${max}%`;
    add(`Agreement: ${range}`, { agreementMin: null, agreementMax: null });
  }
  if (filter.from || filter.to) {
    const range = !filter.from
      ? `until ${filter.to}`
      : !filter.to
        ? `since ${filter.from}`
        : filter.from === filter.to
          ? `on ${filter.from}`
          : `${filter.from} to ${filter.to}`;
    add(`${DATE_LABELS[filter.dateField]}: ${range}`, { from: null, to: null });
  }
  filter.fields.forEach((f, i) => {
    const value = f.op === 'empty' || f.op === 'filled' ? '' : ` “${f.value}”`;
    add(`${f.field} ${FIELD_OP_LABELS[f.op]}${value}`, {
      fields: filter.fields.filter((_, j) => j !== i),
    });
  });
  if (filter.run) add(names.run ?? 'Compared with a model', { run: null });
  return parts;
}
