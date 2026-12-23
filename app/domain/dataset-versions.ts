import { diffAnswers } from './answer-diff';
import type { Answer } from './answers';
import type { TaskFilter } from './task-filters';
import type { TaskSchema } from './task-schema';

/**
 * Versions of a dataset: the results of a project's finished tasks as they
 * were at one moment, kept under a number. This file has the rules of the
 * split and what two versions are compared by; `models/dataset-versions.server.ts`
 * makes and reads them.
 */

export const MAX_VERSION_NAME = 80;
export const MAX_VERSION_NOTE = 1000;

// The split -----------------------------------------------------------------

export const DATASET_PARTS = ['train', 'validation', 'test'] as const;
export type DatasetPart = (typeof DATASET_PARTS)[number];

export const PART_LABELS: Record<DatasetPart, string> = {
  train: 'Train',
  validation: 'Validation',
  test: 'Test',
};

/** How much of the dataset each part gets, in whole percent. They add up to 100. */
export type Shares = Record<DatasetPart, number>;

export const DEFAULT_SHARES: Shares = { train: 80, validation: 10, test: 10 };

/** Every task has a point from 0 to 99, from a hash of its id (`splitPoint`). */
export const POINTS = 100;

export function isDatasetPart(value: unknown): value is DatasetPart {
  return DATASET_PARTS.includes(value as DatasetPart);
}

/**
 * The points of a part: from `from` up to, but not including, `to`. Train
 * comes first, then validation, then test. A task's point never changes and
 * neither do the shares of a project with a version, so a task has one part
 * for good.
 */
export function pointsOf(part: DatasetPart, shares: Shares): { from: number; to: number } {
  switch (part) {
    case 'train':
      return { from: 0, to: shares.train };
    case 'validation':
      return { from: shares.train, to: shares.train + shares.validation };
    case 'test':
      return { from: shares.train + shares.validation, to: POINTS };
  }
}

export function partOf(point: number, shares: Shares): DatasetPart {
  return (
    DATASET_PARTS.find((part) => {
      const { from, to } = pointsOf(part, shares);
      return point >= from && point < to;
    }) ?? 'test'
  );
}

export const sameShares = (a: Shares, b: Shares) => DATASET_PARTS.every((p) => a[p] === b[p]);

/** "80% train, 10% validation, 10% test". */
export function describeShares(shares: Shares): string {
  return DATASET_PARTS.map((part) => `${shares[part]}% ${part}`).join(', ');
}

/** The shares a version was stored with. */
export function readShares(stored: unknown): Shares {
  const record = (stored ?? {}) as Partial<Record<DatasetPart, unknown>>;
  const shares = Object.fromEntries(
    DATASET_PARTS.map((part) => [part, Number(record[part])]),
  ) as Shares;
  if (!addsUp(shares)) throw new Error('Stored shares of a dataset version are invalid');
  return shares;
}

const addsUp = (shares: Shares) =>
  DATASET_PARTS.every((p) => Number.isInteger(shares[p]) && shares[p] >= 0) &&
  DATASET_PARTS.reduce((sum, p) => sum + shares[p], 0) === POINTS;

// Forms -----------------------------------------------------------------------

type Fields = { get(name: string): unknown };
type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const text = (fields: Fields, name: string) =>
  String(fields.get(name) ?? '')
    .replaceAll('\0', '')
    .replaceAll('\r\n', '\n')
    .trim();

/** The name and the note, for making a version and for renaming one. */
export function parseVersionName(fields: Fields): Parsed<{ name: string; note: string }> {
  const name = text(fields, 'name').replace(/\s+/g, ' ');
  const note = text(fields, 'note');
  if (!name) return { ok: false, error: 'Give the version a name.' };
  if (name.length > MAX_VERSION_NAME) {
    return { ok: false, error: `Keep the name under ${MAX_VERSION_NAME} characters.` };
  }
  if (note.length > MAX_VERSION_NOTE) {
    return { ok: false, error: `Keep the note under ${MAX_VERSION_NOTE} characters.` };
  }
  return { ok: true, value: { name, note } };
}

/** The shares as typed; null when the form had no such fields, because they are fixed. */
export function parseShares(fields: Fields): Parsed<Shares | null> {
  if (DATASET_PARTS.every((part) => fields.get(part) === null)) return { ok: true, value: null };
  const shares = Object.fromEntries(
    DATASET_PARTS.map((part) => {
      const typed = text(fields, part).replace(/%$/, '').trim();
      return [part, /^\d{1,3}$/.test(typed) ? Number(typed) : NaN];
    }),
  ) as Shares;
  return addsUp(shares)
    ? { ok: true, value: shares }
    : { ok: false, error: 'The three shares are whole percentages that add up to 100.' };
}

/**
 * A filter of the task table narrowed to finished tasks, which is all that a
 * version holds. Null when it asks for other tasks only.
 */
export function finishedOnly(filter: TaskFilter): TaskFilter | null {
  if (filter.status.length > 0 && !filter.status.includes('COMPLETE')) return null;
  return { ...filter, status: ['COMPLETE'] };
}

// Comparing --------------------------------------------------------------------

/**
 * What can have happened to a task between two versions.
 *
 * - `changed`: it has another label, by the rule of the label formats: the
 *   consensus, or the only accepted answer.
 * - `details`: the same label, but something else about it is different.
 */
export const DATASET_CHANGES = ['changed', 'added', 'gone', 'details'] as const;
export type DatasetChange = (typeof DATASET_CHANGES)[number];

export const CHANGE_LABELS: Record<DatasetChange, string> = {
  changed: 'Label changed',
  added: 'Added',
  gone: 'Gone',
  details: 'Same label, other details',
};

export function readChange(raw: unknown): DatasetChange | null {
  return DATASET_CHANGES.find((change) => change === raw) ?? null;
}

/** One thing two answers say, side by side. An empty side does not say it at all. */
export type SideBySide = { what: string | null; before: string; after: string; same: boolean };

/**
 * Two answers to one task as lines that can be read next to each other: what
 * differs first, then what is the same. With one answer missing, the lines of
 * the other. `schema` is the newer one of the two versions.
 */
export function answersSideBySide(
  schema: TaskSchema,
  data: Record<string, unknown>,
  before: Answer | null,
  after: Answer | null,
): SideBySide[] {
  if (!before || !after) {
    const only = before ?? after;
    if (!only) return [];
    return diffAnswers(schema, data, only, only).same.map((line) => ({
      what: null,
      before: before ? line : '',
      after: after ? line : '',
      same: false,
    }));
  }
  const { entries, same } = diffAnswers(schema, data, before, after);
  return [
    ...entries.map((entry): SideBySide => {
      if (entry.words) {
        const side = (left: 'added' | 'removed') =>
          entry
            .words!.filter((piece) => piece.change !== left)
            .map((piece) => piece.text)
            .join('');
        return { what: entry.what, before: side('added'), after: side('removed'), same: false };
      }
      if (entry.before !== undefined || entry.after !== undefined) {
        const { what, before = '', after = '' } = entry;
        return { what, before, after, same: false };
      }
      return {
        what: null,
        before: entry.change === 'added' ? '' : entry.what,
        after: entry.change === 'removed' ? '' : entry.what,
        same: false,
      };
    }),
    ...same.map((line) => ({ what: null, before: line, after: line, same: true })),
  ];
}

/** An accepted annotation as a version keeps it: the answer by key, the annotator by id. */
export type KeptAnnotation = {
  user: string;
  answer: string;
  review: string | null;
  qa: number | null;
  seconds: number;
  at: string | null;
  suggested: boolean;
  unchanged: boolean | null;
  claimed: number | null;
  handedIn: number | null;
};

/** What two results of a task are compared by when its label is the same. */
export type ResultFacts = {
  batch: string;
  agreement: number | null;
  consensusSource: string | null;
  annotations: KeptAnnotation[];
};

const percent = (share: number | null) =>
  share === null ? 'none' : `${Math.round(share * 1000) / 10}%`;

function settledBy(source: string | null): string {
  if (source === 'adjudicated') return 'a reviewer';
  return source === 'imported' ? 'another tool' : 'the answers';
}

/** What else differs between two results with the same label, in words. */
export function detailChanges(before: ResultFacts, after: ResultFacts): string[] {
  const said: string[] = [];
  const compare = (what: string, was: string, is: string) => {
    if (was !== is) said.push(`${what}: ${was}, then ${is}`);
  };
  compare('Batch', before.batch, after.batch);
  compare('Accepted answers', String(before.annotations.length), String(after.annotations.length));
  compare('Agreement', percent(before.agreement), percent(after.agreement));
  compare('Settled by', settledBy(before.consensusSource), settledBy(after.consensusSource));
  const of = (facts: ResultFacts, pick: (a: KeptAnnotation) => unknown) =>
    JSON.stringify(facts.annotations.map(pick));
  const differs = (pick: (a: KeptAnnotation) => unknown) => of(before, pick) !== of(after, pick);
  if (differs((a) => [a.user, a.answer])) said.push('The answers of the annotators');
  if (differs((a) => [a.review, a.qa])) said.push('What the reviews say');
  return said.length > 0 ? said : ['Working time, dates or the suggestion'];
}
