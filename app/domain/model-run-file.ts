import { parseCsv, sniffDelimiter, unguardFormula } from './csv';
import { decodeUpload, detectFormat, jsonShapeProblem } from './import';
import type { TaskSchema } from './task-schema';
import { sampleRows } from './template';

/**
 * Reading a file with a model's answers. A line names a task and holds one
 * answer, in the forms a `_prediction` of an import takes. Unlike an import,
 * a run takes the lines that are fine: a model that breaks the schema now and
 * then is what one wants to know about, not a reason to refuse the rest. Each
 * line that is not taken is counted with its reason.
 *
 * Here the file becomes lines; which task each one means, and whether its
 * answer passes the schema, is found out in `models/model-runs.server.ts`.
 */

export const MAX_RUN_ROWS = 50_000;
export const MAX_RUN_BYTES = 20 * 1024 * 1024;
/** What an upload may carry: the file, the other fields and the framing of the form. */
export const MAX_RUN_UPLOAD_BYTES = MAX_RUN_BYTES + 64 * 1024;
/** Lines that were not taken are listed up to here; all of them are counted. */
export const MAX_LISTED_PROBLEMS = 200;

/** Names the id of the task itself, which the exports have as `task_id`. */
const TASK_ID_KEY = 'task_id';
/** Names the external id. The first of them that is filled in counts. */
const EXTERNAL_ID_KEYS = ['external_id', '_id', 'id'];
const ANSWER_KEYS = ['_prediction', 'prediction'];

/** Why a line was not taken. The words follow the number of lines. */
export const LINE_REFUSALS = {
  json: 'not readable',
  no_id: 'without the id of a task',
  no_answer: 'without a prediction',
  unknown: 'with an id that no task has',
  several: 'with an id that several tasks have',
  outside: 'about a task that is not among those compared',
  special: 'about a gold task or a test question',
  twice: 'about a task that an earlier line was about',
  invalid: 'with an answer the schema does not allow',
} as const;
export type LineRefusal = keyof typeof LINE_REFUSALS;
export const LINE_REFUSAL_KINDS = Object.keys(LINE_REFUSALS) as LineRefusal[];

export type LineProblem = { line: number; kind: LineRefusal; detail: string };

export type RunLine = {
  line: number;
  /** `task`: the id of a task. `external`: what the import called it, or else the id of a task */
  ref: { by: 'task' | 'external'; id: string };
  answer: unknown;
};

export type RunFile =
  | { ok: true; unit: 'line' | 'item'; lines: RunLine[]; problems: LineProblem[] }
  | { ok: false; error: string };

const isBlank = (value: unknown) =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The id of the task a row is about: text, or a number as some tools write it. */
function refOf(row: Record<string, unknown>): RunLine['ref'] | null {
  const idIn = (key: string) => {
    const value = row[key];
    if (isBlank(value) || !['string', 'number'].includes(typeof value)) return null;
    // PostgreSQL refuses a zero byte in a text
    return String(value).trim().replaceAll('\0', '').slice(0, 1000);
  };
  const task = idIn(TASK_ID_KEY);
  if (task) return { by: 'task', id: task };
  for (const key of EXTERNAL_ID_KEYS) {
    const id = idIn(key);
    if (id) return { by: 'external', id };
  }
  return null;
}

type Row = { line: number; row: Record<string, unknown> | null; problem?: string };

function jsonLines(text: string): Row[] {
  const rows: Row[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    if (!raw.trim() || rows.length > MAX_RUN_ROWS) return;
    const line = index + 1;
    try {
      const value: unknown = JSON.parse(raw);
      rows.push({ line, row: isObject(value) ? value : null, problem: 'It is not a JSON object' });
    } catch {
      rows.push({ line, row: null, problem: 'It is not valid JSON' });
    }
  });
  return rows;
}

function jsonItems(text: string): Row[] | string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return 'The file is not valid JSON.';
  }
  if (!Array.isArray(value)) return 'A JSON file must hold an array of objects, one per answer.';
  return value.slice(0, MAX_RUN_ROWS + 1).map((item: unknown, i) => ({
    line: i + 1,
    row: isObject(item) ? item : null,
    problem: 'It is not a JSON object',
  }));
}

function tableRows(text: string, tabs: boolean): Row[] | string {
  const table = parseCsv(text, tabs ? '\t' : sniffDelimiter(text));
  if (table.openQuoteLine !== null) {
    return `A quoted field starts on line ${table.openQuoteLine} and is never closed.`;
  }
  const { header } = table;
  const twice = header.find((name, i) => header.indexOf(name) !== i);
  if (twice !== undefined) return `The column ${twice} is there twice.`;
  const has = (keys: string[]) => keys.some((key) => header.includes(key));
  if (!has([TASK_ID_KEY, ...EXTERNAL_ID_KEYS])) {
    return 'No column says which task a line is about. Name it id, external_id or task_id.';
  }
  if (!has(ANSWER_KEYS)) return 'No column holds the answers. Name it prediction.';
  return table.rows.slice(0, MAX_RUN_ROWS + 1).map(({ line, values }) => {
    if (values.length !== header.length) {
      const problem = `It has ${values.length} columns and the header ${header.length}`;
      return { line, row: null, problem };
    }
    const row = Object.fromEntries(header.map((key, i) => [key, values[i]]));
    // our own CSV export guards ids that a spreadsheet would run as a formula
    if (row.external_id !== undefined) row.external_id = unguardFormula(row.external_id);
    return { line, row };
  });
}

/** Turns an upload into lines, or says what is wrong with the file as a whole. */
export function readRunFile(bytes: Uint8Array, filename: string): RunFile {
  const decoded = decodeUpload(bytes, MAX_RUN_BYTES);
  if (!decoded.ok) return decoded;
  // editors on Windows like to start UTF-8 files with a byte order mark
  const text = decoded.text.replace(/^\uFEFF/, '');
  const format = detectFormat(filename, text);
  const rows =
    format === 'JSONL'
      ? jsonLines(text)
      : format === 'JSON'
        ? jsonItems(text)
        : tableRows(text, format === 'TSV');
  if (typeof rows === 'string') return { ok: false, error: rows };
  if (rows.length === 0) return { ok: false, error: 'The file has no answers in it.' };
  if (rows.length > MAX_RUN_ROWS) {
    return {
      ok: false,
      error: `A run can hold at most ${MAX_RUN_ROWS.toLocaleString('en-US')} answers.`,
    };
  }
  if (rows.every(({ row }) => row === null)) {
    return {
      ok: false,
      error: `Nothing in the file could be read. ${rows[0].problem ?? ''} (line ${rows[0].line}).`,
    };
  }

  const lines: RunLine[] = [];
  const problems: LineProblem[] = [];
  for (const { line, row, problem = '' } of rows) {
    if (!row) {
      problems.push({ line, kind: 'json', detail: problem });
      continue;
    }
    const ref = refOf(row);
    if (!ref) {
      problems.push({ line, kind: 'no_id', detail: '' });
      continue;
    }
    const answer = ANSWER_KEYS.map((key) => row[key]).find((value) => !isBlank(value));
    if (answer === undefined) {
      problems.push({ line, kind: 'no_answer', detail: ref.id });
      continue;
    }
    const shape = jsonShapeProblem(answer);
    if (shape) {
      problems.push({ line, kind: 'json', detail: shape });
      continue;
    }
    lines.push({ line, ref, answer });
  }
  return { ok: true, unit: format === 'JSON' ? 'item' : 'line', lines, problems };
}

export type RefusedCounts = Partial<Record<LineRefusal, number>>;

/** The counts as a run keeps them. What is not one is left out. */
export function readRefused(value: unknown): RefusedCounts {
  if (!isObject(value)) return {};
  return Object.fromEntries(
    LINE_REFUSAL_KINDS.flatMap((kind) => {
      const n = value[kind];
      return typeof n === 'number' && n > 0 ? [[kind, n]] : [];
    }),
  );
}

export function readProblems(value: unknown): LineProblem[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is LineProblem =>
      isObject(entry) &&
      typeof entry.line === 'number' &&
      typeof entry.detail === 'string' &&
      LINE_REFUSAL_KINDS.some((kind) => kind === entry.kind),
  );
}

/** A line of a file as this project takes it, with a possible answer. */
export function exampleLine(schema: TaskSchema): string {
  const gold = sampleRows(schema).find((row) => row._gold !== undefined)?._gold;
  return JSON.stringify({ id: 'row-17', prediction: gold ?? '' });
}
