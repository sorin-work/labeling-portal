import { firstWords } from './conversation';
import { mainField, type TaskSchema } from './task-schema';

/** A one-line summary of a task for lists. */
export function taskPreview(schema: TaskSchema, data: unknown, max = 90): string {
  const record = (data ?? {}) as Record<string, unknown>;
  const field = mainField(schema);
  // a form that shows no field of the row: anything the row says is better than nothing
  const whole = field ? record[field] : undefined;
  const raw = field
    ? // a conversation is known by what the user asks first
      schema.kind === 'conversation'
      ? (firstWords(whole) ?? whole)
      : whole
    : Object.entries(record).find(([key, value]) => key !== 'id' && value !== '')?.[1];
  const text = (typeof raw === 'string' ? raw : JSON.stringify(raw ?? ''))
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
