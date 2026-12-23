import {
  validateBbox,
  validateClassification,
  validateNer,
  type Answer,
  type AnswerResult,
  type BboxAnswer,
  type ClassificationAnswer,
  type ConversationAnswer,
  type NerAnswer,
  type PairwiseAnswer,
  type RankingAnswer,
} from './answers';
import { compareAttributes } from './attributes';
import { boxF1, matchedObjects, spanF1 } from './consensus';
import {
  asked,
  describeConversation,
  fitConversation,
  meanOfParts,
  nothingToScore,
  ratingOf,
  turnAnswer,
  validateConversation,
  type ConversationPurpose,
} from './conversation';
import type { ConversationSchema } from './conversation-schema';
import {
  describeForm,
  formInputs,
  isFreeText,
  onlyFreeText,
  shownValues,
  validateForm,
  valueOf,
  type FormPurpose,
} from './form-answer';
import type { FormAnswer, FormSchema } from './form-schema';
import { round } from './geometry';
import { findLabel, isTree, labelText, sharedPart, type LabelNode } from './label-tree';
import { describeRanking, orderLikeness, validateRanking } from './ranking';
import type { TaskSchema } from './task-schema';

export function decode(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const text = raw.trim();
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      return JSON.parse(text);
    } catch {
      return raw;
    }
  }
  return text;
}

/**
 * Reads an expected answer or a suggestion for a form. Besides `{ values }`
 * a bare value is taken as the answer to the form's main question: one of
 * its choices, or yes or no.
 */
export function parseFormAnswer(
  schema: FormSchema,
  raw: unknown,
  purpose: Exclude<FormPurpose, 'answer'>,
): AnswerResult {
  const value = decode(raw);
  if (typeof value !== 'string' && typeof value !== 'boolean') {
    return validateForm(schema, value, purpose);
  }
  const main = formInputs(schema).find((input) => input.id === schema.mainInput);
  if (!main) {
    return { ok: false, error: 'It has to be JSON such as {"values": {…}} for this form' };
  }
  const said = main.type === 'yes_no' ? YES_NO[String(value).toLowerCase()] : value;
  return validateForm(schema, { values: { [main.id]: said ?? value } }, purpose);
}

const YES_NO: Partial<Record<string, boolean>> = { yes: true, no: false, true: true, false: false };

/**
 * Reads an expected answer or a suggestion for a conversation. A bare number,
 * or "none", says where it went wrong, where the project asks for that.
 */
export function parseConversationAnswer(
  schema: ConversationSchema,
  data: Record<string, unknown>,
  raw: unknown,
  purpose: Exclude<ConversationPurpose, 'answer'>,
): AnswerResult {
  const value = decode(raw);
  if (schema.markWrongTurn && (typeof value === 'number' || typeof value === 'string')) {
    const place = String(value).toLowerCase();
    if (place === 'none' || /^\d{1,4}$/.test(place)) {
      const wrongTurn = place === 'none' ? null : Number(place);
      return validateConversation(schema, data, { wrongTurn }, purpose);
    }
  }
  const read = validateConversation(schema, data, value, purpose);
  if (!read.ok || purpose === 'gold') return read;
  // A suggestion that leaves nothing open is kept the way it is handed in,
  // or an answer nobody changed would count as changed.
  const whole = validateConversation(schema, data, read.answer);
  return whole.ok ? whole : read;
}

/**
 * The labels of an expected answer or a suggestion, for a tree: a file has
 * ids where it comes from an export, and paths or names where a person wrote
 * it. What has another form is left for the validator to refuse.
 */
function readTreeLabels(
  labels: LabelNode[],
  value: unknown,
): { ok: true; value: unknown } | { ok: false; error: string } {
  const written = (value as { labels?: unknown } | null)?.labels;
  if (!Array.isArray(written)) return { ok: true, value };
  const ids: unknown[] = [];
  for (const label of written) {
    if (typeof label !== 'string') return { ok: true, value };
    const found = findLabel(labels, label);
    if (!found.ok) return found;
    ids.push(found.id);
  }
  return { ok: true, value: { labels: ids } };
}

/**
 * Reads a gold answer from an import row. Besides full answer objects, short
 * forms are accepted: "label" or "a|b" for classification, with the path or
 * the id of a label where the labels are a tree, "A", "B" or "tie"
 * for pairwise preferences, the main question's answer for a form, and the
 * turn where it went wrong, or "none", for a conversation, and
 * `response_b > response_a = response_c` for a ranking. The attributes of
 * a box or an entity may be left open, required ones too: what is open is
 * then not scored.
 */
export function parseGold(
  schema: TaskSchema,
  data: Record<string, unknown>,
  raw: unknown,
): AnswerResult {
  const value = decode(raw);
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification': {
      const written =
        typeof value === 'string' ? { labels: value.split('|').map((l) => l.trim()) } : value;
      if (!isTree(schema.labels)) return validateClassification(schema, written);
      const read = readTreeLabels(schema.labels, written);
      return read.ok ? validateClassification(schema, read.value) : read;
    }
    case 'ner':
      return validateNer(schema, data, value, true);
    case 'pairwise': {
      const preference =
        typeof value === 'string' ? value : (value as { preference?: unknown } | null)?.preference;
      if (preference !== 'A' && preference !== 'B' && preference !== 'tie') {
        return { ok: false, error: 'Gold preference must be A, B or tie' };
      }
      // as for an annotator's answer: no tie where the schema does not allow one
      if (preference === 'tie' && !schema.allowTie) {
        return { ok: false, error: 'Ties are not allowed here' };
      }
      return { ok: true, answer: { preference, scores: { a: {}, b: {} }, rationale: '' } };
    }
    case 'bbox': {
      const box = (value ?? {}) as Record<string, unknown>;
      return validateBbox(
        schema,
        {
          imageWidth: Number(data.width) || undefined,
          imageHeight: Number(data.height) || undefined,
          ...box,
        },
        true,
      );
    }
    case 'form':
      return parseFormAnswer(schema, value, 'gold');
    case 'conversation':
      return parseConversationAnswer(schema, data, value, 'gold');
    case 'ranking':
      return validateRanking(schema, data, value, 'gold');
  }
}

/**
 * A stored consensus as an expected answer, or null when there is nothing in
 * it that could be scored. What the schema has stopped asking for since is
 * left out first: a consensus keeps it, and an expected answer that somebody
 * writes may not have it.
 */
export function goldFromConsensus(
  schema: TaskSchema,
  data: Record<string, unknown>,
  consensus: unknown,
): AnswerResult | null {
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification':
    case 'ner':
    case 'pairwise':
    case 'bbox':
    case 'ranking':
      return parseGold(schema, data, consensus);
    case 'form':
      return onlyFreeText(schema, consensus) ? null : parseGold(schema, data, consensus);
    case 'conversation': {
      const value = decode(consensus);
      const fitted =
        typeof value === 'object' && value !== null
          ? fitConversation(schema, data, value as Record<string, unknown>)
          : null;
      if (!fitted) return parseGold(schema, data, consensus);
      return nothingToScore(fitted.answer) ? null : parseGold(schema, data, fitted.answer);
    }
  }
}

/** Default share of gold answers an annotator must match to count as accurate. */
export const GOLD_PASS_SCORE = 0.8;

/** Gold tasks an annotator must have answered before their accuracy can flag them. */
export const MIN_GOLD_ATTEMPTS = 3;

/** An annotator is flagged when their mean gold score is under the pass score. */
export function isGoldFlagged(accuracy: number | null, attempts: number): boolean {
  return accuracy !== null && attempts >= MIN_GOLD_ATTEMPTS && accuracy < GOLD_PASS_SCORE;
}

function jaccard(a: string[], b: string[]): number {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size === 0 && setB.size === 0) return 1;
  let inter = 0;
  for (const x of setA) if (setB.has(x)) inter += 1;
  return inter / (setA.size + setB.size - inter);
}

/**
 * The share of the questions with an expected answer that were answered the
 * same. Multiple choice counts the overlap of the two sets, like a
 * classification with several labels; everything else is right or wrong, a
 * rating next to the expected one included. Free text is never scored, and
 * neither is a question the gold answer leaves open.
 *
 * A question the annotator was not asked, because an earlier answer of theirs
 * differs, has no answer and counts as wrong. A question only they were asked
 * does not count: the answer that opened it already does.
 */
function scoreForm(schema: FormSchema, answer: FormAnswer, gold: FormAnswer): number {
  const given = shownValues(schema, answer.values);
  const scores: number[] = [];
  for (const input of formInputs(schema)) {
    const expected = valueOf(gold.values, input.id);
    if (expected === undefined || isFreeText(input)) continue;
    const value = valueOf(given, input.id);
    scores.push(
      Array.isArray(expected)
        ? jaccard(Array.isArray(value) ? value : [], expected)
        : value === expected
          ? 1
          : 0,
    );
  }
  // gold answers are checked to have something to score, so this is not reached
  if (scores.length === 0) return 1;
  return round(scores.reduce((sum, s) => sum + s, 0) / scores.length, 4);
}

/**
 * How well a rating meets the expected one: right, half right for the next
 * one on the scale, or wrong. Two careful people often differ by one, and on
 * a scale of two or three the next one is another opinion.
 */
function ratingScore(value: number | undefined, expected: number, scale: number): number {
  if (value === undefined) return 0;
  if (value === expected) return 1;
  return scale > 3 && Math.abs(value - expected) === 1 ? 0.5 : 0;
}

/**
 * Turn by turn, and only what the gold answer says: its ratings, the tags of
 * the turns where it names some or says that none fits, the ratings of the
 * whole, and the turn where it went wrong, which is right or wrong. The parts
 * are put together the way agreement does it. Rewrites are never scored.
 */
function scoreConversation(
  schema: ConversationSchema,
  answer: ConversationAnswer,
  gold: ConversationAnswer,
): number {
  const expected = asked(schema, gold);
  const against = (
    dimensions: ConversationSchema['dimensions'],
    given: unknown,
    wanted: unknown,
  ): number[] =>
    dimensions.flatMap(({ key }) => {
      const right = ratingOf(wanted, key);
      return right === undefined ? [] : [ratingScore(ratingOf(given, key), right, schema.scale)];
    });
  const score = meanOfParts({
    turns: expected.turns.map((want) => {
      const given = turnAnswer(answer, want.turn);
      return [
        ...against(schema.dimensions, given?.ratings, want.ratings),
        ...(want.tags ? [jaccard(given?.tags ?? [], want.tags)] : []),
      ];
    }),
    overall: against(schema.overall, answer.overall, expected.overall),
    wrongTurn:
      expected.wrongTurn === undefined ? null : Number(answer.wrongTurn === expected.wrongTurn),
  });
  // all that was expected has been taken out of the project since
  return score === null ? 1 : round(score, 4);
}

/**
 * How well an answer matches the gold answer, from 0 to 1.
 * - classification: 1 for the same label set, otherwise label-set overlap (Jaccard);
 *   in a tree what both share of the ways to their labels (`sharedPart`), so the
 *   right branch with the wrong leaf is half right
 * - entities: span F1 on exact boundaries and type
 * - pairwise: 1 for the same preference; half credit when one side said "tie"
 * - boxes: F1 of boxes matched by label and IoU >= 0.5
 * - forms: the share of scored inputs that match (`scoreForm`)
 * - conversations: turn by turn, then averaged (`scoreConversation`)
 * - rankings: the pairs of responses put in the same order (`orderLikeness`)
 *
 * The attributes of boxes and entities are not in it. They have a count of
 * their own (`scoreAttributes`), or one missed box would be wrong once for
 * its place and once more for everything that is said about it.
 */
export function scoreAgainstGold(schema: TaskSchema, answer: Answer, gold: Answer): number {
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification':
      if (isTree(schema.labels)) {
        const [given, right] = [answer as ClassificationAnswer, gold as ClassificationAnswer];
        return round(sharedPart(schema.labels, given.labels, right.labels), 4);
      }
      return round(
        jaccard((answer as ClassificationAnswer).labels, (gold as ClassificationAnswer).labels),
        4,
      );
    case 'ner':
      return round(spanF1((gold as NerAnswer).spans, (answer as NerAnswer).spans), 4);
    case 'pairwise': {
      const a = (answer as PairwiseAnswer).preference;
      const g = (gold as PairwiseAnswer).preference;
      if (a === g) return 1;
      return a === 'tie' || g === 'tie' ? 0.5 : 0;
    }
    case 'bbox':
      return round(boxF1((gold as BboxAnswer).boxes, (answer as BboxAnswer).boxes), 4);
    case 'form':
      return scoreForm(schema, answer as FormAnswer, gold as FormAnswer);
    case 'conversation':
      return scoreConversation(schema, answer as ConversationAnswer, gold as ConversationAnswer);
    case 'ranking':
      return round(
        orderLikeness((answer as RankingAnswer).ranking, (gold as RankingAnswer).ranking),
        4,
      );
  }
}

/**
 * How the attributes compare with those of the gold answer, on the boxes or
 * entities both have. What the gold answer leaves open is not counted.
 */
export function scoreAttributes(schema: TaskSchema, answer: Answer, gold: Answer) {
  return compareAttributes(schema, matchedObjects(schema, gold, answer), { expected: true });
}

/** True when two stored answers are the same, whatever order their keys are in. */
export function sameAnswer(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) =>
    sameAnswer((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  );
}

/** How many of these answers are the result and not only close to it. */
export function exactMatches(
  result: unknown,
  answers: readonly unknown[],
): { same: number; of: number } {
  return { same: answers.filter((a) => sameAnswer(a, result)).length, of: answers.length };
}

function tally(names: string[]): string {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts.entries()].map(([name, n]) => `${n} ${name}`).join(', ');
}

/**
 * A gold answer in a few words, for the history of a gold task and the
 * activity log. With the `data` of an annotator's own page a ranking is told
 * in the letters they see there.
 */
export function describeGoldAnswer(schema: TaskSchema, answer: unknown, data?: unknown): string {
  if (!answer || typeof answer !== 'object') return 'nothing';
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification': {
      const labels = (answer as Partial<ClassificationAnswer>).labels ?? [];
      return labels.length
        ? labels.map((label) => labelText(schema.labels, label)).join(', ')
        : 'nothing';
    }
    case 'ner': {
      const spans = (answer as Partial<NerAnswer>).spans ?? [];
      return spans.length ? `${tally(spans.map((s) => s.label))}` : 'no entities';
    }
    case 'pairwise': {
      const preference = (answer as Partial<PairwiseAnswer>).preference;
      return preference === 'tie' ? 'a tie' : preference ? `response ${preference}` : 'nothing';
    }
    case 'bbox': {
      const boxes = (answer as Partial<BboxAnswer>).boxes ?? [];
      return boxes.length ? `${tally(boxes.map((b) => b.label))}` : 'no boxes';
    }
    case 'form':
      return describeForm(schema, answer);
    case 'conversation':
      return describeConversation(schema, answer);
    case 'ranking':
      return describeRanking(schema, answer, data);
  }
}

export type GoldStanding = {
  attempts: number;
  /** mean gold score, or null without any scored gold task */
  accuracy: number | null;
  flagged: boolean;
};

/** Where an annotator stands on gold tasks, from the scores that count. */
export function goldStanding(scores: number[]): GoldStanding {
  const accuracy = scores.length
    ? round(scores.reduce((sum, s) => sum + s, 0) / scores.length, 4)
    : null;
  return { attempts: scores.length, accuracy, flagged: isGoldFlagged(accuracy, scores.length) };
}

export type ScoreChange = {
  assignmentId: string;
  userId: string;
  from: number | null;
  to: number;
};

/**
 * Scores the stored answers of one gold task against its expected answer
 * again and returns the scores that would change. It only reads what was
 * submitted, so doing it twice gives the same result as doing it once.
 */
export function rescore(
  schema: TaskSchema,
  gold: Answer,
  submissions: Array<{
    assignmentId: string;
    userId: string;
    answer: unknown;
    goldScore: number | null;
  }>,
): ScoreChange[] {
  const changes: ScoreChange[] = [];
  for (const s of submissions) {
    if (!s.answer) continue;
    const to = scoreAgainstGold(schema, s.answer as Answer, gold);
    if (to !== s.goldScore) {
      changes.push({ assignmentId: s.assignmentId, userId: s.userId, from: s.goldScore, to });
    }
  }
  return changes;
}

export type StandingMove = { userId: string; before: GoldStanding; after: GoldStanding };

export type GoldImpact = {
  /** annotators whose gold accuracy or number of counted gold tasks changes */
  moved: StandingMove[];
  /** of those, who becomes flagged and who stops being flagged */
  newlyFlagged: string[];
  noLongerFlagged: string[];
};

/**
 * What a change to gold scores does to annotators, given the scores that
 * count for each of them before and after: whose accuracy moves, and who
 * crosses the line that flags an annotator, in either direction.
 */
export function goldImpact(
  before: Map<string, number[]>,
  after: Map<string, number[]>,
): GoldImpact {
  const moved: StandingMove[] = [];
  for (const userId of new Set([...before.keys(), ...after.keys()])) {
    const was = goldStanding(before.get(userId) ?? []);
    const now = goldStanding(after.get(userId) ?? []);
    if (was.accuracy !== now.accuracy || was.attempts !== now.attempts) {
      moved.push({ userId, before: was, after: now });
    }
  }
  return {
    moved,
    newlyFlagged: moved.filter((m) => !m.before.flagged && m.after.flagged).map((m) => m.userId),
    noLongerFlagged: moved.filter((m) => m.before.flagged && !m.after.flagged).map((m) => m.userId),
  };
}

export const MAX_GOLD_REASON = 500;

/** Reads the reason a manager gives for changing a gold task. It is kept with the change. */
export function parseGoldReason(
  raw: unknown,
): { ok: true; reason: string } | { ok: false; error: string } {
  const reason = String(raw ?? '').trim();
  if (!reason) return { ok: false, error: 'Say why you are changing this gold task.' };
  if (reason.length > MAX_GOLD_REASON) {
    return { ok: false, error: `Keep the reason under ${MAX_GOLD_REASON} characters.` };
  }
  return { ok: true, reason };
}

/** A gold score as the pages show it. */
export function formatGoldScore(score: number | null): string {
  return score === null ? '–' : `${Math.round(score * 100)}%`;
}

/**
 * What an annotator may see of a gold task: nothing at all until they have
 * submitted it, and then their score and the expected answer, if the project
 * shows gold feedback and the task has not been retired. Every page that
 * shows gold results to annotators goes through this.
 *
 * The score is only shown next to the expected answer it was computed
 * against. After a manager changed the expected answer and before the
 * rescore, a stored score can belong to the old one; such a submission gets
 * no feedback until the rescore has run.
 */
export function goldFeedback(
  submission: {
    status: string;
    answer: unknown;
    goldScore: number | null;
    task: { isGold: boolean; goldAnswer: unknown; goldRetiredAt: Date | null };
    project: { goldFeedback: boolean };
  },
  schema: TaskSchema,
): { score: number; expected: unknown } | null {
  const { task } = submission;
  if (!submission.project.goldFeedback || submission.status !== 'SUBMITTED') return null;
  if (!task.isGold || task.goldRetiredAt || !task.goldAnswer || submission.goldScore === null) {
    return null;
  }
  if (!submission.answer) return null;
  const current = scoreAgainstGold(schema, submission.answer as Answer, task.goldAnswer as Answer);
  if (current !== submission.goldScore) return null;
  return { score: submission.goldScore, expected: task.goldAnswer };
}
