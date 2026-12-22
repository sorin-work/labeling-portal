import { describe, expect, it } from 'vitest';

import {
  ENOUGH_TASKS,
  expectedShares,
  fitStrengths,
  MAX_MODELS,
  modelResults,
  resultsQuery,
  resultTable,
  type ModelAnswer,
} from '~/domain/model-results';

/** `times` tasks of one answer each, in which `a` stands on side A. */
let made = 0;
function tasks(
  a: string | null,
  b: string | null,
  preference: ModelAnswer['preference'],
  times = 1,
): ModelAnswer[] {
  return Array.from({ length: times }, () => ({ taskId: `t${made++}`, a, b, preference }));
}
/** Two models that met `wins + losses` times, on either side in turn. */
const met = (x: string, y: string, wins: number, losses: number) => [
  ...Array.from({ length: wins }, (_, i) => (i % 2 ? tasks(x, y, 'A') : tasks(y, x, 'B'))).flat(),
  ...Array.from({ length: losses }, (_, i) => (i % 2 ? tasks(x, y, 'B') : tasks(y, x, 'A'))).flat(),
];

describe('fitStrengths', () => {
  it('finds strengths that can be worked out by hand', () => {
    // With strengths 4 : 2 : 1, A beats B in 4/6, A beats C in 4/5 and B beats
    // C in 2/3 of the cases. These wins are exactly those shares, so nothing
    // else can be the most likely answer.
    const wins = [
      [0, 4, 4],
      [2, 0, 2],
      [1, 1, 0],
    ];
    const fit = fitStrengths(wins, { prior: 0 });
    const ratio = (i: number, j: number) => Math.exp(fit[i] - fit[j]);
    expect(ratio(0, 1)).toBeCloseTo(2, 6);
    expect(ratio(1, 2)).toBeCloseTo(2, 6);
    expect(ratio(0, 2)).toBeCloseTo(4, 6);
  });

  it('gives the published estimates for a textbook example', () => {
    // American League baseball, 1987, 13 games for each pair of teams, from
    // Agresti, Categorical Data Analysis (section 10.6). Rows are the winners.
    const teams = ['Milwaukee', 'Detroit', 'Toronto', 'New York', 'Boston', 'Cleveland'];
    const wins = [
      [0, 7, 9, 7, 7, 9, 11],
      [6, 0, 7, 5, 11, 9, 9],
      [4, 6, 0, 7, 7, 8, 12],
      [6, 8, 6, 0, 6, 7, 10],
      [6, 2, 6, 7, 0, 7, 12],
      [4, 4, 5, 6, 6, 0, 6],
      [2, 4, 1, 3, 1, 7, 0],
    ];
    const fit = fitStrengths(wins, { prior: 0 });
    // against Baltimore, the last row
    const published = [1.581, 1.436, 1.294, 1.248, 1.108, 0.684];
    published.forEach((value, i) => {
      expect(fit[i] - fit[6], teams[i]).toBeCloseTo(value, 2);
    });
  });

  it('puts the imagined tie where its definition says', () => {
    // Two models, 3 wins to 1, and a tie of each with an average model. By
    // symmetry the strengths are s and -s, and the slope is zero where
    // 3 + 1/2 = 4 e^2s/(e^2s + 1) + e^s/(e^s + 1), which gives s = 0.474443.
    const [x, y] = fitStrengths([
      [0, 3],
      [1, 0],
    ]);
    expect(x).toBeCloseTo(0.474443, 5);
    expect(y).toBeCloseTo(-0.474443, 5);
  });

  it('gives a model that won everything a strength that is not infinite', () => {
    const few = fitStrengths([
      [0, 5],
      [0, 0],
    ]);
    const many = fitStrengths([
      [0, 5000],
      [0, 0],
    ]);
    expect(few[0]).toBeGreaterThan(0);
    expect(many[0]).toBeGreaterThan(few[0]);
    expect(Number.isFinite(many[0])).toBe(true);
  });

  it('comes to the same place from anywhere', () => {
    const wins = [
      [0, 30, 2],
      [10, 0, 14],
      [1, 6, 0],
    ];
    const near = fitStrengths(wins);
    const far = fitStrengths(wins, { start: [-20, 15, 3] });
    near.forEach((value, i) => expect(far[i]).toBeCloseTo(value, 5));
    // and stays there: every draw of the ranges starts from a maximum
    const again = fitStrengths(wins, { start: near });
    near.forEach((value, i) => expect(again[i]).toBeCloseTo(value, 9));
  });
});

describe('expectedShares', () => {
  it('is the mean chance against each of the others', () => {
    const shares = expectedShares([Math.log(4), Math.log(2), 0]);
    expect(shares[0]).toBeCloseTo((4 / 6 + 4 / 5) / 2, 10);
    expect(shares[1]).toBeCloseTo((2 / 6 + 2 / 3) / 2, 10);
    expect(shares[2]).toBeCloseTo((1 / 5 + 1 / 3) / 2, 10);
  });
});

describe('modelResults', () => {
  it('counts wins, losses and ties whatever side a model is on', () => {
    const { pairs, groups } = modelResults(
      [...tasks('x', 'y', 'A', 5), ...tasks('y', 'x', 'B', 2), ...tasks('y', 'x', 'A', 3)].concat(
        tasks('x', 'y', 'tie', 4),
      ),
      [],
    );
    expect(pairs).toEqual([
      { first: 'x', second: 'y', wins: 7, losses: 3, ties: 4, answers: 14, tasks: 14 },
    ]);
    const [x, y] = groups[0].standings;
    expect(x).toMatchObject({ model: 'x', place: 1, wins: 7, losses: 3, ties: 4, onSideA: 9 / 14 });
    expect(y).toMatchObject({ model: 'y', place: 2, wins: 3, losses: 7, ties: 4, always: null });
    expect(x.share + y.share).toBeCloseTo(1, 10);
  });

  it('allows for who each model was compared with', () => {
    // "late" won fewer of its comparisons than "easy", but against a model
    // that beats the one "easy" won against
    const { groups } = modelResults(
      [
        ...met('strong', 'weak', 45, 5),
        ...met('late', 'strong', 22, 28),
        ...met('easy', 'weak', 30, 20),
      ],
      [],
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].standings.map((s) => s.model)).toEqual(['strong', 'late', 'easy', 'weak']);
  });

  it('counts a tie as half a win for each side', () => {
    const even = modelResults(tasks('x', 'y', 'tie', 30), []).groups[0].standings;
    expect(even.map((s) => [s.place, s.share, s.always])).toEqual([
      [1, 0.5, null],
      [1, 0.5, null],
    ]);
    const ties = modelResults([...tasks('x', 'y', 'tie', 20), ...met('x', 'y', 10, 0)], []);
    const wins = modelResults(met('x', 'y', 20, 10), []);
    expect(ties.groups[0].standings[0].share).toBeCloseTo(wins.groups[0].standings[0].share, 6);
  });

  it('gives models that never met no order across their groups', () => {
    const { groups } = modelResults(
      [...met('a', 'b', 20, 10), ...met('c', 'd', 30, 5), ...met('d', 'e', 9, 21)],
      [],
    );
    // the one with the most answers first, each with places of its own
    expect(groups.map((g) => g.standings.map((s) => [s.model, s.place]))).toEqual([
      [
        ['c', 1],
        ['e', 2],
        ['d', 3],
      ],
      [
        ['a', 1],
        ['b', 2],
      ],
    ]);
    expect(groups.map((g) => [g.tasks, g.answers])).toEqual([
      [65, 65],
      [30, 30],
    ]);
  });

  it('says when a model won or lost every time, and still gives it a finite share', () => {
    const { groups } = modelResults([...met('x', 'y', 40, 0), ...met('y', 'z', 25, 15)], []);
    const [x] = groups[0].standings;
    expect(x).toMatchObject({ model: 'x', always: 'won', place: 1 });
    expect(x.share).toBeGreaterThan(0.9);
    expect(x.share).toBeLessThan(1);
    const [, y] = modelResults(met('x', 'y', 40, 0), []).groups[0].standings;
    expect(y).toMatchObject({ model: 'y', always: 'lost' });
    expect(y.share).toBeGreaterThan(0);
  });

  it('gives no range with too few tasks', () => {
    const ranges = (n: number) =>
      modelResults(met('x', 'y', n, 0), []).groups[0].standings.map((s) => s.places);
    expect(ranges(ENOUGH_TASKS - 1)).toEqual([null, null]);
    expect(ranges(ENOUGH_TASKS)).toEqual([
      { from: 1, to: 1 },
      { from: 2, to: 2 },
    ]);
    // one model may have enough and another not
    const mixed = modelResults([...met('x', 'y', 30, 10), ...met('x', 'z', 3, 2)], []);
    const known = Object.fromEntries(
      mixed.groups[0].standings.map((s) => [s.model, s.places !== null]),
    );
    expect(known).toEqual({ x: true, y: true, z: false });
  });

  it('leaves the places open when the answers do not settle them', () => {
    const close = modelResults(met('x', 'y', 26, 24), []).groups[0].standings;
    expect(close.map((s) => s.places)).toEqual([
      { from: 1, to: 2 },
      { from: 1, to: 2 },
    ]);
    const clear = modelResults(met('x', 'y', 260, 140), []).groups[0].standings;
    expect(clear.map((s) => s.places)).toEqual([
      { from: 1, to: 1 },
      { from: 2, to: 2 },
    ]);
  });

  it('has a range as wide as the textbook one for a share', () => {
    // 60 of 100: the usual 95% interval is 60% plus or minus 9.6 points
    const [x] = modelResults(met('x', 'y', 60, 40), []).groups[0].standings;
    expect(x.shares!.from).toBeGreaterThan(0.47);
    expect(x.shares!.from).toBeLessThan(0.53);
    expect(x.shares!.to).toBeGreaterThan(0.67);
    expect(x.shares!.to).toBeLessThan(0.72);
  });

  it('draws tasks and not answers, so more answers to the same tasks are no surer', () => {
    const once = met('x', 'y', 30, 20);
    const fourTimes = [once, once, once, once].flat();
    const width = (answers: ModelAnswer[]) => {
      const { from, to } = modelResults(answers, []).groups[0].standings[0].shares!;
      return to - from;
    };
    expect(width(fourTimes)).toBeGreaterThan(width(once) * 0.95);
    // as tasks of their own they are
    const more = [0, 1, 2, 3].flatMap(() => met('x', 'y', 30, 20));
    expect(width(more)).toBeLessThan(width(once) * 0.65);
  });

  it('gives the same numbers for the same answers in any order', () => {
    const answers = [...met('x', 'y', 30, 20), ...met('y', 'z', 25, 22), ...met('z', 'x', 11, 13)];
    const shuffled = [...answers].sort((p, q) => (p.taskId < q.taskId ? 1 : -1));
    expect(modelResults(shuffled, [])).toEqual(modelResults(answers, []));
    // and the draws do come from the seed
    const shares = (seed: number) => modelResults(answers, [], { seed }).groups[0].standings;
    expect(shares(2)).not.toEqual(shares(1));
  });

  it('leaves out rows without a name and a model against itself, and says how many', () => {
    const results = modelResults(
      [
        ...met('x', 'y', 3, 1),
        ...tasks(null, 'x', 'B', 2),
        ...tasks('z', null, 'A'),
        ...tasks('x', 'x', 'A', 5),
      ],
      [],
    );
    expect(results).toMatchObject({ answers: 12, tasks: 12, unnamed: 3, same: 5, models: 3 });
    expect(results.groups[0].standings.map((s) => [s.model, s.answers])).toEqual([
      ['x', 4],
      ['y', 4],
    ]);
    // the sides count every one of them
    expect(results.sides.a + results.sides.b).toBe(12);
  });

  it('means the scores per model and dimension, over the answers that have one', () => {
    const scored = (a: string, b: string, x: number, y: number, tone?: number): ModelAnswer => ({
      ...tasks(a, b, 'A')[0],
      scores: { a: { help: x, ...(tone ? { tone } : {}) }, b: { help: y } },
    });
    const { scores } = modelResults(
      [scored('x', 'y', 5, 2), scored('y', 'x', 1, 4, 3), ...tasks('x', 'y', 'A')],
      ['help', 'tone'],
    );
    expect(scores).toEqual([
      { model: 'x', means: { help: { mean: 4.5, answers: 2 } } },
      { model: 'y', means: { help: { mean: 1.5, answers: 2 }, tone: { mean: 3, answers: 1 } } },
    ]);
  });

  it('gives up on a column that holds something else than models', () => {
    const many = Array.from({ length: MAX_MODELS + 1 }, (_, i) => tasks('x', `m${i}`, 'A')).flat();
    expect(modelResults(many, [])).toMatchObject({ tooMany: true, groups: [], pairs: [] });
    expect(modelResults(many.slice(2), []).tooMany).toBe(false);
  });

  it('has nothing to say without answers', () => {
    expect(modelResults([], ['help'])).toMatchObject({
      answers: 0,
      groups: [],
      pairs: [],
      scores: [],
      sides: { shareA: null, range: null, pull: null },
    });
  });
});

describe('the side people chose', () => {
  it('warns of a pull, and names the models it touches', () => {
    const { sides } = modelResults(
      [...tasks('x', 'y', 'A', 70), ...tasks('x', 'y', 'B', 30), ...tasks('x', 'y', 'tie', 9)],
      [],
    );
    expect(sides).toMatchObject({ a: 70, b: 30, ties: 9, shareA: 0.7, pull: 'A' });
    // the usual interval of a share of 70 in 100
    expect(sides.range!.from).toBeCloseTo(0.61, 2);
    expect(sides.range!.to).toBeCloseTo(0.79, 2);
    expect(sides.lopsided).toEqual(['x', 'y']);
  });

  it('names none when every model was on both sides', () => {
    const { sides } = modelResults([...tasks('x', 'y', 'A', 50), ...tasks('y', 'x', 'A', 50)], []);
    expect(sides).toMatchObject({ pull: 'A', lopsided: [] });
  });

  it('is quiet about what chance does, and about few tasks', () => {
    const pull = (a: number, b: number) =>
      modelResults([...tasks('x', 'y', 'A', a), ...tasks('x', 'y', 'B', b)], []).sides.pull;
    expect(pull(55, 45)).toBeNull();
    expect(pull(10, 2)).toBeNull();
    // sure, but too small to matter
    expect(pull(10_300, 9_700)).toBeNull();
    expect(pull(30, 70)).toBe('B');
  });

  it('counts three answers to one task as one observation', () => {
    const once = [...tasks('x', 'y', 'A', 32), ...tasks('x', 'y', 'B', 18)];
    const range = (answers: ModelAnswer[]) => modelResults(answers, []).sides.range!;
    const [one, three] = [range(once), range([once, once, once].flat())];
    expect(three.from).toBeCloseTo(one.from, 6);
    expect(three.to).toBeCloseTo(one.to, 6);
  });
});

describe('the download', () => {
  it('has a row for each model and one for each pair', () => {
    const results = modelResults([...met('x', 'y', 30, 10), ...tasks('w', 'w', 'A')], ['help']);
    const models = resultTable(results, ['help'], 'models');
    expect(models.header.at(-1)).toBe('mean_help');
    expect(models.rows.map((r) => r.slice(0, 5))).toEqual([
      [1, 1, 1, 1, 'x'],
      [1, 2, 2, 2, 'y'],
      [null, null, null, null, 'w'],
    ]);
    for (const row of models.rows) expect(row).toHaveLength(models.header.length);
    expect(resultTable(results, ['help'], 'pairs').rows).toEqual([['x', 'y', 30, 10, 0, 40, 40]]);
  });

  it('keeps the filter of the page in its address', () => {
    expect(resultsQuery(null)).toBe('');
    expect(resultsQuery({ field: 'topic', op: 'is', value: 'a & b' }, 'pairs')).toBe(
      '?field=topic&op=is&value=a+%26+b&table=pairs',
    );
  });
});
