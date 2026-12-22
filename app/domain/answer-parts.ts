import type {
  Answer,
  BboxAnswer,
  ClassificationAnswer,
  NerAnswer,
  PairwiseAnswer,
} from './answers';
import type { TaskSchema } from './task-schema';

/**
 * What an answer is made of, the same way for every labeling kind: the
 * things the annotator chose (labels, entity types, a preference) and the
 * texts they wrote. The rule checks (`domain/checks.ts`) only know these two,
 * so a new kind is added here, in `answerParts`, and nowhere in the rules.
 */

/** Something an answer can hold: a stable key and what people call it. */
export type Part = { key: string; name: string };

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
  read: (answer: Answer) => { chosen: Map<string, number>; written: Map<string, string> };
};

function count(keys: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

const NO_TEXT = new Map<string, string>();
const named = (names: readonly string[]): Part[] => names.map((name) => ({ key: name, name }));

export function answerParts(schema: TaskSchema): AnswerParts {
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification':
      return {
        choices: named(schema.labels),
        texts: [],
        severalChoices: schema.multiple,
        marks: null,
        read: (answer) => ({
          chosen: count((answer as ClassificationAnswer).labels),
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
  }
}
