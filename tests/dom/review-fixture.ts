import { diffAnswers } from '~/domain/answer-diff';
import { categoriesFor } from '~/domain/error-categories';
import type { StripItem } from '~/models/review-view.server';
import type { loader as reviewLoader } from '~/routes/review';

import { KINDS, type Kind } from './fixtures';

type Data<L extends (...args: never[]) => unknown> = Awaited<ReturnType<L>>;

export const answers = {
  text_classification: { labels: ['positive'] },
  image_classification: { labels: ['person', 'car'] },
  ner: { spans: [{ start: 0, end: 12, label: 'PERSON' }] },
  pairwise: {
    preference: 'A',
    scores: { a: { helpful: 4, correct: 5 }, b: { helpful: 2, correct: 1 } },
    rationale: 'A names a prime, B does not.',
  },
  bbox: {
    boxes: [{ x: 10, y: 20, w: 30, h: 40, label: 'car' }],
    imageWidth: 640,
    imageHeight: 480,
  },
  form: { values: { fits: false, wrong: ['colour'], items: 2, clear: 4 } },
  conversation: {
    turns: [
      { turn: 3, ratings: { helpful: 5, correct: 4 }, tags: [] },
      { turn: 5, ratings: { helpful: 4, correct: 4 }, tags: [] },
      {
        turn: 7,
        ratings: { helpful: 2, correct: 3 },
        tags: ['repeats itself'],
        rewrite: 'It was sent this morning.',
      },
    ],
    wrongTurn: null,
    overall: { overall: 4 },
  },
  ranking: {
    ranking: [['r1', 'r3'], ['r2']],
    scores: { r1: { helpful: 4 }, r2: { helpful: 1 }, r3: { helpful: 5 } },
    rationale: 'A is nine, which three divides.',
    shown: ['r2', 'r3', 'r1'],
  },
} as const;

/** The version of each answer that was sent back. */
const earlier = {
  text_classification: { labels: ['negative'] },
  image_classification: { labels: ['person'] },
  ner: { spans: [{ start: 0, end: 3, label: 'PLACE' }] },
  pairwise: { ...answers.pairwise, preference: 'tie', rationale: 'A names a prime.' },
  bbox: { ...answers.bbox, boxes: [{ x: 15, y: 20, w: 30, h: 40, label: 'person' }] },
  form: { values: { fits: false, wrong: ['colour'], items: 3, clear: 4 } },
  conversation: { ...answers.conversation, wrongTurn: 7 },
  ranking: { ...answers.ranking, ranking: [['r1'], ['r3'], ['r2']] },
} as const;

export const stripItem = (id: string, more: Partial<StripItem>): StripItem => ({
  id,
  label: `row-${id}`,
  annotator: 'Ann Annotator',
  submittedAt: at,
  revised: false,
  heldBy: null,
  mine: false,
  ...more,
});

const at = new Date('2026-11-20T10:00:00Z');

/** What the language model check said, with every verdict there is. */
export const llmCheck = {
  state: 'DONE' as const,
  note: null,
  verdicts: [
    { rule: 'Every person is marked', verdict: 'pass' as const, reason: 'Both are.' },
    { rule: 'Titles are not marked', verdict: 'fail' as const, reason: '“Dr” is part of a mark.' },
    { rule: 'Places are cities', verdict: 'unclear' as const, reason: 'No place is named.' },
  ],
  model: 'claude-opus-5-6',
  finishedAt: at,
  flagged: false,
};

/** What the review page gets for a submission that was sent back once and is back. */
export function review(kind: Kind): Data<typeof reviewLoader> {
  return {
    project: { id: 'p1', name: 'Reviews' },
    schema: KINDS[kind].schema,
    ownWork: false,
    categories: categoriesFor(KINDS[kind].schema.kind).map(({ key, label }) => ({ key, label })),
    categoryRequired: false,
    spotCheck: false,
    hold: { reviewer: 'Rita Reviewer', mine: true, until: new Date(at.getTime() + 15 * 60_000) },
    sampleNote: null,
    llmCheck,
    assignment: {
      id: 'a1',
      annotator: 'Ann Annotator',
      annotatorId: 'u1',
      submittedAt: at,
      activeSeconds: 95,
      reviewStatus: 'PENDING',
      answer: answers[kind] as never,
      checkWarnings: [{ id: 'c1', rule: 'too_fast', message: 'The working time is 2 seconds.' }],
      suggestionUse: 'unchanged',
    },
    task: { id: 't1', externalId: 'row-7', position: 7, batch: 'Batch 1', data: KINDS[kind].data },
    instructionsHtml: '<p>Label each example.</p>',
    filter: {},
    compare: {
      options: [
        { value: 'round:r1', kind: 'round', label: 'Version sent back on 20 Nov' },
        { value: 'answer:a2', kind: 'answer', label: 'Answer by Bob' },
      ],
      open: {
        value: 'round:r1',
        kind: 'round',
        label: 'Version sent back on 20 Nov',
        note: null,
        headline: '1 difference',
        diff: diffAnswers(
          KINDS[kind].schema,
          KINDS[kind].data,
          earlier[kind] as never,
          answers[kind] as never,
        ),
      },
    },
    record: { decided: 5, approved: 3, sentBack: 1, fixed: 1, avgScore: 4.2, usualSeconds: 70 },
    queue: {
      total: 14,
      items: [
        stripItem('a1', { mine: true }),
        stripItem('a3', { revised: true }),
        stripItem('a4', { heldBy: 'Rob' }),
      ],
      facets: {
        annotators: [
          { value: 'u1', label: 'Ann Annotator', count: 9 },
          { value: 'u2', label: 'Bob', count: 5 },
        ],
        batches: [{ value: 'b1', label: 'Batch 1', count: 14 }],
        samples: [
          { value: 'FLAGGED', label: 'Annotator flagged for gold accuracy', count: 4 },
          { value: 'DRAWN', label: 'Picked by the sample', count: 10 },
        ],
      },
    },
    history: [
      {
        id: 'r1',
        reviewer: 'Rita Reviewer',
        decision: 'SEND_BACK',
        qaScore: 2,
        feedback: 'Missed one.',
        categories: ['Something was missed'],
        createdAt: at,
        overturned: false,
        spotCheck: false,
        compare: 'round:r1',
        versionLost: false,
      },
    ],
  };
}
