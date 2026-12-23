import { describe, expect, it } from 'vitest';

import { isRanked, rankingValue } from '~/domain/agreement';
import { diffAnswers } from '~/domain/answer-diff';
import { validateAnswer, type RankingAnswer } from '~/domain/answers';
import { anchorChoices, blindFields, describeAnchor } from '~/domain/comments';
import { consensus } from '~/domain/consensus';
import { parseCsv } from '~/domain/csv';
import { fitDraft } from '~/domain/drafts';
import { exportFormatsFor, pairLines, toCsvExport, type ExportTask } from '~/domain/export';
import { parseGold, scoreAgainstGold } from '~/domain/gold';
import { parseImport } from '~/domain/import';
import { checkContent } from '~/domain/llm-check';
import { readSuggestion, suggesterFor } from '~/domain/llm-suggest';
import { compareAnswer } from '~/domain/model-runs';
import { describeSuggestion, parsePrediction, rulesFor } from '~/domain/prelabel';
import {
  asAnnotator,
  concordance,
  joinPlace,
  kendallsW,
  mergeRankings,
  midRanks,
  MIN_RANKED_TASKS,
  moveBy,
  orderLikeness,
  orderOnScreen,
  pairConcordance,
  placeAt,
  placeOf,
  preferencePairs,
  presentResponses,
  rankingText,
  readRanking,
  SHOWN_KEY,
  shownResponses,
  takeOut,
  toggleTie,
} from '~/domain/ranking';
import type { Ranking, RankingSchema } from '~/domain/ranking-schema';
import { breakingChanges, diffSchema, NO_USAGE, type SchemaUsage } from '~/domain/schema-diff';
import {
  parseTaskSchema,
  requiredFields,
  shownFields,
  type TaskSchema,
} from '~/domain/task-schema';

const schema: RankingSchema = {
  kind: 'ranking',
  promptField: 'prompt',
  responseFields: ['a', 'b', 'c', 'd'],
  allowTies: true,
  dimensions: [],
  minRationaleLength: 0,
};
const scored: RankingSchema = {
  ...schema,
  dimensions: [
    { key: 'help', label: 'Helpfulness' },
    { key: 'facts', label: 'Facts' },
  ],
};
const strict: RankingSchema = { ...schema, allowTies: false };
const row = { prompt: 'Which?', a: 'one', b: 'two', c: 'three', d: 'four' };
const three = { ...row, d: '' };
const answer = (ranking: Ranking, more: Partial<RankingAnswer> = {}): RankingAnswer => ({
  ranking,
  scores: {},
  rationale: '',
  ...more,
});
const parse = (more: object) =>
  parseTaskSchema(JSON.stringify({ kind: 'ranking', promptField: 'prompt', ...more }));

describe('the schema', () => {
  it('takes two to six different columns, none of them the prompt', () => {
    expect(parse({ responseFields: ['a', 'b'] })).toMatchObject({
      ok: true,
      schema: { allowTies: true, dimensions: [], minRationaleLength: 20 },
    });
    for (const responseFields of [
      ['a'],
      ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
      ['a', 'A'],
      ['a', 'prompt'],
      ['a', '__proto__'],
      ['a', 'constructor'],
      ['a', 'not a name'],
    ]) {
      expect(parse({ responseFields }).ok, responseFields.join()).toBe(false);
    }
  });

  it('asks a row for the prompt alone, and shows the responses as well', () => {
    expect(requiredFields(schema)).toEqual(['prompt']);
    expect(shownFields(schema)).toEqual(['prompt', 'a', 'b', 'c', 'd']);
  });
});

describe('the responses of a row', () => {
  it('are those with a text, in the order of the schema', () => {
    expect(presentResponses(schema, { ...row, b: '  ', d: null })).toEqual(['a', 'c']);
    expect(presentResponses(schema, { ...row, b: 0 })).toEqual(['a', 'b', 'c', 'd']);
  });

  it('are enough from two on; an import names what is missing', () => {
    const file = (text: string) => parseImport(text, 'CSV', schema);
    const fine = file('prompt,a,b,c,d\nWhich?,one,,three,\n');
    expect(fine.rows[0].data).toMatchObject({ a: 'one', c: 'three' });
    const short = file('prompt,a,b,c,d\nWhich?,one,,,\n');
    expect(JSON.stringify(short)).toContain('this row has no b, c, d');
  });
});

describe('an answer', () => {
  const check = (input: unknown, data: object = row, by: TaskSchema = schema) =>
    validateAnswer(by, data as Record<string, unknown>, input);

  it('covers exactly the responses the row has', () => {
    expect(check({ ranking: [['c'], ['a', 'b']] }, three)).toEqual({
      ok: true,
      answer: answer([['c'], ['a', 'b']]),
    });
    expect(check({ ranking: [['a'], ['b']] }, three)).toMatchObject({
      ok: false,
      error: 'Still to place: “c”',
    });
    expect(check({ ranking: [['a'], ['b'], ['c'], ['d']] }, three).ok).toBe(false);
    expect(check({ ranking: [['a'], ['b'], ['c'], ['a']] }, three)).toMatchObject({
      error: '“a” is there twice',
    });
    expect(check({ ranking: [['a', 'a'], ['b'], ['c']] }, three).ok).toBe(false);
  });

  it('is none while nothing is placed', () => {
    for (const input of [null, {}, { ranking: [] }, { ranking: [[]] }, { ranking: 'x' }]) {
      expect(check(input).ok, JSON.stringify(input)).toBe(false);
    }
  });

  it('has a tie only where ties are allowed', () => {
    const tied = { ranking: [['a', 'b'], ['c'], ['d']] };
    expect(check(tied).ok).toBe(true);
    expect(check(tied, row, strict)).toMatchObject({ ok: false, error: /Ties are not allowed/ });
  });

  it('writes a shared place in the order of the schema, so equal answers are equal', () => {
    const one = check({
      ranking: [
        ['d', 'a'],
        ['c', 'b'],
      ],
    });
    expect(one.ok && one.answer).toEqual(
      answer([
        ['a', 'd'],
        ['b', 'c'],
      ]),
    );
  });

  it('scores every response on the whole rubric', () => {
    const both = { help: 3, facts: 4 };
    const ranking = [['a'], ['b'], ['c']];
    const all = { a: both, b: both, c: both };
    expect(check({ ranking, scores: all }, three, scored)).toMatchObject({
      answer: { scores: all },
    });
    for (const scores of [
      { a: both, b: both },
      { ...all, c: { help: 3 } },
      { ...all, c: { help: 3, facts: 6 } },
      { ...all, c: { help: 3, facts: 2.5 } },
    ]) {
      expect(check({ ranking, scores }, three, scored).ok, JSON.stringify(scores)).toBe(false);
    }
    // what the rubric does not have is not kept
    const more = check(
      { ranking, scores: { ...all, a: { ...both, x: 1 }, z: both } },
      three,
      scored,
    );
    expect(more.ok && (more.answer as RankingAnswer).scores).toEqual(all);
  });

  it('asks for a reason as long as the schema says', () => {
    const wordy = { ...schema, minRationaleLength: 5 };
    const ranking = [['a'], ['b'], ['c']];
    expect(check({ ranking, rationale: ' abc ' }, three, wordy).ok).toBe(false);
    expect(check({ ranking, rationale: ' abcde ' }, three, wordy)).toMatchObject({
      answer: { rationale: 'abcde' },
    });
  });

  it('keeps the order on the screen only when it is one of this row', () => {
    const ranking = [['a'], ['b'], ['c']];
    const kept = (shown: unknown) => {
      const read = check({ ranking, shown }, three);
      return read.ok ? (read.answer as RankingAnswer).shown : 'refused';
    };
    expect(kept(['c', 'a', 'b'])).toEqual(['c', 'a', 'b']);
    for (const bad of [['c', 'a'], ['c', 'a', 'd'], ['c', 'c', 'a'], 'cab', [1, 2, 3]]) {
      expect(kept(bad), JSON.stringify(bad)).toBeUndefined();
    }
  });

  it('is told in the letters its author saw', () => {
    expect(check({ ranking: [['a']], shown: ['c', 'a', 'b'] }, three)).toMatchObject({
      error: 'Still to place: Response C, Response A',
    });
  });
});

describe('what is on the screen', () => {
  const mine = { ...three, [SHOWN_KEY]: ['c', 'a', 'b'] };

  it('an annotator sees letters in their own order, and no name of a column', () => {
    expect(shownResponses(schema, mine, null)).toEqual([
      { field: 'c', letter: 'A', name: 'Response A' },
      { field: 'a', letter: 'B', name: 'Response B' },
      { field: 'b', letter: 'C', name: 'Response C' },
    ]);
  });

  it('a reviewer sees the columns, with the letters of whoever wrote the answer', () => {
    expect(shownResponses(schema, three, null).map((r) => [r.letter, r.name])).toEqual([
      [null, 'a'],
      [null, 'b'],
      [null, 'c'],
    ]);
    expect(shownResponses(schema, three, { shown: ['b', 'c', 'a'] })).toMatchObject([
      { field: 'b', letter: 'A', name: 'b' },
      { field: 'c', letter: 'B', name: 'c' },
      { field: 'a', letter: 'C', name: 'a' },
    ]);
    // an order of a row that has changed since says nothing
    expect(shownResponses(schema, three, { shown: ['b', 'd', 'a'] })[0].letter).toBeNull();
  });

  it('a suggestion is told by letters to an annotator and by columns to others', () => {
    const suggested = answer([['a'], ['b', 'c']]);
    expect(describeSuggestion(schema, mine, suggested)).toBe('B > C = A');
    expect(describeSuggestion(schema, three, suggested)).toBe('a > b = c');
  });

  it('a comment never names the column to the annotator', () => {
    const { fields } = anchorChoices(schema, { ...mine, topic: 'x' }, null);
    expect(fields.map((f) => f.label)).toEqual([
      'prompt',
      'Response B',
      'Response C',
      'Response A',
      'd',
      'topic',
    ]);
    const anchor = { on: 'field' as const, field: 'a', quote: 'one' };
    expect(describeAnchor(anchor, blindFields(schema))).toBe('A response: “one”');
    expect(describeAnchor(anchor)).toBe('a: “one”');
  });

  it('counts an order by the letters, since the columns are shuffled', () => {
    expect(orderOnScreen(answer([['c'], ['b', 'a']], { shown: ['c', 'a', 'b'] }))).toBe(
      'A > B = C',
    );
    expect(orderOnScreen(answer([['c'], ['a']]))).toBeNull();
  });
});

describe('changing an order', () => {
  const order: Ranking = [['a'], ['b', 'c'], ['d']];

  it('places, moves past a whole place, and leaves a shared one', () => {
    expect(placeAt([], 'a')).toEqual([['a']]);
    expect(placeAt([['a'], ['b']], 'c', 1)).toEqual([['a'], ['c'], ['b']]);
    expect(placeAt([['a'], ['b'], ['c']], 'a', 2)).toEqual([['b'], ['a'], ['c']]);
    expect(moveBy(order, 'a', 1)).toEqual([['b', 'c'], ['a'], ['d']]);
    expect(moveBy(order, 'd', -1)).toEqual([['a'], ['d'], ['b', 'c']]);
    expect(moveBy(order, 'c', -1)).toEqual([['a'], ['c'], ['b'], ['d']]);
    expect(moveBy(order, 'b', 1)).toEqual([['a'], ['c'], ['b'], ['d']]);
  });

  it('gives back the same list where there is nowhere to go', () => {
    expect(moveBy(order, 'a', -1)).toBe(order);
    expect(moveBy(order, 'd', 1)).toBe(order);
    expect(moveBy(order, 'x', 1)).toBe(order);
    expect(toggleTie(order, 'a')).toBe(order);
  });

  it('ties with the place above, and the same key takes it back', () => {
    const tied = toggleTie([['a'], ['b'], ['c']], 'b');
    expect(tied).toEqual([['a', 'b'], ['c']]);
    expect(toggleTie(tied, 'b')).toEqual([['a'], ['b'], ['c']]);
    expect(joinPlace(order, 'd', 'a')).toEqual([
      ['a', 'd'],
      ['b', 'c'],
    ]);
    expect(joinPlace(order, 'b', 'c')).toEqual([['a'], ['c', 'b'], ['d']]);
  });

  it('counts places as a race does', () => {
    expect(placeOf(order, 'd')).toEqual({ place: 4, sharedWith: [] });
    expect(placeOf(order, 'c')).toEqual({ place: 2, sharedWith: ['b'] });
    expect(takeOut(order, 'a')).toEqual([['b', 'c'], ['d']]);
  });
});

describe('a ranking as a text', () => {
  it('is read back as it was written', () => {
    const ranking = [['b'], ['a', 'c']];
    expect(rankingText(ranking)).toBe('b > a = c');
    expect(readRanking('b > a = c')).toEqual(ranking);
    expect(readRanking(['b', 'a'])).toEqual([['b'], ['a']]);
    expect(readRanking([['b'], 7])).toBeNull();
    expect(readRanking('')).toBeNull();
  });

  it('is taken as gold and as a suggestion, in every form', () => {
    for (const raw of [
      'b > a = c',
      '[["b"],["a","c"]]',
      '{"ranking":[["b"],["a","c"]]}',
      { ranking: [['b'], ['c', 'a']] },
    ]) {
      const gold = parseGold(schema, three, raw);
      expect(gold, JSON.stringify(raw)).toEqual({ ok: true, answer: answer([['b'], ['a', 'c']]) });
      expect(parsePrediction(schema, three, raw)).toEqual(gold);
    }
    expect(parseGold(schema, three, 'b > a').ok).toBe(false);
    expect(parseGold(schema, three, 'b > > a > c').ok).toBe(false);
    expect(parsePrediction(strict, three, 'b > a = c').ok).toBe(false);
  });

  it('keeps nothing but the order in a gold answer', () => {
    const full = { ranking: [['a'], ['b'], ['c']], rationale: 'why', shown: ['a', 'b', 'c'] };
    expect(parseGold(schema, three, full)).toEqual({ ok: true, answer: answer(full.ranking) });
  });

  it('leaves the scores of a suggestion open, but takes no wrong ones', () => {
    const half = { ranking: [['a'], ['b'], ['c']], scores: { a: { help: 4 } } };
    expect(parsePrediction(scored, three, half)).toMatchObject({
      ok: true,
      answer: { scores: { a: { help: 4 } } },
    });
    expect(parsePrediction(scored, three, { ...half, scores: { a: { help: 9 } } }).ok).toBe(false);
  });

  it('has no rule that could suggest one', () => {
    expect(rulesFor('ranking')).toEqual([]);
  });
});

describe('a stored answer in a schema that changed', () => {
  it('keeps what fits and counts the rest', () => {
    const stored = {
      ...answer([['d'], ['a', 'b'], ['c']]),
      scores: { a: { help: 4, old: 2 }, d: { help: 1 } },
    };
    expect(fitDraft(scored, three, stored)).toEqual({
      answer: { ranking: [['a', 'b'], ['c']], scores: { a: { help: 4 } }, rationale: '' },
      dropped: 3,
    });
  });

  it('puts a tie that is not allowed any more back to the unplaced', () => {
    expect(fitDraft(strict, three, answer([['a', 'b'], ['c']]))).toEqual({
      answer: answer([['c']]),
      dropped: 2,
    });
  });
});

describe('how alike two orders are', () => {
  it('goes from 1 for the same to 0 for one turned around', () => {
    expect(orderLikeness([['a'], ['b'], ['c']], [['a'], ['b'], ['c']])).toBe(1);
    expect(orderLikeness([['a'], ['b'], ['c']], [['c'], ['b'], ['a']])).toBe(0);
  });

  it('by hand: one of three pairs swapped, and ties as half', () => {
    // a-b differ, a-c and b-c do not
    expect(orderLikeness([['a'], ['b'], ['c']], [['b'], ['a'], ['c']])).toBeCloseTo(2 / 3, 12);
    // a-b and b-c: a tie against an order, one half each; a-c the same
    expect(orderLikeness([['a'], ['b', 'c']], [['a', 'b'], ['c']])).toBeCloseTo(2 / 3, 12);
    // everything tied against an order: half of all
    expect(orderLikeness([['a', 'b', 'c']], [['a'], ['b'], ['c']])).toBe(0.5);
  });

  it('is the score against a gold answer, and for two responses that of a comparison', () => {
    const score = (given: Ranking, right: Ranking) =>
      scoreAgainstGold(schema, answer(given), answer(right));
    expect(score([['b'], ['a'], ['c'], ['d']], [['a'], ['b'], ['c'], ['d']])).toBe(0.8333);
    expect(score([['a'], ['b']], [['b'], ['a']])).toBe(0);
    expect(score([['a', 'b']], [['b'], ['a']])).toBe(0.5);
  });
});

describe('the consensus', () => {
  it('goes by the average rank, by hand', () => {
    // a: 1+2+1 = 4, b: 2+1+3 = 6, c: 3+3+2 = 8
    const answers = [
      [['a'], ['b'], ['c']],
      [['b'], ['a'], ['c']],
      [['a'], ['c'], ['b']],
    ].map((r) => answer(r));
    const merged = consensus(schema, answers);
    expect(merged).toMatchObject({ answer: answer([['a'], ['b'], ['c']]), annotators: 3 });
    // likeness of the pairs: 2/3, 2/3 and 1/3
    expect(merged.agreement).toBeCloseTo(5 / 9, 4);
  });

  it('shares a place between equal averages, or leaves it to a person', () => {
    const answers = [answer([['a'], ['b'], ['c']]), answer([['b'], ['a'], ['c']])];
    expect(mergeRankings(schema, answers).answer?.ranking).toEqual([['a', 'b'], ['c']]);
    expect(mergeRankings(strict, answers).answer).toBeNull();
    // a result is only a result where nobody has to be asked: one answer is
    expect(mergeRankings(strict, answers.slice(1)).answer?.ranking).toEqual([['b'], ['a'], ['c']]);
  });

  it('takes ties at their mean rank', () => {
    expect([...midRanks([['a'], ['b', 'c'], ['d']])]).toEqual([
      ['a', 1],
      ['b', 2.5],
      ['c', 2.5],
      ['d', 4],
    ]);
  });

  it('takes the mean of the scores and none of the reasons', () => {
    const one = answer([['a'], ['b']], { scores: { a: { help: 5 } }, rationale: 'x' });
    const two = answer([['a'], ['b']], { scores: { a: { help: 4 }, b: { help: 2 } } });
    expect(mergeRankings(scored, [one, two]).answer).toEqual({
      ranking: [['a'], ['b']],
      scores: { a: { help: 4.5 }, b: { help: 2 } },
      rationale: '',
    });
  });
});

describe("Kendall's W", () => {
  it('by hand, without ties', () => {
    // sums of ranks 4, 5, 10, 11 around 7.5: S = 37, W = 12 · 37 / (9 · 60)
    const w = kendallsW([
      [['a'], ['b'], ['c'], ['d']],
      [['b'], ['a'], ['c'], ['d']],
      [['a'], ['b'], ['d'], ['c']],
    ])!;
    expect(w).toBeCloseTo(444 / 540, 12);
    // and the mean of Spearman's rho over the pairs (0.8, 0.8, 0.6) is (mW - 1) / (m - 1)
    expect((3 * w - 1) / 2).toBeCloseTo((0.8 + 0.8 + 0.6) / 3, 12);
  });

  it('by hand, with the correction for ties', () => {
    // ranks 1, 2.5, 2.5 and 1.5, 1.5, 3: S = 4.5, T = 6 + 6, W = 54 / (96 - 24)
    expect(
      kendallsW([
        [['a'], ['b', 'c']],
        [['a', 'b'], ['c']],
      ]),
    ).toBeCloseTo(0.75, 12);
  });

  it('is 1 for the same order, 0 for opposite ones, and 1 when all tie everything', () => {
    expect(
      kendallsW([
        [['a'], ['b', 'c']],
        [['a'], ['b', 'c']],
      ]),
    ).toBeCloseTo(1, 12);
    expect(
      kendallsW([
        [['a'], ['b'], ['c']],
        [['c'], ['b'], ['a']],
      ]),
    ).toBe(0);
    expect(kendallsW([[['a', 'b', 'c']], [['a', 'b', 'c']]])).toBe(1);
    expect(kendallsW([[['a'], ['b']]])).toBeNull();
  });

  it('is given from ten tasks on, as the mean over the tasks', () => {
    const same = [
      [['a'], ['b']],
      [['a'], ['b']],
    ];
    const opposite = [
      [['a'], ['b']],
      [['b'], ['a']],
    ];
    const nine = Array.from({ length: MIN_RANKED_TASKS - 1 }, () => same);
    // a task with one answer is none
    expect(concordance([...nine, [[['a'], ['b']]]])).toEqual({ w: null, byChance: null, tasks: 9 });
    expect(concordance([...nine, opposite])).toEqual({ w: 0.9, byChance: 0.5, tasks: 10 });
  });

  it('is given for two people with enough tasks in common', () => {
    const work = (count: number, ranking: Ranking) =>
      new Map(Array.from({ length: count }, (_, i) => [`t${i}`, ranking]));
    const ab = [['a'], ['b']];
    expect(
      pairConcordance(
        new Map([
          ['ben', work(12, ab)],
          ['ana', work(10, [['b'], ['a']])],
          ['cy', work(9, ab)],
        ]),
      ),
    ).toEqual([{ a: 'ana', b: 'ben', shared: 10, w: 0 }]);
  });

  it('is what this kind gets in place of kappa', () => {
    expect(isRanked(schema)).toBe(true);
    expect(rankingValue(schema, answer([['a'], ['b']]))).toEqual([['a'], ['b']]);
  });
});

describe('the export', () => {
  const task = (over: Partial<ExportTask> = {}): ExportTask => ({
    id: 't1',
    externalId: 'x1',
    batch: 'Batch',
    status: 'COMPLETE',
    data: three,
    consensus: answer([['b'], ['a', 'c']]),
    agreement: 1,
    annotations: [],
    ...over,
  });

  it('writes a pair for every two responses that are not in one place', () => {
    expect(preferencePairs(schema, three, [['b'], ['a', 'c']])).toEqual([
      {
        prompt: 'Which?',
        chosen: 'two',
        rejected: 'one',
        chosen_response: 'b',
        rejected_response: 'a',
      },
      {
        prompt: 'Which?',
        chosen: 'two',
        rejected: 'three',
        chosen_response: 'b',
        rejected_response: 'c',
      },
    ]);
    expect(preferencePairs(schema, row, [['a'], ['b'], ['c'], ['d']])).toHaveLength(6);
    // the same text twice is no preference
    expect(preferencePairs(schema, { ...three, b: 'one' }, [['a'], ['b']])).toEqual([]);
  });

  it('takes the consensus, or the one answer of a task without', () => {
    expect(pairLines(schema, task()).trim().split('\n')).toHaveLength(2);
    expect(JSON.parse(pairLines(schema, task()).split('\n')[0])).toMatchObject({
      task_id: 't1',
      external_id: 'x1',
      chosen: 'two',
    });
    expect(pairLines(schema, task({ consensus: null }))).toBe('');
    const pairs = exportFormatsFor(schema).find((f) => f.name === 'pairs');
    expect(pairs?.hint).toContain('Ties are left out');
    expect(exportFormatsFor('pairwise').some((f) => f.name === 'pairs')).toBe(false);
  });

  it('has a column in the CSV that is read back', () => {
    const full = answer([['b'], ['a', 'c']], {
      scores: { a: { help: 2, facts: 3 }, b: { help: 5, facts: 5 }, c: { help: 2, facts: 1 } },
      rationale: 'B is right',
    });
    const { header, rows } = parseCsv(toCsvExport(scored, [task({ consensus: full })]));
    const cell = (name: string) => rows[0].values[header.indexOf(name)];
    expect(cell('ranking')).toBe('b > a = c');
    expect([cell('a_help'), cell('b_facts'), cell('d_help')]).toEqual(['2', '5', '']);
    const again = parseGold(scored, three, cell('ranking'));
    expect(again.ok && (again.answer as RankingAnswer).ranking).toEqual(full.ranking);
  });
});

describe('a change of the schema', () => {
  const used = { ...NO_USAGE, tasks: 3, answers: { submission: 4, gold: 1 } };
  const refused = (after: RankingSchema, before = schema, usage: SchemaUsage = used) =>
    breakingChanges(diffSchema(before, after, usage)).map((c) => c.field);

  it('breaks with another set of responses once there are tasks', () => {
    const fewer = { ...schema, responseFields: ['a', 'b', 'c'] };
    expect(refused(fewer)).toEqual(['responseFields']);
    expect(refused({ ...schema, responseFields: ['a', 'b', 'c', 'e'] })).toEqual([
      'responseFields',
    ]);
    expect(refused({ ...schema, promptField: 'question' })).toEqual(['promptField']);
    expect(refused(fewer, schema, NO_USAGE)).toEqual([]);
    expect(refused({ ...schema, responseFields: ['d', 'c', 'b', 'a'] })).toEqual([]);
  });

  it('breaks without ties while answers have some', () => {
    expect(refused(strict)).toEqual([]);
    expect(refused(strict, schema, { ...used, ties: { submission: 2 } })).toEqual(['allowTies']);
  });

  it('breaks with a first rubric once people have answered, but not for gold alone', () => {
    expect(refused(scored)).toEqual(['dimensions', 'dimensions']);
    expect(refused(scored, schema, { ...used, answers: { gold: 1 } })).toEqual([]);
  });
});

describe('beside the answer', () => {
  it('says what a fix changed', () => {
    const before = answer([['a'], ['b'], ['c']], { scores: { a: { help: 4 } }, rationale: 'x' });
    const after = answer([['b'], ['a'], ['c']], { scores: { a: { help: 2 } }, rationale: 'x' });
    const { entries, same } = diffAnswers(scored, three, before, after);
    expect(entries).toEqual([
      { change: 'changed', what: 'Order', before: 'a > b > c', after: 'b > a > c' },
      { change: 'changed', what: 'Helpfulness, a', before: '4', after: '2' },
    ]);
    expect(same).toContain('Rationale');
  });

  it('compares a model by the best response and by every two', () => {
    const { score, cells } = compareAnswer(
      schema,
      answer([['a'], ['b'], ['c']]),
      answer([['a'], ['c'], ['b']]),
    );
    expect(score).toBeCloseTo(2 / 3, 4);
    const count = (part: string, found: boolean) =>
      cells.filter((c) => c.p === part && (c.m !== null) === found).reduce((n, c) => n + c.n, 0);
    expect([count('best', true), count('pair', true), count('pair', false)]).toEqual([1, 2, 1]);
  });

  it('tells a checking model what the letters in the reason mean', () => {
    const content = checkContent(
      schema,
      three,
      answer([['a'], ['b'], ['c']], { shown: ['b', 'a', 'c'], rationale: 'B wins' }),
      '',
    );
    expect(content.answer).toMatchObject({
      best_first: [['a'], ['b'], ['c']],
      called_in_the_rationale: { a: 'Response B' },
    });
  });

  it('takes places from a suggesting model', () => {
    const reply = (places: object, scores?: object) => ({ places, scores, rationale: 'because' });
    const read = readSuggestion(schema, three, reply({ a: 2, b: 1, c: 2, d: 0 }));
    expect(read).toEqual({
      ok: true,
      answer: answer([['b'], ['a', 'c']], { rationale: 'because' }),
    });
    expect(readSuggestion(schema, three, reply({ a: 0, b: 0, c: 0, d: 0 }))).toMatchObject({
      ok: false,
      reason: 'The model could not decide',
    });
    expect(readSuggestion(strict, three, reply({ a: 2, b: 1, c: 2, d: 0 })).ok).toBe(false);
    expect(readSuggestion(schema, three, reply({ a: 1 })).ok).toBe(false);
    const each = { help: 3, facts: 3 };
    expect(
      readSuggestion(
        scored,
        three,
        reply({ a: 1, b: 2, c: 3, d: 0 }, { a: each, b: each, c: each, d: each }),
      ),
    ).toMatchObject({ ok: true, answer: { scores: { a: each, b: each, c: each } } });
    const how = suggesterFor(scored);
    expect(how.ok && how.suggester.reply).toMatchObject({
      required: ['scores', 'rationale', 'places'],
    });
  });

  it('is tried out in the builder the way an annotator sees it', () => {
    expect(shownResponses(schema, asAnnotator(schema, three), null)[0].name).toBe('Response A');
  });
});
