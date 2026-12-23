import { describe, expect, it } from 'vitest';

import {
  categoricalField,
  categoricalValue,
  cohensKappa,
  describeKappa,
  fleissKappa,
  isCategorical,
  pairwiseKappas,
} from '~/domain/agreement';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';

describe('cohensKappa', () => {
  it('matches a textbook example', () => {
    // 50 items: both yes 20, both no 15, A yes/B no 5, A no/B yes 10
    const pairs: Array<[string, string]> = [
      ...Array(20).fill(['yes', 'yes']),
      ...Array(15).fill(['no', 'no']),
      ...Array(5).fill(['yes', 'no']),
      ...Array(10).fill(['no', 'yes']),
    ];
    expect(cohensKappa(pairs)).toBeCloseTo(0.4, 5);
  });

  it('is 1 for perfect agreement across labels', () => {
    expect(
      cohensKappa([
        ['a', 'a'],
        ['b', 'b'],
        ['c', 'c'],
      ]),
    ).toBe(1);
  });

  it('is 1, not NaN, when both raters always used the same label', () => {
    expect(
      cohensKappa([
        ['pos', 'pos'],
        ['pos', 'pos'],
        ['pos', 'pos'],
      ]),
    ).toBe(1);
  });

  it('can be negative', () => {
    expect(
      cohensKappa([
        ['a', 'b'],
        ['b', 'a'],
      ]),
    ).toBeLessThan(0);
  });

  it('returns null without data', () => {
    expect(cohensKappa([])).toBeNull();
  });
});

describe('fleissKappa', () => {
  it('matches the Wikipedia worked example', () => {
    // 10 subjects, 14 raters, 5 categories
    const table = [
      [0, 0, 0, 0, 14],
      [0, 2, 6, 4, 2],
      [0, 0, 3, 5, 6],
      [0, 3, 9, 2, 0],
      [2, 2, 8, 1, 1],
      [7, 7, 0, 0, 0],
      [3, 2, 6, 3, 0],
      [2, 5, 3, 2, 2],
      [6, 5, 2, 1, 0],
      [0, 2, 2, 3, 7],
    ];
    const items = table.map((row) => row.flatMap((count, cat) => Array(count).fill(`c${cat}`)));
    expect(fleissKappa(items)).toBeCloseTo(0.21, 2);
  });

  it('counts an item as often as it is said to be there', () => {
    const items = [['a', 'a'], ['a', 'b'], ['b', 'b', 'a'], ['b']];
    const times = [3, 1, 2, 5];
    const repeated = items.flatMap((item, i) => Array<string[]>(times[i]).fill(item));
    const same = { of: () => 0.25, byChance: () => 0.4 };
    expect(fleissKappa(items, null, times)).toBeCloseTo(fleissKappa(repeated)!, 10);
    expect(fleissKappa(items, same, times)).toBeCloseTo(fleissKappa(repeated, same)!, 10);
  });

  it('ignores items with a single rating', () => {
    expect(fleissKappa([['a'], ['b']])).toBeNull();
  });

  it('handles everyone always choosing the same label', () => {
    expect(
      fleissKappa([
        ['a', 'a'],
        ['a', 'a', 'a'],
      ]),
    ).toBe(1);
  });
});

describe('pairwiseKappas', () => {
  it('compares annotators on the items they share', () => {
    const ratings = new Map([
      [
        'ann',
        new Map([
          ['t1', 'x'],
          ['t2', 'y'],
          ['t3', 'x'],
          ['t4', 'y'],
        ]),
      ],
      [
        'ben',
        new Map([
          ['t1', 'x'],
          ['t2', 'y'],
          ['t3', 'x'],
          ['t9', 'x'],
        ]),
      ],
      ['cat', new Map([['t9', 'x']])],
    ]);
    const result = pairwiseKappas(ratings);
    expect(result).toEqual([{ a: 'ann', b: 'ben', shared: 3, kappa: 1 }]);
  });
});

describe('categoricalValue', () => {
  it('uses labels and preferences', () => {
    expect(categoricalValue(SCHEMA_TEMPLATES.text_classification, { labels: ['b', 'a'] })).toBe(
      'a|b',
    );
    expect(
      categoricalValue(SCHEMA_TEMPLATES.pairwise, {
        preference: 'B',
        scores: { a: {}, b: {} },
        rationale: '',
      }),
    ).toBe('B');
    expect(categoricalValue(SCHEMA_TEMPLATES.ner, { spans: [] })).toBeNull();
  });
});

describe('describeKappa', () => {
  it('uses the usual bands', () => {
    expect(describeKappa(0.1)).toBe('slight');
    expect(describeKappa(0.65)).toBe('substantial');
    expect(describeKappa(0.95)).toBe('almost perfect');
    expect(describeKappa(null)).toBe('not enough data');
  });
});

describe('categorical kinds', () => {
  it('gives image classification a categorical value, so it gets kappa', () => {
    const images = { ...SCHEMA_TEMPLATES.image_classification, multiple: true };
    expect(categoricalValue(images, { labels: ['usable', 'blurry'] })).toBe('blurry|usable');
    expect(isCategorical(images)).toBe(true);
  });

  it('names every kind: spans and boxes have none and use F1', () => {
    expect(categoricalValue(SCHEMA_TEMPLATES.ner, { spans: [] })).toBeNull();
    expect(
      categoricalValue(SCHEMA_TEMPLATES.bbox, { boxes: [], imageWidth: 1, imageHeight: 1 }),
    ).toBeNull();
    expect(
      Object.values(SCHEMA_TEMPLATES)
        .filter(isCategorical)
        .map((s) => s.kind),
      // the template form has a main question; without one a form has no category,
      // and the template conversation asks where it went wrong
    ).toEqual(['text_classification', 'image_classification', 'pairwise', 'form', 'conversation']);
    // the field the database compares is there for the same kinds
    for (const schema of Object.values(SCHEMA_TEMPLATES)) {
      expect(categoricalField(schema) !== null, schema.kind).toBe(isCategorical(schema));
    }
    expect(isCategorical({ ...SCHEMA_TEMPLATES.form, mainInput: undefined })).toBe(false);
    expect(isCategorical({ ...SCHEMA_TEMPLATES.conversation, markWrongTurn: false })).toBe(false);
  });
});
