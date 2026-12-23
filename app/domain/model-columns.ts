import { DEFAULT_COLUMNS, type TaskView } from './task-filters';
import { requiredFields, type PairwiseSchema, type TaskSchema } from './task-schema';

/**
 * The columns of an imported row that say which model wrote each side of a
 * comparison. They are named in the project's settings and are there for the
 * results. Whoever judges the work never gets them: someone who knows which
 * model wrote an answer judges the model and not the answer. `withoutModels`
 * is the one place that takes them out of a row, and everything that shows a
 * row to such a person calls it before the row leaves the server.
 */
export type ModelColumns = {
  /** the column with the model behind response A */
  a: string;
  /** and behind response B */
  b: string;
};

export const MAX_COLUMN_NAME = 100;

/** The schema of a kind whose tasks have two sides to choose from, or null. */
export function comparedSides(schema: TaskSchema): PairwiseSchema | null {
  switch (schema.kind) {
    case 'pairwise':
      return schema;
    case 'text_classification':
    case 'image_classification':
    case 'ner':
    case 'bbox':
    case 'form':
    case 'conversation':
      return null;
  }
}

/** `Model_A ` in a file is taken for `model_a`: a slip in a heading must not show the names. */
const plain = (name: string) => name.trim().toLowerCase();

type Read<T> = { ok: true; value: T } | { ok: false; error: string };

function nameProblem(name: string): string | null {
  if (name.length > MAX_COLUMN_NAME)
    return `Column names have at most ${MAX_COLUMN_NAME} characters`;
  if (name.startsWith('_')) return 'Columns that start with _ are not kept by the import';
  if (plain(name) === 'id') return 'The id column cannot say which model it was';
  return null;
}

/** The two names from anywhere, a template file for one. Whether the project can use them is `columnsProblem`. */
export function readColumns(value: unknown): Read<ModelColumns> {
  const { a, b } = (value ?? {}) as Record<string, unknown>;
  if (typeof a !== 'string' || typeof b !== 'string') {
    return { ok: false, error: 'must have a column for a and one for b' };
  }
  const columns = { a: a.trim(), b: b.trim() };
  if (!columns.a || !columns.b) return { ok: false, error: 'needs both columns' };
  const problem = nameProblem(columns.a) ?? nameProblem(columns.b);
  if (problem) return { ok: false, error: problem };
  if (plain(columns.a) === plain(columns.b)) {
    return { ok: false, error: 'needs two different columns' };
  }
  return { ok: true, value: columns };
}

/** The columns as `Project.modelColumns` keeps them; null when none are named. */
export function savedColumns(project: { modelColumns: unknown }): ModelColumns | null {
  if (project.modelColumns === null) return null;
  const read = readColumns(project.modelColumns);
  return read.ok ? read.value : null;
}

export function isModelColumn(columns: ModelColumns | null, field: string): boolean {
  if (!columns) return false;
  const name = plain(field);
  return name === plain(columns.a) || name === plain(columns.b);
}

/** Why a project with this schema cannot have these columns, or null. */
export function columnsProblem(columns: ModelColumns, schema: TaskSchema): string | null {
  if (!comparedSides(schema)) return 'only a comparison of two answers has them';
  const shown = requiredFields(schema).find((field) => isModelColumn(columns, field));
  return shown === undefined ? null : `the task page shows ${shown}`;
}

export type ColumnErrors = { a?: string; b?: string };

/** Reads the settings form. Both fields empty takes the setting away. */
export function parseColumnsForm(
  form: FormData,
  schema: TaskSchema,
): { ok: true; value: ModelColumns | null } | { ok: false; errors: ColumnErrors } {
  const field = (name: string) => String(form.get(name) ?? '').trim();
  const columns = { a: field('modelA'), b: field('modelB') };
  if (!columns.a && !columns.b) return { ok: true, value: null };
  const errors: ColumnErrors = {};
  for (const side of ['a', 'b'] as const) {
    const name = columns[side];
    const problem = !name
      ? 'Name both columns, or leave both empty'
      : (nameProblem(name) ??
        (requiredFields(schema).some((shown) => plain(shown) === plain(name))
          ? 'Annotators read this column on the task page, so it cannot be hidden'
          : null));
    if (problem) errors[side] = problem;
  }
  if (!errors.a && !errors.b && plain(columns.a) === plain(columns.b)) {
    errors.b = 'Each side needs a column of its own';
  }
  return errors.a || errors.b ? { ok: false, errors } : { ok: true, value: columns };
}

/** A row without the columns that name the models. */
export function withoutModels(
  project: { modelColumns: unknown },
  data: unknown,
): Record<string, unknown> {
  const row = (data ?? {}) as Record<string, unknown>;
  const columns = savedColumns(project);
  if (!columns) return row;
  return Object.fromEntries(
    Object.entries(row).filter(([field]) => !isModelColumn(columns, field)),
  );
}

/**
 * A view of the task table for someone who may not see the columns: neither
 * as a column nor as a condition, since the tasks a condition finds tell what
 * the row says. What a model run found (`filter.run`) is not for them either:
 * it says what a model answered to work they still judge.
 */
export function viewWithoutModels(project: { modelColumns: unknown }, asked: TaskView): TaskView {
  const view = { ...asked, filter: { ...asked.filter, run: null } };
  const hidden = savedColumns(project);
  if (!hidden) return view;
  const columns = view.columns.filter(
    (key) => !key.startsWith('data.') || !isModelColumn(hidden, key.slice(5)),
  );
  return {
    ...view,
    columns: columns.length > 0 ? columns : [...DEFAULT_COLUMNS],
    filter: {
      ...view.filter,
      fields: view.filter.fields.filter(({ field }) => !isModelColumn(hidden, field)),
    },
  };
}

/** The rows of an import that do not say which model wrote one side or the other. */
export function countUnnamed(
  columns: ModelColumns,
  rows: ReadonlyArray<{ data: Record<string, unknown>; gold?: unknown }>,
): number {
  return rows.filter((row) => {
    const { a, b } = modelsOf(columns, row.data);
    return row.gold === undefined && (a === null || b === null);
  }).length;
}

/** The models of a row, by side; null where the row does not say. */
export function modelsOf(
  columns: ModelColumns,
  data: Record<string, unknown>,
): { a: string | null; b: string | null } {
  const name = (field: string) => {
    const value = data[field];
    const text = value == null || typeof value === 'object' ? '' : String(value).trim();
    return text === '' ? null : text;
  };
  return { a: name(columns.a), b: name(columns.b) };
}
