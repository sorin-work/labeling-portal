import { joinNames } from './audience';
import { DEFAULT_COLUMNS, type TaskView } from './task-filters';
import { MAX_RESPONSES, MIN_RESPONSES } from './ranking-schema';
import { shownFields, type TaskSchema } from './task-schema';

/**
 * The columns of an imported row that say which model wrote each side of a
 * comparison: `a` and `b`, or each response of a ranking by its own column. They are named in the project's settings and are there for the
 * results. Whoever judges the work never gets them: someone who knows which
 * model wrote an answer judges the model and not the answer. `withoutModels`
 * is the one place that takes them out of a row, and everything that shows a
 * row to such a person calls it before the row leaves the server.
 */
export type ModelColumns = Record<string, string>;

export const MAX_COLUMN_NAME = 100;

/** One of the answers of a task that are judged against each other. */
export type Side = {
  /** what `ModelColumns` calls it */
  key: string;
  /** the column with the answer itself */
  field: string;
  /** as the settings and the import page name it */
  name: string;
};

/** What is compared in the tasks of this kind, or null when nothing is. */
export function comparedSides(schema: TaskSchema): Side[] | null {
  switch (schema.kind) {
    case 'pairwise':
      return [
        { key: 'a', field: schema.responseAField, name: 'response A' },
        { key: 'b', field: schema.responseBField, name: 'response B' },
      ];
    case 'text_classification':
    case 'image_classification':
    case 'ner':
    case 'bbox':
    case 'form':
    case 'conversation':
      return null;
    // everyone sees an order of their own, so a letter would say nothing here
    case 'ranking':
      return schema.responseFields.map((field) => ({ key: field, field, name: field }));
  }
}

/** The columns for a sentence: `model_a and model_b`. */
export const listColumns = (columns: ModelColumns): string => joinNames(Object.values(columns));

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

/** The names from anywhere, a template file for one. Whether the project can use them is `columnsProblem`. */
export function readColumns(value: unknown): Read<ModelColumns> {
  const given = typeof value === 'object' && value !== null ? Object.entries(value) : [];
  if (
    given.length < MIN_RESPONSES ||
    given.length > MAX_RESPONSES ||
    !given.every((entry): entry is [string, string] => typeof entry[1] === 'string')
  ) {
    return { ok: false, error: 'must have a column for each side that is compared' };
  }
  const columns = Object.fromEntries(given.map(([side, name]) => [side, name.trim()]));
  const names = Object.values(columns);
  if (names.includes('')) return { ok: false, error: 'needs a column for every side' };
  for (const name of names) {
    const problem = nameProblem(name);
    if (problem) return { ok: false, error: problem };
  }
  if (new Set(names.map(plain)).size < names.length) {
    return { ok: false, error: 'needs a different column for each side' };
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
  return columns !== null && Object.values(columns).some((name) => plain(name) === plain(field));
}

/** Why a project with this schema cannot have these columns, or null. */
export function columnsProblem(columns: ModelColumns, schema: TaskSchema): string | null {
  const sides = comparedSides(schema);
  if (!sides) return 'only work that compares answers has them';
  const without = sides.find(({ key }) => !Object.hasOwn(columns, key));
  if (without) return `there is none for ${without.name}`;
  if (Object.keys(columns).length > sides.length) return 'one is for a response that is not there';
  const shown = shownFields(schema).find((field) => isModelColumn(columns, field));
  return shown === undefined ? null : `the task page shows ${shown}`;
}

/** By the key of the side. */
export type ColumnErrors = Record<string, string | undefined>;

/** The name of the input for a side in the settings form. */
export const columnInput = (side: string) =>
  side === 'a' || side === 'b' ? `model${side.toUpperCase()}` : `model.${side}`;

/** Reads the settings form. All fields empty takes the setting away. */
export function parseColumnsForm(
  form: FormData,
  schema: TaskSchema,
): { ok: true; value: ModelColumns | null } | { ok: false; errors: ColumnErrors } {
  const keys = (comparedSides(schema) ?? []).map(({ key }) => key);
  const columns: ModelColumns = Object.fromEntries(
    keys.map((key) => [key, String(form.get(columnInput(key)) ?? '').trim()]),
  );
  if (keys.every((key) => columns[key] === '')) return { ok: true, value: null };
  const errors: ColumnErrors = {};
  keys.forEach((key, i) => {
    const name = columns[key];
    if (!name) {
      errors[key] =
        keys.length === 2
          ? 'Name both columns, or leave both empty'
          : 'Name every column, or leave all of them empty';
    } else if (nameProblem(name)) errors[key] = nameProblem(name)!;
    else if (shownFields(schema).some((shown) => plain(shown) === plain(name))) {
      errors[key] = 'Annotators read this column on the task page, so it cannot be hidden';
    } else if (keys.slice(0, i).some((other) => plain(columns[other]) === plain(name))) {
      errors[key] = 'Each side needs a column of its own';
    }
  });
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value: columns };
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

/**
 * The rows of an import that do not say which model wrote a side. With the
 * schema, a response the row does not have needs no name.
 */
export function countUnnamed(
  columns: ModelColumns,
  rows: ReadonlyArray<{ data: Record<string, unknown>; gold?: unknown }>,
  schema?: TaskSchema,
): number {
  const sides = schema ? comparedSides(schema) : null;
  return rows.filter(({ data, gold }) => {
    if (gold !== undefined) return false;
    return Object.entries(modelsOf(columns, data)).some(([side, model]) => {
      const field = sides?.find(({ key }) => key === side)?.field;
      const there = field === undefined || String(data[field] ?? '').trim() !== '';
      return model === null && there;
    });
  }).length;
}

/** The models of a row, by side; null where the row does not say. */
export function modelsOf(
  columns: ModelColumns,
  data: Record<string, unknown>,
): Record<string, string | null> {
  const name = (field: string) => {
    const value = data[field];
    const text = value == null || typeof value === 'object' ? '' : String(value).trim();
    return text === '' ? null : text;
  };
  return Object.fromEntries(Object.entries(columns).map(([side, field]) => [side, name(field)]));
}
