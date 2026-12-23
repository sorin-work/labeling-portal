import type {
  Answer,
  BboxAnswer,
  Box,
  ClassificationAnswer,
  ConversationAnswer,
  NerAnswer,
  PairwiseAnswer,
  Preference,
  RankingAnswer,
  Span,
} from './answers';
import { mergeAttributes, withAttributes } from './attributes';
import { asked, isEmpty, meanOfParts, ratingOf, turnAnswer } from './conversation';
import type { ConversationSchema, Dimension, TurnAnswer } from './conversation-schema';
import { formInputs, isFreeText, shownIds, shownValues, valueOf } from './form-answer';
import type { FormAnswer, FormInput, FormSchema, FormValue } from './form-schema';
import { iou, round } from './geometry';
import {
  isTree,
  labelIdPath,
  mayAnswer,
  settleLabels,
  sharedPart,
  withBranches,
  type LabelNode,
} from './label-tree';
import { mergeRankings } from './ranking';
import type { BboxSchema, NerSchema, TaskSchema } from './task-schema';

export type Consensus = {
  /** The merged answer, or null when annotators split evenly. */
  answer: Answer | null;
  /**
   * 0..1, how strongly annotators agreed. Null when there was nothing to
   * compare, which only a form with nothing but free text can give, or a
   * conversation that is only rewritten.
   */
  agreement: number | null;
  annotators: number;
};

const BOX_MATCH_IOU = 0.5;

function majority(n: number): number {
  return Math.floor(n / 2) + 1;
}

function tally<T extends string>(values: T[]): Array<[T, number]> {
  const counts = new Map<T, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

export function classificationConsensus(
  answers: ClassificationAnswer[],
  multiple: boolean,
): Consensus {
  const n = answers.length;
  if (n === 0) return { answer: null, agreement: 0, annotators: 0 };

  if (!multiple) {
    const ranked = tally(answers.map((a) => a.labels[0]));
    const [top, count] = ranked[0];
    const tied = ranked.length > 1 && ranked[1][1] === count;
    return {
      answer: tied ? null : { labels: [top] },
      agreement: round(count / n, 4),
      annotators: n,
    };
  }

  const ranked = tally(answers.flatMap((a) => a.labels));
  const labels = ranked.filter(([, c]) => c >= majority(n)).map(([l]) => l);
  // agreement for multi-label: mean share of annotators behind each chosen label
  const support = ranked.length ? ranked.reduce((s, [, c]) => s + c / n, 0) / ranked.length : 1;
  return { answer: { labels }, agreement: round(support, 4), annotators: n };
}

/**
 * Labels of a tree. Who says "Shoes > Boots" says "Shoes" as well.
 *
 * With one label for each answer it is found level by level: of the answers
 * still in the branch, the label that most of them have next is taken, and to
 * stop at the branch counts as one more thing they can have next. Where two
 * come out even, nobody knows which, and a person decides. The agreement is
 * the mean of what each answer shares with the result (`sharedPart`), or,
 * without a result, with the answer the others share most with. Boots against
 * Sandals, both shoes, is 75% that way: one is right and one is half right.
 *
 * With several labels, a label counts when a majority has it or something
 * under it, and of these the deepest that can be an answer are the result.
 * The agreement is the share of annotators behind each label that is on the
 * way to anybody's answer, averaged over these labels.
 */
export function treeConsensus(
  schema: { labels: LabelNode[]; stopAtBranch?: boolean; multiple: boolean },
  answers: ClassificationAnswer[],
): Consensus {
  const n = answers.length;
  if (n === 0) return { answer: null, agreement: 0, annotators: 0 };
  const tree = schema.labels;

  if (schema.multiple) {
    const given = new Set(answers.flatMap((a) => a.labels));
    const ranked = tally(answers.flatMap((a) => [...withBranches(tree, a.labels)]));
    const labels = ranked
      .filter(([id, count]) => count >= majority(n) && (given.has(id) || mayAnswer(schema, id)))
      .map(([id]) => id);
    const support = ranked.length ? ranked.reduce((s, [, c]) => s + c / n, 0) / ranked.length : 1;
    return {
      answer: { labels: settleLabels(tree, labels) },
      agreement: round(support, 4),
      annotators: n,
    };
  }

  const picked = answers.map((a) => a.labels[0]);
  const share = (label: string) =>
    picked.reduce((sum, other) => sum + sharedPart(tree, [label], [other]), 0) / n;
  const winner = topOfTree(picked.map((label) => labelIdPath(tree, label)));
  const agreement =
    winner === null
      ? Math.max(...[...new Set(picked)].map((label) => share(label)))
      : share(winner);
  return {
    answer: winner === null ? null : { labels: [winner] },
    agreement: round(agreement, 4),
    annotators: n,
  };
}

/** The label most of the answers lead to, given the ids on the way to each; null when two come out even. */
function topOfTree(ways: string[][]): string | null {
  const STOP = '';
  let inBranch = ways;
  for (let level = 0; ; level += 1) {
    const ranked = tally(inBranch.map((way) => way[level] ?? STOP));
    const [next, count] = ranked[0];
    if (ranked.length > 1 && ranked[1][1] === count) return null;
    if (next === STOP) return inBranch.find((way) => way.length === level)![level - 1];
    inBranch = inBranch.filter((way) => way[level] === next);
  }
}

/**
 * `dimensions` are the rubric keys of the schema. With them the merged scores
 * hold exactly the current rubric, so the scores of a dimension that was
 * removed from the schema are not averaged into new consensus answers.
 *
 * A score is the mean over the answers that have one. An answer from before
 * a dimension was added to the rubric has none, and counting it as 0 would
 * pull the mean down. A dimension nobody scored is left out.
 */
export function pairwiseConsensus(answers: PairwiseAnswer[], dimensions?: string[]): Consensus {
  const n = answers.length;
  if (n === 0) return { answer: null, agreement: 0, annotators: 0 };
  const ranked = tally<Preference>(answers.map((a) => a.preference));
  const [top, count] = ranked[0];
  const tied = ranked.length > 1 && ranked[1][1] === count;

  const mean = (side: 'a' | 'b') => {
    const keys = dimensions ?? Object.keys(answers[0].scores[side]);
    const means: Record<string, number> = {};
    for (const key of keys) {
      const scores = answers
        .map((a) => a.scores[side][key])
        .filter((score) => typeof score === 'number');
      if (scores.length === 0) continue;
      means[key] = round(scores.reduce((sum, score) => sum + score, 0) / scores.length);
    }
    return means;
  };

  return {
    answer: tied
      ? null
      : { preference: top, scores: { a: mean('a'), b: mean('b') }, rationale: '' },
    agreement: round(count / n, 4),
    annotators: n,
  };
}

function spanKey(s: Span): string {
  return `${s.start}:${s.end}:${s.label}`;
}

/** The spans two answers share: exact boundaries and the same label. */
export function matchSpans(a: Span[], b: Span[]): Array<[Span, Span]> {
  const own = new Map(a.map((s) => [spanKey(s), s]));
  return b.flatMap((s): Array<[Span, Span]> => {
    const match = own.get(spanKey(s));
    return match ? [[match, s]] : [];
  });
}

/** F1 between two span sets using exact boundary and label matches. */
export function spanF1(a: Span[], b: Span[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  return (2 * matchSpans(a, b).length) / (a.length + b.length);
}

function meanPairwise<T>(items: T[], score: (a: T, b: T) => number): number {
  if (items.length < 2) return 1;
  let total = 0;
  let pairs = 0;
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      total += score(items[i], items[j]);
      pairs += 1;
    }
  }
  return total / pairs;
}

/**
 * The spans that more than half of the people marked. What they said about a
 * span is merged on its own (`mergeAttributes`): the value most of them gave,
 * open on a tie. It does not touch the agreement, which is about the spans.
 */
export function nerConsensus(answers: NerAnswer[], schema?: NerSchema): Consensus {
  const n = answers.length;
  if (n === 0) return { answer: null, agreement: 0, annotators: 0 };
  const counts = new Map<string, { span: Span; count: number; all: Span[] }>();
  for (const answer of answers) {
    for (const span of answer.spans) {
      const entry = counts.get(spanKey(span)) ?? { span, count: 0, all: [] };
      entry.count += 1;
      entry.all.push(span);
      counts.set(spanKey(span), entry);
    }
  }
  const spans = [...counts.values()]
    .filter((e) => e.count >= majority(n))
    .map((e) => withAttributes(e.span, mergeAttributes(e.span.label, e.all, schema)))
    .sort((a, b) => a.start - b.start);
  return {
    answer: { spans },
    agreement: round(
      meanPairwise(answers, (a, b) => spanF1(a.spans, b.spans)),
      4,
    ),
    annotators: n,
  };
}

/**
 * Puts the things of two lists together one to one, the best-overlapping pairs
 * first, as pairs of their places in the lists. `overlap` says how much two of
 * them share, 0 to 1; under one half they are not the same thing.
 */
export function bestPairs<T>(
  a: readonly T[],
  b: readonly T[],
  overlap: (a: T, b: T) => number,
): Array<[number, number]> {
  const pairs: Array<{ i: number; j: number; score: number }> = [];
  a.forEach((one, i) =>
    b.forEach((other, j) => {
      const score = overlap(one, other);
      if (score >= BOX_MATCH_IOU) pairs.push({ i, j, score });
    }),
  );
  pairs.sort((x, y) => y.score - x.score);
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  const matched: Array<[number, number]> = [];
  for (const { i, j } of pairs) {
    if (usedA.has(i) || usedB.has(j)) continue;
    usedA.add(i);
    usedB.add(j);
    matched.push([i, j]);
  }
  return matched;
}

/** How much two boxes of one label overlap; boxes of two labels never match. */
export const sameLabelOverlap = (a: Box, b: Box): number => (a.label === b.label ? iou(a, b) : 0);

/**
 * The boxes two answers share. They match one to one on label and IoU >= 0.5,
 * taking the best-overlapping pairs first, so one box can never count for two.
 */
export function matchBoxes(a: Box[], b: Box[]): Array<[Box, Box]> {
  return bestPairs(a, b, sameLabelOverlap).map(([i, j]) => [a[i], b[j]]);
}

/** F1 between two box sets, on the boxes that match (`matchBoxes`). */
export function boxF1(a: Box[], b: Box[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  return (2 * matchBoxes(a, b).length) / (a.length + b.length);
}

/** The boxes or spans that two answers share, for comparing what is said about them. */
export function matchedObjects(
  schema: TaskSchema,
  a: Answer,
  b: Answer,
): Array<[Box, Box] | [Span, Span]> {
  if (schema.kind === 'bbox') return matchBoxes((a as BboxAnswer).boxes, (b as BboxAnswer).boxes);
  if (schema.kind === 'ner') return matchSpans((a as NerAnswer).spans, (b as NerAnswer).spans);
  return [];
}

/**
 * The boxes that more than half of the people drew, each at the mean of
 * theirs. Attributes are merged as for spans (`nerConsensus`).
 */
export function bboxConsensus(answers: BboxAnswer[], schema?: BboxSchema): Consensus {
  const n = answers.length;
  if (n === 0) return { answer: null, agreement: 0, annotators: 0 };
  // greedy clustering: each box joins the first cluster it overlaps enough
  const clusters: Array<{ label: string; boxes: Box[]; owners: Set<number> }> = [];
  answers.forEach((answer, owner) => {
    for (const box of answer.boxes) {
      const cluster = clusters.find(
        (c) =>
          c.label === box.label && !c.owners.has(owner) && iou(c.boxes[0], box) >= BOX_MATCH_IOU,
      );
      if (cluster) {
        cluster.boxes.push(box);
        cluster.owners.add(owner);
      } else {
        clusters.push({ label: box.label, boxes: [box], owners: new Set([owner]) });
      }
    }
  });
  const avg = (boxes: Box[], key: 'x' | 'y' | 'w' | 'h') =>
    round(boxes.reduce((s, b) => s + b[key], 0) / boxes.length, 1);
  const boxes = clusters
    .filter((c) => c.owners.size >= majority(n))
    .map((c) =>
      withAttributes<Box>(
        {
          x: avg(c.boxes, 'x'),
          y: avg(c.boxes, 'y'),
          w: avg(c.boxes, 'w'),
          h: avg(c.boxes, 'h'),
          label: c.label,
        },
        mergeAttributes(c.label, c.boxes, schema),
      ),
    );
  return {
    answer: { boxes, imageWidth: answers[0].imageWidth, imageHeight: answers[0].imageHeight },
    agreement: round(
      meanPairwise(answers, (a, b) => boxF1(a.boxes, b.boxes)),
      4,
    ),
    annotators: n,
  };
}

/** Values of one input by how many gave them, most first. Left open counts as an answer too. */
function tallyValues(values: Array<FormValue | undefined>): Array<[FormValue | undefined, number]> {
  return tally(values.map((value) => JSON.stringify(value ?? null))).map(([json, count]) => [
    (JSON.parse(json) as FormValue | null) ?? undefined,
    count,
  ]);
}

/**
 * The middle value. Between two middle values it is halfway, and for ratings
 * and whole numbers that is rounded down, so that the result is always a
 * value a person could have entered (a consensus can become a gold answer).
 */
function median(values: number[], whole: boolean): number {
  const sorted = [...values].sort((a, b) => a - b);
  const low = sorted[Math.floor((sorted.length - 1) / 2)];
  const high = sorted[Math.floor(sorted.length / 2)];
  if (low === high) return low;
  const middle = Number(((low + high) / 2).toPrecision(15));
  return whole ? Math.floor(middle) : middle;
}

/** What the people who were asked a question said together, or undefined when they split. */
function mergeInput(input: FormInput, values: Array<FormValue | undefined>): FormValue | undefined {
  const n = values.length;
  if (n === 0 || isFreeText(input)) return undefined;
  switch (input.type) {
    case 'multi_choice': {
      const picked = (choice: string) =>
        values.filter((v) => Array.isArray(v) && v.includes(choice));
      const kept = input.choices
        .map((c) => c.value)
        .filter((choice) => picked(choice).length >= majority(n));
      return kept.length ? kept : undefined;
    }
    case 'rating':
    case 'number': {
      const given = values.filter((v): v is number => typeof v === 'number');
      if (given.length < majority(n)) return undefined;
      return median(given, input.type === 'rating' || input.integer);
    }
    default: {
      const [top, next] = tallyValues(values);
      return next && next[1] === top[1] ? undefined : top[0];
    }
  }
}

/** How much the people who were asked a question agree on it, from 0 to 1. */
function inputAgreement(input: FormInput, values: Array<FormValue | undefined>): number {
  const n = values.length;
  switch (input.type) {
    case 'multi_choice': {
      // as for a classification with several labels
      const ranked = tally(values.flatMap((v) => (Array.isArray(v) ? v : [])));
      return ranked.length ? ranked.reduce((sum, [, c]) => sum + c / n, 0) / ranked.length : 1;
    }
    case 'rating':
      // a scale has an order: next to each other is nearly the same
      return meanPairwise(values, (a, b) => {
        if (typeof a !== 'number' || typeof b !== 'number') return a === b ? 1 : 0;
        return 1 - Math.abs(a - b) / (input.max - 1);
      });
    default:
      return tallyValues(values)[0][1] / n;
  }
}

/**
 * Merges form answers question by question.
 *
 * - Single choice and yes/no: the value most people gave; none on a tie.
 * - Multiple choice: the choices more than half picked.
 * - Rating and number: the median, when more than half gave one.
 * - Free text is never merged. Two people do not write the same sentence, and
 *   picking one of them would call one person's words the group's.
 *
 * Only the people who were asked a question have a say in it. It is part of
 * the merged answer only when the merged answers before it ask it, so the
 * result never holds a value that its own answers would hide.
 *
 * A question without a result is left out, the others stay. The answer is
 * null when that leaves nothing of what people entered. One answer alone is
 * its own consensus, texts included: there is nothing to merge.
 *
 * Agreement is the mean over the questions that at least two people were
 * asked, free text aside. When people disagree on an answer that opens a
 * further question, that disagreement counts once, there.
 */
export function formConsensus(schema: FormSchema, answers: FormAnswer[]): Consensus {
  const n = answers.length;
  if (n === 0) return { answer: null, agreement: 0, annotators: 0 };
  const given = answers.map((a) => shownValues(schema, a.values));
  if (n === 1) return { answer: { values: given[0] }, agreement: 1, annotators: 1 };

  const asked = given.map((values) => shownIds(schema, values));
  const merged: Record<string, FormValue> = {};
  const agreements: number[] = [];
  for (const input of formInputs(schema)) {
    if (isFreeText(input)) continue;
    const values = given
      .filter((_, i) => asked[i].has(input.id))
      .map((all) => valueOf(all, input.id));
    if (values.length >= 2) agreements.push(inputAgreement(input, values));
    // conditions only look back, so what is merged so far decides
    if (!shownIds(schema, merged).has(input.id)) continue;
    const value = mergeInput(input, values);
    if (value !== undefined) merged[input.id] = value;
  }
  const lost = Object.keys(merged).length === 0 && given.some((all) => Object.keys(all).length > 0);
  return {
    answer: lost ? null : { values: merged },
    agreement: agreements.length
      ? round(agreements.reduce((sum, a) => sum + a, 0) / agreements.length, 4)
      : null,
    annotators: n,
  };
}

/** How close ratings on a scale are, over every pair: next to each other is nearly the same. */
function ratingAgreement(values: number[], scale: number): number {
  return meanPairwise(values, (a, b) => 1 - Math.abs(a - b) / (scale - 1));
}

/**
 * Merges what people said about a conversation, turn by turn.
 *
 * - A rating: the median, rounded down between two, when more than half gave
 *   one.
 * - Tags of a turn: those that more than half of the people chose there.
 * - Where it went wrong: the turn most people named, "nowhere" included; none
 *   on a tie.
 * - Rewrites are never merged: two people do not write the same answer, and
 *   picking one would call one person's words the group's.
 *
 * The answer is null when nothing comes of what people said. One answer
 * alone is its own consensus, its rewrites included.
 *
 * Agreement is measured on every turn by itself, how close the ratings are
 * and how far the tags are shared, and then averaged (`meanOfParts`).
 */
export function conversationConsensus(
  schema: ConversationSchema,
  answers: ConversationAnswer[],
): Consensus {
  const n = answers.length;
  if (n === 0) return { answer: null, agreement: 0, annotators: 0 };
  const given = answers.map((answer) => asked(schema, answer));
  if (n === 1) return { answer: given[0], agreement: 1, annotators: 1 };

  const merge = (dimensions: readonly Dimension[], all: Array<unknown>) => {
    const ratings: Record<string, number> = {};
    const agreements: number[] = [];
    for (const { key } of dimensions) {
      const values = all.flatMap((r) => ratingOf(r, key) ?? []);
      if (values.length >= majority(n)) ratings[key] = median(values, true);
      if (values.length >= 2) agreements.push(ratingAgreement(values, schema.scale));
    }
    return { ratings, agreements };
  };

  const turns: TurnAnswer[] = [];
  const turnAgreements: number[][] = [];
  const numbers = [...new Set(given.flatMap((a) => a.turns.map((t) => t.turn)))];
  for (const turn of numbers.sort((a, b) => a - b)) {
    const entries = given.map((a) => turnAnswer(a, turn));
    const { ratings, agreements } = merge(
      schema.dimensions,
      entries.map((e) => e?.ratings),
    );
    // an answer from before the project had tags says nothing about them
    const tagged = entries.flatMap((e) => (e?.tags ? [e.tags] : []));
    const ranked = tally(tagged.flat());
    if (tagged.length >= 2) {
      // as for a classification with several labels
      agreements.push(
        ranked.length
          ? ranked.reduce((sum, [, c]) => sum + c / tagged.length, 0) / ranked.length
          : 1,
      );
    }
    const kept = ranked.filter(([, c]) => c >= majority(tagged.length)).map(([tag]) => tag);
    const tags = tagged.length > 0 ? schema.tags.filter((t) => kept.includes(t)) : undefined;
    if (Object.keys(ratings).length > 0 || tags) {
      turns.push({ turn, ratings, ...(tags ? { tags } : {}) });
    }
    turnAgreements.push(agreements);
  }

  const whole = merge(
    schema.overall,
    given.map((a) => a.overall),
  );
  const places = given.flatMap((a) => (a.wrongTurn === undefined ? [] : [String(a.wrongTurn)]));
  const [top, next] = tally(places);
  const merged: ConversationAnswer = { turns, overall: whole.ratings };
  if (top && next?.[1] !== top[1]) {
    merged.wrongTurn = top[0] === 'null' ? null : Number(top[0]);
  }

  const lost = isEmpty(merged) && !given.every(isEmpty);
  const agreement = meanOfParts({
    turns: turnAgreements,
    overall: whole.agreements,
    wrongTurn: places.length >= 2 ? top[1] / places.length : null,
  });
  return {
    answer: lost ? null : merged,
    agreement: agreement === null ? null : round(agreement, 4),
    annotators: n,
  };
}

/** Merges the accepted answers of one task into a single consensus answer. */
export function consensus(schema: TaskSchema, answers: Answer[]): Consensus {
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification':
      return isTree(schema.labels)
        ? treeConsensus({ ...schema, labels: schema.labels }, answers as ClassificationAnswer[])
        : classificationConsensus(answers as ClassificationAnswer[], schema.multiple);
    case 'pairwise':
      return pairwiseConsensus(
        answers as PairwiseAnswer[],
        schema.dimensions.map((d) => d.key),
      );
    case 'ner':
      return nerConsensus(answers as NerAnswer[], schema);
    case 'bbox':
      return bboxConsensus(answers as BboxAnswer[], schema);
    case 'form':
      return formConsensus(schema, answers as FormAnswer[]);
    case 'conversation':
      return conversationConsensus(schema, answers as ConversationAnswer[]);
    case 'ranking': {
      const { answer, agreement } = mergeRankings(schema, answers as RankingAnswer[]);
      return { answer, agreement: round(agreement, 4), annotators: answers.length };
    }
  }
}
