import { z } from 'zod';

import { readAttributes, withAttributes, type AttributeValues } from './attributes';
import { validateConversation } from './conversation';
import type { ConversationAnswer } from './conversation-schema';
import { validateForm } from './form-answer';
import type { FormAnswer } from './form-schema';
import { storedBox } from './geometry';
import {
  isTree,
  labelText,
  labelTree,
  mayAnswer,
  settleLabels,
  type LabelNode,
} from './label-tree';
import { validateRanking } from './ranking';
import type { RankingAnswer } from './ranking-schema';

import type {
  BboxSchema,
  NerSchema,
  PairwiseSchema,
  TaskSchema,
  ClassificationSchema,
} from './task-schema';

export type ClassificationAnswer = { labels: string[] };
/** `attributes` is only there when at least one of them has a value. */
export type Span = { start: number; end: number; label: string; attributes?: AttributeValues };
export type NerAnswer = { spans: Span[] };
export type Preference = 'A' | 'B' | 'tie';
export type PairwiseAnswer = {
  preference: Preference;
  scores: { a: Record<string, number>; b: Record<string, number> };
  rationale: string;
};
export type Box = {
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  attributes?: AttributeValues;
};
export type BboxAnswer = { boxes: Box[]; imageWidth: number; imageHeight: number };
export type { ConversationAnswer, FormAnswer, RankingAnswer };
export type Answer =
  | ClassificationAnswer
  | NerAnswer
  | PairwiseAnswer
  | BboxAnswer
  | FormAnswer
  | ConversationAnswer
  | RankingAnswer;

export type AnswerResult<T = Answer> = { ok: true; answer: T } | { ok: false; error: string };

const fail = (error: string) => ({ ok: false as const, error });

function textOf(data: unknown, field: string): string {
  const value = (data as Record<string, unknown> | null)?.[field];
  return typeof value === 'string' ? value : String(value ?? '');
}

export function validateClassification(
  schema: ClassificationSchema,
  input: unknown,
): AnswerResult<ClassificationAnswer> {
  const parsed = z.object({ labels: z.array(z.string()) }).safeParse(input);
  if (!parsed.success) return fail('Pick a label');
  const labels = [...new Set(parsed.data.labels)];
  if (labels.length === 0) return fail('Pick a label');
  if (!schema.multiple && labels.length > 1) return fail('Pick only one label');
  if (isTree(schema.labels)) return validateTreeLabels(schema, schema.labels, labels);
  const names = schema.labels;
  const unknown = labels.find((l) => !names.includes(l));
  if (unknown) return fail(`Unknown label: ${unknown}`);
  // keep the schema's order so answers compare equal regardless of click order
  return { ok: true, answer: { labels: names.filter((l) => labels.includes(l)) } };
}

/** Labels of a tree, by their ids. A branch is an answer only where the schema says so. */
function validateTreeLabels(
  schema: ClassificationSchema,
  tree: LabelNode[],
  labels: string[],
): AnswerResult<ClassificationAnswer> {
  const { byId } = labelTree(tree);
  for (const id of labels) {
    if (!byId.has(id)) return fail(`Unknown label: ${id}`);
    if (!mayAnswer(schema, id)) {
      return fail(`“${labelText(tree, id)}” has labels under it: pick one of those`);
    }
  }
  return { ok: true, answer: { labels: settleLabels(tree, labels) } };
}

export function validateNer(
  schema: NerSchema,
  data: unknown,
  input: unknown,
  allowOpen = false,
): AnswerResult<NerAnswer> {
  const parsed = z
    .object({
      spans: z.array(
        z.object({
          start: z.number().int(),
          end: z.number().int(),
          label: z.string(),
          attributes: z.unknown().optional(),
        }),
      ),
    })
    .safeParse(input);
  if (!parsed.success) return fail('Spans are malformed');
  const text = textOf(data, schema.textField);
  const names = schema.entities.map((e) => e.name);
  const spans = [...parsed.data.spans].sort((a, b) => a.start - b.start || a.end - b.end);
  for (const span of spans) {
    if (!names.includes(span.label)) return fail(`Unknown entity type: ${span.label}`);
    if (span.start < 0 || span.end > text.length || span.start >= span.end) {
      return fail(`Span ${span.start}-${span.end} is outside the text`);
    }
  }
  for (let i = 1; i < spans.length; i++) {
    if (spans[i].start < spans[i - 1].end) return fail('Spans cannot overlap');
  }
  const complete: Span[] = [];
  for (const { attributes, ...span } of spans) {
    const what = `${span.label} “${excerpt(text.slice(span.start, span.end))}”`;
    const read = readAttributes(schema, span.label, attributes, what, allowOpen);
    if (!read.ok) return read;
    complete.push(withAttributes(span, read.values));
  }
  return { ok: true, answer: { spans: complete } };
}

const excerpt = (text: string) => (text.length > 60 ? `${text.slice(0, 57)}…` : text);

export function validatePairwise(
  schema: PairwiseSchema,
  input: unknown,
): AnswerResult<PairwiseAnswer> {
  const score = z.number().int().min(1).max(5);
  const parsed = z
    .object({
      preference: z.enum(['A', 'B', 'tie']),
      scores: z.object({ a: z.record(z.string(), score), b: z.record(z.string(), score) }),
      rationale: z.string(),
    })
    .safeParse(input);
  if (!parsed.success) return fail('Choose a preference and score every dimension from 1 to 5');
  const answer = parsed.data;
  if (answer.preference === 'tie' && !schema.allowTie) return fail('Ties are not allowed here');
  for (const dim of schema.dimensions) {
    if (answer.scores.a[dim.key] === undefined || answer.scores.b[dim.key] === undefined) {
      return fail(`Score ${dim.label} for both responses`);
    }
  }
  const rationale = answer.rationale.trim();
  if (rationale.length < schema.minRationaleLength) {
    return fail(`Explain your choice in at least ${schema.minRationaleLength} characters`);
  }
  const keys = schema.dimensions.map((d) => d.key);
  const pick = (scores: Record<string, number>) =>
    Object.fromEntries(keys.map((k) => [k, scores[k]]));
  return {
    ok: true,
    answer: {
      preference: answer.preference,
      scores: { a: pick(answer.scores.a), b: pick(answer.scores.b) },
      rationale,
    },
  };
}

export function validateBbox(
  schema: BboxSchema,
  input: unknown,
  allowOpen = false,
): AnswerResult<BboxAnswer> {
  const num = z.number().finite();
  const parsed = z
    .object({
      imageWidth: num.positive(),
      imageHeight: num.positive(),
      boxes: z.array(
        z.object({
          x: num,
          y: num,
          w: num,
          h: num,
          label: z.string(),
          attributes: z.unknown().optional(),
        }),
      ),
    })
    .safeParse(input);
  if (!parsed.success) return fail('Boxes are malformed');
  const { imageWidth, imageHeight } = parsed.data;
  const boxes: Box[] = [];
  for (const [index, box] of parsed.data.boxes.entries()) {
    if (!schema.labels.includes(box.label)) return fail(`Unknown label: ${box.label}`);
    // the box as it is stored, rounded and cut to the image, the same way the
    // interface keeps it and `fitDraft` reads it back
    const { x, y, w, h } = storedBox(box, { w: imageWidth, h: imageHeight });
    if (w <= 0 || h <= 0) return fail('A box is outside the image');
    if (w < schema.minBoxSize || h < schema.minBoxSize) return fail('A box is too small');
    const what = `Box ${index + 1}, ${box.label}`;
    const read = readAttributes(schema, box.label, box.attributes, what, allowOpen);
    if (!read.ok) return read;
    boxes.push(withAttributes({ x, y, w, h, label: box.label }, read.values));
  }
  return { ok: true, answer: { boxes, imageWidth, imageHeight } };
}

/**
 * Checks an annotator's answer against the project schema and normalises it.
 * With `allowOpen` it is a suggestion that somebody still goes through: what
 * has to be said about a box or an entity may be missing.
 */
export function validateAnswer(
  schema: TaskSchema,
  data: unknown,
  input: unknown,
  { allowOpen = false } = {},
): AnswerResult {
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification':
      return validateClassification(schema, input);
    case 'ner':
      return validateNer(schema, data, input, allowOpen);
    case 'pairwise':
      return validatePairwise(schema, input);
    case 'bbox':
      return validateBbox(schema, input, allowOpen);
    case 'form':
      return validateForm(schema, input);
    case 'conversation':
      return validateConversation(schema, data, input);
    case 'ranking':
      return validateRanking(schema, data, input);
  }
}

export type ImageSize = { width: number; height: number };

/**
 * The answer that says "nothing to label here", for the kinds where that is
 * an answer: a text without entities, an image without objects. Gold scoring
 * and consensus count two such answers as full agreement. A classification
 * needs a label, a comparison a preference and a ranking an order, so they
 * have none. A
 * form has one only when none of the questions it starts with is required.
 * A conversation has one when nothing in it has to be rated: no tag fits.
 * For boxes the answer carries the image size, which is only known once the
 * image has loaded.
 */
export function emptyAnswer(schema: TaskSchema, image?: ImageSize | null): Answer | null {
  switch (schema.kind) {
    case 'ner':
      return { spans: [] };
    case 'bbox':
      return image ? { boxes: [], imageWidth: image.width, imageHeight: image.height } : null;
    case 'text_classification':
    case 'image_classification':
    case 'pairwise':
      return null;
    case 'form': {
      const empty = validateForm(schema, { values: {} });
      return empty.ok ? empty.answer : null;
    }
    case 'conversation': {
      const asked = schema.dimensions.length + schema.overall.length > 0 || schema.markWrongTurn;
      return asked ? null : { turns: [], overall: {} };
    }
    case 'ranking':
      return null;
  }
}

/** Decodes the JSON an interface posts in its hidden `answer` field. */
export function parseAnswerJson(raw: FormDataEntryValue | null): unknown {
  if (typeof raw !== 'string' || raw === '') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
