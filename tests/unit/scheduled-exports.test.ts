import { describe, expect, it } from 'vitest';

import { exportFormatsFor } from '~/domain/export';
import {
  describeExport,
  describeTimes,
  EXPORT_DAYS,
  EXPORT_DAYS_ORDER,
  exportFileBase,
  exportFilter,
  fileSize,
  nextTimes,
  parseExportForm,
  readExportSettings,
  takenBackKey,
  type ExportSettings,
  type ExportTimes,
} from '~/domain/scheduled-exports';
import { writeRunFilter } from '~/domain/model-run-slices';

const at = (text: string) => new Date(`${text}Z`);
const next = (times: Partial<ExportTimes>, after: string, count = 3) =>
  nextTimes({ days: 'every', dayOfMonth: 1, hour: 6, ...times }, at(after), count).map((d) =>
    d.toISOString().slice(0, 16),
  );

describe('the next times', () => {
  it('are the coming days at the hour, and never the moment itself', () => {
    expect(next({}, '2026-12-30T05:59:59')).toEqual([
      '2026-12-30T06:00',
      '2026-12-31T06:00',
      '2027-01-01T06:00',
    ]);
    expect(next({}, '2026-12-30T06:00:00', 1)).toEqual(['2026-12-31T06:00']);
    expect(next({ hour: 0 }, '2026-12-30T23:59:59', 1)).toEqual(['2026-12-31T00:00']);
  });

  it('go by the weekday in UTC', () => {
    // 2026-12-25 is a Friday
    expect(next({ days: 'workdays' }, '2026-12-25T07:00:00')).toEqual([
      '2026-12-28T06:00',
      '2026-12-29T06:00',
      '2026-12-30T06:00',
    ]);
    expect(next({ days: '1' }, '2026-12-28T05:00:00', 2)).toEqual([
      '2026-12-28T06:00',
      '2027-01-04T06:00',
    ]);
    expect(next({ days: '7', hour: 23 }, '2026-12-25T00:00:00', 1)).toEqual(['2026-12-27T23:00']);
  });

  it('take the last day of a month that has no 31st', () => {
    expect(next({ days: 'month', dayOfMonth: 31 }, '2027-01-31T07:00:00', 4)).toEqual([
      '2027-02-28T06:00',
      '2027-03-31T06:00',
      '2027-04-30T06:00',
      '2027-05-31T06:00',
    ]);
    // a leap year
    expect(next({ days: 'month', dayOfMonth: 30 }, '2028-02-01T00:00:00', 2)).toEqual([
      '2028-02-29T06:00',
      '2028-03-30T06:00',
    ]);
    expect(next({ days: 'month', dayOfMonth: 1 }, '2026-12-01T06:00:00', 2)).toEqual([
      '2027-01-01T06:00',
      '2027-02-01T06:00',
    ]);
  });

  it('are none when only a hand or an automation starts it', () => {
    expect(next({ days: 'never' }, '2026-12-01T06:00:00')).toEqual([]);
  });

  it('can be said', () => {
    const said = (times: Partial<ExportTimes>) =>
      describeTimes({ days: 'every', dayOfMonth: 1, hour: 6, ...times });
    expect(said({})).toBe('every day at 06:00 UTC');
    expect(said({ days: 'workdays' })).toBe('from Monday to Friday at 06:00 UTC');
    expect(said({ days: '1', hour: 18 })).toBe('on Mondays at 18:00 UTC');
    expect(said({ days: 'month', dayOfMonth: 2 })).toBe('on the 2nd of every month at 06:00 UTC');
    expect(said({ days: 'month', dayOfMonth: 31 })).toBe(
      'on the 31st of every month, or on its last day, at 06:00 UTC',
    );
    expect(said({ days: 'never' })).toBe('only when somebody or an automation starts it');
  });

  it('has every kind of days in the form', () => {
    expect([...EXPORT_DAYS_ORDER].sort()).toEqual(Object.keys(EXPORT_DAYS).sort());
  });
});

describe('the name of a file', () => {
  it('has the project, the date and the time, and says when it does not hold everything', () => {
    const time = at('2026-12-28T06:00:12');
    expect(exportFileBase('streets', time, 'complete')).toBe('streets-2026-12-28-0600');
    expect(exportFileBase('streets', time, 'new')).toBe('streets-2026-12-28-0600-new');
    // cut where a dash would be left over
    expect(exportFileBase(`${'a'.repeat(59)}-b`, time, 'all')).toBe(
      `${'a'.repeat(59)}-2026-12-28-0600`,
    );
    expect(takenBackKey('exports/p/s/a.jsonl')).toBe('exports/p/s/a.jsonl.taken-back.csv');
  });

  it.each([
    [0, '0 bytes'],
    [1, '1 byte'],
    [999, '999 bytes'],
    [1500, '2 KB'],
    [999_600, '1.0 MB'],
    [3_440_000, '3.4 MB'],
    [25_000_000_000, '25 GB'],
  ])('%s bytes are %s', (bytes, text) => expect(fileSize(bytes)).toBe(text));
});

const formats = exportFormatsFor('text_classification');
const form = (fields: Record<string, string> = {}) => {
  const data = new FormData();
  const all = {
    name: 'Monday file',
    format: 'jsonl',
    content: 'new',
    days: '1',
    hour: '6',
    keepDays: '30',
    ...fields,
  };
  for (const [name, value] of Object.entries(all)) data.set(name, value);
  return data;
};
const errorsOf = (fields: Record<string, string>) => {
  const parsed = parseExportForm(form(fields), formats);
  return parsed.ok ? {} : parsed.errors;
};

describe('the form', () => {
  it('gives the settings and the times', () => {
    expect(
      parseExportForm(
        form({ filter: 'q=late&sort=-id', batch: 'b1', annotators: 'email' }),
        formats,
      ),
    ).toEqual({
      ok: true,
      value: {
        name: 'Monday file',
        settings: {
          format: 'jsonl',
          content: 'new',
          query: 'q=late&batch=b1',
          annotators: 'email',
          versions: false,
        },
        times: { days: '1', dayOfMonth: 1, hour: 6 },
        keepDays: 30,
      },
    });
  });

  it('refuses the tasks behind a model run, which nobody works out at night', () => {
    const run = writeRunFilter({ run: 'run1', slice: { of: 'wrong' } });
    expect(errorsOf({ filter: new URLSearchParams({ run }).toString() }).filter).toContain(
      'Move them to a batch',
    );
  });

  it('names no annotators in a format that has none', () => {
    const ner = exportFormatsFor('ner');
    const labels = ner.find((f) => f.needs === 'labels')!;
    const parsed = parseExportForm(
      form({ format: labels.name, annotators: 'email', versions: 'yes' }),
      ner,
    );
    expect(parsed).toMatchObject({
      ok: true,
      value: { settings: { annotators: 'pseudonym', versions: false } },
    });
  });

  it.each([
    ['name', { name: '  ' }],
    ['name', { name: 'x'.repeat(81) }],
    ['format', { format: 'conll' }],
    ['format', { format: '__proto__' }],
    ['content', { content: 'some' }],
    ['times', { days: 'toString' }],
    ['times', { hour: '24' }],
    ['times', { hour: '' }],
    ['times', { days: 'month', dayOfMonth: '32' }],
    ['times', { days: 'month', dayOfMonth: '0' }],
    ['keepDays', { keepDays: '0' }],
    ['keepDays', { keepDays: '1.5' }],
    ['keepDays', { keepDays: '3651' }],
    ['filter', { filter: 'status=OPEN' }],
    // would be dropped, and the file would hold every batch
    ['filter', { batch: 'not a batch' }],
  ])('refuses a wrong %s', (field, fields) => {
    expect(Object.keys(errorsOf(fields as unknown as Record<string, string>))).toEqual([field]);
  });

  it('takes unfinished tasks when all are wanted', () => {
    expect(errorsOf({ filter: 'status=OPEN', content: 'all' })).toEqual({});
  });
});

describe('stored settings', () => {
  const settings: ExportSettings = {
    format: 'csv',
    content: 'complete',
    query: 'status=OPEN&status=COMPLETE',
    annotators: 'pseudonym',
    versions: false,
  };

  it('are narrowed to finished tasks, unless all are wanted', () => {
    expect(exportFilter(settings)?.status).toEqual(['COMPLETE']);
    expect(exportFilter({ ...settings, content: 'all' })?.status).toHaveLength(2);
    expect(exportFilter({ ...settings, query: 'status=OPEN' })).toBeNull();
  });

  it('are read or refused as a whole', () => {
    expect(readExportSettings(settings)).toEqual(settings);
    expect(readExportSettings({ ...settings, content: 'other' })).toBeNull();
    expect(readExportSettings(null)).toBeNull();
  });

  it('make a sentence', () => {
    const times: ExportTimes = { days: '1', dayOfMonth: 1, hour: 6 };
    const all = { ...settings, content: 'new', annotators: 'email', versions: true } as const;
    expect(
      describeExport(
        { settings: all, times, keepDays: 30 },
        { format: 'CSV', filter: 'Batch: “March”' },
      ),
    ).toBe(
      'CSV with what is new since the last file (Batch: “March”), with email addresses, with the versions of the instructions. Written on Mondays at 06:00 UTC, kept for 30 days.',
    );
  });
});
