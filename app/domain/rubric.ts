import { z } from 'zod';

/**
 * The parts of a schema that several labeling kinds are made of: names of
 * columns, lists without a double, and the rubric that responses are scored
 * on. On its own, so that a kind with a schema file of its own can use them.
 */

export const fieldName = z
  .string()
  .trim()
  .min(1, 'Field names cannot be empty')
  .max(64)
  .regex(/^[A-Za-z_][A-Za-z0-9_.-]*$/, 'Field names may use letters, digits, _ . and -');

/** Reports the first item whose key came up before; capitals do not tell two apart. */
export function uniqueBy<T>(key: (item: T) => string, message: string) {
  return (items: T[], ctx: z.RefinementCtx) => {
    const seen = new Set<string>();
    for (const item of items) {
      const k = key(item).toLowerCase();
      if (seen.has(k)) {
        ctx.addIssue({ code: 'custom', message: `${message}: ${key(item)}` });
        return;
      }
      seen.add(k);
    }
  };
}

/** The highest score of a rubric; the lowest is 1. */
export const TOP_SCORE = 5;
export const MAX_RUBRIC = 10;

/** What every response is scored on, from 1 to `TOP_SCORE`. */
export const rubricDimensions = z
  .array(
    z.object({
      key: fieldName,
      label: z.string().trim().min(1).max(80),
      description: z.string().trim().max(500).optional(),
    }),
  )
  .max(MAX_RUBRIC);

export const uniqueDimensions = uniqueBy((d: { key: string }) => d.key, 'Duplicate dimension key');

export type RubricDimension = z.infer<typeof rubricDimensions>[number];
