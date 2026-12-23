import { z } from 'zod';

import { countsOn, DAYS, type Days } from './automations';
import { finishedOnly } from './dataset-versions';
// the type only: the form runs in the browser, which has no use for the writers
import type { ExportFormat } from './export';
import { filterParams, readTaskView, type TaskFilter } from './task-filters';

/**
 * Exports a project writes by itself: what is in them, when they are due, what
 * their files are called, how the form is read, and the sentences about them.
 * Nothing here reads or writes data (models/scheduled-exports.server.ts does).
 */

// What is in it -------------------------------------------------------------------

export const EXPORT_CONTENTS = {
  complete: {
    label: 'Every finished task',
    hint: 'Each file holds all of them.',
    words: 'every finished task',
  },
  new: {
    label: 'Only what is new',
    hint: 'The first file holds every finished task. Each later one holds the tasks finished since and those whose result changed. Tasks that were opened again or deleted are named in a second file.',
    words: 'what is new since the last file',
  },
  all: {
    label: 'All tasks, including partly labeled ones',
    hint: 'Each file holds all of them.',
    words: 'all tasks, including partly labeled ones',
  },
} as const;

export type ExportContent = keyof typeof EXPORT_CONTENTS;

const settingsShape = z.object({
  format: z.string(),
  content: z.enum(['complete', 'new', 'all']),
  /** the filter of the task table, as its address; empty for none */
  query: z.string(),
  annotators: z.enum(['pseudonym', 'email']),
  /** with the version of the instructions of each annotation */
  versions: z.boolean(),
});

export type ExportSettings = z.infer<typeof settingsShape>;

/** The settings of a stored export; null when they can no longer be read. */
export function readExportSettings(stored: unknown): ExportSettings | null {
  const parsed = settingsShape.safeParse(stored);
  return parsed.success ? parsed.data : null;
}

/** The filter behind the settings, narrowed to finished tasks unless all are wanted. */
export function exportFilter(settings: ExportSettings): TaskFilter | null {
  const { filter } = readTaskView(new URLSearchParams(settings.query));
  return settings.content === 'all' ? filter : finishedOnly(filter);
}

/** Why a task that was in an earlier file does not count any more. */
export const TAKEN_BACK = {
  reopened: 'opened again',
  deleted: 'deleted',
  not_selected: 'no longer in the filter',
} as const;

export type TakenBackReason = keyof typeof TAKEN_BACK;
export const TAKEN_BACK_HEADER = ['task_id', 'external_id', 'reason'];

// When ----------------------------------------------------------------------------

export const EXPORT_DAYS = {
  ...DAYS,
  month: 'once a month',
  never: 'only by hand or by an automation',
} as const;

export type ExportDays = Days | 'month' | 'never';

/** The order of the form; the keys that look like numbers would come first in an object. */
export const EXPORT_DAYS_ORDER: readonly ExportDays[] = [
  'every',
  'workdays',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  'month',
  'never',
];

/** `hour` is in UTC. `dayOfMonth` only counts for "month". */
export type ExportTimes = { days: ExportDays; dayOfMonth: number; hour: number };

export function isExportDays(value: unknown): value is ExportDays {
  return typeof value === 'string' && Object.hasOwn(EXPORT_DAYS, value);
}

const DAY_MS = 24 * 3600_000;

/** Whether it is due on a day. A month that is too short has it on its last day. */
function dueOn(times: ExportTimes, date: Date): boolean {
  switch (times.days) {
    case 'never':
      return false;
    case 'month': {
      const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0));
      return date.getUTCDate() === Math.min(Math.max(1, times.dayOfMonth), last.getUTCDate());
    }
    default:
      return countsOn(times.days, date.toISOString().slice(0, 10));
  }
}

/** The next `count` times after a moment, that moment itself left out. */
export function nextTimes(times: ExportTimes, after: Date, count = 3): Date[] {
  const found: Date[] = [];
  if (times.days === 'never') return found;
  const midnight = Date.UTC(after.getUTCFullYear(), after.getUTCMonth(), after.getUTCDate());
  // UTC has no summer time, so every day is as long as the next
  for (let day = 0; found.length < count; day += 1) {
    const at = new Date(midnight + day * DAY_MS + times.hour * 3600_000);
    if (at > after && dueOn(times, at)) found.push(at);
  }
  return found;
}

export function nextTime(times: ExportTimes, after: Date): Date | null {
  return nextTimes(times, after, 1)[0] ?? null;
}

export const hourText = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

function ordinal(day: number): string {
  const tens = day % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][day % 10] ?? 'th');
  return `${day}${suffix}`;
}

/** When it runs, to go after "it is written". */
export function describeTimes(times: ExportTimes): string {
  switch (times.days) {
    case 'never':
      return 'only when somebody or an automation starts it';
    case 'month':
      return `on the ${ordinal(times.dayOfMonth)} of every month${
        times.dayOfMonth > 28 ? ', or on its last day,' : ''
      } at ${hourText(times.hour)} UTC`;
    case 'every':
    case 'workdays':
      return `${times.days === 'every' ? '' : 'from '}${DAYS[times.days]} at ${hourText(times.hour)} UTC`;
    default:
      return `on ${DAYS[times.days]} at ${hourText(times.hour)} UTC`;
  }
}

/**
 * The whole export in a sentence, for its page and the audit trail. `words` are
 * the name of the format and the filter as people read them.
 */
export function describeExport(
  { settings, times, keepDays }: Pick<ExportInput, 'settings' | 'times' | 'keepDays'>,
  words: { format: string; filter: string },
): string {
  const { filter } = words;
  return [
    `${words.format} with ${EXPORT_CONTENTS[settings.content].words}`,
    ...(filter ? [` (${filter})`] : []),
    ...(settings.annotators === 'email' ? [', with email addresses'] : []),
    ...(settings.versions ? [', with the versions of the instructions'] : []),
    `. Written ${describeTimes(times)}, kept for ${keepDays === 1 ? '1 day' : `${keepDays} days`}.`,
  ].join('');
}

// The files -------------------------------------------------------------------------

/** What started a run. */
export type ExportCause = 'time' | 'hand' | 'automation';

/**
 * What a file is called, without its ending: the project, the moment it was
 * started and "new" for one that does not hold everything. `slug` has only
 * lower-case letters, digits and single dashes.
 */
export function exportFileBase(slug: string, at: Date, content: ExportContent): string {
  const time = at.toISOString();
  const name = slug.slice(0, 60).replace(/-+$/, '') || 'project';
  return [
    name,
    time.slice(0, 10),
    time.slice(11, 16).replace(':', ''),
    ...(content === 'new' ? ['new'] : []),
  ].join('-');
}

/** The second file next to one with only what is new. */
export const takenBackKey = (key: string) => `${key}.taken-back.csv`;

/** A size as people read it: 0 bytes, 12 KB, 3.4 MB. */
export function fileSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} byte${bytes === 1 ? '' : 's'}`;
  let size = bytes;
  let unit = '';
  for (const next of ['KB', 'MB', 'GB', 'TB']) {
    if (size < 999.5) break;
    size /= 1000;
    unit = next;
  }
  return `${size < 9.95 && unit !== 'KB' ? size.toFixed(1) : Math.round(size)} ${unit}`;
}

// The form --------------------------------------------------------------------------

export const MAX_EXPORT_NAME = 80;
export const DEFAULT_KEEP_DAYS = 90;
export const MAX_KEEP_DAYS = 3650;
/** Failed runs in a row after which the managers are told, once until it works again. */
export const FAILURES_BEFORE_NOTICE = 2;

export type ExportInput = {
  name: string;
  settings: ExportSettings;
  times: ExportTimes;
  keepDays: number;
};
export type ExportField = 'name' | 'format' | 'content' | 'filter' | 'times' | 'keepDays';
export type ExportErrors = Partial<Record<ExportField, string>>;

/** A whole number between two others, or null. */
function whole(raw: FormDataEntryValue | null, min: number, max: number): number | null {
  const text = String(raw ?? '').trim();
  if (!/^\d{1,6}$/.test(text)) return null;
  const value = Number(text);
  return value >= min && value <= max ? value : null;
}

/** Reads the form. `formats` are those the project's kind of task has. */
export function parseExportForm(
  form: FormData,
  formats: readonly ExportFormat[],
): { ok: true; value: ExportInput } | { ok: false; errors: ExportErrors } {
  const errors: ExportErrors = {};
  const name = String(form.get('name') ?? '')
    .replaceAll('\0', '')
    .trim();
  if (!name) errors.name = 'Give the export a name.';
  if (name.length > MAX_EXPORT_NAME) {
    errors.name = `Keep the name under ${MAX_EXPORT_NAME} characters.`;
  }
  const format = formats.find((f) => f.name === form.get('format'));
  if (!format) errors.format = 'Pick a format.';
  const content = settingsShape.shape.content.safeParse(form.get('content'));
  if (!content.success) errors.content = 'Pick what the files hold.';

  const days = form.get('days');
  const hour = whole(form.get('hour'), 0, 23);
  const dayOfMonth = whole(form.get('dayOfMonth') ?? '1', 1, 31);
  if (!isExportDays(days)) errors.times = 'Pick the days.';
  else if (hour === null) errors.times = 'Pick the hour.';
  else if (days === 'month' && dayOfMonth === null) {
    errors.times = 'The day of the month is a whole number from 1 to 31.';
  }
  const keepDays = whole(form.get('keepDays'), 1, MAX_KEEP_DAYS);
  if (keepDays === null) {
    errors.keepDays = `The files are kept for a whole number of days from 1 to ${MAX_KEEP_DAYS}.`;
  }

  const { filter } = readTaskView(new URLSearchParams(String(form.get('filter') ?? '')));
  const batch = String(form.get('batch') ?? '');
  if (batch !== '') filter.batches = [batch];
  const settings: ExportSettings = {
    format: format?.name ?? '',
    content: content.success ? content.data : 'complete',
    query: filterParams(filter).toString(),
    annotators: form.get('annotators') === 'email' ? 'email' : 'pseudonym',
    versions: form.get('versions') === 'yes',
  };
  // the formats with one label per task name nobody and no version
  if (format?.needs !== 'annotations') {
    settings.annotators = 'pseudonym';
    settings.versions = false;
  }
  // what the address cannot say would be dropped, and the files would hold more than was asked for
  const kept = readTaskView(new URLSearchParams(settings.query)).filter;
  if (batch !== '' && kept.batches[0] !== batch) errors.filter = 'Pick a batch.';
  // the comparison behind it is brought up to date by the pages of the run, not at night
  if (kept.run) {
    errors.filter =
      'The tasks behind a number of a model run cannot be chosen here. Move them to a batch of their own and choose that.';
  }
  if (content.success && exportFilter(settings) === null) {
    errors.filter = 'This filter leaves out finished tasks, so the files would always be empty.';
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name,
      settings,
      times: { days: days as ExportDays, dayOfMonth: dayOfMonth ?? 1, hour: hour! },
      keepDays: keepDays!,
    },
  };
}
