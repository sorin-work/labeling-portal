import { validateAnswer, type Answer, type PairwiseAnswer } from '../answers';
import { consensus } from '../consensus';
import { goldFromConsensus } from '../gold';
import { jsonShapeProblem, MAX_IMPORT_ROWS, type ImportRow } from '../import';
import { parsePrediction } from '../prelabel';
import { validateRanking } from '../ranking';
import { imageFields, requiredFields, type TaskSchema } from '../task-schema';

import {
  plural,
  schemaLabels,
  type Found,
  type FoundRow,
  type MoveProblem,
  treeOf,
} from './common';
import { findLabel, labelIds, labelText } from '../label-tree';

/**
 * From what a file says to rows that can be stored: every answer goes through
 * the same check an annotator's answer gets, several answers of one task
 * become one, and what cannot be taken over is listed with its line.
 */

/** What the answers become. */
export const MOVE_AS = ['done', 'suggestion', 'gold'] as const;
export type MoveAs = (typeof MOVE_AS)[number];

export type PrepareOptions = {
  as: MoveAs;
  /** tasks without an answer: labeled here, or not taken in */
  open: 'keep' | 'leave';
  /** pictures without a box: nothing is on them, or nobody has looked yet */
  blank: 'nothing' | 'open';
  /** the address or file name of a picture, or why there is none */
  picture: (value: string) => { ok: true; value: string } | { ok: false; error: string };
};

export type Prepared = {
  rows: ImportRow[];
  /** rows with an answer, and those without one that still become tasks */
  answered: number;
  open: number;
  /** tasks of the file that are none here */
  leftOut: number;
  /** tasks with several answers that became one */
  merged: number;
  problems: MoveProblem[];
};

type Checked = { ok: true; answer: Answer } | { ok: false; error: string };

/** A merged answer can be one that nobody could hand in: means of scores, a question left out. */
function checkMerged(schema: TaskSchema, data: Record<string, unknown>, value: unknown): Checked {
  if (schema.kind === 'ranking') return validateRanking(schema, data, value, 'merged');
  if (schema.kind !== 'pairwise') return parsePrediction(schema, data, value);
  const { preference, scores, rationale } = (value ?? {}) as Partial<PairwiseAnswer>;
  if (preference !== 'A' && preference !== 'B' && (preference !== 'tie' || !schema.allowTie)) {
    return { ok: false, error: 'It has no preference this project takes' };
  }
  const side = (given: unknown) =>
    Object.fromEntries(
      schema.dimensions.flatMap(({ key }) => {
        const score = (given as Record<string, unknown> | undefined)?.[key];
        return typeof score === 'number' && score >= 1 && score <= 5 ? [[key, score]] : [];
      }),
    );
  return {
    ok: true,
    answer: {
      preference,
      scores: { a: side(scores?.a), b: side(scores?.b) },
      rationale: typeof rationale === 'string' ? rationale : '',
    },
  };
}

/** Says in this app's words what its own check says about a label from elsewhere. */
function explain(schema: TaskSchema, error: string): string {
  const unknown = /^Unknown (?:label|entity type): (.*)$/s.exec(error);
  const tree = treeOf(schema);
  if (unknown && tree) {
    const found = findLabel(tree, unknown[1]);
    // several labels of a tree can have one name
    if (!found.ok && found.error !== error) return found.error;
  }
  if (unknown) return `The project has no label “${unknown[1]}”`;
  if (error === 'Spans cannot overlap') return 'Two entities overlap, and here they cannot';
  return error;
}

function oneAnswer(
  schema: TaskSchema,
  found: Found,
  row: FoundRow,
  data: Record<string, unknown>,
): Checked {
  const answers: Answer[] = [];
  for (const given of row.answers) {
    const strict = validateAnswer(schema, data, given);
    const checked =
      strict.ok || found.tool !== 'labeling_portal' ? strict : checkMerged(schema, data, given);
    if (!checked.ok) return { ok: false, error: explain(schema, checked.error) };
    answers.push(checked.answer);
  }
  if (answers.length === 1) return { ok: true, answer: answers[0] };
  const merged = consensus(schema, answers).answer;
  const nothing =
    merged === null ||
    ('labels' in merged && merged.labels.length === 0) ||
    ('values' in merged && Object.keys(merged.values).length === 0);
  return nothing
    ? { ok: false, error: `Its ${answers.length} answers do not agree on anything` }
    : { ok: true, answer: merged };
}

function asGiven(
  schema: TaskSchema,
  data: Record<string, unknown>,
  answer: Answer,
  as: MoveAs,
): { ok: true; row: Partial<ImportRow> } | { ok: false; error: string } {
  switch (as) {
    case 'done':
      return { ok: true, row: { result: answer } };
    case 'suggestion': {
      const checked = parsePrediction(schema, data, answer);
      return checked.ok ? { ok: true, row: { suggestion: checked.answer } } : checked;
    }
    case 'gold': {
      const checked = goldFromConsensus(schema, data, answer);
      if (checked === null) return { ok: false, error: 'Free text alone cannot be scored' };
      return checked.ok ? { ok: true, row: { gold: checked.answer } } : checked;
    }
  }
}

export type PrepareResult = { ok: true; prepared: Prepared } | { ok: false; error: string };

export function prepareRows(
  schema: TaskSchema,
  found: Found,
  options: PrepareOptions,
): PrepareResult {
  if (found.rows.length > MAX_IMPORT_ROWS) {
    return {
      ok: false,
      error: `The file has ${plural(found.rows.length, 'task')}, and one import takes at most ${MAX_IMPORT_ROWS.toLocaleString('en')}. Split it and import the parts one after the other into the same project.`,
    };
  }
  const problems = [...found.problems];
  const required = requiredFields(schema);
  const images = imageFields(schema);
  const ids = new Map<string, number>();
  const rows: ImportRow[] = [];
  let answered = 0;
  let merged = 0;
  const reported = new Set(
    found.problems.filter((one) => one.loss === 'no_answer').map((one) => one.line),
  );

  for (const row of found.rows) {
    const { line, externalId } = row;
    const where = problems.find((one) => one.line === line && one.where)?.where;
    const lose = (loss: MoveProblem['loss'], message: string) =>
      problems.push({ line, loss, message, ...(where ? { where } : {}) });
    const data = { ...row.data };
    const wrong = jsonShapeProblem(data);
    if (wrong) {
      lose('left_out', wrong);
      continue;
    }
    const missing = required.filter((field) => {
      const value = data[field];
      return value == null || (typeof value === 'string' && value.trim() === '');
    });
    if (missing.length > 0) {
      lose('left_out', `It has no ${missing.join(', ')}`);
      continue;
    }
    if (externalId !== null) {
      const first = ids.get(externalId);
      if (first !== undefined) {
        lose('left_out', `Its id ${externalId} is also that of ${found.unit} ${first}`);
        continue;
      }
      ids.set(externalId, line);
    }
    let lost: string | null = null;
    for (const field of images) {
      const placed = options.picture(String(data[field]));
      if (placed.ok) data[field] = placed.value;
      else lost ??= placed.error;
    }
    if (lost !== null) {
      lose('left_out', lost);
      continue;
    }

    const given =
      row.blank && options.blank === 'nothing' && row.answers.length === 0
        ? {
            ...row,
            answers: [{ boxes: [], imageWidth: data.width, imageHeight: data.height }],
          }
        : row;
    const kept: ImportRow = { line, externalId, data };
    if (given.answers.length > 0) {
      const one = oneAnswer(schema, found, given, data);
      const placed = one.ok ? asGiven(schema, data, one.answer, options.as) : one;
      if (placed.ok) {
        rows.push({ ...kept, ...placed.row });
        answered += 1;
        if (given.answers.length > 1) merged += 1;
        continue;
      }
      lose('no_answer', placed.error);
      reported.add(line);
    }
    // a task without its answer is one to label here, unless that is not wanted
    if (options.open === 'keep') rows.push(kept);
    else if (!reported.has(line)) lose('left_out', 'It has no answer in the file');
    else {
      // it was listed as a task without its answer, and now it is no task at all
      problems.forEach((one, i) => {
        if (one.line === line && one.loss === 'no_answer') {
          problems[i] = { ...one, loss: 'left_out' };
        }
      });
    }
  }
  problems.sort((a, b) => a.line - b.line);
  const gone = problems.filter((one) => one.loss === 'left_out');
  return {
    ok: true,
    prepared: {
      rows,
      answered,
      open: rows.length - answered,
      // a line can have two reasons, and is one task all the same
      leftOut: new Set(gone.map((one) => one.line)).size,
      merged,
      problems,
    },
  };
}

/** How often each label is used in the answers of the file, for the preview. */
export function countLabels(
  schema: TaskSchema,
  rows: FoundRow[],
): Array<{ label: string; count: number; known: boolean }> {
  const tree = treeOf(schema);
  // a tree can have two thousand labels, and those nobody used say nothing here
  const counts = new Map(tree ? [] : schemaLabels(schema).map((label) => [label, 0]));
  const known = new Set(tree ? labelIds(tree) : counts.keys());
  const add = (label: unknown) => {
    if (typeof label === 'string') counts.set(label, (counts.get(label) ?? 0) + 1);
  };
  for (const answer of rows.flatMap((row) => row.answers)) {
    const { labels, spans, boxes } = answer as {
      labels?: unknown[];
      spans?: Array<{ label?: unknown }>;
      boxes?: Array<{ label?: unknown }>;
    };
    labels?.forEach(add);
    spans?.forEach((span) => add(span.label));
    boxes?.forEach((box) => add(box.label));
  }
  return [...counts]
    .map(([label, count]) => ({
      label: tree ? labelText(tree, label) : label,
      count,
      known: known.has(label),
    }))
    .sort((a, b) => b.count - a.count);
}
