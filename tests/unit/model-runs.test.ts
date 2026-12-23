import { describe, expect, it } from 'vitest';

import type { Answer } from '~/domain/answers';
import {
  aboutRight,
  ANY_VALUE,
  cellCount,
  compareAnswer,
  nothingToCompare,
  partResult,
  runParts,
  shareText,
  type CellCount,
  partInUse,
} from '~/domain/model-runs';
import type { ConversationSchema } from '~/domain/conversation-schema';
import type { FormSchema } from '~/domain/form-schema';
import { SCHEMA_TEMPLATES, type TaskSchema } from '~/domain/task-schema';

import { treeSchema } from './label-tree-fixture';

/** The parts of a run over these pairs of a result and an answer of the model. */
function results(schema: TaskSchema, pairs: Array<[truth: Answer, model: Answer]>) {
  // equal cells of all tasks in one, as the database adds them up
  const counts = new Map<string, CellCount>();
  for (const [truth, model] of pairs) {
    for (const { p, t, m, n, off = false } of compareAnswer(schema, truth, model).cells) {
      const key = JSON.stringify([p, t, m, off]);
      counts.set(key, { p, t, m, off, n: n + (counts.get(key)?.n ?? 0) });
    }
  }
  return runParts(schema).map((part) => partResult(part, [...counts.values()]));
}
const labels = (...names: string[]) => ({ labels: names });

describe('one label per task', () => {
  const schema = SCHEMA_TEMPLATES.text_classification;
  // 4 positive: 3 found, 1 called neutral; 2 negative: both called neutral; 1 neutral: found
  const [result] = results(schema, [
    [labels('positive'), labels('positive')],
    [labels('positive'), labels('positive')],
    [labels('positive'), labels('positive')],
    [labels('positive'), labels('neutral')],
    [labels('negative'), labels('neutral')],
    [labels('negative'), labels('neutral')],
    [labels('neutral'), labels('neutral')],
  ]);
  const of = (value: string) => result.labels.find((label) => label.value === value)!;

  it('counts precision, recall and F1 by hand', () => {
    expect(of('positive')).toMatchObject({ found: 3, missed: 1, extra: 0, precision: 1 });
    expect(of('positive').recall).toBe(0.75);
    expect(of('positive').f1).toBeCloseTo(6 / 7);
    // said 4 times, right once
    expect(of('neutral')).toMatchObject({ found: 1, missed: 0, extra: 3, precision: 0.25 });
    expect(of('neutral').f1).toBeCloseTo(0.4);
    // never said: there is no precision, and F1 is 0 and not nothing
    expect(of('negative')).toMatchObject({ found: 0, missed: 2, precision: null, recall: 0 });
    expect(of('negative').f1).toBe(0);
    expect(result).toMatchObject({ items: 7, said: 7, found: 4 });
    expect(result.meanF1).toBeCloseTo((6 / 7 + 0.4 + 0) / 3);
  });

  it('says what was taken for what, the most frequent first', () => {
    expect(result.confusions).toEqual([
      { truth: 'negative', model: 'neutral', n: 2 },
      { truth: 'positive', model: 'neutral', n: 1 },
    ]);
    expect(cellCount(result, 'positive', 'positive')).toBe(3);
    expect(cellCount(result, 'negative', 'neutral')).toBe(2);
    expect(cellCount(result, 'neutral', 'negative')).toBe(0);
    expect(cellCount(result, 'negative', null)).toBe(0);
  });

  it('keeps a label of older results that is not in the schema any more', () => {
    const [old] = results(schema, [[labels('mixed'), labels('neutral')]]);
    expect(old.labels.map((label) => label.value)).toEqual(['neutral', 'mixed']);
  });
});

describe('labels in a tree', () => {
  const [result] = results(treeSchema(), [
    [labels('chelsea'), labels('chelsea')],
    [labels('chelsea'), labels('hiking')],
    [labels('chelsea'), labels('hiking')],
    [labels('bags_other'), labels('shoes_other')],
  ]);

  it('names a label by its path, since two branches can both have an "Other"', () => {
    expect(result.labels.map(({ value, label }) => [value, label])).toEqual([
      ['chelsea', 'Shoes > Boots > Chelsea'],
      ['hiking', 'Shoes > Boots > Hiking'],
      ['shoes_other', 'Shoes > Other'],
      ['bags_other', 'Bags > Other'],
    ]);
    expect(result.confusions[0]).toEqual({ truth: 'chelsea', model: 'hiking', n: 2 });
  });

  it('scores the right branch in part and does not call it right', () => {
    const near = compareAnswer(treeSchema(), labels('chelsea'), labels('hiking'));
    expect(near.score).toBeCloseTo(4 / 6, 3);
    expect(near.cells).toEqual([{ p: 'label', t: 'chelsea', m: 'hiking', n: 1 }]);
    expect(aboutRight(treeSchema())).toContain('counts in part');
  });

  it('sends a page only the labels that turn up', () => {
    const [part] = runParts(treeSchema());
    expect(part.values).toHaveLength(10);
    const counts = [{ p: 'label', t: 'totes', m: 'chelsea', off: false, n: 1 }];
    expect(partInUse(part, counts).values.map(({ value }) => value)).toEqual(['chelsea', 'totes']);
  });
});

describe('several labels per task', () => {
  const schema = { ...SCHEMA_TEMPLATES.text_classification, multiple: true };

  it('takes each label as a yes or no, and makes up no pairs', () => {
    const [result] = results(schema, [
      [labels('positive', 'negative'), labels('positive', 'neutral')],
      [labels('positive'), labels('positive')],
    ]);
    expect(result).toMatchObject({ items: 3, said: 3, found: 2 });
    expect(result.confusions).toEqual([]);
    expect(cellCount(result, 'negative', null)).toBe(1);
    expect(cellCount(result, null, 'neutral')).toBe(1);
  });

  it('has nothing to compare with where people agreed on no label', () => {
    expect(compareAnswer(schema, labels(), labels('positive'))).toEqual({ score: null, cells: [] });
  });
});

describe('entities', () => {
  const schema = SCHEMA_TEMPLATES.ner;
  const span = (start: number, end: number, label: string) => ({ start, end, label });
  const truth = {
    spans: [
      span(0, 10, 'PERSON'),
      span(20, 30, 'ORG'),
      span(40, 50, 'LOCATION'),
      span(60, 70, 'ORG'),
    ],
  };

  it('tells right, other edges, another type, missed and made up apart', () => {
    const model = {
      spans: [
        span(0, 10, 'PERSON'),
        // half of the union of both and more: the same entity with other edges
        span(20, 34, 'ORG'),
        span(40, 50, 'ORG'),
        span(80, 90, 'PERSON'),
      ],
    };
    const { score, cells } = compareAnswer(schema, truth, model);
    // as for a gold task: one of four and four is right
    expect(score).toBe(0.25);
    expect(cells).toEqual(
      expect.arrayContaining([
        { p: 'entity', t: 'PERSON', m: 'PERSON', n: 1 },
        { p: 'entity', t: 'ORG', m: 'ORG', n: 1, off: true },
        { p: 'entity', t: 'LOCATION', m: 'ORG', n: 1 },
        { p: 'entity', t: 'ORG', m: null, n: 1 },
        { p: 'entity', t: null, m: 'PERSON', n: 1 },
      ]),
    );
    expect(cells).toHaveLength(5);
    const [result] = results(schema, [[truth, model]]);
    // other edges are not found, as in a gold task, but are said on their own
    expect(result).toMatchObject({ items: 4, said: 4, found: 1, precision: 0.25, recall: 0.25 });
    expect(result.off).toEqual([{ value: 'ORG', n: 1 }]);
    expect(result.confusions).toEqual([{ truth: 'LOCATION', model: 'ORG', n: 1 }]);
    expect(cellCount(result, 'ORG', null)).toBe(1);
    expect(cellCount(result, null, 'PERSON')).toBe(1);
    expect(cellCount(result, 'ORG', 'ORG')).toBe(0);
  });

  it('counts a text without entities that the model leaves alone as right', () => {
    expect(compareAnswer(schema, { spans: [] }, { spans: [] })).toEqual({ score: 1, cells: [] });
  });

  it('pairs nothing that shares too little', () => {
    const { cells } = compareAnswer(
      schema,
      { spans: [span(0, 10, 'ORG')] },
      { spans: [span(8, 30, 'ORG')] },
    );
    expect(cells).toEqual([
      { p: 'entity', t: 'ORG', m: null, n: 1 },
      { p: 'entity', t: null, m: 'ORG', n: 1 },
    ]);
  });
});

describe('boxes', () => {
  const schema = SCHEMA_TEMPLATES.bbox;
  const [car, person] = schema.kind === 'bbox' ? schema.labels : [];
  const boxes = (...list: Array<[x: number, y: number, w: number, h: number, label: string]>) => ({
    imageWidth: 400,
    imageHeight: 400,
    boxes: list.map(([x, y, w, h, label]) => ({ x, y, w, h, label })),
  });

  it('matches by the overlap a gold task is scored with, and finds what was mixed up', () => {
    const truth = boxes([0, 0, 100, 100, car], [200, 0, 100, 100, car], [0, 200, 100, 100, person]);
    const model = boxes(
      // 80 of 120 shared: found
      [20, 0, 100, 100, car],
      // on the spot, by another name
      [205, 0, 100, 100, person],
      // 50 of 150 shared: too little for the same box
      [50, 200, 100, 100, person],
    );
    const { score } = compareAnswer(schema, truth, model);
    expect(score).toBe(0.3333);
    const [result] = results(schema, [[truth, model]]);
    expect(result).toMatchObject({ items: 3, said: 3, found: 1, off: [] });
    expect(result.confusions).toEqual([{ truth: car, model: person, n: 1 }]);
    expect(cellCount(result, person, null)).toBe(1);
    expect(cellCount(result, null, person)).toBe(1);
  });

  it('never lets one box stand for two', () => {
    const truth = boxes([10, 10, 60, 40, car], [20, 10, 60, 40, car]);
    const [result] = results(schema, [[truth, boxes([15, 10, 60, 40, car])]]);
    expect(result).toMatchObject({ found: 1, items: 2, said: 1, precision: 1, recall: 0.5 });
  });
});

describe('two responses', () => {
  const vote = (preference: 'A' | 'B' | 'tie', helpful = 3) => ({
    preference,
    scores: { a: { helpfulness: helpful }, b: {} },
    rationale: 'Because.',
  });

  it('compares which one is preferred and nothing else', () => {
    const schema = SCHEMA_TEMPLATES.pairwise;
    expect(compareAnswer(schema, vote('A', 5), vote('A', 1)).score).toBe(1);
    const [result, ...more] = results(schema, [
      [vote('A'), vote('A')],
      [vote('A'), vote('B')],
      [vote('tie'), vote('B')],
    ]);
    expect(more).toEqual([]);
    expect(result.found).toBe(1);
    expect(result.confusions).toHaveLength(2);
  });
});

describe('forms', () => {
  const schema = {
    kind: 'form',
    components: [
      { type: 'field', id: 'text', field: 'text', label: 'Text' },
      {
        type: 'single_choice',
        id: 'topic',
        label: 'Topic',
        required: true,
        choices: [
          { value: 'bug', label: 'A bug' },
          { value: 'praise', label: 'Praise' },
        ],
      },
      {
        type: 'multi_choice',
        id: 'parts',
        label: 'Parts',
        required: false,
        choices: [
          { value: 'app', label: 'App' },
          { value: 'web', label: 'Web' },
        ],
      },
      { type: 'rating', id: 'mood', label: 'Mood', required: false, max: 5 },
      { type: 'number', id: 'amount', label: 'Amount', required: false },
      { type: 'yes_no', id: 'urgent', label: 'Urgent', required: false },
      { type: 'long_text', id: 'why', label: 'Why', required: false },
    ],
  } as unknown as FormSchema;
  const form = (values: Record<string, unknown>) => ({ values }) as Answer;

  it('compares question by question, and leaves free text alone', () => {
    expect(runParts(schema).map((part) => part.key)).toEqual([
      'topic',
      'parts',
      'mood',
      'amount',
      'urgent',
    ]);
    const truth = form({
      topic: 'bug',
      parts: ['app', 'web'],
      mood: 4,
      amount: 12,
      urgent: true,
      why: 'It crashes.',
    });
    const model = form({
      topic: 'praise',
      parts: ['app'],
      mood: 2,
      amount: 13,
      urgent: true,
      why: 'Something else.',
    });
    const [topic, parts, mood, amount, urgent] = results(schema, [
      [truth, model],
      [truth, truth],
    ]);
    expect(topic.confusions).toEqual([{ truth: 'bug', model: 'praise', n: 1 }]);
    expect(parts).toMatchObject({ items: 4, said: 3, found: 3, precision: 1, recall: 0.75 });
    expect(mood).toMatchObject({ items: 2, found: 1, distance: 1, withinOne: 0.5 });
    expect(amount).toMatchObject({ items: 2, found: 1 });
    expect(cellCount(amount, ANY_VALUE, null)).toBe(0);
    expect(urgent.recall).toBe(1);
  });

  it('counts a question the model did not answer as missed, and one the result leaves open not at all', () => {
    const [topic, , mood] = results(schema, [
      [form({ topic: 'bug' }), form({ topic: 'bug', mood: 3 })],
      [form({ topic: 'bug', mood: 5 }), form({})],
    ]);
    expect(topic).toMatchObject({ items: 2, said: 1, found: 1, recall: 0.5, precision: 1 });
    expect(mood).toMatchObject({ items: 1, said: 0, found: 0, distance: null });
  });

  it('has no number for free text', () => {
    const text = { ...schema, components: [schema.components[0], schema.components.at(-1)] };
    expect(nothingToCompare(text as FormSchema)).toMatch(/free text/);
    const only = compareAnswer(schema, form({ why: 'So.' }), form({ why: 'So.' }));
    expect(only).toEqual({ score: null, cells: [] });
  });
});

describe('conversations', () => {
  const schema: ConversationSchema = {
    ...(SCHEMA_TEMPLATES.conversation as ConversationSchema),
    scale: 5,
    dimensions: [{ key: 'helpful', label: 'Helpful' }],
    tags: ['Rude', 'Made up'],
    markWrongTurn: true,
    rewrite: false,
    overall: [{ key: 'all', label: 'Overall' }],
  };

  it('compares ratings, tags and where it went wrong', () => {
    const truth = {
      turns: [
        { turn: 2, ratings: { helpful: 4 }, tags: ['Rude'] },
        { turn: 4, ratings: { helpful: 2 }, tags: [] },
      ],
      wrongTurn: 4,
      overall: { all: 3 },
    };
    const model = {
      turns: [
        { turn: 2, ratings: { helpful: 5 }, tags: ['Rude'] },
        { turn: 4, ratings: { helpful: 2 }, tags: ['Made up'] },
      ],
      wrongTurn: 2,
      overall: { all: 3 },
    };
    const [helpful, tags, wrong, all] = results(schema, [[truth, model]]);
    expect(helpful).toMatchObject({ items: 2, found: 1, distance: 0.5, withinOne: 1 });
    expect(tags).toMatchObject({ items: 1, said: 2, found: 1 });
    // both say it went wrong, at another turn
    expect(wrong).toMatchObject({ items: 1, found: 0, confusions: [], off: [{ n: 1 }] });
    expect(all.recall).toBe(1);
    expect(compareAnswer(schema, truth, truth).score).toBe(1);
  });

  it('takes "no tag fits" for an answer', () => {
    const quiet = { turns: [{ turn: 2, ratings: {}, tags: [] }], overall: {} };
    expect(compareAnswer(schema, quiet, quiet).score).not.toBeNull();
    expect(compareAnswer(schema, { turns: [], overall: {} }, quiet).score).toBeNull();
  });
});

describe('every kind', () => {
  it('says what is compared and what right means', () => {
    for (const kind of Object.keys(SCHEMA_TEMPLATES) as Array<keyof typeof SCHEMA_TEMPLATES>) {
      const schema = SCHEMA_TEMPLATES[kind];
      expect(runParts(schema).length, kind).toBeGreaterThan(0);
      expect(aboutRight(schema), kind).toMatch(/^A task is right when/);
      expect(nothingToCompare(schema), kind).toBeNull();
    }
  });
});

describe('shareText', () => {
  it('never rounds to all or nothing', () => {
    expect([1, 0.9996, 0.996, 0.914, 0.5, 0.0004, 0, null].map(shareText)).toEqual([
      '100%',
      '99.9%',
      '99.6%',
      '91.4%',
      '50%',
      '0.1%',
      '0%',
      '–',
    ]);
  });
});
