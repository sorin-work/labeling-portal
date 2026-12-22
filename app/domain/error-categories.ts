import type { SchemaKind } from './task-schema';

/**
 * What can be wrong with an answer. One fixed list for every project. What is
 * stored is the key, never the words, so a label can be reworded and a
 * project's own list (roadmap item 43) can take this one's place while old
 * findings keep their meaning. A key that is not in the list any more reads
 * as itself.
 */
export type ErrorCategory = {
  key: string;
  label: string;
  /** the labeling kinds it makes sense for; left out: every kind */
  kinds?: readonly SchemaKind[];
  /** says too little on its own, so the finding needs a note */
  needsNote?: boolean;
};

const MARKED: readonly SchemaKind[] = [
  'ner',
  'bbox',
  'text_classification',
  'image_classification',
  'conversation',
];

export const ERROR_CATEGORIES: readonly ErrorCategory[] = [
  { key: 'wrong_choice', label: 'Wrong label or choice' },
  { key: 'missed', label: 'Something was missed', kinds: MARKED },
  { key: 'extra', label: 'Something extra', kinds: MARKED },
  { key: 'boundary', label: 'Wrong edges or position', kinds: ['ner', 'bbox'] },
  { key: 'scores', label: 'Scores do not fit', kinds: ['pairwise', 'conversation'] },
  { key: 'rationale', label: 'Weak or wrong rationale', kinds: ['pairwise'] },
  { key: 'instructions', label: 'Instructions not followed' },
  { key: 'other', label: 'Something else', needsNote: true },
];

/** The categories an auditor can pick for a kind, in the order of their keys on the keyboard. */
export function categoriesFor(kind: SchemaKind): ErrorCategory[] {
  return ERROR_CATEGORIES.filter((c) => !c.kinds || c.kinds.includes(kind));
}

export function categoryLabel(key: string): string {
  return ERROR_CATEGORIES.find((c) => c.key === key)?.label ?? key;
}
