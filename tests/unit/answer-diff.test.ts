import { describe, expect, it } from 'vitest';

import {
  countDifferences,
  diffAnswers,
  diffWords,
  markText,
  MAX_WORD_CELLS,
} from '~/domain/answer-diff';
import type { Box, FormAnswer, PairwiseAnswer, Span } from '~/domain/answers';
import { formSchema } from '~/domain/form-schema';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';

const { text_classification, image_classification, ner, pairwise, bbox } = SCHEMA_TEMPLATES;

describe('labels', () => {
  const diff = (before: string[], after: string[], multiple = false) =>
    diffAnswers({ ...text_classification, multiple }, {}, { labels: before }, { labels: after });

  it('says another label as one change where only one can be picked', () => {
    expect(diff(['positive'], ['negative'])).toEqual({
      entries: [{ change: 'changed', what: 'Label', before: 'positive', after: 'negative' }],
      same: [],
    });
    expect(diff(['positive'], ['positive'])).toEqual({ entries: [], same: ['positive'] });
  });

  it('lists every label that came or went where several can be picked', () => {
    expect(diff(['a', 'b'], ['b', 'c'], true)).toEqual({
      entries: [
        { change: 'added', what: 'c' },
        { change: 'removed', what: 'a' },
      ],
      same: ['b'],
    });
  });

  it('is the same for images, and names a label the schema has no more', () => {
    expect(
      diffAnswers(image_classification, {}, { labels: ['retired'] }, { labels: ['usable'] })
        .entries,
    ).toEqual([{ change: 'changed', what: 'Label', before: 'retired', after: 'usable' }]);
  });
});

describe('entities', () => {
  const text = 'Ada Lovelace met Babbage in London.';
  const at = (words: string, label: string): Span => {
    const start = text.indexOf(words);
    return { start, end: start + words.length, label };
  };
  const diff = (before: Span[], after: Span[]) =>
    diffAnswers(ner, { text }, { spans: before }, { spans: after });

  it('tells added, removed, relabelled and resized spans apart, in the order of the text', () => {
    const { entries, same } = diff(
      [at('Ada', 'PERSON'), at('Babbage', 'ORG'), at('London', 'LOCATION'), at('met', 'ORG')],
      [at('Ada Lovelace', 'PERSON'), at('Babbage', 'PERSON'), at('London', 'LOCATION')],
    );
    expect(entries).toMatchObject([
      { change: 'changed', what: 'PERSON', before: '“Ada”', after: '“Ada Lovelace”' },
      { change: 'removed', what: 'ORG “met”' },
      { change: 'changed', what: '“Babbage”', before: 'ORG', after: 'PERSON' },
    ]);
    expect(same).toEqual(['LOCATION “London”']);
  });

  it('says type and text when both changed', () => {
    expect(diff([at('Ada', 'ORG')], [at('Ada Lovelace', 'PERSON')]).entries).toMatchObject([
      { what: 'Entity', before: 'ORG “Ada”', after: 'PERSON “Ada Lovelace”' },
    ]);
  });

  it('pairs a span with the closest one, once', () => {
    // one long span became two: the closer one is the change, the other is new
    const { entries } = diff(
      [at('Ada Lovelace', 'PERSON')],
      [at('Ada', 'PERSON'), at('Lovelace', 'PERSON')],
    );
    expect(entries).toMatchObject([
      { change: 'added', what: 'PERSON “Ada”' },
      { change: 'changed', what: 'PERSON', after: '“Lovelace”' },
    ]);
  });

  it('compares with no spans at all', () => {
    expect(diff([], [at('London', 'LOCATION')]).entries).toMatchObject([{ change: 'added' }]);
    expect(diff([], [])).toEqual({ entries: [], same: [] });
  });

  it('cuts the text where spans that differ start and end, overlaps included', () => {
    const { entries } = diff(
      [at('Ada', 'PERSON'), at('Babbage', 'ORG')],
      [at('Ada Lovelace', 'PERSON'), at('Babbage', 'PERSON')],
    );
    const pieces = markText(text, entries);
    expect(pieces.map((p) => p.text).join('')).toBe(text);
    expect(pieces.map((p) => [p.text, p.marks])).toEqual([
      [
        'Ada',
        [
          { number: 1, side: 'before', last: true },
          { number: 1, side: 'after', last: false },
        ],
      ],
      [' Lovelace', [{ number: 1, side: 'after', last: true }]],
      [' met ', []],
      ['Babbage', [{ number: 2, side: 'both', last: true }]],
      [' in London.', []],
    ]);
    expect(markText('', [])).toEqual([]);
    expect(markText('plain', [])).toEqual([{ text: 'plain', start: 0, marks: [] }]);
  });
});

describe('boxes', () => {
  const box = (x: number, label = 'car', w = 100): Box => ({ x, y: 10, w, h: 50, label });
  const diff = (before: Box[], after: Box[]) =>
    diffAnswers(
      bbox,
      {},
      { boxes: before, imageWidth: 640, imageHeight: 480 },
      { boxes: after, imageWidth: 640, imageHeight: 480 },
    );

  it('tells moved, relabelled, added and removed boxes apart', () => {
    const { entries, same } = diff(
      [box(0), box(200), box(400), box(500, 'person', 20)],
      [box(20), box(200, 'person'), box(400), box(560, 'person', 20)],
    );
    expect(entries.map(({ boxes: _, ...entry }) => entry)).toEqual([
      {
        change: 'changed',
        what: 'car',
        before: 'at 0, 10, 100 by 50 pixels',
        after: 'at 20, 10, 100 by 50 pixels',
      },
      {
        change: 'changed',
        what: 'Box at 200, 10, 100 by 50 pixels',
        before: 'car',
        after: 'person',
      },
      {
        change: 'added',
        what: 'person, at 560, 10, 20 by 50 pixels',
      },
      {
        change: 'removed',
        what: 'person, at 500, 10, 20 by 50 pixels',
      },
    ]);
    expect(entries[0].boxes).toEqual({ before: box(0), after: box(20) });
    expect(same).toEqual(['car, at 400, 10, 100 by 50 pixels']);
  });

  it('says a move that does not show in whole pixels as one', () => {
    const { entries } = diff([box(10)], [box(10.2)]);
    expect(entries).toMatchObject([
      { change: 'changed', what: expect.stringMatching(/less than/) },
    ]);
    expect(entries[0].before).toBeUndefined();
  });

  it('says a box that moved and got another label once', () => {
    expect(diff([box(0)], [box(10, 'person')]).entries).toMatchObject([
      {
        what: 'Box',
        before: expect.stringMatching(/^car, at 0,/),
        after: expect.stringMatching(/^person, at 10,/),
      },
    ]);
  });

  it('counts two equal boxes as two', () => {
    expect(diff([box(0)], [box(0), box(0)])).toMatchObject({
      entries: [{ change: 'added' }],
      same: [expect.any(String)],
    });
  });
});

describe('comparisons', () => {
  const answer = (more: Partial<PairwiseAnswer> = {}): PairwiseAnswer => ({
    preference: 'A',
    scores: {
      a: { helpfulness: 4, accuracy: 5, safety: 5 },
      b: { helpfulness: 2, accuracy: 1, safety: 5 },
    },
    rationale: 'A answers the question.',
    ...more,
  });

  it('compares the preference, every score and the rationale', () => {
    const { entries, same } = diffAnswers(
      pairwise,
      {},
      answer(),
      answer({
        preference: 'tie',
        scores: {
          a: { helpfulness: 3, accuracy: 5, safety: 5 },
          b: { helpfulness: 2, accuracy: 1, safety: 5 },
        },
        rationale: 'A answers half the question.',
      }),
    );
    expect(entries).toEqual([
      { change: 'changed', what: 'Preference', before: 'A is better', after: 'About the same' },
      { change: 'changed', what: 'Helpfulness, response A', before: '4', after: '3' },
      {
        change: 'changed',
        what: 'Rationale',
        words: [
          { change: 'same', text: 'A answers ' },
          { change: 'added', text: 'half ' },
          { change: 'same', text: 'the question.' },
        ],
      },
    ]);
    expect(same).toHaveLength(5);
    expect(diffAnswers(pairwise, {}, answer(), answer()).same).toContain('Rationale');
  });

  it('says a score that an older answer does not have', () => {
    const old = answer({ scores: { a: { accuracy: 5, safety: 5 }, b: answer().scores.b } });
    expect(diffAnswers(pairwise, {}, old, answer()).entries).toEqual([
      { change: 'changed', what: 'Helpfulness, response A', before: 'no score', after: '4' },
    ]);
  });
});

describe('words', () => {
  const show = (before: string, after: string) =>
    diffWords(before, after)
      .map((p) => (p.change === 'same' ? p.text : `[${p.change[0]}:${p.text}]`))
      .join('');

  it('marks the words that changed and leaves the rest', () => {
    expect(show('B is vague here', 'B is wrong here')).toBe('B is [r:vague ][a:wrong ]here');
    expect(show('same text', 'same text')).toBe('same text');
    expect(show('', 'new words')).toBe('[a:new words]');
    expect(show('old words', '')).toBe('[r:old words]');
    expect(show('', '')).toBe('');
  });

  it('does not count a full stop as part of the word before it', () => {
    expect(show('It is right', 'It is right.')).toBe('It is right[a:.]');
  });

  it('passes over other line breaks and spaces', () => {
    expect(diffWords('one two', 'one\ntwo')).toEqual([{ change: 'same', text: 'one\ntwo' }]);
  });

  it('compares scripts without spaces by character', () => {
    expect(show('回答很好', '回答不好')).toBe('回答[r:很][a:不]好');
  });

  it('gives back both texts, whatever they are', () => {
    const before = '  A: 3/5, don’t — naïve\n\nB\t✓ e\u0301te';
    const after = 'A: 4/5, do — naive\nB ✗ e\u0301te ';
    const pieces = diffWords(before, after);
    const side = (gone: string) =>
      pieces
        .filter((p) => p.change !== gone)
        .map((p) => p.text)
        .join('');
    expect(side('removed')).toBe(after);
    expect(side('added').replace(/\s+/g, '')).toBe(before.replace(/\s+/g, ''));
  });

  it('shows two very long texts with nothing in common as one replaced', () => {
    const long = (word: string) => Array.from({ length: 1200 }, (_, i) => `${word}${i}`).join(' ');
    expect(1200 * 1200).toBeGreaterThan(MAX_WORD_CELLS);
    expect(
      diffWords(`Start ${long('a')} end`, `Start ${long('b')} end`).map((p) => p.change),
    ).toEqual(['same', 'removed', 'added', 'same']);
  });
});

describe('custom forms', () => {
  const schema = formSchema.parse({
    kind: 'form',
    components: [
      { id: 'fits', type: 'yes_no', label: 'Does it fit?' },
      {
        id: 'wrong',
        type: 'multi_choice',
        label: 'What is wrong?',
        choices: [
          { value: 'c', label: 'Colour' },
          { value: 's', label: 'Size' },
        ],
        showWhen: { input: 'fits', equals: false },
      },
      { id: 'score', type: 'rating', label: 'Score' },
      { id: 'why', type: 'long_text', label: 'Why' },
    ],
  });
  const diff = (before: FormAnswer['values'], after: FormAnswer['values']) =>
    diffAnswers(schema, {}, { values: before }, { values: after });

  it('goes question by question, with texts compared by word', () => {
    const { entries, same } = diff(
      { fits: true, score: 2, why: 'It is big' },
      { fits: false, wrong: ['s', 'c'], score: 2, why: 'It is small' },
    );
    expect(entries).toMatchObject([
      { change: 'changed', what: 'Does it fit?', before: 'yes', after: 'no' },
      { change: 'added', what: expect.stringMatching(/^What is wrong\?: .*Size/) },
      { change: 'changed', what: 'Why', words: expect.any(Array) },
    ]);
    expect(entries).toHaveLength(3);
    expect(same).toHaveLength(1);
  });

  it('sees a difference far into a long text', () => {
    const long = 'word '.repeat(40);
    expect(diff({ why: `${long}one` }, { why: `${long}two` }).entries).toHaveLength(1);
  });

  it('tells false from nothing entered', () => {
    expect(diff({}, { fits: false }).entries).toEqual([
      { change: 'added', what: 'Does it fit?: no' },
    ]);
    expect(diff({ fits: false }, {}).entries[0].change).toBe('removed');
  });
});

describe('the headline', () => {
  it('counts', () => {
    expect(countDifferences({ entries: [], same: [] })).toBe('No differences');
    expect(countDifferences({ entries: [{ change: 'added', what: 'x' }], same: [] })).toBe(
      '1 difference',
    );
  });
});
