import { hash as digest } from 'node:crypto';

import { readTurns } from './conversation';
import { formFields } from './form-answer';
import type { TaskSchema } from './task-schema';

/**
 * What a task shows, as a short hash, so that the import can tell that a row
 * is in the project already. Only the fields the schema shows count: the same
 * text with another id, source or date is the same work. Case, white space
 * and the way Unicode writes a letter are evened out first.
 *
 * A hash is `<how>:<what>`. The first part stands for the fields that were
 * read and how they were evened out. After an edit of the schema that shows
 * other fields it is another one, so a hash from before is never taken for
 * one of now, and the tasks that need a new one are found by it
 * (`models/duplicates.server.ts`).
 *
 * Pure apart from `node:crypto`; for the server only.
 */

/** Change this when the evening out changes: every stored hash is then made again. */
const VERSION = 1;

/**
 * How a field is read:
 * - `words`: case and white space do not count;
 * - `code`: both can matter, so only line ends and blanks before them are evened out;
 * - `address`: a picture. Paths tell upper from lower case, host names do not;
 * - `turns`: a conversation, turn by turn.
 */
type Reading = 'words' | 'code' | 'address' | 'turns';

type ShownField = { field: string; as: Reading };

function shownFields(schema: TaskSchema): ShownField[] {
  switch (schema.kind) {
    case 'text_classification':
    case 'ner':
      return [{ field: schema.textField, as: 'words' }];
    case 'pairwise':
      return [schema.promptField, schema.responseAField, schema.responseBField].map((field) => ({
        field,
        as: 'words',
      }));
    case 'image_classification':
    case 'bbox':
      return [{ field: schema.imageField, as: 'address' }];
    case 'conversation':
      return [{ field: schema.turnsField, as: 'turns' }];
    case 'ranking':
      return [schema.promptField, ...schema.responseFields].map((field) => ({
        field,
        as: 'words',
      }));
    case 'form': {
      // a field can be shown more than once; the strictest reading holds
      const strictness: Reading[] = ['words', 'code', 'address'];
      const fields = new Map<string, Reading>();
      for (const { field, format } of formFields(schema)) {
        const as = format === 'image' ? 'address' : format === 'code' ? 'code' : 'words';
        const now = fields.get(field) ?? 'words';
        fields.set(field, strictness.indexOf(as) > strictness.indexOf(now) ? as : now);
      }
      return [...fields].map(([field, as]) => ({ field, as }));
    }
  }
}

/** Takes no room on the page: zero-width spaces, word joiners, soft hyphens, byte order marks. */
const UNSEEN = /[\u200b\u2060\u00ad\ufeff]/g;

/** A text with what does not tell two texts apart evened out. */
export function evenText(text: string): string {
  return text.replace(UNSEEN, '').toLowerCase().normalize('NFC').replace(/\s+/g, ' ').trim();
}

function evenCode(text: string): string {
  return text
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+$/gm, '')
    .replace(/^\n+|\n+$/g, '');
}

function evenAddress(text: string): string {
  const address = text.trim();
  try {
    return new URL(address).href;
  } catch {
    // a path on the portal itself
    return address;
  }
}

/**
 * A value that is not a text, with its keys in one order: PostgreSQL does not
 * keep the order a file had.
 */
function evenValue(value: unknown, even: (text: string) => string): unknown {
  if (typeof value === 'string') return even(value);
  if (Array.isArray(value)) return ['list', ...value.map((item) => evenValue(item, even))];
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return ['object', ...entries.map(([key, item]) => [key, evenValue(item, even)])];
  }
  return value ?? null;
}

/** A field as a page shows it: a number reads like its text, and a missing one like an empty one. */
function evenField(value: unknown, even: (text: string) => string): unknown {
  if (value === undefined || value === null) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return even(String(value));
  return evenValue(value, even);
}

function evenTurns(value: unknown): unknown {
  const read = readTurns(value);
  if (!read.ok) return evenField(value, evenText);
  return read.turns.map(({ role, text, name, more }) => [
    role,
    evenText(text),
    evenText(name ?? ''),
    more === undefined ? null : evenValue(JSON.parse(more), evenText),
  ]);
}

function readAs(as: Reading, value: unknown): unknown {
  switch (as) {
    case 'words':
      return evenField(value, evenText);
    case 'code':
      return evenField(value, evenCode);
    case 'address':
      return evenField(value, evenAddress);
    case 'turns':
      return evenTurns(value);
  }
}

const sha256 = (value: unknown) => digest('sha256', JSON.stringify(value), 'hex');

export type ContentHasher = {
  /** the first part of every hash made for this schema, with its colon */
  prefix: string;
  hash: (data: Record<string, unknown>) => string;
};

/**
 * The hash of a row for this schema, or null when the schema shows no field
 * of the row (a form can do without): then nothing can be said to be the same.
 */
export function contentHasher(schema: TaskSchema): ContentHasher | null {
  const fields = shownFields(schema);
  if (fields.length === 0) return null;
  // moving a field around on the page does not make it another task
  fields.sort((a, b) => (a.field < b.field ? -1 : 1));
  const how = fields.map(({ field, as }) => [field, as]);
  const prefix = `${sha256([VERSION, how]).slice(0, 8)}:`;
  return {
    prefix,
    hash: (data) =>
      prefix +
      sha256(
        fields.map(({ field, as }) =>
          readAs(as, Object.hasOwn(data, field) ? data[field] : undefined),
        ),
      ).slice(0, 32),
  };
}
