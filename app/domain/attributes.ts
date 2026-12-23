import { z } from 'zod';

import type { Answer, BboxAnswer, Box, NerAnswer, Span } from './answers';
import type { TaskSchema } from './task-schema';

/**
 * What a project asks about one box or one marked entity besides its label:
 * "half hidden", "facing left", the number on the plate. Each label has a list
 * of its own. A schema without a list and an answer without a value have
 * nothing of this in them: they look the way they did before attributes.
 */

export const MAX_ATTRIBUTES = 10;
export const MAX_ATTRIBUTE_CHOICES = 20;
export const MAX_ATTRIBUTE_TEXT = 200;

const attributeKey = z
  .string()
  .trim()
  .max(40)
  .regex(
    /^[A-Za-z][A-Za-z0-9_-]*$/,
    'Attribute keys start with a letter and use only letters, digits, _ and -',
  );

const base = {
  key: attributeKey,
  label: z.string().trim().min(1, 'Every attribute needs a name').max(80),
  required: z.boolean().default(false),
};

const attribute = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('yes_no') }),
  z.object({
    ...base,
    type: z.literal('single_choice'),
    choices: z
      .array(z.string().trim().min(1, 'Choices cannot be empty').max(64))
      .min(2, 'Add at least two choices')
      .max(MAX_ATTRIBUTE_CHOICES)
      .superRefine((choices, ctx) => {
        const twice = firstTwice(choices);
        if (twice) ctx.addIssue({ code: 'custom', message: `Duplicate choice: ${twice}` });
      }),
  }),
  z.object({ ...base, type: z.literal('short_text') }),
]);

/** The attributes of one label. */
export const attributeList = z
  .array(attribute)
  .max(MAX_ATTRIBUTES)
  .superRefine((list, ctx) => {
    const twice = firstTwice(list.map((a) => a.key));
    if (twice) ctx.addIssue({ code: 'custom', message: `Duplicate attribute key: ${twice}` });
    const named = firstTwice(list.map((a) => a.label));
    if (named) ctx.addIssue({ code: 'custom', message: `Duplicate attribute: ${named}` });
  });

function firstTwice(names: string[]): string | null {
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name.toLowerCase())) return name;
    seen.add(name.toLowerCase());
  }
  return null;
}

export type Attribute = z.infer<typeof attribute>;
export type AttributeType = Attribute['type'];
export type AttributeValue = string | boolean;
export type AttributeValues = Record<string, AttributeValue>;

/** A box or a marked entity, as far as its attributes are concerned. */
export type WithAttributes = { label: string; attributes?: AttributeValues };

const NONE: Attribute[] = [];

/** The attributes a label has, in the order they are asked. */
export function attributesOf(schema: TaskSchema, label: string): Attribute[] {
  switch (schema.kind) {
    case 'ner':
      return schema.entities.find((e) => e.name === label)?.attributes ?? NONE;
    case 'bbox':
      return schema.attributes && Object.hasOwn(schema.attributes, label)
        ? schema.attributes[label]
        : NONE;
    case 'text_classification':
    case 'image_classification':
    case 'pairwise':
    case 'form':
    case 'conversation':
    case 'ranking':
      return NONE;
  }
}

/** The labels that have attributes, in the order of the schema. */
export function labelsWithAttributes(
  schema: TaskSchema,
): Array<{ label: string; attributes: Attribute[] }> {
  const labels =
    schema.kind === 'ner'
      ? schema.entities.map((e) => e.name)
      : schema.kind === 'bbox'
        ? schema.labels
        : [];
  return labels
    .map((label) => ({ label, attributes: attributesOf(schema, label) }))
    .filter((entry) => entry.attributes.length > 0);
}

export function hasAttributes(schema: TaskSchema): boolean {
  return labelsWithAttributes(schema).length > 0;
}

/** The most answers one attribute has: as many keys pick one. */
export function mostChoices(schema: TaskSchema): number {
  const counts = labelsWithAttributes(schema).flatMap(({ attributes }) =>
    attributes.map((a) => attributeOptions(a).length),
  );
  return Math.max(0, ...counts);
}

/** What can be picked for an attribute; nothing for a text. */
export function attributeOptions(
  attribute: Attribute,
): Array<{ value: AttributeValue; label: string }> {
  switch (attribute.type) {
    case 'yes_no':
      return [
        { value: true, label: 'Yes' },
        { value: false, label: 'No' },
      ];
    case 'single_choice':
      return attribute.choices.map((choice) => ({ value: choice, label: choice }));
    case 'short_text':
      return [];
  }
}

/** What an object says for an attribute. The object may come from the database. */
export function attributeValue(
  object: { attributes?: unknown },
  key: string,
): AttributeValue | undefined {
  const values = object.attributes;
  if (typeof values !== 'object' || values === null || !Object.hasOwn(values, key)) {
    return undefined;
  }
  const value = (values as Record<string, unknown>)[key];
  if (typeof value === 'boolean') return value;
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function fits(attribute: Attribute, value: unknown): value is AttributeValue {
  switch (attribute.type) {
    case 'yes_no':
      return typeof value === 'boolean';
    case 'single_choice':
      return typeof value === 'string' && attribute.choices.includes(value);
    case 'short_text':
      return typeof value === 'string' && value.length <= MAX_ATTRIBUTE_TEXT;
  }
}

const isBlank = (value: unknown) =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

/** The object with these values; without any it has no `attributes` at all. */
export function withAttributes<T extends WithAttributes>(object: T, values: AttributeValues): T {
  const { attributes: _, ...rest } = object;
  return (Object.keys(values).length > 0 ? { ...rest, attributes: values } : rest) as T;
}

/** The object with one value set, or taken off with `undefined`. Keys stay in the schema's order. */
export function setAttribute<T extends WithAttributes>(
  schema: TaskSchema,
  object: T,
  key: string,
  value: AttributeValue | undefined,
): T {
  const values: AttributeValues = {};
  for (const attribute of attributesOf(schema, object.label)) {
    const next = attribute.key === key ? value : attributeValue(object, attribute.key);
    if (next !== undefined && next !== '') values[attribute.key] = next;
  }
  return withAttributes(object, values);
}

/**
 * The object under another label. It keeps the values the new label also asks
 * for: the same key and type, and a choice that exists there. The others go;
 * they come back with undo, which brings back the whole object.
 */
export function relabelled<T extends WithAttributes>(
  schema: TaskSchema,
  object: T,
  label: string,
): T {
  const before = attributesOf(schema, object.label);
  const values: AttributeValues = {};
  for (const attribute of attributesOf(schema, label)) {
    const was = before.find((a) => a.key === attribute.key);
    const value = attributeValue(object, attribute.key);
    if (was?.type === attribute.type && fits(attribute, value)) values[attribute.key] = value;
  }
  return withAttributes({ ...object, label }, values);
}

/** The required attributes of an object that have no answer yet. */
export function openAttributes(schema: TaskSchema, object: WithAttributes): Attribute[] {
  return attributesOf(schema, object.label).filter(
    (a) => a.required && attributeValue(object, a.key) === undefined,
  );
}

type Read = { ok: true; values: AttributeValues } | { ok: false; error: string };

/**
 * Checks the attributes of one object. `what` names it in the message ("Box
 * 2, car"). A value nobody asked for is refused and not dropped in silence: in
 * an import it is a typing mistake. `allowOpen` is for what is not a finished
 * answer, a suggestion or an expected answer: a required attribute may be left
 * open there.
 */
export function readAttributes(
  schema: TaskSchema,
  label: string,
  input: unknown,
  what: string,
  allowOpen = false,
): Read {
  const asked = attributesOf(schema, label);
  if (
    input !== undefined &&
    input !== null &&
    (typeof input !== 'object' || Array.isArray(input))
  ) {
    return { ok: false, error: `${what}: the attributes are malformed` };
  }
  const given = (input ?? {}) as Record<string, unknown>;
  const unknown = Object.keys(given).find((key) => !asked.some((a) => a.key === key));
  if (unknown !== undefined) {
    return { ok: false, error: `${what}: there is no attribute “${unknown.slice(0, 60)}”` };
  }
  const values: AttributeValues = {};
  for (const attribute of asked) {
    const value = Object.hasOwn(given, attribute.key) ? given[attribute.key] : undefined;
    if (isBlank(value)) {
      if (attribute.required && !allowOpen) {
        return { ok: false, error: `${what}: answer “${attribute.label}”` };
      }
      continue;
    }
    const kept = typeof value === 'string' ? value.trim() : value;
    if (!fits(attribute, kept)) {
      return { ok: false, error: `${what}: “${attribute.label}” ${EXPECTS[attribute.type]}` };
    }
    values[attribute.key] = kept;
  }
  return { ok: true, values };
}

const EXPECTS: Record<AttributeType, string> = {
  yes_no: 'has to be yes or no (true or false)',
  single_choice: 'has to be one of its choices',
  short_text: `has to be a text of at most ${MAX_ATTRIBUTE_TEXT} characters`,
};

/**
 * The values of a stored draft that still fit the schema, and how many do not.
 * A text stays exactly as it was typed: this also runs while somebody types.
 */
export function fitAttributes(
  schema: TaskSchema,
  label: string,
  input: unknown,
): { values: AttributeValues; dropped: number } {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { values: {}, dropped: 0 };
  }
  const values: AttributeValues = {};
  for (const attribute of attributesOf(schema, label)) {
    const { key } = attribute;
    const value = Object.hasOwn(input, key) ? (input as Record<string, unknown>)[key] : undefined;
    if (value !== '' && fits(attribute, value)) values[key] = value;
  }
  const given = Object.values(input).filter((value) => value !== '' && value !== null);
  return { values, dropped: given.length - Object.keys(values).length };
}

// ---------- comparing and merging ----------

/** A text the way it is compared: capitals, spaces and how an accent is written make no difference. */
const evened = (text: string) => text.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

export function sameValue(a: AttributeValue | undefined, b: AttributeValue | undefined): boolean {
  if (typeof a === 'string' && typeof b === 'string') return evened(a) === evened(b);
  return a === b;
}

/** Of the spellings of one text the one most people wrote, else the first. */
function commonest(values: AttributeValue[]): AttributeValue {
  const times = (value: AttributeValue) => values.filter((v) => v === value).length;
  return values.reduce((best, value) => (times(value) > times(best) ? value : best));
}

/**
 * What several people said about the same object: for each attribute the value
 * most of them gave. Somebody who left it open counts as well, so one person
 * alone does not speak for three. On a tie it is left open.
 *
 * Without `schema` every key found is merged; with it only what it asks for.
 */
export function mergeAttributes(
  label: string,
  objects: readonly WithAttributes[],
  schema?: TaskSchema,
): AttributeValues {
  const keys = schema
    ? attributesOf(schema, label).map((a) => a.key)
    : [...new Set(objects.flatMap((o) => Object.keys(o.attributes ?? {})))];
  const merged: AttributeValues = {};
  for (const key of keys) {
    const groups: Array<{ values: AttributeValue[]; count: number }> = [];
    for (const object of objects) {
      const value = attributeValue(object, key);
      const group = groups.find((g) => sameValue(g.values[0], value));
      if (group) {
        group.count += 1;
        if (value !== undefined) group.values.push(value);
      } else groups.push({ values: value === undefined ? [] : [value], count: 1 });
    }
    const most = Math.max(...groups.map((g) => g.count));
    const top = groups.filter((g) => g.count === most);
    if (top.length === 1 && top[0].values.length > 0) merged[key] = commonest(top[0].values);
  }
  return merged;
}

/** How often one attribute was the same on objects that both answers have. */
export type AttributeTally = {
  label: string;
  key: string;
  /** the attribute as people read it */
  name: string;
  same: number;
  total: number;
};

/**
 * Compares the attributes of objects that were matched by place and label.
 * An object only one answer has is not in here: the score for the place has
 * counted that already.
 *
 * With `expected` the first of each pair is the gold answer, and what it
 * leaves open says nothing about the other. Between two annotators only what
 * both left open is passed over.
 */
export function compareAttributes(
  schema: TaskSchema,
  pairs: ReadonlyArray<readonly [WithAttributes, WithAttributes]>,
  { expected = false } = {},
): AttributeTally[] {
  const tallies: AttributeTally[] = [];
  for (const { label, attributes } of labelsWithAttributes(schema)) {
    const matched = pairs.filter(([a]) => a.label === label);
    for (const { key, label: name } of attributes) {
      const counted = matched
        .map(([a, b]) => [attributeValue(a, key), attributeValue(b, key)] as const)
        .filter(([a, b]) => a !== undefined || (!expected && b !== undefined));
      if (counted.length === 0) continue;
      tallies.push({
        label,
        key,
        name,
        same: counted.filter(([a, b]) => sameValue(a, b)).length,
        total: counted.length,
      });
    }
  }
  return tallies;
}

/** Adds up tallies of several tasks: one line per label and attribute, in the schema's order. */
export function addTallies(schema: TaskSchema, all: readonly AttributeTally[]): AttributeTally[] {
  return labelsWithAttributes(schema).flatMap(({ label, attributes }) =>
    attributes.flatMap(({ key, label: name }) => {
      const own = all.filter((t) => t.label === label && t.key === key);
      const total = own.reduce((sum, t) => sum + t.total, 0);
      const same = own.reduce((sum, t) => sum + t.same, 0);
      return total > 0 ? [{ label, key, name, same, total }] : [];
    }),
  );
}

/** Right and counted over all attributes, or null when nothing was counted. */
export function tallyTotal(
  tallies: readonly AttributeTally[],
): { same: number; total: number } | null {
  const total = tallies.reduce((sum, t) => sum + t.total, 0);
  return total > 0 ? { same: tallies.reduce((sum, t) => sum + t.same, 0), total } : null;
}

/** A stored answer's boxes or spans; nothing for the other kinds. */
export function objectsOf(schema: TaskSchema, answer: Answer): Array<Box | Span> {
  if (schema.kind === 'bbox') return (answer as BboxAnswer).boxes ?? [];
  if (schema.kind === 'ner') return (answer as NerAnswer).spans ?? [];
  return [];
}

// ---------- in words ----------

export function describeAttributeValue(value: AttributeValue | undefined): string {
  if (value === undefined) return 'left open';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  return value;
}

/** The attributes an object has a value for, by the names people read. */
export function namedAttributes(
  schema: TaskSchema,
  object: WithAttributes,
): Array<[string, string]> {
  return attributesOf(schema, object.label).flatMap(({ key, label }): Array<[string, string]> => {
    const value = attributeValue(object, key);
    return value === undefined ? [] : [[label, describeAttributeValue(value)]];
  });
}

/** "Half hidden: yes, View: front", or nothing when the object has no values. */
export function describeAttributes(schema: TaskSchema, object: WithAttributes): string {
  return namedAttributes(schema, object)
    .map(([name, value]) => `${name}: ${value}`)
    .join(', ');
}
