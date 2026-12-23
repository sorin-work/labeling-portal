import { hash as digest } from 'node:crypto';

import { contentHasher } from './content-hash';
import type { TaskSchema } from './task-schema';

/**
 * A gold task must not be known from practice, where its answer was shown. So
 * the content of a practice task is never that of a gold task or a test
 * question, whichever of them was there first. "The same content" is what the
 * import means by it (`content-hash.ts`): the fields the schema shows, evened
 * out. Where a schema shows no field of a row, all of the row counts.
 *
 * Neither side stores this: a gold task has no hash on purpose, and a hash is
 * out of date after an edit of the schema. There are few of both.
 *
 * Pure apart from `node:crypto`; for the server only.
 */
export function contentKey(schema: TaskSchema): (data: unknown) => string {
  const hasher = contentHasher(schema);
  if (hasher) return (data) => hasher.hash((data ?? {}) as Record<string, unknown>);
  return (data) => digest('sha256', JSON.stringify(inOrder(data)), 'hex');
}

/** With the keys sorted: the database does not keep the order of a file. */
function inOrder(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(inOrder);
  if (typeof value !== 'object' || value === null) return value;
  return Object.entries(value)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, item]) => [key, inOrder(item)]);
}
