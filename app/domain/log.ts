/**
 * What a line of the log holds and what it must not: nothing about people or
 * tasks. A message of an error can quote anything (Prisma puts the arguments
 * of a query into its messages, `JSON.parse` the text it was given), so of an
 * error only its class, its code and the places in the code are kept.
 */

export type LogValue = string | number | boolean | null | undefined | LogFields | string[];
export type LogFields = { [key: string]: LogValue };
export type LogLevel = 'info' | 'warn' | 'error';
export type LogLine = { time: string; level: LogLevel; event: string } & LogFields;

/**
 * An error whose message is one of our own sentences, with nothing in it that
 * somebody entered. Only these messages are written to the log.
 */
export class PlainError extends Error {}

/** An id for a request that a person can read out. */
export function isRequestId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(value);
}

const NAME = /^[\w$]{1,60}$/;
const CODE = /^[A-Z0-9_]{1,40}$/;
/** `    at name (file:///app/x.js:1:2)`, `    at async Promise.all (index 0)` and the like. */
const FRAME =
  /^\s+at (?:[^()\n]+ )?\(?(?:(?:file:\/\/|node:|\/|[A-Za-z]:[\\/])[^()\n]*:\d+:\d+|<anonymous>|native|index \d+)\)?$/;
const MAX_FRAMES = 20;

/** The places in the code of a stack. Its head repeats the message, which can have many lines. */
export function stackFrames(error: Error): string[] {
  const stack = typeof error.stack === 'string' ? error.stack : '';
  const at = error.message ? stack.indexOf(error.message) : -1;
  const lines = stack.slice(at === -1 ? 0 : at + error.message.length).split('\n');
  // the message may have been changed since: only what follows its last line
  const head = lines.findLastIndex((line) => !FRAME.test(line));
  return lines
    .slice(head + 1)
    .slice(0, MAX_FRAMES)
    .map((line) => line.trim());
}

const matching = (pattern: RegExp, value: unknown) =>
  typeof value === 'string' && pattern.test(value) ? value : undefined;

/** What the log says about something that was thrown. */
export function errorFields(error: unknown, depth = 0): LogFields {
  if (!(error instanceof Error)) return { error: `a thrown ${typeof error}` };
  const { code, meta, cause } = error as Error & { code?: unknown; meta?: unknown };
  // Prisma: the model it was about, and the code of the database behind a raw query
  const about = (meta ?? {}) as { modelName?: unknown; code?: unknown };
  return {
    error: matching(NAME, error.name) ?? 'Error',
    code: matching(CODE, code),
    model: matching(NAME, about.modelName),
    sqlstate: matching(/^[A-Z0-9]{5}$/, about.code),
    reason: error instanceof PlainError ? error.message : undefined,
    stack: stackFrames(error),
    cause: cause instanceof Error && depth < 3 ? errorFields(cause, depth + 1) : undefined,
  };
}

/** One JSON object on one line. */
export function jsonLine(line: LogLine): string {
  return JSON.stringify(line);
}

/** The same for a person at a terminal. */
export function textLine({ time, level, event, ...rest }: LogLine): string {
  const stacks: string[] = [];
  const write = (fields: LogFields, prefix: string): string[] =>
    Object.entries(fields).flatMap(([key, value]) => {
      if (value === undefined || value === null) return [];
      if (Array.isArray(value)) {
        stacks.push(...value.map((frame) => `    ${frame}`));
        return [];
      }
      if (typeof value === 'object') return write(value, `${prefix}${key}.`);
      const text = String(value);
      return [`${prefix}${key}=${/[\s"]/.test(text) ? JSON.stringify(text) : text}`];
    });
  const said = write(rest, '');
  const label = level === 'info' ? '' : `${level} `;
  return [`${time.slice(11, 19)} ${label}${event} ${said.join(' ')}`.trimEnd(), ...stacks].join(
    '\n',
  );
}
