import { diffAnswers, type AnswerDiff } from './answer-diff';
import type {
  Answer,
  BboxAnswer,
  Box,
  ConversationAnswer,
  FormAnswer,
  NerAnswer,
  PairwiseAnswer,
  Span,
} from './answers';
import type { AttributeValues } from './attributes';
import { matchedObjects } from './consensus';
import { asked, ratingOf, turnAnswer } from './conversation';
import { formInputs, isFreeText, valueOf } from './form-answer';
import { parseGold } from './gold';
import {
  requiredFields,
  type ConversationSchema,
  type FormSchema,
  type TaskSchema,
} from './task-schema';

/**
 * Practice tasks: an example with its right answer and the reason for it. After
 * an answer the person sees what was right, what was not and why. It is there
 * to learn from, so nothing here is a score, and nothing of it is ever counted
 * as work. See docs/architecture.md, "Practice tasks".
 */

/** A round somebody can go through; what was taken out does not count. */
export const MAX_PRACTICE_TASKS = 200;
export const MAX_EXPLANATION = 5000;

/** A practice task has to have been tried by this many before "most get it wrong" means a thing. */
export const MIN_TRIED = 3;

export function parseExplanation(
  raw: unknown,
): { ok: true; text: string } | { ok: false; error: string } {
  const text = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .trim();
  if (text.length > MAX_EXPLANATION) {
    return {
      ok: false,
      error: `Keep the explanation under ${MAX_EXPLANATION.toLocaleString('en-US')} characters`,
    };
  }
  return { ok: true, text };
}

/**
 * Why people do not get a practice task, or null when they do. An edit of the
 * schema can leave a right answer behind that nobody could give any more.
 */
export type NotReady = 'removed' | 'no_explanation' | 'does_not_fit';

export function notReady(
  schema: TaskSchema,
  task: { data: unknown; answer: unknown; explanation: string; removedAt: Date | null },
): NotReady | null {
  if (task.removedAt) return 'removed';
  const data = (task.data ?? {}) as Record<string, unknown>;
  if (
    requiredFields(schema).some((field) => (data[field] ?? '') === '') ||
    !parseGold(schema, data, task.answer).ok
  ) {
    return 'does_not_fit';
  }
  return task.explanation.trim() === '' ? 'no_explanation' : null;
}

export type PracticeFeedback = {
  right: boolean;
  /** `before` is the right answer and `after` the one that was given */
  diff: AnswerDiff;
};

/**
 * What was right and what was not. Only what the right answer says is looked
 * at: a rationale, free text, a question or an attribute it leaves open cannot
 * be wrong. Boxes are held against each other as for gold: they need the same
 * label and enough overlap, not the same pixels.
 */
export function practiceFeedback(
  schema: TaskSchema,
  data: Record<string, unknown>,
  right: Answer,
  given: Answer,
): PracticeFeedback {
  const sides = comparable(schema, right, given);
  const diff = diffAnswers(schema, data, sides.right, sides.given);
  return { right: diff.entries.length === 0, diff };
}

type Sides = { right: Answer; given: Answer };

/** Both answers without what cannot be compared. */
function comparable(schema: TaskSchema, right: Answer, given: Answer): Sides {
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification':
      return { right, given };
    case 'ner': {
      const expected = right as NerAnswer;
      const { spans } = given as NerAnswer;
      const near = (span: Span) =>
        closest(expected.spans, (e) => Math.min(e.end, span.end) - Math.max(e.start, span.start));
      return {
        right,
        given: { spans: spans.map((span) => onlyAskedAttributes(span, near(span))) },
      };
    }
    case 'bbox': {
      const expected = right as BboxAnswer;
      const answer = given as BboxAnswer;
      const pairs = new Map(
        (matchedObjects(schema, expected, answer) as Array<[Box, Box]>).map(([e, g]) => [g, e]),
      );
      const near = (box: Box) =>
        closest(
          expected.boxes,
          (e) =>
            Math.max(0, Math.min(e.x + e.w, box.x + box.w) - Math.max(e.x, box.x)) *
            Math.max(0, Math.min(e.y + e.h, box.y + box.h) - Math.max(e.y, box.y)),
        );
      return {
        right,
        given: {
          ...answer,
          boxes: answer.boxes.map((box) => {
            const match = pairs.get(box);
            if (!match) return onlyAskedAttributes(box, near(box));
            // close enough is the same place
            const { x, y, w, h } = match;
            return onlyAskedAttributes({ ...box, x, y, w, h }, match);
          }),
        },
      };
    }
    case 'pairwise':
      return { right: onlyPreference(right), given: onlyPreference(given) };
    case 'form':
      return comparableForm(schema, right as FormAnswer, given as FormAnswer);
    case 'conversation':
      return comparableConversation(
        schema,
        right as ConversationAnswer,
        given as ConversationAnswer,
      );
  }
}

/** The one that shares most with something, or undefined when none shares anything. */
function closest<T>(list: readonly T[], shared: (item: T) => number): T | undefined {
  let best: T | undefined;
  let most = 0;
  for (const item of list) {
    const now = shared(item);
    if (now > most) [best, most] = [item, now];
  }
  return best;
}

/** What is said about a box or an entity, as far as the right answer says something too. */
function onlyAskedAttributes<T extends { attributes?: AttributeValues }>(
  given: T,
  right: { attributes?: AttributeValues } | undefined,
): T {
  const { attributes, ...rest } = given;
  if (!attributes || !right) return rest as T;
  const kept = Object.entries(attributes).filter(([key]) =>
    Object.hasOwn(right.attributes ?? {}, key),
  );
  return (kept.length > 0 ? { ...rest, attributes: Object.fromEntries(kept) } : rest) as T;
}

/** A right answer has no scores and no rationale, so they are not compared. */
function onlyPreference(answer: Answer): PairwiseAnswer {
  const { preference } = answer as PairwiseAnswer;
  return { preference, scores: { a: {}, b: {} }, rationale: '' };
}

function comparableForm(schema: FormSchema, right: FormAnswer, given: FormAnswer): Sides {
  const values = (answer: FormAnswer) =>
    Object.fromEntries(
      formInputs(schema).flatMap((input) => {
        if (isFreeText(input) || valueOf(right.values, input.id) === undefined) return [];
        const value = valueOf(answer.values, input.id);
        return value === undefined ? [] : [[input.id, value]];
      }),
    );
  return { right: { values: values(right) }, given: { values: values(given) } };
}

function comparableConversation(
  schema: ConversationSchema,
  right: ConversationAnswer,
  given: ConversationAnswer,
): Sides {
  const wanted = asked(schema, right);
  const only = (ratings: unknown, like: unknown) =>
    Object.fromEntries(
      Object.keys((like ?? {}) as object).flatMap((key) => {
        const value = ratingOf(ratings, key);
        return value === undefined ? [] : [[key, value]];
      }),
    );
  const turns = wanted.turns.map(({ rewrite: _, ...turn }) => turn);
  return {
    right: { ...wanted, turns },
    given: {
      turns: turns.map((turn) => {
        const answer = turnAnswer(given, turn.turn);
        return {
          turn: turn.turn,
          ratings: only(answer?.ratings, turn.ratings),
          ...(turn.tags ? { tags: answer?.tags ?? [] } : {}),
        };
      }),
      overall: only(given.overall, wanted.overall),
      ...(wanted.wrongTurn === undefined ? {} : { wrongTurn: given.wrongTurn }),
    },
  };
}

// ---------- the numbers ----------

export type FirstTries = { tried: number; wrong: number };

/** Whether so many got it wrong at first that the instructions may be to blame. */
export function mostGetItWrong({ tried, wrong }: FirstTries): boolean {
  return tried >= MIN_TRIED && wrong * 2 > tried;
}

/** "4 of 6 wrong at first", or that nobody has tried. */
export function describeFirstTries({ tried, wrong }: FirstTries): string {
  if (tried === 0) return 'Nobody has tried it yet';
  return `${wrong} of ${tried} wrong at first`;
}

/** Where somebody stands in the round. */
export function describePractice(progress: { done: number; right: number; of: number }): string {
  const { done, right, of } = progress;
  if (done === 0) return 'Not practised';
  return `Practised ${done} of ${of}, ${right} right at once`;
}
