import { describe, expect, it } from 'vitest';

import type { Answer } from '~/domain/answers';
import { parseImport } from '~/domain/import';
import {
  describeFirstTries,
  describePractice,
  MAX_EXPLANATION,
  mostGetItWrong,
  notReady,
  parseExplanation,
  practiceFeedback,
} from '~/domain/practice';
import { contentKey } from '~/domain/practice-content';
import {
  requiredFields,
  SCHEMA_TEMPLATES,
  taskSchema,
  type TaskSchema,
} from '~/domain/task-schema';

const read = (schema: object): TaskSchema => taskSchema.parse(schema);

const YES_NO = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
];

/** What is said to be different, as change and what. */
function said(schema: TaskSchema, data: Record<string, unknown>, right: unknown, given: unknown) {
  const { right: ok, diff } = practiceFeedback(schema, data, right as Answer, given as Answer);
  expect(ok).toBe(diff.entries.length === 0);
  return diff.entries.map((e) => e.change);
}

describe('practiceFeedback', () => {
  it('says which label was right', () => {
    const schema = SCHEMA_TEMPLATES.text_classification;
    const data = { text: 'x' };
    const [a, b] = ['positive', 'negative'];
    expect(said(schema, data, { labels: [a] }, { labels: [a] })).toEqual([]);
    expect(said(schema, data, { labels: [a] }, { labels: [b] })).not.toEqual([]);
  });

  it('holds a tree label to the branch it stops at', () => {
    const schema = read({
      kind: 'text_classification',
      textField: 'text',
      multiple: false,
      labels: [
        {
          id: 'shoes',
          name: 'Shoes',
          children: [
            { id: 'boots', name: 'Boots' },
            { id: 'sandals', name: 'Sandals' },
          ],
        },
        { id: 'hats', name: 'Hats' },
      ],
    });
    const data = { text: 'x' };
    expect(said(schema, data, { labels: ['shoes'] }, { labels: ['shoes'] })).toEqual([]);
    // half right is not right here: the explanation says why to stop
    expect(said(schema, data, { labels: ['shoes'] }, { labels: ['boots'] })).not.toEqual([]);
    const { diff } = practiceFeedback(schema, data, { labels: ['shoes'] }, { labels: ['boots'] });
    expect(JSON.stringify(diff)).toContain('Boots');
    expect(JSON.stringify(diff)).not.toContain('"boots"');
  });

  describe('of entities', () => {
    const schema = read({
      kind: 'ner',
      textField: 'text',
      entities: [
        {
          name: 'PERSON',
          color: '#f59e0b',
          attributes: [
            { key: 'living', label: 'Living', type: 'single_choice', choices: ['yes', 'no'] },
            { key: 'note', label: 'Note', type: 'short_text' },
          ],
        },
        { name: 'ORG', color: '#6366f1' },
      ],
    });
    const data = { text: 'Ada Lovelace met Babbage' };
    const ada = { start: 0, end: 12, label: 'PERSON' };

    it('compares what is marked', () => {
      expect(said(schema, data, { spans: [ada] }, { spans: [ada] })).toEqual([]);
      expect(said(schema, data, { spans: [ada] }, { spans: [] })).toEqual(['removed']);
      expect(said(schema, data, { spans: [] }, { spans: [ada] })).toEqual(['added']);
      expect(
        said(schema, data, { spans: [ada] }, { spans: [{ ...ada, end: 3 }] }).length,
      ).toBeGreaterThan(0);
    });

    it('asks only for the attributes the right answer has', () => {
      const right = { spans: [{ ...ada, attributes: { living: 'no' } }] };
      const say = (attributes: object) => ({ spans: [{ ...ada, attributes }] });
      expect(said(schema, data, right, say({ living: 'no', note: 'poet' }))).toEqual([]);
      expect(said(schema, data, right, say({ living: 'yes' }))).toHaveLength(1);
      expect(said(schema, data, right, { spans: [ada] })).toHaveLength(1);
      expect(said(schema, data, { spans: [ada] }, say({ living: 'yes' }))).toEqual([]);
    });
  });

  describe('of boxes', () => {
    const schema = read({
      kind: 'bbox',
      imageField: 'image',
      labels: ['car', 'person'],
      attributes: {
        car: [{ key: 'paint', label: 'Paint', type: 'single_choice', choices: ['red', 'blue'] }],
      },
    });
    const data = { image: '/demo/street-1.svg' };
    const size = { imageWidth: 640, imageHeight: 400 };
    const car = { x: 100, y: 100, w: 100, h: 50, label: 'car' };
    const of = (...boxes: object[]) => ({ boxes, ...size });

    it('takes a box that is close enough for the same', () => {
      expect(said(schema, data, of(car), of({ ...car, x: 108, w: 96 }))).toEqual([]);
    });

    it('names a missed box, one too many, and a wrong attribute', () => {
      const far = { ...car, x: 400 };
      expect(said(schema, data, of(car, far), of(car))).toEqual(['removed']);
      expect(said(schema, data, of(car), of(car, far))).toEqual(['added']);
      expect(said(schema, data, of(car), of({ ...car, label: 'person' }))).not.toEqual([]);
      const red = { ...car, attributes: { paint: 'red' } };
      const blue = { ...car, x: 104, attributes: { paint: 'blue' } };
      expect(said(schema, data, of(red), of(blue))).toHaveLength(1);
      expect(said(schema, data, of(car), of(blue))).toEqual([]);
    });
  });

  it('compares the preference and not the scores or the reasons', () => {
    const schema = SCHEMA_TEMPLATES.pairwise;
    const data = Object.fromEntries(requiredFields(schema).map((f) => [f, 'x']));
    const given = (preference: string) => ({
      preference,
      scores: { a: { helpfulness: 4 }, b: { helpfulness: 2 } },
      rationale: 'The first one does what was asked for',
    });
    const right = { preference: 'A', scores: { a: {}, b: {} }, rationale: '' };
    expect(said(schema, data, right, given('A'))).toEqual([]);
    expect(said(schema, data, right, given('B'))).toHaveLength(1);
  });

  it('leaves out free text and questions of a form the right answer does not have', () => {
    const schema = read({
      kind: 'form',
      components: [
        { type: 'field', id: 'shown', field: 'reply', format: 'text' },
        { type: 'single_choice', id: 'polite', label: 'Polite?', choices: YES_NO },
        { type: 'single_choice', id: 'long', label: 'Too long?', choices: YES_NO },
        { type: 'short_text', id: 'why', label: 'Why?' },
      ],
    });
    const data = { reply: 'Hello' };
    const right = { values: { polite: 'yes' } };
    const ok = { values: { polite: 'yes', long: 'no', why: 'It greets' } };
    expect(said(schema, data, right, ok)).toEqual([]);
    expect(said(schema, data, right, { values: { polite: 'no' } })).toHaveLength(1);
    expect(said(schema, data, right, { values: { long: 'no' } })).toHaveLength(1);
  });

  it('compares of a conversation what the right answer rates', () => {
    const schema = SCHEMA_TEMPLATES.conversation;
    if (schema.kind !== 'conversation') throw new Error('not a conversation');
    const data = {
      [schema.turnsField]: [
        { role: 'user', text: 'Hi' },
        { role: 'assistant', text: 'Hello' },
      ],
    };
    const [first, second] = schema.dimensions.map((d) => d.key);
    const right = { turns: [{ turn: 2, ratings: { [first]: 2 } }], overall: {} };
    const given = (value: number) => ({
      turns: [{ turn: 2, ratings: { [first]: value, [second]: 5 }, rewrite: 'Better' }],
      overall: {},
    });
    expect(said(schema, data, right, given(2))).toEqual([]);
    expect(said(schema, data, right, given(5))).toHaveLength(1);
  });
});

describe('a practice task', () => {
  const schema = SCHEMA_TEMPLATES.text_classification;
  const task = {
    data: { text: 'fine' },
    answer: { labels: ['positive'] },
    explanation: 'It says so',
    removedAt: null,
  };

  it('is given to people once it is complete', () => {
    expect(notReady(schema, task)).toBeNull();
    expect(notReady(schema, { ...task, explanation: ' ' })).toBe('no_explanation');
    expect(notReady(schema, { ...task, answer: { labels: ['gone'] } })).toBe('does_not_fit');
    expect(notReady(schema, { ...task, data: { other: 'fine' } })).toBe('does_not_fit');
    expect(notReady(schema, { ...task, removedAt: new Date() })).toBe('removed');
  });

  it('has an explanation of a sensible length', () => {
    expect(parseExplanation(' a\r\nb ')).toEqual({ ok: true, text: 'a\nb' });
    expect(parseExplanation(null)).toEqual({ ok: true, text: '' });
    expect(parseExplanation('x'.repeat(MAX_EXPLANATION + 1)).ok).toBe(false);
  });

  it('is called out when more than half get it wrong, and not after one try', () => {
    expect(mostGetItWrong({ tried: 2, wrong: 2 })).toBe(false);
    expect(mostGetItWrong({ tried: 4, wrong: 2 })).toBe(false);
    expect(mostGetItWrong({ tried: 3, wrong: 2 })).toBe(true);
    expect(describeFirstTries({ tried: 3, wrong: 2 })).toBe('2 of 3 wrong at first');
    expect(describeFirstTries({ tried: 0, wrong: 0 })).toBe('Nobody has tried it yet');
    expect(describePractice({ done: 2, right: 1, of: 3 })).toBe(
      'Practised 2 of 3, 1 right at once',
    );
  });
});

describe('the same content', () => {
  it('is what the import takes for the same', () => {
    const key = contentKey(SCHEMA_TEMPLATES.text_classification);
    expect(key({ text: ' Fine  WORK', id: 1 })).toBe(key({ text: 'fine work', id: 2 }));
    expect(key({ text: 'fine work' })).not.toBe(key({ text: 'fine works' }));
  });

  it('is the whole row where the task shows no field, in any order of the keys', () => {
    const schema = read({
      kind: 'form',
      components: [{ type: 'single_choice', id: 'q', label: 'Q', choices: YES_NO }],
    });
    expect(requiredFields(schema)).toEqual([]);
    const key = contentKey(schema);
    expect(key({ a: 1, b: { c: 2, d: 3 } })).toBe(key({ b: { d: 3, c: 2 }, a: 1 }));
    expect(key({ a: 1 })).not.toBe(key({ a: 2 }));
  });
});

describe('a file of practice tasks', () => {
  const schema = SCHEMA_TEMPLATES.text_classification;
  const parse = (row: object) =>
    parseImport(JSON.stringify(row), 'JSONL', schema, { practice: true });
  const answer = { labels: ['positive'] };

  it('needs the answer and the explanation', () => {
    const good = parse({ text: 'a', _answer: answer, _explanation: 'because' });
    expect(good.errors).toEqual([]);
    expect(good.rows[0]).toMatchObject({
      data: { text: 'a' },
      gold: answer,
      explanation: 'because',
    });
    expect(good.rows[0].data).toEqual({ text: 'a' });
    for (const [row, problem] of [
      [{ text: 'a', _explanation: 'because' }, '_answer'],
      [{ text: 'a', _answer: answer }, '_explanation'],
      [{ text: 'a', _answer: { labels: ['none'] }, _explanation: 'x' }, 'Right answer'],
      [{ text: 'a', _gold: answer, _answer: answer, _explanation: 'x' }, '_gold'],
      [{ text: 'a', _prediction: answer, _answer: answer, _explanation: 'x' }, '_prediction'],
    ] as const) {
      const bad = parse(row);
      expect(bad.rows).toEqual([]);
      expect(bad.errors[0].message).toContain(problem);
    }
  });

  it('is not read by an import of tasks: the two columns are left out', () => {
    const { rows } = parseImport(
      JSON.stringify({ text: 'a', _answer: answer, _explanation: 'x' }),
      'JSONL',
      schema,
    );
    expect(rows).toEqual([{ line: 1, externalId: null, data: { text: 'a' } }]);
  });
});
