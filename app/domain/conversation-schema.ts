import { z } from 'zod';

/**
 * The schema of a rated conversation (`kind: 'conversation'`): a chat of
 * several turns, where the answers of the assistant are judged one by one
 * and the conversation as a whole. Every part can be left out, but not all
 * of them.
 */

export const MAX_DIMENSIONS = 6;
/** One key each: the letters that are free on every page (`domain/hotkeys.ts`). */
export const MAX_TAGS = 12;

const fieldName = z
  .string()
  .trim()
  .min(1, 'Field names cannot be empty')
  .max(64)
  .regex(/^[A-Za-z_][A-Za-z0-9_.-]*$/, 'Field names may use letters, digits, _ . and -');

const dimensionKey = fieldName.refine(
  (key) => !['__proto__', 'constructor', 'prototype'].includes(key),
  'This key cannot be used',
);

/** Reports the first item whose key came up before; capitals do not tell two apart. */
const onlyOnce =
  <T>(keyOf: (item: T) => string, message: string) =>
  (items: T[], ctx: z.RefinementCtx) => {
    const seen = new Set<string>();
    for (const item of items) {
      const key = keyOf(item).toLowerCase();
      if (seen.has(key)) {
        ctx.addIssue({ code: 'custom', message: `${message}: ${keyOf(item)}` });
        return;
      }
      seen.add(key);
    }
  };

const dimensions = z
  .array(
    z.object({
      key: dimensionKey,
      label: z.string().trim().min(1, 'Ratings need a name').max(80),
      description: z.string().trim().max(500).optional(),
    }),
  )
  .max(MAX_DIMENSIONS)
  .default([])
  .superRefine(onlyOnce((d) => d.key, 'Duplicate rating key'));

export const conversationSchema = z
  .object({
    kind: z.literal('conversation'),
    /** the field with the turns, see `readTurns` in `conversation.ts` */
    turnsField: fieldName,
    /** every rating is a whole number from 1 to this */
    scale: z.number().int().min(2).max(10).default(5),
    /** what each answer of the assistant is rated on */
    dimensions,
    /** what can be said of an answer of the assistant besides, any number of them */
    tags: z
      .array(z.string().trim().min(1, 'Tags cannot be empty').max(64))
      .max(MAX_TAGS)
      .default([])
      .superRefine(onlyOnce((tag) => tag, 'Duplicate tag')),
    /** asks for the answer where the conversation went wrong, or that it did not */
    markWrongTurn: z.boolean().default(false),
    /** an answer of the assistant can be written again, and better */
    rewrite: z.boolean().default(false),
    /** what the conversation as a whole is rated on */
    overall: dimensions,
  })
  .superRefine((schema, ctx) => {
    const asks =
      schema.dimensions.length > 0 ||
      schema.tags.length > 0 ||
      schema.overall.length > 0 ||
      schema.markWrongTurn ||
      schema.rewrite;
    if (!asks) {
      ctx.addIssue({
        code: 'custom',
        message: 'Ask for something: ratings, tags, the turn where it went wrong or a rewrite',
      });
    }
  });

export type ConversationSchema = z.infer<typeof conversationSchema>;
export type Dimension = ConversationSchema['dimensions'][number];

/** What is said about one turn. */
export type TurnAnswer = {
  /** which turn, counted from 1 over all turns, as the page shows it */
  turn: number;
  ratings: Record<string, number>;
  /** left out: nothing was said about tags; empty: none of them fits */
  tags?: string[];
  rewrite?: string;
};

export type ConversationAnswer = {
  /** in the order of the conversation; only turns of the assistant */
  turns: TurnAnswer[];
  /** null: it did not go wrong. Left out: not asked, or not answered yet */
  wrongTurn?: number | null;
  overall: Record<string, number>;
};
