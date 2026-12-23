import type {
  Answer,
  BboxAnswer,
  ClassificationAnswer,
  ConversationAnswer,
  NerAnswer,
  PairwiseAnswer,
  RankingAnswer,
} from './answers';
import { categoricalValue } from './agreement';
import { turnsOf, WENT_WELL, WENT_WRONG } from './conversation';
import { formFields, formInputs, isFreeText, shownValues, valueOf } from './form-answer';
import type { FormAnswer } from './form-schema';
import { scoreAgainstGold } from './gold';
import { labelText } from './label-tree';
import { orderOnScreen, scoreOf } from './ranking';
import type { SignFacts, SignKind } from './sign-statistics';
import { FASTEST_READING, LONG_TEXT } from './sign-statistics';
import type { TaskSchema } from './task-schema';

/**
 * Signs of careless work: which of them make sense for which labeling kind,
 * and the words they are shown in. What is odd is decided in
 * `sign-statistics.ts`.
 *
 * | Kind                    | One answer, rows        | Pace             | Equal errors       |
 * | ----------------------- | ----------------------- | ---------------- | ------------------ |
 * | Text classification     | the label               | the text         | the labels         |
 * | Image classification    | the label               | no: a picture    | the labels         |
 * | Named entities          | nothing marked          | the text         | all the entities   |
 * | Bounding boxes          | nothing marked          | no: a picture    | all the boxes      |
 * | Pairwise comparison     | A, B or tie             | all three texts  | choice and scores  |
 * | Custom form             | the main question       | the texts shown  | all but free text  |
 * | Conversation rating     | whether it went wrong   | the turns        | ratings, tags, turn |
 * | Ranking                 | the order, by letters   | all the texts    | order and scores   |
 */

export const NOTHING_MARKED = 'Nothing marked';

/**
 * The answer as one value to count, and the labels in it; null when there is
 * nothing in it that means the same from task to task. Marks differ with every
 * text or picture, but handing it in without any is the same everywhere.
 */
export function countedAnswer(
  schema: TaskSchema,
  answer: unknown,
): { value: string; labels: string[] } | null {
  if (typeof answer !== 'object' || answer === null) return null;
  const one = (value: string | null) => (value === null ? null : { value, labels: [value] });
  // that something is marked is no answer to give too often
  const marked = (marks: unknown[]) =>
    marks.length === 0 ? one(NOTHING_MARKED) : { value: 'Marked', labels: [] };
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification': {
      const labels = (answer as ClassificationAnswer).labels.map((label) =>
        labelText(schema.labels, label),
      );
      return labels.length === 0 ? null : { value: [...labels].sort().join(' + '), labels };
    }
    case 'pairwise': {
      const { preference } = answer as PairwiseAnswer;
      return one(preference === 'tie' ? 'Tie' : `Response ${preference}`);
    }
    case 'ner':
      return marked((answer as NerAnswer).spans);
    case 'bbox':
      return marked((answer as BboxAnswer).boxes);
    case 'form': {
      const value = categoricalValue(schema, answer as Answer);
      if (value === null) return null;
      const main = formInputs(schema).find((input) => input.id === schema.mainInput);
      if (main?.type === 'yes_no') return one(value === 'true' ? 'Yes' : 'No');
      const choices = main?.type === 'single_choice' ? main.choices : [];
      return one(choices.find((c) => c.value === value)?.label ?? value);
    }
    case 'conversation': {
      const value = categoricalValue(schema, answer as Answer);
      return one(value === null ? null : value === 'fine' ? WENT_WELL : WENT_WRONG);
    }
    // by the letters on their own screen: a good answer has them in any order
    case 'ranking':
      return one(orderOnScreen(answer as RankingAnswer));
  }
}

/**
 * The whole answer when it is wrong, written so that two equal ones are equal
 * texts; null when it is right. The more it holds, the less likely two people
 * hit on it by chance. Free text is left out: it is never right or wrong.
 */
export function wrongAnswer(schema: TaskSchema, answer: Answer, right: Answer): string | null {
  if (scoreAgainstGold(schema, answer, right) === 1) return null;
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification':
      return JSON.stringify([...(answer as ClassificationAnswer).labels].sort());
    case 'pairwise': {
      const { preference, scores } = answer as PairwiseAnswer;
      const side = (given: Record<string, number>) =>
        schema.dimensions.map(({ key }) => given[key] ?? null);
      return JSON.stringify([preference, side(scores.a), side(scores.b)]);
    }
    case 'ner':
      return JSON.stringify(
        (answer as NerAnswer).spans.map((s) => `${s.start}:${s.end}:${s.label}`).sort(),
      );
    case 'bbox':
      return JSON.stringify(
        (answer as BboxAnswer).boxes.map((b) => [b.x, b.y, b.w, b.h, b.label].join(':')).sort(),
      );
    case 'form': {
      const values = shownValues(schema, (answer as FormAnswer).values);
      return JSON.stringify(
        formInputs(schema)
          .filter((input) => !isFreeText(input))
          .map((input) => valueOf(values, input.id) ?? null),
      );
    }
    case 'conversation': {
      const { turns, wrongTurn, overall } = answer as ConversationAnswer;
      const ratings = (given: Record<string, number>, of: Array<{ key: string }>) =>
        of.map(({ key }) => valueOf(given, key) ?? null);
      return JSON.stringify([
        turns.map((t) => [
          t.turn,
          ratings(t.ratings, schema.dimensions),
          [...(t.tags ?? [])].sort(),
        ]),
        wrongTurn ?? null,
        ratings(overall, schema.overall),
      ]);
    }
    case 'ranking': {
      const given = answer as RankingAnswer;
      return JSON.stringify([
        given.ranking,
        given.ranking
          .flat()
          .map((field) => schema.dimensions.map(({ key }) => scoreOf(given, field, key) ?? null)),
      ]);
    }
  }
}

/** The labels of a right answer, to hold against `countedAnswer`. */
export function rightLabels(schema: TaskSchema, right: unknown): string[] | null {
  return countedAnswer(schema, right)?.labels ?? null;
}

/**
 * The fields of a row somebody has to read, whose characters are counted;
 * `turns` for a conversation, which is a list. Null where nothing is read: a
 * picture is seen at once, and how long it should take nobody can say.
 */
export function readingFields(schema: TaskSchema): string[] | 'turns' | null {
  switch (schema.kind) {
    case 'text_classification':
    case 'ner':
      return [schema.textField];
    case 'pairwise':
      return [schema.promptField, schema.responseAField, schema.responseBField];
    case 'image_classification':
    case 'bbox':
      return null;
    case 'form': {
      const texts = formFields(schema).filter((field) => field.format !== 'image');
      return texts.length ? [...new Set(texts.map((field) => field.field))] : null;
    }
    case 'conversation':
      return 'turns';
    case 'ranking':
      return [schema.promptField, ...schema.responseFields];
  }
}

/** The characters of what the user and the assistant say; the rest is folded on the page. */
export function conversationLength(
  schema: Extract<TaskSchema, { kind: 'conversation' }>,
  data: unknown,
): number | null {
  const read = turnsOf(schema, data);
  if (!read.ok) return null;
  return read.turns
    .filter((turn) => turn.role === 'user' || turn.role === 'assistant')
    .reduce((sum, turn) => sum + turn.text.length, 0);
}

// Words ------------------------------------------------------------------------------

export type AnySign = { [K in SignKind]: { kind: K; facts: SignFacts[K] } }[SignKind];

const percent = (share: number) => `${Math.round(share * 100)}%`;
const tasks = (n: number) => `${n} task${n === 1 ? '' : 's'}`;

const answered = (label: string) =>
  label === NOTHING_MARKED ? 'marked nothing' : `answered “${label}”`;

const amongWhom = (compared: 'same' | 'near') =>
  compared === 'same' ? 'On the same tasks' : 'On the tasks around them in the same batches';

/** A sign in a sentence or two: what was seen, against what, and on how many tasks. */
export function describeSign(sign: AnySign, names: { person: string; other?: string }): string {
  const { person } = names;
  switch (sign.kind) {
    case 'LABELS': {
      const { label, count, tasks: n, others, compared } = sign.facts;
      return `${person} ${answered(label)} on ${count} of ${tasks(n)} (${percent(count / n)}). ${amongWhom(compared)}, other people did so ${percent(others)} of the time.`;
    }
    case 'RUN': {
      const { label, count, others, compared } = sign.facts;
      return `${person} ${answered(label)} on ${tasks(count)} in a row. ${amongWhom(compared)}, other people did so ${percent(others)} of the time.`;
    }
    case 'PACE': {
      const { count, tasks: n, seconds, length, others } = sign.facts;
      return `${person} handed in ${count} of ${tasks(n)} with a longer text faster than it can be read, typically ${length} characters in ${seconds} second${seconds === 1 ? '' : 's'}. With texts of that length, other people did so ${percent(others)} of the time.`;
    }
    case 'PAIR': {
      const { count, tasks: n, shared, others } = sign.facts;
      return `${person} and ${names.other ?? 'another person'} both did ${tasks(shared)} where a right answer or a result is known. One of them or both were wrong on ${n} of these, and on ${count} both gave the same wrong answer. For another person that would be expected ${percent(others)} of the time.`;
    }
  }
}

/** What else can be behind it. Shown with every sign, since it is no proof. */
export const HONEST_REASONS: Record<SignKind, string> = {
  LABELS:
    'They may read the instructions in another way than the others, or be right where the others are not.',
  RUN: 'Tasks of one sort may have come one after the other, or they took a rule too literally for a while.',
  PACE: `They may know these texts already, or see what is asked after a few lines. Texts under ${LONG_TEXT} characters are not counted, and “faster than it can be read” means more than ${FASTEST_READING} characters a second.`,
  PAIR: 'They may have learned the task together and share a misreading, or have talked about hard cases.',
};

export const SIGN_TITLES: Record<SignKind, string> = {
  LABELS: 'One answer far more often than others give it',
  RUN: 'One answer many times in a row',
  PACE: 'Faster than the text can be read',
  PAIR: 'The same wrong answers as someone else',
};

export const MAX_SIGN_REASON = 500;

/** Reads why a manager puts a sign aside. It is kept with the sign. */
export function parseSignReason(
  raw: unknown,
): { ok: true; reason: string } | { ok: false; error: string } {
  const reason = String(raw ?? '').trim();
  if (!reason) return { ok: false, error: 'Say why you put this sign aside.' };
  if (reason.length > MAX_SIGN_REASON) {
    return { ok: false, error: `Keep the reason under ${MAX_SIGN_REASON} characters.` };
  }
  return { ok: true, reason };
}
