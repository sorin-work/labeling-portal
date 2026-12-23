import { z } from 'zod';

import { ANY_VALUE, type RunPart } from './model-runs';

/**
 * A slice is the tasks behind one number of a model run: "the 12 bugs the
 * model called praise". The page with those tasks, the task table and what is
 * done with a selection all name it in the same way, as a list in the address.
 * `models/model-run-query.server.ts` turns it into a condition.
 */
export type RunSlice =
  /** compared, and right as a whole or not */
  | { of: 'right' }
  | { of: 'wrong' }
  /** wrong, though several people gave the result and all said the same */
  | { of: 'agreed' }
  /** answered by the model, and there is no result to compare it with */
  | { of: 'open' }
  /** with a result, and no answer of the model */
  | { of: 'missing' }
  /** tasks with this cell; null stands for nothing */
  | { of: 'cell'; part: string; truth: string | null; model: string | null }
  /** the same thing in another place */
  | { of: 'off'; part: string; value: string }
  /** a label the model found, missed or was wrong to say */
  | { of: 'found' | 'missed' | 'extra'; part: string; value: string }
  /** right here and wrong in `other`, among the tasks that all of `among` have */
  | { of: 'than'; other: string; among: string[] }
  /** all of `among` are right, or all are wrong */
  | { of: 'all'; right: boolean; among: string[] };

/** A slice of one run, as a filter of the task table keeps it. */
export type RunFilter = { run: string; slice: RunSlice };

const id = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(64);
const value = z
  .string()
  .max(200)
  .refine((text) => !text.includes('\0'));
const among = z.array(id).min(2).max(8);

const written = z.union([
  z.tuple([z.enum(['right', 'wrong', 'agreed', 'open', 'missing'])]),
  z.tuple([z.literal('cell'), value, value.nullable(), value.nullable()]),
  z.tuple([z.enum(['off', 'found', 'missed', 'extra']), value, value]),
  z.tuple([z.literal('than'), id, among]),
  z.tuple([z.literal('all'), z.boolean(), among]),
]);

function toList(slice: RunSlice): z.infer<typeof written> {
  switch (slice.of) {
    case 'right':
    case 'wrong':
    case 'agreed':
    case 'open':
    case 'missing':
      return [slice.of];
    case 'cell':
      return ['cell', slice.part, slice.truth, slice.model];
    case 'off':
    case 'found':
    case 'missed':
    case 'extra':
      return [slice.of, slice.part, slice.value];
    case 'than':
      return ['than', slice.other, slice.among];
    case 'all':
      return ['all', slice.right, slice.among];
  }
}

function fromList(list: z.infer<typeof written>): RunSlice {
  switch (list[0]) {
    case 'right':
    case 'wrong':
    case 'agreed':
    case 'open':
    case 'missing':
      return { of: list[0] };
    case 'cell':
      return { of: 'cell', part: list[1], truth: list[2], model: list[3] };
    case 'off':
    case 'found':
    case 'missed':
    case 'extra':
      return { of: list[0], part: list[1], value: list[2] };
    case 'than':
      return { of: 'than', other: list[1], among: list[2] };
    case 'all':
      return { of: 'all', right: list[1], among: list[2] };
  }
}

function parsed(raw: string | null): unknown {
  if (!raw || raw.length > 2000) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export const writeSlice = (slice: RunSlice): string => JSON.stringify(toList(slice));

/** Reads a slice from an address; null when it is none. */
export function readSlice(raw: string | null): RunSlice | null {
  const list = written.safeParse(parsed(raw));
  return list.success ? fromList(list.data) : null;
}

export const writeRunFilter = ({ run, slice }: RunFilter): string =>
  JSON.stringify([run, toList(slice)]);

export function readRunFilter(raw: string | null): RunFilter | null {
  const pair = z.tuple([id, written]).safeParse(parsed(raw));
  return pair.success ? { run: pair.data[0], slice: fromList(pair.data[1]) } : null;
}

/** The runs a slice is about besides its own. */
export function otherRuns(slice: RunSlice): string[] {
  return slice.of === 'than' || slice.of === 'all' ? slice.among : [];
}

/**
 * A slice in words that follow "Tasks": the heading of its page, and the
 * filter in the task table. `nameOf` gives the name of another run.
 */
export function sliceWords(
  slice: RunSlice,
  parts: readonly RunPart[],
  nameOf: (run: string) => string,
): string {
  const partOf = (key: string) => parts.find((part) => part.key === key);
  const about = (key: string) => {
    const part = partOf(key);
    // one part alone needs no name
    return parts.length > 1 ? ` (${part?.title ?? key})` : '';
  };
  const word = (key: string, text: string) =>
    `“${partOf(key)?.values.find((entry) => entry.value === text)?.label ?? text}”`;
  switch (slice.of) {
    case 'right':
      return 'the model got right';
    case 'wrong':
      return 'the model got wrong';
    case 'agreed':
      return 'the model got wrong and several people agreed on';
    case 'open':
      return 'the model answered and that have no result to compare with';
    case 'missing':
      return 'with a result and no answer of the model';
    case 'cell': {
      const { part, truth, model } = slice;
      if (truth === ANY_VALUE) {
        return `${model === null ? 'answered differently' : 'answered the same'} by the model${about(part)}`;
      }
      if (truth !== null && model !== null) {
        return truth === model
          ? `with ${word(part, truth)} that the model found${about(part)}`
          : `with ${word(part, truth)} that the model called ${word(part, model)}${about(part)}`;
      }
      if (truth !== null) return `with ${word(part, truth)} that the model left out${about(part)}`;
      return `where only the model has ${word(part, model ?? '')}${about(part)}`;
    }
    case 'off':
      return `with ${word(slice.part, slice.value)} that the model put in another place${about(slice.part)}`;
    case 'found':
      return `with ${word(slice.part, slice.value)} that the model found${about(slice.part)}`;
    case 'missed':
      return `with ${word(slice.part, slice.value)} that the model did not find${about(slice.part)}`;
    case 'extra':
      return `where the model was wrong to say ${word(slice.part, slice.value)}${about(slice.part)}`;
    case 'than':
      return `the model got right and “${nameOf(slice.other)}” got wrong`;
    case 'all':
      return slice.right ? 'every one of the models got right' : 'none of the models got right';
  }
}
