/**
 * Two versions of a text compared line by line, for the instructions of a
 * project. Pure code: it returns rows of plain text, never HTML, so a page
 * that shows them as text cannot render what someone wrote into them.
 *
 * It compares the source, not the page Markdown makes of it: a line is what
 * the manager typed. A paragraph is often one long line, so a line that was
 * changed also says which words changed, and long stretches that stayed are
 * cut out of it.
 */
import { diffWords, type WordPiece } from './answer-diff';

export type LinePiece = WordPiece | { change: 'cut'; characters: number };

export type LineRow =
  | { kind: 'same'; before: number; after: number; text: string }
  | {
      kind: 'removed';
      /** its number in the text before */
      line: number;
      text: string;
      /** the line it became is the next row: which words went */
      words?: LinePiece[];
      /** the same line is still there, at this number */
      movedTo?: number;
      /** only spaces differ from the line it became */
      spacing?: true;
    }
  | {
      kind: 'added';
      /** its number in the text after */
      line: number;
      text: string;
      words?: LinePiece[];
      movedFrom?: number;
      spacing?: true;
    }
  /** lines that stayed and are left out */
  | { kind: 'gap'; lines: number };

export type TextDiff = {
  rows: LineRow[];
  /** lines with something on them; empty lines are in the rows but not counted */
  added: number;
  removed: number;
  changed: number;
  moved: number;
  /** too little in common to say which line became which */
  coarse: boolean;
  /** rows that were left out at the end of a very long comparison */
  rest: number;
};

/** Lines around a change that are shown with it. */
export const CONTEXT_LINES = 2;
/** More edits than this and the middle is one text replaced by another. */
export const MAX_EDITS = 1_000;
/** The most rows a comparison has; a page has to be able to show them. */
export const MAX_ROWS = 2_000;
/** A stretch of a changed line that stayed is cut when it is longer than this. */
export const LONG_STRETCH = 240;
const KEPT_OF_STRETCH = 80;
/** Work the word comparison may do for one page, in cells of its table. */
const WORD_BUDGET = 4_000_000;
/** Lines of one change that are matched to each other; more are only listed. */
const MAX_PAIR_CELLS = 10_000;
/** The share of words two lines have to have in common to be one line that was changed. */
const ALIKE = 0.4;

/** Line ends as one character, however the text was sent, and none at the end. */
export function normalText(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim();
}

/** Whether two texts are the same to a reader: line ends and the outer edge do not count. */
export function sameText(a: string, b: string): boolean {
  return normalText(a) === normalText(b);
}

export function compareTexts(before: string, after: string): TextDiff {
  const a = linesOf(before);
  const b = linesOf(after);
  const { steps, coarse } = lineSteps(a, b);

  // the changes between two lines that stayed, one block at a time
  const rows: LineRow[] = [];
  const counts = { added: 0, removed: 0, changed: 0, moved: 0 };
  const moves = coarse ? { to: new Map(), from: new Map() } : movedLines(a, b, steps);
  const budget = { words: WORD_BUDGET };
  let i = 0;
  while (i < steps.length) {
    const step = steps[i];
    if (step.kind === 'same') {
      rows.push({ kind: 'same', before: step.a + 1, after: step.b + 1, text: b[step.b] });
      i += 1;
      continue;
    }
    const gone: number[] = [];
    const come: number[] = [];
    for (; i < steps.length; i++) {
      const next = steps[i];
      if (next.kind === 'same') break;
      if (next.kind === 'removed') gone.push(next.a);
      else come.push(next.b);
    }
    rows.push(...block(a, b, gone, come, moves, budget, counts));
  }
  const shown = withoutUnchanged(rows);
  return {
    rows: shown.slice(0, MAX_ROWS),
    ...counts,
    coarse,
    rest: Math.max(0, shown.length - MAX_ROWS),
  };
}

/** The comparison in one sentence, for the heading and for a screen reader. */
export function describeTextDiff(diff: TextDiff): string {
  const parts = [
    diff.changed && `${lines(diff.changed)} changed`,
    diff.added && `${lines(diff.added)} added`,
    diff.removed && `${lines(diff.removed)} removed`,
    diff.moved && `${lines(diff.moved)} moved`,
  ].filter((part): part is string => Boolean(part));
  if (parts.length > 0) return `${parts.join(', ')}.`;
  return diff.rows.some((row) => row.kind === 'added' || row.kind === 'removed')
    ? 'Only empty lines changed.'
    : 'The two texts are the same.';
}

function lines(n: number): string {
  return `${n} line${n === 1 ? '' : 's'}`;
}

function linesOf(text: string): string[] {
  const normal = normalText(text);
  return normal === '' ? [] : normal.split('\n');
}

// ---------- which lines stayed ----------

type Step =
  | { kind: 'same'; a: number; b: number }
  | { kind: 'removed'; a: number }
  | { kind: 'added'; b: number };

function lineSteps(a: string[], b: string[]): { steps: Step[]; coarse: boolean } {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail += 1;
  }
  const steps: Step[] = [];
  for (let i = 0; i < head; i++) steps.push({ kind: 'same', a: i, b: i });
  const endA = a.length - tail;
  const endB = b.length - tail;
  const middle = shortestEdit(a.slice(head, endA), b.slice(head, endB));
  if (middle) {
    for (const step of middle) {
      if (step.kind === 'same') {
        steps.push({ kind: 'same', a: step.a + head, b: step.b + head });
      } else if (step.kind === 'removed') steps.push({ kind: 'removed', a: step.a + head });
      else steps.push({ kind: 'added', b: step.b + head });
    }
  } else {
    for (let i = head; i < endA; i++) steps.push({ kind: 'removed', a: i });
    for (let i = head; i < endB; i++) steps.push({ kind: 'added', b: i });
  }
  for (let i = 0; i < tail; i++) steps.push({ kind: 'same', a: endA + i, b: endB + i });
  return { steps, coarse: middle === null };
}

/**
 * The fewest lines to take out and put in that turn one text into the other
 * (Myers, "An O(ND) Difference Algorithm"). Its cost grows with the number of
 * changes and not with the length of the text, and it gives up, with null,
 * after `MAX_EDITS` of them.
 */
function shortestEdit(a: string[], b: string[]): Step[] | null {
  const ids = new Map<string, number>();
  const number = (line: string) => {
    let id = ids.get(line);
    if (id === undefined) ids.set(line, (id = ids.size));
    return id;
  };
  const x = Int32Array.from(a, number);
  const y = Int32Array.from(b, number);
  const most = Math.min(x.length + y.length, MAX_EDITS);
  // furthest[k + most]: how far into `x` a path on the diagonal k got
  const furthest = new Int32Array(2 * most + 2);
  const trace: Int32Array[] = [];
  for (let edits = 0; edits <= most; edits++) {
    trace.push(furthest.slice(most - edits, most + edits + 1));
    for (let k = -edits; k <= edits; k += 2) {
      const down = k === -edits || (k !== edits && furthest[most + k - 1] < furthest[most + k + 1]);
      let i = edits === 0 ? 0 : down ? furthest[most + k + 1] : furthest[most + k - 1] + 1;
      let j = i - k;
      while (i < x.length && j < y.length && x[i] === y[j]) {
        i += 1;
        j += 1;
      }
      furthest[most + k] = i;
      if (i >= x.length && j >= y.length) return walkBack(trace, edits, x.length, y.length);
    }
  }
  return null;
}

/** From the end of both texts back to their start, along the paths that were kept. */
function walkBack(trace: Int32Array[], edits: number, endA: number, endB: number): Step[] {
  const steps: Step[] = [];
  let i = endA;
  let j = endB;
  for (let d = edits; d > 0; d--) {
    // what was reached with d - 1 edits: `trace[d]` was kept before round d
    const reached = (k: number) => (Math.abs(k) >= d ? -1 : trace[d][k + d]);
    const k = i - j;
    const down = k === -d || (k !== d && reached(k - 1) < reached(k + 1));
    const from = down ? k + 1 : k - 1;
    const startA = reached(from);
    const startB = startA - from;
    const [stepA, stepB] = down ? [startA, startB + 1] : [startA + 1, startB];
    while (i > stepA && j > stepB) steps.push({ kind: 'same', a: --i, b: --j });
    if (down) steps.push({ kind: 'added', b: --j });
    else steps.push({ kind: 'removed', a: --i });
  }
  while (i > 0 && j > 0) steps.push({ kind: 'same', a: --i, b: --j });
  return steps.reverse();
}

// ---------- lines that moved ----------

type Moves = { to: Map<number, number>; from: Map<number, number> };

/**
 * A line that went in one place and came back word for word in another was
 * moved. Lines without a letter or a digit (empty ones, rules, fences) say
 * nothing about where they came from and are left alone.
 */
function movedLines(a: string[], b: string[], steps: Step[]): Moves {
  const gone = new Map<string, number[]>();
  for (const step of steps) {
    if (step.kind !== 'removed' || !/[\p{L}\p{N}]/u.test(a[step.a])) continue;
    const list = gone.get(a[step.a]);
    if (list) list.push(step.a);
    else gone.set(a[step.a], [step.a]);
  }
  const moves: Moves = { to: new Map(), from: new Map() };
  for (const step of steps) {
    if (step.kind !== 'added') continue;
    const from = gone.get(b[step.b])?.shift();
    if (from === undefined) continue;
    moves.to.set(from, step.b);
    moves.from.set(step.b, from);
  }
  return moves;
}

// ---------- one change ----------

type Counts = Pick<TextDiff, 'added' | 'removed' | 'changed' | 'moved'>;

/** The rows of one block of changes: a line next to what it became, the others in order. */
function block(
  a: string[],
  b: string[],
  gone: number[],
  come: number[],
  moves: Moves,
  budget: { words: number },
  counts: Counts,
): LineRow[] {
  const rows: LineRow[] = [];
  const written = (text: string) => text.trim() !== '';
  const goneRow = (line: number) => {
    const to = moves.to.get(line);
    if (to === undefined && written(a[line])) counts.removed += 1;
    rows.push({
      kind: 'removed',
      line: line + 1,
      text: a[line],
      ...(to === undefined ? {} : { movedTo: to + 1 }),
    });
  };
  const comeRow = (line: number) => {
    const from = moves.from.get(line);
    if (from !== undefined) counts.moved += 1;
    else if (written(b[line])) counts.added += 1;
    rows.push({
      kind: 'added',
      line: line + 1,
      text: b[line],
      ...(from === undefined ? {} : { movedFrom: from + 1 }),
    });
  };

  const pairs = alike(
    a,
    b,
    gone.filter((line) => written(a[line]) && !moves.to.has(line)),
    come.filter((line) => written(b[line]) && !moves.from.has(line)),
  );
  let g = 0;
  let c = 0;
  for (const [from, to] of pairs) {
    while (gone[g] !== from) goneRow(gone[g++]);
    while (come[c] !== to) comeRow(come[c++]);
    g += 1;
    c += 1;
    counts.changed += 1;
    const spacing = squeezed(a[from]) === squeezed(b[to]) ? { spacing: true as const } : {};
    const words = spacing.spacing ? null : wordsOf(a[from], b[to], budget);
    rows.push({
      kind: 'removed',
      line: from + 1,
      text: a[from],
      ...spacing,
      ...(words ? { words: cutLong(words.filter((w) => w.change !== 'added')) } : {}),
    });
    rows.push({
      kind: 'added',
      line: to + 1,
      text: b[to],
      ...spacing,
      ...(words ? { words: cutLong(words.filter((w) => w.change !== 'removed')) } : {}),
    });
  }
  while (g < gone.length) goneRow(gone[g++]);
  while (c < come.length) comeRow(come[c++]);
  return rows;
}

function squeezed(text: string): string {
  return text.replace(/\s+/g, '');
}

function wordSet(text: string): Set<string> {
  // the first part of a very long line is enough to recognise it
  return new Set(
    text
      .slice(0, 5_000)
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [],
  );
}

/** How much two lines have in common, from 0 to 1, by the words that are in both. */
function likeness(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let both = 0;
  for (const word of a) if (b.has(word)) both += 1;
  return (2 * both) / (a.size + b.size);
}

/** Which removed line became which added one: the pairs with most in common, in order. */
function alike(a: string[], b: string[], gone: number[], come: number[]): Array<[number, number]> {
  if (gone.length === 0 || come.length === 0) return [];
  if (gone.length * come.length > MAX_PAIR_CELLS) return [];
  const from = gone.map((line) => wordSet(a[line]));
  const to = come.map((line) => wordSet(b[line]));
  const score = (i: number, j: number) => {
    if (squeezed(a[gone[i]]) === squeezed(b[come[j]])) return 1;
    const value = likeness(from[i], to[j]);
    return value >= ALIKE ? value : 0;
  };
  const width = come.length + 1;
  const scores = new Float64Array(gone.length * come.length);
  const best = new Float64Array((gone.length + 1) * width);
  for (let i = gone.length - 1; i >= 0; i--) {
    for (let j = come.length - 1; j >= 0; j--) {
      const pair = (scores[i * come.length + j] = score(i, j));
      best[i * width + j] = Math.max(
        best[(i + 1) * width + j],
        best[i * width + j + 1],
        pair > 0 ? pair + best[(i + 1) * width + j + 1] : 0,
      );
    }
  }
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < gone.length && j < come.length) {
    const pair = scores[i * come.length + j];
    if (pair > 0 && best[i * width + j] === pair + best[(i + 1) * width + j + 1]) {
      pairs.push([gone[i++], come[j++]]);
    } else if (best[(i + 1) * width + j] >= best[i * width + j + 1]) i += 1;
    else j += 1;
  }
  return pairs;
}

/** The words of a changed line, or null when this page has compared enough already. */
function wordsOf(before: string, after: string, budget: { words: number }): WordPiece[] | null {
  // a word is at least two characters with the space after it, more or less
  const cells = Math.min((before.length / 2) * (after.length / 2), 1_000_000);
  if (cells > budget.words) return null;
  budget.words -= cells;
  return diffWords(before, after);
}

/** Long stretches that stayed keep their ends, so that the change is found. */
function cutLong(oneSide: WordPiece[]): LinePiece[] {
  // without the words of the other line, stretches that stayed can touch
  const pieces: WordPiece[] = [];
  for (const piece of oneSide) {
    const last = pieces.at(-1);
    if (last?.change === piece.change) last.text += piece.text;
    else pieces.push({ ...piece });
  }
  return pieces.flatMap((piece, i): LinePiece[] => {
    if (piece.change !== 'same' || piece.text.length <= LONG_STRETCH) return [piece];
    // by characters and not by code units, so no letter is cut in two
    const text = [...piece.text];
    const start = i === 0 ? [] : text.slice(0, KEPT_OF_STRETCH);
    const end = i === pieces.length - 1 ? [] : text.slice(-KEPT_OF_STRETCH);
    const characters = text.length - start.length - end.length;
    if (characters <= 0) return [piece];
    return [
      ...(start.length ? [{ change: 'same' as const, text: start.join('') }] : []),
      { change: 'cut' as const, characters },
      ...(end.length ? [{ change: 'same' as const, text: end.join('') }] : []),
    ];
  });
}

// ---------- what is left out ----------

/** Leaves out the lines that stayed, but for a few around each change. */
function withoutUnchanged(rows: LineRow[]): LineRow[] {
  const keep = new Array<boolean>(rows.length).fill(false);
  rows.forEach((row, i) => {
    if (row.kind === 'same') return;
    const last = Math.min(rows.length - 1, i + CONTEXT_LINES);
    for (let k = Math.max(0, i - CONTEXT_LINES); k <= last; k++) keep[k] = true;
  });
  const shown: LineRow[] = [];
  for (let i = 0; i < rows.length; i++) {
    if (keep[i]) {
      shown.push(rows[i]);
      continue;
    }
    let end = i;
    while (end < rows.length && !keep[end]) end += 1;
    // a single line takes no more room than saying that it is left out
    if (end - i === 1) shown.push(rows[i]);
    else shown.push({ kind: 'gap', lines: end - i });
    i = end - 1;
  }
  return shown;
}
