import { z } from 'zod';

import { fieldName, rubricDimensions, uniqueBy, uniqueDimensions } from './rubric';

/**
 * The schema of a ranking (`kind: 'ranking'`): a prompt and two to six
 * responses, each in a column of its own, that are put in order.
 */

export const MIN_RESPONSES = 2;
export const MAX_RESPONSES = 6;

/** Answers are objects keyed by these, and an object has them already. */
const TAKEN = ['__proto__', 'constructor', 'prototype'];
const usable = (name: string) => !TAKEN.includes(name);

export const rankingSchema = z
  .object({
    kind: z.literal('ranking'),
    promptField: fieldName,
    /** the columns with the responses; a row may leave some empty while two are there */
    responseFields: z
      .array(fieldName.refine(usable, 'This name cannot be used'))
      .min(MIN_RESPONSES, 'Name at least two responses')
      .max(MAX_RESPONSES, `At most ${MAX_RESPONSES} responses can be ranked`)
      .superRefine(uniqueBy((name) => name, 'Duplicate response')),
    /** two responses can share a place */
    allowTies: z.boolean().default(true),
    /** what each response is scored on besides; none is fine */
    dimensions: rubricDimensions
      .default([])
      .superRefine(uniqueDimensions)
      .refine((list) => list.every((d) => usable(d.key)), 'This key cannot be used'),
    minRationaleLength: z.number().int().min(0).max(2000).default(20),
  })
  .superRefine(({ promptField, responseFields }, ctx) => {
    if (responseFields.includes(promptField)) {
      ctx.addIssue({
        code: 'custom',
        path: ['responseFields'],
        message: `${promptField} is the prompt already`,
      });
    }
  });

export type RankingSchema = z.infer<typeof rankingSchema>;

/**
 * Best first. Each entry is a place with the responses that share it, by the
 * names of their columns: `[["response_b"], ["response_a", "response_c"]]`.
 */
export type Ranking = string[][];

export type RankingAnswer = {
  ranking: Ranking;
  /** by response, then by the key of the dimension */
  scores: Record<string, Record<string, number>>;
  rationale: string;
  /**
   * The order the responses had on the screen of whoever wrote this, the first
   * one being Response A. It says what the letters in the rationale mean, and
   * nothing else is read from it. Left out where nobody saw letters.
   */
  shown?: string[];
};
