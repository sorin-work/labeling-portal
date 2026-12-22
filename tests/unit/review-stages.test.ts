import { describe, expect, it } from 'vitest';

import { countedDecisions, decidingReview, finalAnswer, standingFix } from '~/domain/outcome';
import {
  approvalLeadsTo,
  decidedElsewhere,
  describeMove,
  describeStages,
  nextStage,
  parseStagesForm,
  readStages,
  sameStages,
  sendBackTarget,
  stageAfterChange,
  stageAt,
  stageMoves,
  unstaffedStage,
  worksOn,
  type ReviewStage,
} from '~/domain/review-stages';

const stage = (key: string, more: Partial<ReviewStage> = {}): ReviewStage => ({
  key,
  name: key.toUpperCase(),
  who: { kind: 'reviewers' },
  share: 100,
  sendBack: 'annotator',
  ...more,
});
const never = () => {
  throw new Error('drawn where there is nothing to draw');
};

describe('who works on a stage', () => {
  const rita = { userId: 'rita', role: 'REVIEWER' };
  const priya = { userId: 'priya', role: 'PROJECT_MANAGER' };

  it('is everyone, the managers, or the people picked', () => {
    expect(worksOn(stage('a'), rita)).toBe(true);
    expect(worksOn(stage('a', { who: { kind: 'managers' } }), rita)).toBe(false);
    expect(worksOn(stage('a', { who: { kind: 'managers' } }), priya)).toBe(true);
    const picked = stage('a', { who: { kind: 'people', userIds: ['rita'] } });
    expect(worksOn(picked, rita)).toBe(true);
    // a manager who was not picked is not on it either
    expect(worksOn(picked, priya)).toBe(false);
  });

  it('names the first stage nobody is left for', () => {
    const both = [stage('a'), stage('b')];
    expect(unstaffedStage(both, [rita])?.key).toBe('b');
    expect(unstaffedStage(both, [rita, priya])).toBeNull();
    // Rita could do either, so she has to be left for the stage only she works on
    const narrow = [stage('a'), stage('b', { who: { kind: 'people', userIds: ['rita'] } })];
    expect(unstaffedStage(narrow, [rita, priya])).toBeNull();
    expect(unstaffedStage(narrow, [priya])?.key).toBe('b');
    expect(unstaffedStage([stage('a')], [])?.key).toBe('a');
  });

  it('lets nobody decide in two stages, and anybody decide again in their own', () => {
    const stages = [stage('a'), stage('b')];
    const hands = [
      { userId: 'rita', stage: 'a' },
      { userId: 'old', stage: null },
    ];
    expect(decidedElsewhere(stages, stages[1], hands, 'rita')).toBe(true);
    expect(decidedElsewhere(stages, stages[0], hands, 'rita')).toBe(false);
    expect(decidedElsewhere(stages, stages[1], hands, 'priya')).toBe(false);
    // a decision from before there were stages was the first review
    expect(decidedElsewhere(stages, stages[1], hands, 'old')).toBe(true);
    expect(decidedElsewhere(stages, stages[0], hands, 'old')).toBe(false);
    // and one of a stage that is gone still counts
    expect(decidedElsewhere(stages, stages[0], [{ userId: 'rita', stage: 'gone' }], 'rita')).toBe(
      true,
    );
  });
});

describe('the way through the stages', () => {
  const stages = [stage('a'), stage('b', { share: 20 }), stage('c', { share: 50 })];

  it('draws the share of each stage and passes on what it leaves', () => {
    const draws =
      (...values: number[]) =>
      () =>
        values.shift() ?? never();
    expect(nextStage(stages, stages[0], new Set(), draws(0.1))?.key).toBe('b');
    expect(nextStage(stages, stages[0], new Set(), draws(0.2, 0.4))?.key).toBe('c');
    expect(nextStage(stages, stages[0], new Set(), draws(0.9, 0.9))).toBeNull();
    expect(nextStage(stages, stages[2], new Set(), never)).toBeNull();
    expect(nextStage([stage('a'), stage('b')], stage('x'), new Set(), never)?.key).toBe('a');
  });

  it('shows work to a stage that decided on it before without a draw', () => {
    expect(nextStage(stages, stages[0], new Set(['b']), never)?.key).toBe('b');
  });

  it('sends back to the annotator or to the stage before', () => {
    const back = [stage('a'), stage('b', { sendBack: 'previous' })];
    expect(sendBackTarget(back, back[1])?.key).toBe('a');
    expect(sendBackTarget(back, back[0])).toBeNull();
    // there is nothing before the first
    const odd = [stage('a', { sendBack: 'previous' })];
    expect(sendBackTarget(odd, odd[0])).toBeNull();
  });

  it('says what an approval leads to', () => {
    expect(approvalLeadsTo(stages, stages[2], new Set())).toMatch(/last stage.*accepts/);
    expect(approvalLeadsTo(stages, stages[0], new Set(['b']))).toBe(
      'Approving passes it on to “B”.',
    );
    expect(approvalLeadsTo(stages, stages[0], new Set())).toBe(
      'Approving passes it on: “B” looks at 20% of it, then “C” looks at 50% of it, and the rest is accepted.',
    );
    expect(approvalLeadsTo(stages, stages[0], new Set(['c']))).toBe(
      'Approving passes it on: “B” looks at 20% of it, and the rest goes on to “C”.',
    );
  });

  it('reads work without a stage as being in the first', () => {
    expect(stageAt(stages, null).key).toBe('a');
    expect(stageAt(stages, 'gone').key).toBe('a');
    expect(stageAt(stages, 'c').key).toBe('c');
  });
});

describe('changing the stages', () => {
  const [a, b, c] = [stage('a'), stage('b'), stage('c')];

  it.each([
    ['the first stages take what waits', null, [a, b], null, 'a'],
    ['no stages left', [a, b], null, 'b', null],
    ['a stage that stays keeps its work', [a, b], [c, b, a], 'a', 'a'],
    ['a removed one passes it on', [a, b, c], [a, c], 'b', 'c'],
    ['the last one removed: never accepted, back to what is last now', [a, b], [a], 'b', 'a'],
    ['replaced by a new one', [a, b], [a, c], 'b', 'c'],
    ['all replaced', [a, b], [c], 'a', 'c'],
  ])('%s', (_name, before, after, from, to) => {
    expect(stageAfterChange(before, after, from)).toBe(to);
  });

  it('lists what moves, in words', () => {
    const moves = stageMoves(
      [a, b],
      [a],
      [
        { stage: 'a', waiting: 4, sentBack: 0 },
        { stage: 'b', waiting: 2, sentBack: 1 },
      ],
    );
    expect(moves).toHaveLength(1);
    expect(describeMove(moves[0])).toBe(
      '2 submissions waiting in “B” and 1 sent back from it move to “A”.',
    );
    // the order is that of the stages, since what is agreed to is compared with it
    const load = (key: string) => ({ stage: key, waiting: 1, sentBack: 0 });
    const both = stageMoves([a, b], [c], [load('b'), load('a')]);
    expect(both.map((m) => m.from)).toEqual(['a', 'b']);
    const first = stageMoves(null, [a], [{ stage: null, waiting: 1, sentBack: 0 }]);
    expect(describeMove(first[0])).toBe('1 submission waiting in “Review” moves to “A”.');
    const back = stageMoves([a, b], null, [{ stage: 'b', waiting: 0, sentBack: 2 }]);
    expect(describeMove(back[0])).toBe('2 sent back from “B” return to “Review”.');
  });
});

describe('the form', () => {
  const people = [
    { userId: 'rita', role: 'REVIEWER' },
    { userId: 'priya', role: 'PROJECT_MANAGER' },
  ];
  const form = (fields: Record<string, string | string[]>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries(fields)) {
      for (const v of [value].flat()) data.append(name, v);
    }
    return data;
  };
  const read = (fields: Record<string, string | string[]>, before: ReviewStage[] | null = null) => {
    let n = 0;
    return parseStagesForm(form(fields), before, people, () => `new${(n += 1)}`);
  };

  it('reads the stages, keeps their keys and gives new ones a key', () => {
    const parsed = read(
      {
        stages: '2',
        'key.0': 'a',
        'name.0': ' First ',
        'who.0': 'people',
        'people.0': ['rita', 'rita'],
        'share.0': '10',
        'sendBack.0': 'previous',
        'name.1': 'Expert',
        'who.1': 'managers',
        'share.1': '20',
        'sendBack.1': 'previous',
      },
      [stage('a')],
    );
    expect(parsed).toEqual({
      ok: true,
      stages: [
        // the first has the project's share and nothing before it
        stage('a', { name: 'First', who: { kind: 'people', userIds: ['rita'] } }),
        stage('new1', {
          name: 'Expert',
          who: { kind: 'managers' },
          share: 20,
          sendBack: 'previous',
        }),
      ],
    });
    if (parsed.ok) expect(readStages(parsed.stages)).toEqual(parsed.stages);
  });

  it('does not bring back a key that is not there any more, or use one twice', () => {
    const row = (i: number, key: string) => ({
      [`key.${i}`]: key,
      [`name.${i}`]: `Stage ${i}`,
      [`who.${i}`]: 'reviewers',
      [`share.${i}`]: '100',
    });
    const parsed = read({ stages: '3', ...row(0, 'gone'), ...row(1, 'a'), ...row(2, 'a') }, [
      stage('a'),
    ]);
    expect(parsed.ok && parsed.stages?.map((s) => s.key)).toEqual(['new1', 'a', 'new2']);
  });

  it('turns the stages off with no rows, and refuses what is not right', () => {
    expect(read({ stages: '0' })).toEqual({ ok: true, stages: null });
    expect(read({ stages: '4' })).toMatchObject({ ok: false });
    expect(read({ stages: 'x' })).toMatchObject({ ok: false });
    const wrong = read({
      stages: '2',
      'name.0': '',
      'who.0': 'people',
      'name.1': 'Expert',
      'who.1': 'people',
      'people.1': 'stranger',
      'share.1': '0',
    });
    expect(wrong).toMatchObject({
      ok: false,
      errors: {
        rows: [
          { name: expect.any(String), who: 'Pick at least one person.' },
          { who: expect.stringMatching(/can no longer review/), share: expect.any(String) },
        ],
      },
    });
  });

  it('compares lists without the keys', () => {
    expect(sameStages([stage('a')], [{ ...stage('x'), name: 'A' }])).toBe(true);
    expect(sameStages([stage('a')], null)).toBe(false);
    expect(sameStages(null, null)).toBe(true);
    expect(sameStages([stage('a')], [stage('a', { share: 20 })])).toBe(false);
  });

  it('describes them', () => {
    expect(describeStages([stage('a'), stage('b', { share: 20 })])).toBe('A, then B (20%)');
  });
});

describe('reviews of several stages', () => {
  let day = 0;
  const review = (
    decision: string,
    stageKey: string | null,
    more: { overturnedAt?: Date; correctedAnswer?: unknown } = {},
  ) => ({
    decision,
    stage: stageKey,
    correctedAnswer: decision === 'FIX' ? { fixed: stageKey } : null,
    createdAt: new Date(Date.UTC(2026, 0, (day += 1))),
    ...more,
  });

  it('keeps a correction through later approvals, until the annotator answers again', () => {
    const fix = review('FIX', 'a');
    expect(standingFix([fix, review('APPROVE', 'b')])).toBe(fix);
    expect(standingFix([fix, review('RETURN', 'b')])).toBe(fix);
    const sentBack = [fix, review('SEND_BACK', 'b')];
    expect(finalAnswer('own', sentBack)).toBe('own');
    expect(finalAnswer('own', [...sentBack, review('APPROVE', 'b')])).toBe('own');
    // a send-back that was overturned did not end anything
    expect(standingFix([fix, review('SEND_BACK', 'b', { overturnedAt: new Date() })])).toBe(fix);
  });

  it('shows the annotator what is about them', () => {
    const sentBack = review('SEND_BACK', 'a');
    const between = [review('FIX', 'a'), review('RETURN', 'b')];
    expect(decidingReview('PENDING', [...between].reverse())).toBeUndefined();
    expect(decidingReview('PENDING', [sentBack, ...between].reverse())).toBe(sentBack);
    const fix = review('FIX', 'a');
    expect(decidingReview('FIXED', [review('APPROVE', 'b'), fix])).toBe(fix);
    const turned = review('FIX', 'a', { overturnedAt: new Date() });
    expect(decidingReview('APPROVED', [review('APPROVE', 'b'), turned])).toBe(turned);
    const last = review('APPROVE', 'b');
    expect(decidingReview('APPROVED', [last, sentBack])).toBe(last);
  });

  it('counts one outcome per version, and every decision without stages', () => {
    const names = (reviews: Array<{ decision: string }>) => reviews.map((r) => r.decision);
    expect(
      names(
        countedDecisions([
          review('APPROVE', 'a'),
          review('RETURN', 'b'),
          review('APPROVE', 'a'),
          review('SEND_BACK', 'b'),
          review('FIX', 'b'),
          review('APPROVE', 'c'),
        ]),
      ),
    ).toEqual(['SEND_BACK', 'FIX']);
    const plain = [review('SEND_BACK', null), review('APPROVE', null), review('FIX', null)];
    expect(countedDecisions(plain)).toEqual(plain);
  });
});
