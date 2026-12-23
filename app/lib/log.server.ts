import { AsyncLocalStorage } from 'node:async_hooks';

import {
  errorFields,
  jsonLine,
  textLine,
  type LogFields,
  type LogLevel,
  type LogLine,
} from '~/domain/log';

import { countError } from './metrics.server';

/**
 * The log of the app: one line per request, per job and per error, on the
 * standard output. It is the only place that prints (a lint rule holds the rest
 * of `app/` to that) but for the code of the first setup, and nothing about people or tasks goes in: see
 * domain/log.ts for what is kept of an error. Callers pass fixed sentences and
 * values the code made up, never something that was entered.
 *
 * `LOG_FORMAT` is `json` (the default in production) or `text`.
 */

/** What every line inside a request or a job carries: the id it is found by. */
type Within = { id: string } | { job: string };

const within = new AsyncLocalStorage<Within | null>();

/**
 * Runs work whose lines all carry the id of the request or the job; `null` is
 * for work a request only set off and that is not about it.
 */
export function inLog<T>(what: Within | null, work: () => T): T {
  return within.run(what, work);
}

/** The id of the request that is being answered, or null outside of one. */
export function currentRequestId(): string | null {
  const store = within.getStore();
  return store && 'id' in store ? store.id : null;
}

function format(): 'json' | 'text' {
  const chosen = process.env.LOG_FORMAT?.trim().toLowerCase();
  if (chosen === 'json' || chosen === 'text') return chosen;
  return process.env.NODE_ENV === 'production' ? 'json' : 'text';
}

export function log(level: LogLevel, event: string, fields: LogFields = {}): void {
  // the tests run hundreds of jobs; one that looks at the log sets LOG_FORMAT
  if (level === 'info' && process.env.NODE_ENV === 'test' && !process.env.LOG_FORMAT) return;
  const line: LogLine = {
    time: new Date().toISOString(),
    level,
    event,
    ...within.getStore(),
    ...fields,
  };
  const text = format() === 'json' ? jsonLine(line) : textLine(line);
  if (level === 'info') console.log(text);
  else console.error(text);
}

/**
 * Something broke. `what` says in a fixed sentence what did not work. The
 * message of the error is left out, since it may quote anything; on a
 * developer's own machine it is printed below.
 */
export function logError(
  what: string,
  error: unknown,
  fields: LogFields = {},
  /** `warn` when it is tried again and may pass by itself */
  level: 'error' | 'warn' = 'error',
): void {
  if (level === 'error') countError();
  log(level, 'error', { what, ...fields, ...errorFields(error) });
  if (process.env.NODE_ENV === 'development' && format() === 'text') console.error(error);
}

let watching = false;

/** An error nobody caught ends the process, as Node does, but without printing its message. */
export function logCrashes(): void {
  if (watching) return;
  watching = true;
  process.on('uncaughtException', (error) => {
    logError('the process stopped', error);
    process.exit(1);
  });
}
