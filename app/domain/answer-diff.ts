import type {
  Answer,
  BboxAnswer,
  Box,
  ClassificationAnswer,
  ConversationAnswer,
  FormAnswer,
  NerAnswer,
  PairwiseAnswer,
  RankingAnswer,
  Preference,
  Span,
} from './answers';
import {
  attributesOf,
  describeAttributes,
  namedAttributes,
  type WithAttributes,
} from './attributes';
import { describeTurn, describeWrongTurn, ratingOf, turnAnswer } from './conversation';
import type { ConversationSchema } from './conversation-schema';
import { describeValue, formInputs, isFreeText, valueOf } from './form-answer';
import type { FormSchema } from './form-schema';
import { iou } from './geometry';
import { labelText } from './label-tree';
import { isPlaced, rankingText, scoreOf } from './ranking';
import { spanText } from './spans';
import type {
  BboxSchema,
  ClassificationSchema,
  NerSchema,
  PairwiseSchema,
  RankingSchema,
  TaskSchema,
} from './task-schema';

/**
 * What differs between two answers to the same task, as a list a reviewer can
 * read: `before` is what the submission is compared with (an earlier version,
 * the suggestion, somebody else's answer) and `after` is the submission. One
 * function per labeling kind, picked in `diffAnswers`. Everything is said in
 * words; spans, boxes and words also carry where they are, so a page can mark
 * them with the number of their entry.
 */
export type DiffEntry = {
  change: 'added' | 'removed' | 'changed';
  /** the thing that differs, "Helpfulness, response A" or "PERSON “Ada”" */
  what: string;
  /** for a change: its value on either side */
  before?: string;
  after?: string;
  /** a longer text, compared word by word, in place of `before` and `after` */
  words?: WordPiece[];
  /** entities: where it is in the text */
  spans?: { before?: Span; after?: Span };
  /** boxes: where it is on the image, in image pixels */
  boxes?: { before?: Box; after?: Box };
};

export type AnswerDiff = {
  entries: DiffEntry[];
  /** what both answers say, one line each */
  same: string[];
};

/** Compares two stored answers of a project's kind. */
export function diffAnswers(
  schema: TaskSchema,
  data: Record<string, unknown>,
  before: Answer,
  after: Answer,
): AnswerDiff {
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification':
      return diffLabels(schema, before as ClassificationAnswer, after as ClassificationAnswer);
    case 'ner':
      return diffSpans(schema, data, before as NerAnswer, after as NerAnswer);
    case 'pairwise':
      return diffPairwise(schema, before as PairwiseAnswer, after as PairwiseAnswer);
    case 'bbox':
      return diffBoxes(schema, before as BboxAnswer, after as BboxAnswer);
    case 'form':
      return diffForm(schema, before as FormAnswer, after as FormAnswer);
    case 'conversation':
      return diffConversation(schema, before as ConversationAnswer, after as ConversationAnswer);
    case 'ranking':
      return diffRanking(schema, before as RankingAnswer, after as RankingAnswer);
  }
}

// ---------- labels ----------

function diffLabels(
  schema: ClassificationSchema,
  before: ClassificationAnswer,
  after: ClassificationAnswer,
): AnswerDiff {
  const name = (label: string) => labelText(schema.labels, label);
  const removed = before.labels.filter((l) => !after.labels.includes(l)).map(name);
  const added = after.labels.filter((l) => !before.labels.includes(l)).map(name);
  const same = after.labels.filter((l) => before.labels.includes(l)).map(name);
  // where only one label can be picked, another one is one change and not two
  if (!schema.multiple && removed.length === 1 && added.length === 1) {
    return {
      entries: [{ change: 'changed', what: 'Label', before: removed[0], after: added[0] }],
      same,
    };
  }
  return {
    entries: [
      ...added.map((what) => ({ change: 'added' as const, what })),
      ...removed.map((what) => ({ change: 'removed' as const, what })),
    ],
    same,
  };
}

// ---------- custom forms ----------

/**
 * Question by question, in page order. A question only one side answered was
 * added or removed: a condition may have hidden it from the other.
 */
function diffForm(schema: FormSchema, before: FormAnswer, after: FormAnswer): AnswerDiff {
  const entries: DiffEntry[] = [];
  const same: string[] = [];
  for (const input of formInputs(schema)) {
    const b = valueOf(before.values, input.id);
    const a = valueOf(after.values, input.id);
    if (a === undefined && b === undefined) continue;
    if (b === undefined || a === undefined) {
      const value = describeValue(input, (a ?? b)!);
      entries.push({
        change: b === undefined ? 'added' : 'removed',
        what: `${input.label}: ${value}`,
      });
      continue;
    }
    const was = describeValue(input, b);
    const is = describeValue(input, a);
    // long texts are cut when they are described, so they are compared whole
    const text = isFreeText(input);
    if (text ? a === b : was === is) same.push(`${input.label}: ${is}`);
    else if (text) {
      entries.push({
        change: 'changed',
        what: input.label,
        words: diffWords(String(b), String(a)),
      });
    } else entries.push({ change: 'changed', what: input.label, before: was, after: is });
  }
  return { entries, same };
}

// ---------- conversations ----------

/**
 * Turn by turn, in the order of the conversation: every rating that differs,
 * the tags that came or went and the rewrite word by word, and then what is
 * said about the whole. What is the same is one line for each turn, or a long
 * conversation would list hundreds.
 */
function diffConversation(
  schema: ConversationSchema,
  before: ConversationAnswer,
  after: ConversationAnswer,
): AnswerDiff {
  const entries: DiffEntry[] = [];
  const same: string[] = [];
  const score = (value: number | undefined) => (value === undefined ? 'no rating' : String(value));
  const numbers = [...new Set([...before.turns, ...after.turns].map((t) => t.turn))];
  for (const turn of numbers.sort((a, b) => a - b)) {
    const b = turnAnswer(before, turn);
    const a = turnAnswer(after, turn);
    const where = `Turn ${turn}`;
    const kept = { turn, ratings: {} as Record<string, number>, tags: [] as string[] };
    for (const { key, label } of schema.dimensions) {
      const was = ratingOf(b?.ratings, key);
      const is = ratingOf(a?.ratings, key);
      if (was !== is) {
        entries.push({
          change: 'changed',
          what: `${where}, ${label}`,
          before: score(was),
          after: score(is),
        });
      } else if (is !== undefined) kept.ratings[key] = is;
    }
    const had = b?.tags ?? [];
    const has = a?.tags ?? [];
    for (const tag of has) {
      if (had.includes(tag)) kept.tags.push(tag);
      else entries.push({ change: 'added', what: `${where}, tag “${tag}”` });
    }
    for (const tag of had) {
      if (!has.includes(tag)) entries.push({ change: 'removed', what: `${where}, tag “${tag}”` });
    }
    const said = [describeTurn(schema, kept)].filter(Boolean);
    if (b?.rewrite !== a?.rewrite) {
      entries.push({
        change: !b?.rewrite ? 'added' : !a?.rewrite ? 'removed' : 'changed',
        what: `${where}, rewrite`,
        words: diffWords(b?.rewrite ?? '', a?.rewrite ?? ''),
      });
    } else if (a?.rewrite) said.push('the rewrite');
    if (said.length > 0) same.push(`${where}: ${said.join(', ')}`);
  }
  if (schema.markWrongTurn && (before.wrongTurn !== undefined || after.wrongTurn !== undefined)) {
    const was = describeWrongTurn(before.wrongTurn);
    const is = describeWrongTurn(after.wrongTurn);
    if (was === is) same.push(`Went wrong: ${is}`);
    else entries.push({ change: 'changed', what: 'Went wrong', before: was, after: is });
  }
  for (const { key, label } of schema.overall) {
    const was = ratingOf(before.overall, key);
    const is = ratingOf(after.overall, key);
    const what = `The whole conversation, ${label}`;
    if (was !== is) {
      entries.push({ change: 'changed', what, before: score(was), after: score(is) });
    } else if (is !== undefined) same.push(`${what}: ${is}`);
  }
  return { entries, same };
}

// ---------- pairing spans and boxes ----------

/**
 * Pairs the things of two lists that are about the same place: the closest
 * pairs first, each thing in one pair at most. `closeness` is 0 for two that
 * have nothing to do with each other.
 */
function pairUp<T>(
  before: readonly T[],
  after: readonly T[],
  closeness: (before: T, after: T) => number,
): { pairs: Array<{ before: T; after: T }>; onlyBefore: T[]; onlyAfter: T[] } {
  const candidates = before.flatMap((b, i) =>
    after.flatMap((a, j) => {
      const score = closeness(b, a);
      return score > 0 ? [{ i, j, score }] : [];
    }),
  );
  candidates.sort((x, y) => y.score - x.score || x.j - y.j || x.i - y.i);
  const usedBefore = new Set<number>();
  const usedAfter = new Set<number>();
  const pairs: Array<{ before: T; after: T }> = [];
  for (const { i, j } of candidates) {
    if (usedBefore.has(i) || usedAfter.has(j)) continue;
    usedBefore.add(i);
    usedAfter.add(j);
    pairs.push({ before: before[i], after: after[j] });
  }
  return {
    pairs,
    onlyBefore: before.filter((_, i) => !usedBefore.has(i)),
    onlyAfter: after.filter((_, j) => !usedAfter.has(j)),
  };
}

// ---------- what is said about a span or a box ----------

/** ", View: front" behind a span or a box, or nothing. */
function said(schema: TaskSchema, object: WithAttributes): string {
  const words = describeAttributes(schema, object);
  return words ? `, ${words}` : '';
}

/** The attributes that differ, and only those: "View: front" and "View: side". */
function diffAttributes(
  schema: TaskSchema,
  before: WithAttributes,
  after: WithAttributes,
): { before: string; after: string } | null {
  const [b, a] = [
    new Map(namedAttributes(schema, before)),
    new Map(namedAttributes(schema, after)),
  ];
  const names = [...new Set([...a.keys(), ...b.keys()])].filter((n) => a.get(n) !== b.get(n));
  if (names.length === 0) return null;
  // with another label the question itself can be gone, and nobody left it open
  const list = (values: Map<string, string>, { label }: WithAttributes) => {
    const asked = new Set(attributesOf(schema, label).map((attribute) => attribute.label));
    const none = (name: string) => (asked.has(name) ? 'left open' : 'not asked');
    return names.map((name) => `${name}: ${values.get(name) ?? none(name)}`).join(', ');
  };
  return { before: list(b, before), after: list(a, after) };
}

// ---------- entities ----------

/** Characters two spans share, with a head start for the same type and the same edges. */
function spanCloseness(a: Span, b: Span): number {
  const shared = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  if (shared <= 0) return 0;
  const longest = Math.max(a.end - a.start, b.end - b.start);
  const exact = a.start === b.start && a.end === b.end;
  return shared / longest + (exact ? 2 : 0) + (a.label === b.label ? 1 : 0);
}

function diffSpans(
  schema: NerSchema,
  data: Record<string, unknown>,
  before: NerAnswer,
  after: NerAnswer,
): AnswerDiff {
  const text = String(data[schema.textField] ?? '');
  const quote = (s: Span) => `“${spanText(text, s)}”`;
  const { pairs, onlyBefore, onlyAfter } = pairUp(before.spans, after.spans, spanCloseness);
  const same: string[] = [];
  const found: Array<{ at: number; entry: DiffEntry }> = [];
  for (const { before: b, after: a } of pairs) {
    const moved = a.start !== b.start || a.end !== b.end;
    const relabelled = a.label !== b.label;
    const attributes = diffAttributes(schema, b, a);
    const about = `${a.label} ${quote(a)}`;
    if (!moved && !relabelled) {
      if (!attributes) same.push(`${about}${said(schema, a)}`);
      else {
        const entry = { change: 'changed' as const, what: about, ...attributes };
        found.push({ at: a.start, entry: { ...entry, spans: { before: b, after: a } } });
      }
      continue;
    }
    const entry: DiffEntry = !moved
      ? { change: 'changed', what: quote(a), before: b.label, after: a.label }
      : !relabelled
        ? { change: 'changed', what: a.label, before: quote(b), after: quote(a) }
        : {
            change: 'changed',
            what: 'Entity',
            before: `${b.label} ${quote(b)}`,
            after: `${a.label} ${quote(a)}`,
          };
    found.push({ at: a.start, entry: { ...entry, spans: { before: b, after: a } } });
    // a line of its own; the text carries the mark of the one above
    if (attributes) {
      found.push({ at: a.start, entry: { change: 'changed', what: about, ...attributes } });
    }
  }
  for (const a of onlyAfter) {
    found.push({
      at: a.start,
      entry: {
        change: 'added',
        what: `${a.label} ${quote(a)}${said(schema, a)}`,
        spans: { after: a },
      },
    });
  }
  for (const b of onlyBefore) {
    found.push({
      at: b.start,
      entry: {
        change: 'removed',
        what: `${b.label} ${quote(b)}${said(schema, b)}`,
        spans: { before: b },
      },
    });
  }
  // in the order of the text, whatever kind of difference it is
  return { entries: found.sort((x, y) => x.at - y.at).map((f) => f.entry), same };
}

export type TextMark = {
  /** the number of the entry in the list, counted from 1 */
  number: number;
  side: 'before' | 'after' | 'both';
  /** the span ends with this piece, so its note goes here */
  last: boolean;
};

/**
 * Cuts a text at the edges of the spans that differ. Spans of the two answers
 * may overlap, so a piece can carry several marks.
 */
export function markText(
  text: string,
  entries: readonly DiffEntry[],
): Array<{ text: string; start: number; marks: TextMark[] }> {
  type Marked = { start: number; end: number; number: number; side: TextMark['side'] };
  const ranges = entries.flatMap(({ spans }, i): Marked[] => {
    if (!spans) return [];
    const { before, after } = spans;
    const number = i + 1;
    if (before && after && before.start === after.start && before.end === after.end) {
      return [{ start: after.start, end: after.end, number, side: 'both' }];
    }
    return [
      ...(before
        ? [{ start: before.start, end: before.end, number, side: 'before' as const }]
        : []),
      ...(after ? [{ start: after.start, end: after.end, number, side: 'after' as const }] : []),
    ];
  });
  const inside = (at: number) => at > 0 && at < text.length;
  const cuts = [
    ...new Set([0, ...ranges.flatMap((r) => [r.start, r.end]).filter(inside), text.length]),
  ].sort((a, b) => a - b);
  return cuts.slice(0, -1).map((start, i) => ({
    text: text.slice(start, cuts[i + 1]),
    start,
    marks: ranges
      .filter((r) => r.start <= start && r.end > start)
      .map((r) => ({ number: r.number, side: r.side, last: r.end <= cuts[i + 1] })),
  }));
}

// ---------- boxes ----------

/** Two boxes that overlap less than this are two boxes, not one that was moved. */
const SAME_BOX_IOU = 0.2;

function boxCloseness(a: Box, b: Box): number {
  const overlap = iou(a, b);
  if (overlap < SAME_BOX_IOU) return 0;
  return overlap + (a.label === b.label ? 0.5 : 0);
}

/** Where a box is, in whole image pixels, in the words of `describeBox`. */
function place(box: Box): string {
  const n = Math.round;
  return `at ${n(box.x)}, ${n(box.y)}, ${n(box.w)} by ${n(box.h)} pixels`;
}

function diffBoxes(schema: BboxSchema, before: BboxAnswer, after: BboxAnswer): AnswerDiff {
  const { pairs, onlyBefore, onlyAfter } = pairUp(before.boxes, after.boxes, boxCloseness);
  const same: string[] = [];
  const entries: DiffEntry[] = [];
  for (const { before: b, after: a } of pairs) {
    const moved = a.x !== b.x || a.y !== b.y || a.w !== b.w || a.h !== b.h;
    const relabelled = a.label !== b.label;
    const attributes = diffAttributes(schema, b, a);
    const about = `${a.label}, ${place(a)}`;
    if (!moved && !relabelled) {
      if (!attributes) same.push(`${about}${said(schema, a)}`);
      else {
        entries.push({
          change: 'changed',
          what: about,
          ...attributes,
          boxes: { before: b, after: a },
        });
      }
      continue;
    }
    // a move of less than a pixel is a move, and must not read "10, was 10"
    const nudged = place(a) === place(b);
    entries.push({
      change: 'changed',
      ...(!moved
        ? { what: `Box ${place(a)}`, before: b.label, after: a.label }
        : relabelled
          ? {
              what: 'Box',
              before: `${b.label}, ${place(b)}`,
              after: `${a.label}, ${place(a)}`,
            }
          : nudged
            ? { what: `${a.label}, ${place(a)}, moved by less than a pixel` }
            : { what: a.label, before: place(b), after: place(a) }),
      boxes: { before: b, after: a },
    });
    // a line of its own; the picture carries the number of the one above
    if (attributes) entries.push({ change: 'changed', what: about, ...attributes });
  }
  for (const a of onlyAfter) {
    entries.push({
      change: 'added',
      what: `${a.label}, ${place(a)}${said(schema, a)}`,
      boxes: { after: a },
    });
  }
  for (const b of onlyBefore) {
    entries.push({
      change: 'removed',
      what: `${b.label}, ${place(b)}${said(schema, b)}`,
      boxes: { before: b },
    });
  }
  return { entries, same };
}

// ---------- pairwise ----------

const PREFERENCE_WORDS: Record<Preference, string> = {
  A: 'A is better',
  B: 'B is better',
  tie: 'About the same',
};

function diffPairwise(
  schema: PairwiseSchema,
  before: PairwiseAnswer,
  after: PairwiseAnswer,
): AnswerDiff {
  const entries: DiffEntry[] = [];
  const same: string[] = [];
  const compare = (what: string, b: string, a: string) => {
    if (a === b) same.push(`${what}: ${a}`);
    else entries.push({ change: 'changed', what, before: b, after: a });
  };
  compare('Preference', PREFERENCE_WORDS[before.preference], PREFERENCE_WORDS[after.preference]);
  // the rubric as it is now: a dimension that was removed is not compared, and
  // one added since has no score in an older answer
  const score = (value: number | undefined) => (value === undefined ? 'no score' : String(value));
  for (const dim of schema.dimensions) {
    for (const side of ['a', 'b'] as const) {
      compare(
        `${dim.label}, response ${side.toUpperCase()}`,
        score(before.scores[side][dim.key]),
        score(after.scores[side][dim.key]),
      );
    }
  }
  return withRationale({ entries, same }, before.rationale, after.rationale);
}

function withRationale({ entries, same }: AnswerDiff, before: string, after: string): AnswerDiff {
  if (before === after) return { entries, same: [...same, 'Rationale'] };
  const words = diffWords(before, after);
  return { entries: [...entries, { change: 'changed', what: 'Rationale', words }], same };
}

/** By the names of the columns: two people had other letters for the same response. */
function diffRanking(
  schema: RankingSchema,
  before: RankingAnswer,
  after: RankingAnswer,
): AnswerDiff {
  const entries: DiffEntry[] = [];
  const same: string[] = [];
  const compare = (what: string, b: string, a: string) => {
    if (a === b) same.push(`${what}: ${a}`);
    else entries.push({ change: 'changed', what, before: b, after: a });
  };
  compare('Order', rankingText(before.ranking), rankingText(after.ranking));
  const score = (answer: RankingAnswer, field: string, key: string) =>
    String(scoreOf(answer, field, key) ?? 'no score');
  for (const field of schema.responseFields.filter((name) => isPlaced(after.ranking, name))) {
    for (const { key, label } of schema.dimensions) {
      compare(`${label}, ${field}`, score(before, field, key), score(after, field, key));
    }
  }
  return withRationale({ entries, same }, before.rationale, after.rationale);
}

// ---------- words ----------

export type WordPiece = { change: 'same' | 'added' | 'removed'; text: string };

/** Scripts written without spaces are compared character by character. */
const NO_SPACES = '\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Thai}';
const WORD = new RegExp(
  `[${NO_SPACES}]\\s*|(?:(?![${NO_SPACES}])[\\p{L}\\p{M}\\p{N}_'’-])+\\s*|[^\\s]\\s*|^\\s+`,
  'gu',
);

/**
 * The most cells the table of `diffWords` may have. Two texts of a thousand
 * words that share nothing are about the limit; what is over it is shown as
 * one text replaced by another, which is what it is.
 */
export const MAX_WORD_CELLS = 1_000_000;

/** Two texts compared word by word: the longest common run of words stays. */
export function diffWords(before: string, after: string): WordPiece[] {
  const a = before.match(WORD) ?? [];
  const b = after.match(WORD) ?? [];
  const equal = (x: string, y: string) => x === y || x.trimEnd() === y.trimEnd();

  let head = 0;
  while (head < a.length && head < b.length && equal(a[head], b[head])) head += 1;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    equal(a[a.length - 1 - tail], b[b.length - 1 - tail])
  ) {
    tail += 1;
  }

  const pieces: WordPiece[] = [];
  const push = (change: WordPiece['change'], text: string) => {
    const last = pieces.at(-1);
    if (last?.change === change) last.text += text;
    else if (text) pieces.push({ change, text });
  };
  push('same', b.slice(0, head).join(''));

  const from = a.slice(head, a.length - tail);
  const to = b.slice(head, b.length - tail);
  if (from.length * to.length > MAX_WORD_CELLS) {
    push('removed', from.join(''));
    push('added', to.join(''));
  } else {
    // common[i][j]: how many words from[i..] and to[j..] have in common
    const width = to.length + 1;
    const common = new Uint16Array((from.length + 1) * width);
    for (let i = from.length - 1; i >= 0; i--) {
      for (let j = to.length - 1; j >= 0; j--) {
        common[i * width + j] = equal(from[i], to[j])
          ? common[(i + 1) * width + j + 1] + 1
          : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < from.length && j < to.length) {
      if (equal(from[i], to[j])) {
        push('same', to[j]);
        i += 1;
        j += 1;
      } else if (common[(i + 1) * width + j] >= common[i * width + j + 1]) {
        push('removed', from[i++]);
      } else {
        push('added', to[j++]);
      }
    }
    push('removed', from.slice(i).join(''));
    push('added', to.slice(j).join(''));
  }

  push('same', b.slice(b.length - tail).join(''));
  return pieces;
}

// ---------- in a sentence ----------

/** "2 differences", for the headline and the live region. */
export function countDifferences(diff: AnswerDiff): string {
  const n = diff.entries.length;
  if (n === 0) return 'No differences';
  return `${n} difference${n === 1 ? '' : 's'}`;
}
