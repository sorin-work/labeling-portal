import { describe, expect, it } from 'vitest';

import { describeActivity } from '~/domain/activity';
import { describeActivity } from '~/domain/activity';
import type { Answer } from '~/domain/answers';
import { SCHEMA_TEMPLATES, type SchemaKind, type TaskSchema } from '~/domain/task-schema';
import {
  conversationLength,
  countedAnswer,
  describeSign,
  MAX_SIGN_REASON,
  NOTHING_MARKED,
  parseSignReason,
  readingFields,
  rightLabels,
  wrongAnswer,
} from '~/domain/work-signs';

const conversation = SCHEMA_TEMPLATES.conversation;
const pair = (preference: string, helpfulness: number) => ({
  preference,
  scores: {
    a: { helpfulness, accuracy: 3, safety: 3 },
    b: { helpfulness: 2, accuracy: 3, safety: 3 },
  },
  rationale: 'whatever was written here',
});
const box = (x: number) => ({ x, y: 5, w: 20, h: 20, label: 'car' });
const boxes = (...list: ReturnType<typeof box>[]) => ({
  boxes: list,
  imageWidth: 100,
  imageHeight: 100,
});
const span = (start: number, label = 'ORG') => ({ start, end: start + 3, label });

describe('what counts as an answer, kind by kind', () => {
  const cases: Record<SchemaKind, Array<[unknown, ReturnType<typeof countedAnswer>]>> = {
    text_classification: [
      [{ labels: ['neutral'] }, { value: 'neutral', labels: ['neutral'] }],
      [
        { labels: ['positive', 'neutral'] },
        { value: 'neutral + positive', labels: ['positive', 'neutral'] },
      ],
      [{ labels: [] }, null],
    ],
    image_classification: [[{ labels: ['blurry'] }, { value: 'blurry', labels: ['blurry'] }]],
    // how many and which marks depends on the task; none is the same everywhere
    ner: [
      [{ spans: [] }, { value: NOTHING_MARKED, labels: [NOTHING_MARKED] }],
      [{ spans: [span(0)] }, { value: 'Marked', labels: [] }],
    ],
    bbox: [
      [boxes(), { value: NOTHING_MARKED, labels: [NOTHING_MARKED] }],
      [boxes(box(1)), { value: 'Marked', labels: [] }],
    ],
    pairwise: [
      [pair('A', 4), { value: 'Response A', labels: ['Response A'] }],
      [pair('tie', 4), { value: 'Tie', labels: ['Tie'] }],
    ],
    // in the words of the page, not the stored value
    form: [
      [{ values: { verdict: 'partly', missing: 'x' } }, { value: 'In part', labels: ['In part'] }],
      [{ values: { quality: 3 } }, null],
    ],
    conversation: [
      [
        { turns: [], overall: {}, wrongTurn: 4 },
        { value: 'Went wrong', labels: ['Went wrong'] },
      ],
      [
        { turns: [], overall: {}, wrongTurn: null },
        { value: 'Did not go wrong', labels: ['Did not go wrong'] },
      ],
      [{ turns: [], overall: {} }, null],
    ],
  };
  it.each(Object.keys(cases) as SchemaKind[])('%s', (kind) => {
    for (const [answer, expected] of cases[kind]) {
      expect(countedAnswer(SCHEMA_TEMPLATES[kind], answer)).toEqual(expected);
    }
    expect(countedAnswer(SCHEMA_TEMPLATES[kind], null)).toBeNull();
  });

  it('a form without a main question has none', () => {
    const { mainInput: _none, ...form } = SCHEMA_TEMPLATES.form;
    expect(countedAnswer(form as TaskSchema, { values: { verdict: 'yes' } })).toBeNull();
  });

  it('reads the labels of a right answer the same way', () => {
    expect(rightLabels(SCHEMA_TEMPLATES.ner, { spans: [] })).toEqual([NOTHING_MARKED]);
    expect(rightLabels(SCHEMA_TEMPLATES.pairwise, { preference: 'B' })).toEqual(['Response B']);
    expect(rightLabels(SCHEMA_TEMPLATES.bbox, null)).toBeNull();
  });
});

describe('equal wrong answers', () => {
  const wrong = (kind: SchemaKind, answer: unknown, right: unknown) =>
    wrongAnswer(SCHEMA_TEMPLATES[kind], answer as Answer, right as Answer);

  it('a right answer is none, whoever else gives it', () => {
    expect(
      wrong('text_classification', { labels: ['neutral'] }, { labels: ['neutral'] }),
    ).toBeNull();
    expect(wrong('ner', { spans: [span(4)] }, { spans: [span(4)] })).toBeNull();
    expect(wrong('bbox', boxes(box(10)), boxes(box(12)))).toBeNull();
    expect(wrong('pairwise', pair('A', 1), pair('A', 5))).toBeNull();
  });

  it('is equal for the same marks in any order, and different for others', () => {
    const right = { spans: [] };
    const one = wrong('ner', { spans: [span(4), span(9)] }, right);
    expect(one).not.toBeNull();
    expect(wrong('ner', { spans: [span(9), span(4)] }, right)).toBe(one);
    expect(wrong('ner', { spans: [span(4), span(9, 'PERSON')] }, right)).not.toBe(one);
    // two people never draw a box on the same pixels
    expect(wrong('bbox', boxes(box(10)), boxes())).not.toBe(wrong('bbox', boxes(box(11)), boxes()));
  });

  it('holds the scores of a comparison, and no free text', () => {
    const right = pair('B', 1);
    expect(wrong('pairwise', pair('A', 4), right)).not.toBe(wrong('pairwise', pair('A', 5), right));
    expect(wrong('pairwise', { ...pair('A', 4), rationale: 'other words' }, right)).toBe(
      wrong('pairwise', pair('A', 4), right),
    );
    const said = (missing: string) => ({ values: { verdict: 'partly', missing, quality: 2 } });
    const form = { values: { verdict: 'yes', quality: 5 } };
    expect(wrong('form', said('a list'), form)).toBe(wrong('form', said('the end'), form));
    expect(wrong('form', said('a list'), form)).not.toContain('a list');
  });

  it('reads the ratings of a conversation', () => {
    const [dimension] = conversation.dimensions;
    const said = (rating: number) => ({
      turns: [{ turn: 2, ratings: { [dimension.key]: rating } }],
      overall: {},
    });
    expect(wrong('conversation', said(1), said(5))).toBe(wrong('conversation', said(1), said(4)));
    expect(wrong('conversation', said(1), said(5))).not.toBe(
      wrong('conversation', said(2), said(5)),
    );
    expect(wrong('conversation', said(5), said(5))).toBeNull();
  });
});

describe('what there is to read', () => {
  it('is the texts of a task, and nothing for a picture', () => {
    expect(readingFields(SCHEMA_TEMPLATES.text_classification)).toEqual(['text']);
    expect(readingFields(SCHEMA_TEMPLATES.ner)).toEqual(['text']);
    expect(readingFields(SCHEMA_TEMPLATES.pairwise)).toEqual([
      'prompt',
      'response_a',
      'response_b',
    ]);
    expect(readingFields(SCHEMA_TEMPLATES.form)).toEqual(['prompt', 'response']);
    expect(readingFields(SCHEMA_TEMPLATES.image_classification)).toBeNull();
    expect(readingFields(SCHEMA_TEMPLATES.bbox)).toBeNull();
    expect(readingFields(conversation)).toBe('turns');
  });

  it('counts what the user and the assistant say, not what is folded', () => {
    const turns = [
      { role: 'system', content: 'x'.repeat(500) },
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi there' },
    ];
    expect(conversationLength(conversation, { [conversation.turnsField]: turns })).toBe(13);
    expect(conversationLength(conversation, {})).toBeNull();
  });
});

describe('the sentences', () => {
  it('say what was seen, against what and on how many tasks', () => {
    expect(
      describeSign(
        {
          kind: 'LABELS',
          facts: { label: 'neutral', count: 180, tasks: 200, others: 0.412, compared: 'same' },
        },
        { person: 'Ann' },
      ),
    ).toBe(
      'Ann answered “neutral” on 180 of 200 tasks (90%). On the same tasks, other people did so 41% of the time.',
    );
    expect(
      describeSign(
        {
          kind: 'RUN',
          facts: { label: NOTHING_MARKED, count: 61, others: 0.2, compared: 'near' },
        },
        { person: 'Ann' },
      ),
    ).toBe(
      'Ann marked nothing on 61 tasks in a row. On the tasks around them in the same batches, other people did so 20% of the time.',
    );
    expect(
      describeSign(
        { kind: 'PACE', facts: { count: 40, tasks: 45, seconds: 3, length: 1800, others: 0 } },
        { person: 'Ann' },
      ),
    ).toBe(
      'Ann handed in 40 of 45 tasks with a longer text faster than it can be read, typically 1800 characters in 3 seconds. With texts of that length, other people did so 0% of the time.',
    );
    expect(
      describeSign(
        { kind: 'PAIR', facts: { count: 27, tasks: 30, shared: 90, others: 0.18 } },
        { person: 'Ann', other: 'Ben' },
      ),
    ).toBe(
      'Ann and Ben both did 90 tasks where a right answer or a result is known. One of them or both were wrong on 30 of these, and on 27 both gave the same wrong answer. For another person that would be expected 18% of the time.',
    );
  });

  it('in the trail say who decided what, about whom and why', () => {
    const about = { kind: 'PAIR', userName: 'Ann', otherName: 'Ben' };
    expect(describeActivity('sign.reviews', about)).toBe(
      'looked at a sign in the work of Ann and Ben and had all of the work reviewed from now on',
    );
    expect(describeActivity('sign.put_aside', { userName: 'Ann', reason: 'New batch' })).toBe(
      'put aside a sign in the work of Ann: New batch',
    );
  });

  it('a sign is only put aside with a reason', () => {
    expect(parseSignReason('  only spam in that batch ')).toEqual({
      ok: true,
      reason: 'only spam in that batch',
    });
    expect(parseSignReason('  ').ok).toBe(false);
    expect(parseSignReason(null).ok).toBe(false);
    expect(parseSignReason('x'.repeat(MAX_SIGN_REASON + 1)).ok).toBe(false);
  });
});

describe('what the trail says about a decision', () => {
  it.each([
    [
      'sign.reviews',
      { userName: 'Ann' },
      'looked at a sign in the work of Ann and had all of the work reviewed from now on',
    ],
    [
      'sign.put_aside',
      { userName: 'Ann', otherName: 'Ben', reason: 'They sat together' },
      'put aside a sign in the work of Ann and Ben: They sat together',
    ],
  ])('%s', (action, detail, sentence) => {
    expect(describeActivity(action, detail)).toBe(sentence);
  });
});
