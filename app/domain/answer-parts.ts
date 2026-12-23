import type {
  Answer,
  BboxAnswer,
  ClassificationAnswer,
  ConversationAnswer,
  FormAnswer,
  NerAnswer,
  PairwiseAnswer,
  RankingAnswer,
} from './answers';
import { WENT_WELL, WENT_WRONG } from './conversation';
import type { ConversationSchema } from './conversation-schema';
import { formInputs, isFreeText, valueOf } from './form-answer';
import type { FormInput, FormSchema } from './form-schema';
import { labelIds, labelText, withBranches } from './label-tree';
import type { RankingSchema } from './ranking-schema';
import type { TaskSchema } from './task-schema';

/**
 * What an answer is made of, the same way for every labeling kind: the
 * things the annotator chose (labels, entity types, a preference) and the
 * texts they wrote. The rule checks (`domain/checks.ts`) only know these two,
 * so a new kind is added here, in `answerParts`, and nowhere in the rules.
 */

/** Something an answer can hold: a stable key and what people call it. */
export type Part = { key: string; name: string };

/** A text as it was written. */
export type WrittenPart = Part & { text: string };

type ReadParts = {
  chosen: Map<string, number>;
  written: Map<string, string>;
  /**
   * For a kind where one text of the schema can be written several times (the
   * rewrite of any turn): each of them, under a key of its own that starts
   * with the text's key and a colon. `written` then has the longest.
   */
  each?: WrittenPart[];
};

export type AnswerParts = {
  /** every choice the schema offers */
  choices: Part[];
  /** every text the annotator can write, called what the page calls it */
  texts: Part[];
  /** one answer can hold several choices (several labels, spans, boxes) */
  severalChoices: boolean;
  /** what is marked in the task, for the kinds where a number of marks is an answer */
  marks: { one: string; many: string } | null;
  /** what one answer holds: how often each choice, and each text as it was written */
  read: (answer: Answer) => ReadParts;
};

/** The texts of an answer, one by one. A text that was not written is not among them. */
export function writtenParts(parts: AnswerParts, answer: Answer): WrittenPart[] {
  const { written, each } = parts.read(answer);
  if (each) return each;
  return parts.texts.flatMap((part) => {
    const text = written.get(part.key);
    return text === undefined ? [] : [{ ...part, text }];
  });
}

/** True when two texts were written in the same place, or in one of the same sort. */
export function sameText(a: Part, b: Part): boolean {
  const place = (key: string) => key.split(':', 1)[0];
  return place(a.key) === place(b.key);
}

function count(keys: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

const NO_TEXT = new Map<string, string>();
const named = (names: readonly string[]): Part[] => names.map((name) => ({ key: name, name }));

/** The choices of one question of a form, keyed by the question and the value. */
function questionChoices(input: FormInput): Part[] {
  const part = (value: string | boolean, name: string): Part => ({
    key: `${input.id}=${value}`,
    name: `${input.label}: ${name}`,
  });
  switch (input.type) {
    case 'single_choice':
    case 'multi_choice':
      return input.choices.map((c) => part(c.value, c.label));
    case 'yes_no':
      return [part(true, 'yes'), part(false, 'no')];
    default:
      return [];
  }
}

/**
 * A custom form: the choice and yes/no questions are its choices, the free
 * texts its texts. A text that was not asked for or left empty is not in
 * `written`, so a rule can tell it from one that is too short.
 */
function formParts(schema: FormSchema): AnswerParts {
  const inputs = formInputs(schema);
  const choosing = inputs.filter((input) => questionChoices(input).length > 0);
  const texts = inputs.filter(isFreeText);
  return {
    choices: choosing.flatMap(questionChoices),
    texts: texts.map(({ id, label }) => ({ key: id, name: label })),
    severalChoices: true,
    marks: null,
    read: (answer) => {
      const { values } = answer as FormAnswer;
      const chosen = choosing.flatMap(({ id }) => {
        const value = valueOf(values, id);
        if (value === undefined) return [];
        return (Array.isArray(value) ? value : [value]).map((v) => `${id}=${v}`);
      });
      const written = texts.flatMap(({ id }): Array<[string, string]> => {
        const value = valueOf(values, id);
        return value === undefined ? [] : [[id, String(value)]];
      });
      return { chosen: count(chosen), written: new Map(written) };
    },
  };
}

const REWRITE = 'rewrite';
const WRONG = 'wrong';
const WELL = 'well';

/**
 * A conversation: the tags are its choices, whatever turn they are on, and so
 * is whether it went wrong. Its texts are the rewrites, one for any turn.
 */
function conversationParts(schema: ConversationSchema): AnswerParts {
  return {
    choices: [
      ...schema.tags.map((tag) => ({ key: `tag=${tag}`, name: tag })),
      ...(schema.markWrongTurn
        ? [
            { key: WRONG, name: WENT_WRONG },
            { key: WELL, name: WENT_WELL },
          ]
        : []),
    ],
    texts: schema.rewrite ? [{ key: REWRITE, name: 'Rewritten turn' }] : [],
    severalChoices: true,
    marks: null,
    read: (answer) => {
      const { turns, wrongTurn } = answer as ConversationAnswer;
      const each = turns.flatMap(({ turn, rewrite }) =>
        rewrite === undefined
          ? []
          : [{ key: `${REWRITE}:${turn}`, name: `Rewrite of turn ${turn}`, text: rewrite }],
      );
      const longest = each.reduce(
        (best, { text }) => (text.length > best.length ? text : best),
        '',
      );
      return {
        chosen: count([
          ...turns.flatMap((t) => (t.tags ?? []).map((tag) => `tag=${tag}`)),
          ...(wrongTurn === undefined ? [] : [wrongTurn === null ? WELL : WRONG]),
        ]),
        written: new Map(each.length > 0 ? [[REWRITE, longest]] : []),
        each,
      };
    },
  };
}

/**
 * A ranking: whether any place is shared, and the rationale. Which response
 * came first is no choice a rule could be about, since it is another one in
 * every task.
 */
function rankingParts(schema: RankingSchema): AnswerParts {
  return {
    choices: schema.allowTies ? [{ key: 'tie', name: 'A shared place' }] : [],
    texts: [{ key: 'rationale', name: 'Rationale' }],
    severalChoices: false,
    marks: null,
    read: (answer) => {
      const { ranking, rationale } = answer as RankingAnswer;
      return {
        chosen: count(ranking.some((group) => group.length > 1) ? ['tie'] : []),
        written: new Map([['rationale', String(rationale ?? '')]]),
      };
    },
  };
}

export function answerParts(schema: TaskSchema): AnswerParts {
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification':
      return {
        choices: labelIds(schema.labels).map((key) => ({
          key,
          name: labelText(schema.labels, key),
        })),
        texts: [],
        severalChoices: schema.multiple,
        marks: null,
        // a rule about a branch holds for every label in it
        read: (answer) => ({
          chosen: count([...withBranches(schema.labels, (answer as ClassificationAnswer).labels)]),
          written: NO_TEXT,
        }),
      };
    case 'ner':
      return {
        choices: named(schema.entities.map((e) => e.name)),
        texts: [],
        severalChoices: true,
        marks: { one: 'entity', many: 'entities' },
        read: (answer) => ({
          chosen: count((answer as NerAnswer).spans.map((s) => s.label)),
          written: NO_TEXT,
        }),
      };
    case 'pairwise':
      return {
        choices: [
          { key: 'A', name: 'A is better' },
          ...(schema.allowTie ? [{ key: 'tie', name: 'About the same' }] : []),
          { key: 'B', name: 'B is better' },
        ],
        texts: [{ key: 'rationale', name: 'Rationale' }],
        severalChoices: false,
        marks: null,
        read: (answer) => {
          const { preference, rationale } = answer as PairwiseAnswer;
          return {
            chosen: count([preference]),
            written: new Map([['rationale', String(rationale ?? '')]]),
          };
        },
      };
    case 'bbox':
      return {
        choices: named(schema.labels),
        texts: [],
        severalChoices: true,
        marks: { one: 'box', many: 'boxes' },
        read: (answer) => ({
          chosen: count((answer as BboxAnswer).boxes.map((b) => b.label)),
          written: NO_TEXT,
        }),
      };
    case 'form':
      return formParts(schema);
    case 'conversation':
      return conversationParts(schema);
    case 'ranking':
      return rankingParts(schema);
  }
}
