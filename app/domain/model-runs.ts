import type {
  Answer,
  BboxAnswer,
  Box,
  ClassificationAnswer,
  ConversationAnswer,
  NerAnswer,
  PairwiseAnswer,
  RankingAnswer,
  Span,
} from './answers';
import { bestPairs, sameLabelOverlap } from './consensus';
import { asked, ratingOf, turnAnswer, WENT_WELL, WENT_WRONG } from './conversation';
import type { ConversationSchema, Dimension } from './conversation-schema';
import { formInputs, isFreeText, shownValues, valueOf } from './form-answer';
import type { FormAnswer, FormInput, FormSchema, FormValue } from './form-schema';
import { iou } from './geometry';
import { scoreAgainstGold } from './gold';
import { midRanks } from './ranking';
import type { Ranking } from './ranking-schema';
import type { TaskSchema } from './task-schema';
import { isTree, labelIds, labelText } from './label-tree';

/**
 * How good a model is on tasks that people labeled. One answer of the model
 * is compared with the result of its task (`compareAnswer`), which gives the
 * score a gold task would give and a list of cells: what stood in the result,
 * and what the model said in its place. Everything on the page is counted from
 * those cells (`partResult`).
 *
 * What is compared depends on the kind, and is said by `runParts`:
 *
 * | kind                  | parts                                              |
 * | --------------------- | -------------------------------------------------- |
 * | text, image classes   | the label; with several labels each is a yes or no |
 * | entities              | the entities; right is the same edges and type     |
 * | boxes                 | the boxes; right is the same label and half shared |
 * | pairwise              | the preference; rubric scores are not compared     |
 * | form                  | each question but free text                        |
 * | conversation          | each rating, the tags, and where it went wrong     |
 *
 * Nothing here knows the database.
 */

/** Longest name of a run, as for a version of the dataset. */
export const MAX_RUN_NAME = 120;
export const MAX_RUN_NOTE = 2000;
/** Runs one project keeps: enough for every checkpoint anybody still looks at. */
export const MAX_RUNS = 50;
/** Runs next to each other on one page. */
export const MAX_COMPARED = 4;

/**
 * `n` times the result said `t` and the model `m`. Null for `t`: only the model
 * said it. Null for `m`: the model did not. With `off` both said the same but
 * not in the same place: an entity with other edges, another turn.
 */
export type RunCell = { p: string; t: string | null; m: string | null; n: number; off?: true };

export type PartType =
  /** one of a few values per task or question */
  | 'one'
  /** any number of values, each there or not */
  | 'many'
  /** things with a label and a place */
  | 'spans'
  | 'boxes'
  /** a value on a scale */
  | 'rating'
  /** anything, a number say: the same or not */
  | 'value';

export type RunPart = {
  /** `p` of its cells */
  key: string;
  title: string;
  type: PartType;
  /** what can stand in a cell, in the order of the schema */
  values: Array<{ value: string; label: string }>;
};

/** The value in the cells of a part whose values are not listed one by one. */
export const ANY_VALUE = '*';

const plain = (values: readonly string[]) => values.map((value) => ({ value, label: value }));
const scale = (max: number) => plain(Array.from({ length: max }, (_, i) => String(i + 1)));

const TURN = 'turn.';
const WHOLE = 'whole.';
const FINE = 'fine';
const WRONG = 'wrong';
const BEST = 'best';
const PAIR = 'pair';

function questionPart(input: FormInput): RunPart | null {
  const base = { key: input.id, title: input.label };
  switch (input.type) {
    case 'single_choice':
      return { ...base, type: 'one', values: input.choices };
    case 'multi_choice':
      return { ...base, type: 'many', values: input.choices };
    case 'yes_no':
      return {
        ...base,
        type: 'one',
        values: [
          { value: 'true', label: 'Yes' },
          { value: 'false', label: 'No' },
        ],
      };
    case 'rating':
      return { ...base, type: 'rating', values: scale(input.max) };
    case 'number':
      return { ...base, type: 'value', values: [] };
    case 'short_text':
    case 'long_text':
      return null;
  }
}

/** What of an answer is compared, in the order of the page. Empty: nothing can be. */
export function runParts(schema: TaskSchema): RunPart[] {
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification':
      return [
        {
          key: 'label',
          title: schema.multiple ? 'Labels' : 'Label',
          type: schema.multiple ? 'many' : 'one',
          values: labelIds(schema.labels).map((id) => ({
            value: id,
            label: labelText(schema.labels, id),
          })),
        },
      ];
    case 'ner':
      return [
        {
          key: 'entity',
          title: 'Entities',
          type: 'spans',
          values: plain(schema.entities.map((e) => e.name)),
        },
      ];
    case 'bbox':
      return [{ key: 'box', title: 'Boxes', type: 'boxes', values: plain(schema.labels) }];
    case 'pairwise':
      return [
        {
          key: 'preference',
          title: 'Preference',
          type: 'one',
          values: [
            { value: 'A', label: 'Response A' },
            { value: 'B', label: 'Response B' },
            ...(schema.allowTie ? [{ value: 'tie', label: 'About the same' }] : []),
          ],
        },
      ];
    case 'form':
      return formInputs(schema).flatMap((input) => questionPart(input) ?? []);
    case 'conversation': {
      const ratings = (dimensions: readonly Dimension[], prefix: string, of: string): RunPart[] =>
        dimensions.map((d) => ({
          key: `${prefix}${d.key}`,
          title: `${d.label}, ${of}`,
          type: 'rating',
          values: scale(schema.scale),
        }));
      return [
        ...ratings(schema.dimensions, TURN, 'per answer'),
        ...(schema.tags.length > 0
          ? [
              {
                key: 'tags',
                title: 'Tags, per answer',
                type: 'many' as const,
                values: plain(schema.tags),
              },
            ]
          : []),
        ...(schema.markWrongTurn
          ? [
              {
                key: 'wrongTurn',
                title: 'Whether it went wrong',
                type: 'one' as const,
                values: [
                  { value: WRONG, label: WENT_WRONG },
                  { value: FINE, label: WENT_WELL },
                ],
              },
            ]
          : []),
        ...ratings(schema.overall, WHOLE, 'as a whole'),
      ];
    }
    case 'ranking':
      return [
        { key: BEST, title: 'The best response', type: 'value', values: [] },
        { key: PAIR, title: 'Two responses in the same order', type: 'value', values: [] },
      ];
  }
}

/** Why a project gets no numbers at all, or null when it does. */
export function nothingToCompare(schema: TaskSchema): string | null {
  if (runParts(schema).length > 0) return null;
  return 'All that this project asks for is free text. Two people do not write the same sentence, and neither does a model, so there is no number that says how often it is right.';
}

/** What this page leaves out for a kind and what counts as right, in a sentence or two. */
export function aboutRight(schema: TaskSchema): string {
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification': {
      const right = schema.multiple
        ? 'A task is right when the model gave exactly the labels of the result.'
        : 'A task is right when the model gave the label of the result.';
      return isTree(schema.labels)
        ? `${right} The right branch with another label is not right, but counts in part in the mean score, as in a gold task.`
        : right;
    }
    case 'ner':
      return 'A task is right when the model marked exactly the entities of the result. An entity counts as found with the same type and the same first and last character, as in a gold task.';
    case 'bbox':
      return 'A task is right when every box of the result has one of the model and the other way round. Two boxes belong together with the same label and an overlap of at least half (IoU 0.5), as in a gold task.';
    case 'pairwise':
      return 'A task is right when the model prefers the same response. The scores of the rubric and the reasons are not compared.';
    case 'form':
      return 'A task is right when the model answered every question like the result. Free text is not compared, and neither are questions the result leaves open.';
    case 'conversation':
      return 'A task is right when all ratings, all tags and the turn where it went wrong are the same as in the result, which is a lot to ask. The parts below say more. Rewritten answers are not compared.';
    case 'ranking':
      return 'A task is right when the model puts all the responses in the same order, those that share a place included. The mean score counts every two responses in the right order, as in a gold task, and one the model is half right about when only one side has the two in one place. Scores and reasons are not compared.';
  }
}

// Comparing one answer ---------------------------------------------------------

/** The labels both have, and those only one of them has. */
function setCells(p: string, truth: readonly string[], model: readonly string[]): RunCell[] {
  return [
    ...truth.map((t) => ({ p, t, m: model.includes(t) ? t : null, n: 1 })),
    ...model.filter((m) => !truth.includes(m)).map((m) => ({ p, t: null, m, n: 1 })),
  ];
}

type Pairs = Array<[number, number]>;

/**
 * Cells of things with a place, from the pairs that count as found. What is
 * left over on both sides and lies on the same spot is one thing the model
 * called something else; the rest was missed or made up.
 */
function placeCells<T extends { label: string }>(
  p: string,
  truth: readonly T[],
  model: readonly T[],
  found: Pairs,
  overlap: (a: T, b: T) => number,
): RunCell[] {
  const left = (list: readonly T[], side: 0 | 1) => {
    const used = new Set(found.map((pair) => pair[side]));
    return list.filter((_, i) => !used.has(i));
  };
  const cells: RunCell[] = found.map(([i]) => ({ p, t: truth[i].label, m: truth[i].label, n: 1 }));
  const restTruth = left(truth, 0);
  const restModel = left(model, 1);
  const near = bestPairs(restTruth, restModel, overlap);
  for (const [i, j] of near) {
    const [t, m] = [restTruth[i].label, restModel[j].label];
    cells.push(t === m ? { p, t, m, n: 1, off: true } : { p, t, m, n: 1 });
  }
  const pairedTruth = new Set(near.map(([i]) => i));
  const pairedModel = new Set(near.map(([, j]) => j));
  restTruth.forEach((t, i) => {
    if (!pairedTruth.has(i)) cells.push({ p, t: t.label, m: null, n: 1 });
  });
  restModel.forEach((m, j) => {
    if (!pairedModel.has(j)) cells.push({ p, t: null, m: m.label, n: 1 });
  });
  return cells;
}

/** The share of the text that two entities have in common, like IoU for boxes. */
function spanOverlap(a: Span, b: Span): number {
  const shared = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  return shared <= 0 ? 0 : shared / (Math.max(a.end, b.end) - Math.min(a.start, b.start));
}

const samePlace = (a: Span, b: Span) =>
  a.label === b.label && a.start === b.start && a.end === b.end;

/** The same entities on both sides, by edges and type as `spanF1` has it. */
function sameSpans(truth: readonly Span[], model: readonly Span[]): Pairs {
  return truth.flatMap((t, i): Pairs => {
    const j = model.findIndex((m) => samePlace(t, m));
    return j < 0 ? [] : [[i, j]];
  });
}

/** One question: like in a gold task, only those the result answers count. */
function questionCells(
  part: RunPart,
  expected: FormValue | undefined,
  given: FormValue | undefined,
): RunCell[] {
  const { key: p } = part;
  if (expected === undefined) return [];
  if (Array.isArray(expected)) return setCells(p, expected, Array.isArray(given) ? given : []);
  if (part.type === 'value') {
    return [{ p, t: ANY_VALUE, m: given === expected ? ANY_VALUE : null, n: 1 }];
  }
  return [{ p, t: String(expected), m: given === undefined ? null : String(given), n: 1 }];
}

function formCells(schema: FormSchema, truth: FormAnswer, model: FormAnswer): RunCell[] {
  const given = shownValues(schema, model.values);
  return formInputs(schema).flatMap((input) => {
    const part = isFreeText(input) ? null : questionPart(input);
    return part
      ? questionCells(part, valueOf(truth.values, input.id), valueOf(given, input.id))
      : [];
  });
}

function conversationCells(
  schema: ConversationSchema,
  truth: ConversationAnswer,
  model: ConversationAnswer,
): RunCell[] {
  const want = asked(schema, truth);
  const rated = (dimensions: readonly Dimension[], prefix: string, a: unknown, b: unknown) =>
    dimensions.flatMap(({ key }): RunCell[] => {
      const t = ratingOf(a, key);
      const m = ratingOf(b, key);
      if (t === undefined) return [];
      return [{ p: `${prefix}${key}`, t: String(t), m: m === undefined ? null : String(m), n: 1 }];
    });
  const cells = want.turns.flatMap((turn) => {
    const said = turnAnswer(model, turn.turn);
    return [
      ...rated(schema.dimensions, TURN, turn.ratings, said?.ratings),
      ...(turn.tags ? setCells('tags', turn.tags, said?.tags ?? []) : []),
    ];
  });
  if (want.wrongTurn !== undefined) {
    const word = (turn: number | null) => (turn === null ? FINE : WRONG);
    const t = word(want.wrongTurn);
    const m = model.wrongTurn === undefined ? null : word(model.wrongTurn);
    const elsewhere = t === m && model.wrongTurn !== want.wrongTurn;
    cells.push({ p: 'wrongTurn', t, m, n: 1, ...(elsewhere ? { off: true as const } : {}) });
  }
  return [...cells, ...rated(schema.overall, WHOLE, want.overall, model.overall)];
}

/** Whether the first place is the same, and of every two responses whether they are in the same order. */
function rankingCells(truth: Ranking, model: Ranking): RunCell[] {
  const cell = (p: string, same: boolean): RunCell => ({
    p,
    t: ANY_VALUE,
    m: same ? ANY_VALUE : null,
    n: 1,
  });
  const [right, given] = [midRanks(truth), midRanks(model)];
  const fields = [...right.keys()].filter((field) => given.has(field));
  const order = (ranks: Map<string, number>, a: string, b: string) =>
    Math.sign(ranks.get(a)! - ranks.get(b)!);
  const best = (ranking: Ranking) => [...(ranking.at(0) ?? [])].sort().join('\n');
  return [
    cell(BEST, best(truth) === best(model)),
    ...fields.flatMap((a, i) =>
      fields.slice(i + 1).map((b) => cell(PAIR, order(right, a, b) === order(given, a, b))),
    ),
  ];
}

function cellsOf(schema: TaskSchema, truth: Answer, model: Answer): RunCell[] {
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification': {
      const [t, m] = [truth as ClassificationAnswer, model as ClassificationAnswer];
      if (schema.multiple || t.labels.length !== 1 || m.labels.length !== 1) {
        return setCells('label', t.labels, m.labels);
      }
      return [{ p: 'label', t: t.labels[0], m: m.labels[0], n: 1 }];
    }
    case 'ner': {
      const [t, m] = [(truth as NerAnswer).spans, (model as NerAnswer).spans];
      return placeCells('entity', t, m, sameSpans(t, m), spanOverlap);
    }
    case 'bbox': {
      const [t, m] = [(truth as BboxAnswer).boxes, (model as BboxAnswer).boxes];
      return placeCells<Box>('box', t, m, bestPairs(t, m, sameLabelOverlap), iou);
    }
    case 'pairwise':
      return [
        {
          p: 'preference',
          t: (truth as PairwiseAnswer).preference,
          m: (model as PairwiseAnswer).preference,
          n: 1,
        },
      ];
    case 'form':
      return formCells(schema, truth as FormAnswer, model as FormAnswer);
    case 'conversation':
      return conversationCells(schema, truth as ConversationAnswer, model as ConversationAnswer);
    case 'ranking':
      return rankingCells((truth as RankingAnswer).ranking, (model as RankingAnswer).ranking);
  }
}

/** Equal cells become one with their number. */
function merged(cells: readonly RunCell[]): RunCell[] {
  const byKey = new Map<string, RunCell>();
  for (const cell of cells) {
    const key = JSON.stringify([cell.p, cell.t, cell.m, cell.off ?? false]);
    const known = byKey.get(key);
    if (known) known.n += cell.n;
    else byKey.set(key, { ...cell });
  }
  return [...byKey.values()];
}

/**
 * Whether a result says anything that can be compared. A form can hold free
 * text alone, and a result of several labels can be none at all when people
 * agreed on none of them, which the import does not take for an answer either.
 */
function comparable(schema: TaskSchema, truth: Answer): boolean {
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification':
      return (truth as ClassificationAnswer).labels.length > 0;
    case 'ner':
    case 'bbox':
    case 'pairwise':
    case 'ranking':
      return true;
    case 'form':
      return formCells(schema, truth as FormAnswer, { values: {} }).length > 0;
    case 'conversation':
      return conversationComparable(schema, truth as ConversationAnswer);
  }
}

/** An empty list of tags is an answer, though it makes no cell. */
function conversationComparable(schema: ConversationSchema, truth: ConversationAnswer): boolean {
  const want = asked(schema, truth);
  return (
    want.wrongTurn !== undefined ||
    Object.keys(want.overall).length > 0 ||
    want.turns.some((t) => t.tags !== undefined || Object.keys(t.ratings).length > 0)
  );
}

export type Compared = {
  /** 0 to 1 as for a gold task; null when the result has nothing to compare with */
  score: number | null;
  cells: RunCell[];
};

/** Compares an answer of the model with the result of its task. */
export function compareAnswer(schema: TaskSchema, truth: Answer, model: Answer): Compared {
  if (!comparable(schema, truth)) return { score: null, cells: [] };
  return {
    score: scoreAgainstGold(schema, model, truth),
    cells: merged(cellsOf(schema, truth, model)),
  };
}

// Counting ----------------------------------------------------------------------

/** Cells of all tasks added up. */
export type CellCount = { p: string; t: string | null; m: string | null; off: boolean; n: number };

export type LabelResult = {
  value: string;
  label: string;
  /** in both */
  found: number;
  /** in the result, and the model said something else, nothing, or said it elsewhere */
  missed: number;
  /** said by the model where the result does not have it */
  extra: number;
  /** null without a case to work it out from */
  precision: number | null;
  recall: number | null;
  f1: number | null;
};

export type Confusion = { truth: string; model: string; n: number };

export type PartResult = {
  part: RunPart;
  /** what the results hold: labels, entities, boxes, ratings */
  items: number;
  /** what the model said */
  said: number;
  found: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
  /** the mean of the F1 of the labels that occur, each counting the same */
  meanF1: number | null;
  labels: LabelResult[];
  /** taken for something else, the most frequent first */
  confusions: Confusion[];
  /** the same thing in another place, by value */
  off: Array<{ value: string; n: number }>;
  /** ratings only: how far off on average, and the share at most one step away */
  distance: number | null;
  withinOne: number | null;
};

const ratio = (n: number, of: number) => (of === 0 ? null : n / of);

/** 2PR / (P + R) by its counts, which is 0 and not undefined when nothing was found. */
const f1Of = (found: number, items: number, said: number) =>
  items + said === 0 ? null : (2 * found) / (items + said);

const isFound = (cell: CellCount) => cell.t !== null && cell.t === cell.m && !cell.off;
const total = (cells: readonly CellCount[]) => cells.reduce((sum, cell) => sum + cell.n, 0);

/**
 * A part with only the values that turn up in the cells. A tree can have
 * thousands of labels, and a page is not sent those nobody used.
 */
export function partInUse(part: RunPart, counts: readonly CellCount[]): RunPart {
  const used = new Set(counts.flatMap(({ p, t, m }) => (p === part.key ? [t, m] : [])));
  return { ...part, values: part.values.filter(({ value }) => used.has(value)) };
}

/** Precision, recall and the rest of one part, from the cells of all tasks. */
export function partResult(part: RunPart, counts: readonly CellCount[]): PartResult {
  const cells = counts.filter((cell) => cell.p === part.key);
  const known = new Set(part.values.map(({ value }) => value));
  // a label that was taken out of the schema since still stands in older results
  const others = [...new Set(cells.flatMap(({ t, m }) => [t, m]))]
    .filter((value): value is string => value !== null && value !== ANY_VALUE && !known.has(value))
    .sort();
  const values = [...part.values, ...plain(others)];
  const labels = values.flatMap(({ value, label }): LabelResult[] => {
    const items = total(cells.filter((cell) => cell.t === value));
    const said = total(cells.filter((cell) => cell.m === value));
    if (items + said === 0) return [];
    const found = total(cells.filter((cell) => cell.t === value && isFound(cell)));
    return [
      {
        value,
        label,
        found,
        missed: items - found,
        extra: said - found,
        precision: ratio(found, said),
        recall: ratio(found, items),
        f1: f1Of(found, items, said),
      },
    ];
  });
  const items = total(cells.filter((cell) => cell.t !== null));
  const said = total(cells.filter((cell) => cell.m !== null));
  const found = total(cells.filter(isFound));
  const both = part.type === 'rating' ? cells.filter(({ t, m }) => t !== null && m !== null) : [];
  const steps = (cell: CellCount) => Math.abs(Number(cell.t) - Number(cell.m));
  const f1s = labels.flatMap(({ f1 }) => f1 ?? []);
  return {
    part: { ...part, values },
    items,
    said,
    found,
    precision: ratio(found, said),
    recall: ratio(found, items),
    f1: f1Of(found, items, said),
    meanF1: ratio(
      f1s.reduce((sum, f1) => sum + f1, 0),
      f1s.length,
    ),
    labels,
    confusions: cells
      .flatMap(({ t, m, n }) =>
        t !== null && m !== null && t !== m ? [{ truth: t, model: m, n }] : [],
      )
      .sort(
        (a, b) => b.n - a.n || a.truth.localeCompare(b.truth) || a.model.localeCompare(b.model),
      ),
    off: cells.flatMap(({ t, off, n }) => (off && t !== null ? [{ value: t, n }] : [])),
    distance: ratio(
      both.reduce((sum, cell) => sum + steps(cell) * cell.n, 0),
      total(both),
    ),
    withinOne: ratio(total(both.filter((cell) => steps(cell) <= 1)), total(both)),
  };
}

/** How often `truth` was taken for `model` in a part; null stands for nothing. */
export function cellCount(
  result: Pick<PartResult, 'labels' | 'confusions' | 'off'>,
  truth: string | null,
  model: string | null,
): number {
  const label = (value: string) => result.labels.find((entry) => entry.value === value);
  const off = (value: string) => result.off.find((entry) => entry.value === value)?.n ?? 0;
  if (truth !== null && truth === model) return label(truth)?.found ?? 0;
  if (truth !== null && model !== null) {
    return result.confusions.find((c) => c.truth === truth && c.model === model)?.n ?? 0;
  }
  const value = truth ?? model;
  if (value === null) return 0;
  const swapped = result.confusions
    .filter((c) => (truth === null ? c.model : c.truth) === value)
    .reduce((sum, c) => sum + c.n, 0);
  const all = (truth === null ? label(value)?.extra : label(value)?.missed) ?? 0;
  return all - swapped - off(value);
}

/** A share in whole percent that says 100% and 0% only when it is all or nothing. */
export function shareText(share: number | null): string {
  if (share === null) return '–';
  const value = share * 100;
  if (value === 0 || value === 100) return `${value}%`;
  if (value < 10 || value > 90) {
    const text = Math.min(99.9, Math.max(0.1, value)).toFixed(1);
    return `${text.replace(/\.0$/, '')}%`;
  }
  return `${Math.round(value)}%`;
}
