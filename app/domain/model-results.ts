import type { FieldFilter } from './task-filters';

/**
 * Which model is better, from the answers of a comparison project: wins,
 * losses and ties for each pair of models, the mean score per dimension, and
 * an order with a range for each place. Everything here is pure, and the same
 * answers give the same numbers, whatever order they come in.
 *
 * The order comes from a Bradley-Terry model: every model has a strength, and
 * the chance that one is preferred over another depends on their two
 * strengths alone. That puts models in one order that were never all compared
 * with each other, and allows for who each one was compared with.
 *
 * - A tie counts as half a win for each side.
 * - Every model also gets one tie against an imagined average model
 *   (`PRIOR`). Without it a model that won everything would be infinitely
 *   strong. It weighs as much as one answer, so with a hundred answers it is
 *   not seen, and with three it holds a model back near the middle.
 * - Models that never met, not even through others, share no order. They are
 *   put in separate groups, each with places of its own.
 * - The ranges come from drawing the tasks again, with replacement, and
 *   fitting each draw. Tasks and not answers: three people who answer the same
 *   task are no three independent comparisons.
 */

/** One accepted answer to one task, with the models behind its two sides. */
export type ModelAnswer = {
  taskId: string;
  a: string | null;
  b: string | null;
  preference: 'A' | 'B' | 'tie';
  scores?: { a?: Record<string, number>; b?: Record<string, number> };
};

/** The weight of the imagined tie, in answers. */
export const PRIOR = 1;
/** Under this many tasks a range would look surer than it is, so none is given. */
export const ENOUGH_TASKS = 20;
/** With more names than this the column does not hold models, and nothing can be read off anyway. */
export const MAX_MODELS = 40;
/** From this far off one half a pull to one side is worth a warning. */
const NOTABLE_PULL = 0.05;
/** A model that was on one side this often is judged with that side's pull. */
const LOPSIDED = 0.65;

/** Of a step of the fit, in logarithms: a factor of seven. */
const LONGEST_STEP = 2;
const RESAMPLES = 1000;
const FEWEST_RESAMPLES = 200;
/** Draws of a task in all, so that a very large project does not hold up the server. */
const MOST_DRAWS = 10_000_000;

// ---------- the fit ----------

/**
 * The strengths as natural logarithms, with a mean of 0, from `wins[i][j]`:
 * how often i was preferred over j. Newton's method on the logarithm of the
 * likelihood, which has a single maximum. With `prior` 0 this is the plain
 * maximum likelihood estimate; that only exists when no model or set of
 * models won everything, so it is for checking against textbooks.
 */
export function fitStrengths(
  wins: ReadonlyArray<ArrayLike<number>>,
  { prior = PRIOR, start }: { prior?: number; start?: ArrayLike<number> } = {},
): number[] {
  const n = wins.length;
  let strengths = Float64Array.from({ length: n }, (_, i) => start?.[i] ?? 0);
  const likelihood = (s: Float64Array) => {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += prior * (s[i] / 2 - softplus(s[i]));
      for (let j = 0; j < n; j++) {
        if (wins[i][j] > 0) sum -= wins[i][j] * softplus(s[j] - s[i]);
      }
    }
    return sum;
  };
  let best = likelihood(strengths);
  for (let round = 0; round < 100; round++) {
    const slope = new Float64Array(n);
    // the negative of the second derivatives, which is positive definite
    const curve = Array.from({ length: n }, () => new Float64Array(n));
    for (let i = 0; i < n; i++) {
      const alone = sigmoid(strengths[i]);
      slope[i] += prior * (0.5 - alone);
      curve[i][i] += prior * alone * (1 - alone);
      for (let j = 0; j < i; j++) {
        const met = wins[i][j] + wins[j][i];
        if (met === 0) continue;
        const chance = sigmoid(strengths[i] - strengths[j]);
        const surplus = wins[i][j] - met * chance;
        slope[i] += surplus;
        slope[j] -= surplus;
        const bend = met * chance * (1 - chance);
        curve[i][i] += bend;
        curve[j][j] += bend;
        curve[i][j] -= bend;
        curve[j][i] -= bend;
      }
    }
    // without the imagined tie only differences count; this fixes the rest
    if (prior === 0) for (const row of curve) for (let j = 0; j < n; j++) row[j] += 1;
    const step = solve(curve, slope);
    // The error of a full step is about its square, so a small one is the last
    // that matters. So close to the maximum the likelihood itself cannot tell
    // better from worse any more.
    if (step.every((d) => Math.abs(d) < 1e-5)) {
      strengths = strengths.map((s, i) => s + step[i]);
      break;
    }
    // far from the maximum the curve is flat and a full step goes much too far
    let share = Math.min(1, LONGEST_STEP / Math.max(...step.map(Math.abs)));
    let next = strengths;
    let reached = -Infinity;
    for (let halved = 0; halved < 30; halved++, share /= 2) {
      next = strengths.map((s, i) => s + share * step[i]);
      reached = likelihood(next);
      if (reached >= best) break;
    }
    if (reached < best) break;
    strengths = next;
    best = reached;
  }
  const mean = strengths.reduce((sum, s) => sum + s, 0) / Math.max(1, n);
  return Array.from(strengths, (s) => s - mean);
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
/** log(1 + e^x) without overflow */
const softplus = (x: number) => (x > 0 ? x + Math.log1p(Math.exp(-x)) : Math.log1p(Math.exp(x)));

/** Solves a symmetric positive definite system (Cholesky). */
function solve(matrix: Float64Array[], right: Float64Array): Float64Array {
  const n = right.length;
  const lower = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = matrix[i][j];
      for (let k = 0; k < j; k++) sum -= lower[i][k] * lower[j][k];
      lower[i][j] = i === j ? Math.sqrt(Math.max(sum, 1e-12)) : sum / lower[j][j];
    }
  }
  const x = Float64Array.from(right);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < i; k++) x[i] -= lower[i][k] * x[k];
    x[i] /= lower[i][i];
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let k = i + 1; k < n; k++) x[i] -= lower[k][i] * x[k];
    x[i] /= lower[i][i];
  }
  return x;
}

/** How often each model would be preferred over the others of its group, met equally often. */
export function expectedShares(strengths: readonly number[]): number[] {
  return strengths.map((mine, i) => {
    if (strengths.length < 2) return 0.5;
    const sum = strengths.reduce((s, other, j) => (j === i ? s : s + sigmoid(mine - other)), 0);
    return sum / (strengths.length - 1);
  });
}

/** 1 for the strongest. Equal strengths share a place, and the next place is skipped. */
function places(strengths: readonly number[]): number[] {
  return strengths.map((mine) => 1 + strengths.filter((other) => other > mine + 1e-7).length);
}

// ---------- drawing tasks again ----------

/** mulberry32: small, quick and the same on every machine. */
function generator(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** The answers to one task: its two models by their number, and how often each was preferred. */
type TaskCount = { first: number; second: number; wins: number; losses: number };

export type Range = { from: number; to: number };

/** The middle 95% of the values. Rounded outwards, so that it is never surer than the draws. */
function middle(values: Float64Array): Range {
  const sorted = values.slice().sort();
  const last = sorted.length - 1;
  return { from: sorted[Math.floor(last * 0.025)], to: sorted[Math.ceil(last * 0.975)] };
}

/**
 * Fits the group again on as many tasks as it has, drawn with replacement,
 * and says where the middle 95% of the draws put each model.
 */
function ranges(
  tasks: readonly TaskCount[],
  models: number,
  start: readonly number[],
  seed: number,
): Array<{ place: Range; share: Range }> {
  // Tasks with the same outcome are the same to a draw. Counting them by
  // outcome, in a fixed order, makes a draw cheap and the result a function
  // of the outcomes alone.
  const byOutcome = new Map<string, { task: TaskCount; count: number }>();
  for (const task of tasks) {
    const key = `${task.first} ${task.second} ${task.wins} ${task.losses}`;
    const same = byOutcome.get(key);
    if (same) same.count += 1;
    else byOutcome.set(key, { task, count: 1 });
  }
  const outcomes = [...byOutcome].sort(([x], [y]) => (x < y ? -1 : 1)).map(([, o]) => o);
  const outcomeOf = new Uint32Array(tasks.length);
  let filled = 0;
  outcomes.forEach(({ count }, i) => {
    outcomeOf.fill(i, filled, filled + count);
    filled += count;
  });

  const rounds = Math.max(
    FEWEST_RESAMPLES,
    Math.min(RESAMPLES, Math.floor(MOST_DRAWS / tasks.length)),
  );
  const placed = Array.from({ length: models }, () => new Float64Array(rounds));
  const shared = Array.from({ length: models }, () => new Float64Array(rounds));
  const random = generator(seed);
  const drawn = new Uint32Array(outcomes.length);
  for (let round = 0; round < rounds; round++) {
    drawn.fill(0);
    for (let i = 0; i < tasks.length; i++) {
      drawn[outcomeOf[Math.floor(random() * tasks.length)]] += 1;
    }
    const wins = Array.from({ length: models }, () => new Float64Array(models));
    outcomes.forEach(({ task }, i) => {
      wins[task.first][task.second] += task.wins * drawn[i];
      wins[task.second][task.first] += task.losses * drawn[i];
    });
    const strengths = fitStrengths(wins, { start });
    places(strengths).forEach((place, i) => (placed[i][round] = place));
    expectedShares(strengths).forEach((share, i) => (shared[i][round] = share));
  }
  return placed.map((values, i) => ({ place: middle(values), share: middle(shared[i]) }));
}

// ---------- the results ----------

export type Standing = {
  model: string;
  place: number;
  /** null with too few tasks to say */
  places: Range | null;
  /** how often it would be preferred over the others of its group, met equally often */
  share: number;
  shares: Range | null;
  wins: number;
  losses: number;
  ties: number;
  answers: number;
  tasks: number;
  /** the part of its answers in which it was response A */
  onSideA: number;
  /** won or lost every time: its strength is only held back by the imagined tie */
  always: 'won' | 'lost' | null;
};

/** Models that met each other, directly or through others, the best first. */
export type Group = { standings: Standing[]; tasks: number; answers: number };

export type PairCount = {
  /** the one that is placed higher */
  first: string;
  second: string;
  wins: number;
  losses: number;
  ties: number;
  answers: number;
  tasks: number;
};

export type SideCount = {
  a: number;
  b: number;
  ties: number;
  /** of the answers that chose a side, how many chose A */
  shareA: number | null;
  range: Range | null;
  /** the range leaves out one half, and by enough to matter */
  pull: 'A' | 'B' | null;
  /** with a pull: models that were mostly on one side, so that it helped or cost them */
  lopsided: string[];
};

export type ModelScore = {
  model: string;
  /** by the key of the dimension; one that nobody scored is left out */
  means: Record<string, { mean: number; answers: number }>;
};

export type ModelResults = {
  /** every answer that was looked at, and their tasks */
  answers: number;
  tasks: number;
  /** answers whose row names no model on one side or both; they only count for the sides */
  unnamed: number;
  /** answers with the same model on both sides; they compare no models */
  same: number;
  models: number;
  /** more names than `MAX_MODELS`: there are no groups, pairs and scores then */
  tooMany: boolean;
  sides: SideCount;
  groups: Group[];
  pairs: PairCount[];
  scores: ModelScore[];
};

const byName = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

/**
 * How often A was chosen over all. The range treats each task as one
 * observation, whatever the number of its answers, like the other ranges.
 */
function countSides(answers: readonly ModelAnswer[]): Omit<SideCount, 'lopsided'> {
  const byTask = new Map<string, { a: number; decided: number }>();
  const count = { a: 0, b: 0, ties: 0 };
  for (const { taskId, preference } of answers) {
    if (preference === 'tie') {
      count.ties += 1;
      continue;
    }
    const task = byTask.get(taskId) ?? { a: 0, decided: 0 };
    byTask.set(taskId, task);
    task.decided += 1;
    if (preference === 'A') {
      count.a += 1;
      task.a += 1;
    } else count.b += 1;
  }
  const decided = count.a + count.b;
  if (decided === 0) return { ...count, shareA: null, range: null, pull: null };
  const shareA = count.a / decided;
  const n = byTask.size;
  if (n < ENOUGH_TASKS) return { ...count, shareA, range: null, pull: null };
  let squares = 0;
  for (const task of byTask.values()) squares += (task.a - shareA * task.decided) ** 2;
  const margin = (1.96 * Math.sqrt((squares * n) / (n - 1))) / decided;
  const range = { from: Math.max(0, shareA - margin), to: Math.min(1, shareA + margin) };
  const notable = Math.abs(shareA - 0.5) >= NOTABLE_PULL && (range.from > 0.5 || range.to < 0.5);
  return { ...count, shareA, range, pull: !notable ? null : shareA > 0.5 ? 'A' : 'B' };
}

/** The mean score of each model in each dimension, over every answer that gave one. */
function meanScores(answers: readonly ModelAnswer[], dimensions: readonly string[]): ModelScore[] {
  const sums = new Map<string, Map<string, { sum: number; answers: number }>>();
  for (const answer of answers) {
    for (const side of ['a', 'b'] as const) {
      const model = answer[side];
      if (model === null) continue;
      const mine = sums.get(model) ?? new Map<string, { sum: number; answers: number }>();
      sums.set(model, mine);
      for (const key of dimensions) {
        const score = answer.scores?.[side]?.[key];
        // from before the dimension was added to the rubric
        if (typeof score !== 'number') continue;
        const entry = mine.get(key) ?? { sum: 0, answers: 0 };
        mine.set(key, entry);
        entry.sum += score;
        entry.answers += 1;
      }
    }
  }
  return [...sums].map(([model, mine]) => ({
    model,
    means: Object.fromEntries(
      [...mine].map(([key, { sum, answers: n }]) => [key, { mean: sum / n, answers: n }]),
    ),
  }));
}

/** The numbers 0 to n-1 in sets that the links connect. */
function connected(n: number, links: Iterable<readonly [number, number]>): number[][] {
  const parent = Array.from({ length: n }, (_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  for (const [i, j] of links) parent[root(i)] = root(j);
  const sets = new Map<number, number[]>();
  for (let i = 0; i < n; i++) sets.set(root(i), [...(sets.get(root(i)) ?? []), i]);
  return [...sets.values()];
}

export function modelResults(
  answers: readonly ModelAnswer[],
  dimensions: readonly string[],
  { seed = 1 }: { seed?: number } = {},
): ModelResults {
  const sides = countSides(answers);
  const names = new Set<string>();
  const met: Array<ModelAnswer & { a: string; b: string }> = [];
  let unnamed = 0;
  let same = 0;
  for (const answer of answers) {
    const { a, b } = answer;
    if (a !== null) names.add(a);
    if (b !== null) names.add(b);
    if (a === null || b === null) unnamed += 1;
    else if (a === b) same += 1;
    else met.push({ ...answer, a, b });
  }
  const base = {
    answers: answers.length,
    tasks: new Set(answers.map((answer) => answer.taskId)).size,
    unnamed,
    same,
    models: names.size,
  };
  if (names.size > MAX_MODELS) {
    const nothing = { groups: [], pairs: [], scores: [] };
    return { ...base, tooMany: true, sides: { ...sides, lopsided: [] }, ...nothing };
  }

  const models = [...new Set(met.flatMap(({ a, b }) => [a, b]))].sort(byName);
  const numberOf = new Map(models.map((model, i) => [model, i]));
  const blank = () => ({ wins: 0, losses: 0, ties: 0, answers: 0, tasks: 0 });
  const perModel = models.map(() => ({ ...blank(), onA: 0 }));
  // a pair under the lower number first, and each task with the pair it compares
  const perPair = new Map<string, ReturnType<typeof blank> & { first: number; second: number }>();
  const perTask = new Map<string, TaskCount>();
  for (const { taskId, a, b, preference } of met) {
    const [onA, onB] = [numberOf.get(a)!, numberOf.get(b)!];
    const first = Math.min(onA, onB);
    const second = Math.max(onA, onB);
    const key = `${first} ${second}`;
    const pair = perPair.get(key) ?? { ...blank(), first, second };
    perPair.set(key, pair);
    let task = perTask.get(taskId);
    if (!task) {
      task = { first, second, wins: 0, losses: 0 };
      perTask.set(taskId, task);
      for (const counted of [pair, perModel[first], perModel[second]]) counted.tasks += 1;
    }
    perModel[onA].onA += 1;
    for (const counted of [pair, perModel[first], perModel[second]]) counted.answers += 1;
    if (preference === 'tie') {
      for (const counted of [pair, perModel[first], perModel[second]]) counted.ties += 1;
      task.wins += 0.5;
      task.losses += 0.5;
      continue;
    }
    const winner = preference === 'A' ? onA : onB;
    perModel[winner].wins += 1;
    perModel[winner === first ? second : first].losses += 1;
    if (winner === first) {
      pair.wins += 1;
      task.wins += 1;
    } else {
      pair.losses += 1;
      task.losses += 1;
    }
  }

  const links = [...perPair.values()].map(({ first, second }) => [first, second] as const);
  const groups = connected(models.length, links).map((members): Group => {
    const place = new Map(members.map((model, i) => [model, i]));
    const tasks = [...perTask.values()]
      .filter((task) => place.has(task.first))
      .map((t) => ({ ...t, first: place.get(t.first)!, second: place.get(t.second)! }));
    const wins = members.map(() => new Float64Array(members.length));
    for (const task of tasks) {
      wins[task.first][task.second] += task.wins;
      wins[task.second][task.first] += task.losses;
    }
    const strengths = fitStrengths(wins);
    const placed = places(strengths);
    const shares = expectedShares(strengths);
    const enough = members.map((model) => perModel[model].tasks >= ENOUGH_TASKS);
    const spread = enough.some(Boolean) ? ranges(tasks, members.length, strengths, seed) : null;
    const standings = members.map((model, i): Standing => {
      const { onA, ...count } = perModel[model];
      const range = enough[i] ? spread![i] : null;
      return {
        model: models[model],
        place: placed[i],
        places: range && {
          from: Math.min(range.place.from, placed[i]),
          to: Math.max(range.place.to, placed[i]),
        },
        share: shares[i],
        shares: range && {
          from: Math.min(range.share.from, shares[i]),
          to: Math.max(range.share.to, shares[i]),
        },
        ...count,
        onSideA: onA / count.answers,
        always:
          count.wins === count.answers ? 'won' : count.losses === count.answers ? 'lost' : null,
      };
    });
    standings.sort((x, y) => x.place - y.place || byName(x.model, y.model));
    return {
      standings,
      tasks: tasks.length,
      answers: standings.reduce((sum, s) => sum + s.answers, 0) / 2,
    };
  });
  // the group most was asked about first
  groups.sort(
    (x, y) => y.answers - x.answers || byName(x.standings[0].model, y.standings[0].model),
  );

  const order = new Map(groups.flatMap((g) => g.standings).map((s, i) => [s.model, i]));
  const orderOf = (model: string) => order.get(model) ?? order.size;
  const pairs = [...perPair.values()]
    .map(({ first, second, ...count }): PairCount => {
      const [x, y] = [models[first], models[second]];
      return orderOf(x) < orderOf(y)
        ? { first: x, second: y, ...count }
        : { first: y, second: x, ...count, wins: count.losses, losses: count.wins };
    })
    .sort((x, y) => orderOf(x.first) - orderOf(y.first) || orderOf(x.second) - orderOf(y.second));

  const lopsided = sides.pull
    ? groups
        .flatMap((g) => g.standings)
        .filter((s) => Math.max(s.onSideA, 1 - s.onSideA) >= LOPSIDED)
        .map((s) => s.model)
    : [];
  return {
    ...base,
    tooMany: false,
    sides: { ...sides, lopsided },
    groups,
    pairs,
    scores: meanScores(answers, dimensions).sort(
      (x, y) => orderOf(x.model) - orderOf(y.model) || byName(x.model, y.model),
    ),
  };
}

// ---------- the download ----------

export const RESULT_TABLES = ['models', 'pairs'] as const;
export type ResultTable = (typeof RESULT_TABLES)[number];

type Cell = string | number | null;
const fine = (value: number | null | undefined) =>
  value == null ? null : Math.round(value * 10_000) / 10_000;

/** One of the two tables of the page as a header and rows. Shares are from 0 to 1. */
export function resultTable(
  results: ModelResults,
  dimensions: readonly string[],
  table: ResultTable,
): { header: string[]; rows: Cell[][] } {
  if (table === 'pairs') {
    return {
      header: ['model', 'other_model', 'wins', 'losses', 'ties', 'answers', 'tasks'],
      rows: results.pairs.map((p) => [
        p.first,
        p.second,
        p.wins,
        p.losses,
        p.ties,
        p.answers,
        p.tasks,
      ]),
    };
  }
  const standings = new Map(
    results.groups.flatMap((g, i) => g.standings.map((s) => [s.model, { ...s, group: i + 1 }])),
  );
  return {
    header: [
      'group',
      'place',
      'place_from',
      'place_to',
      'model',
      'expected_share',
      'expected_share_from',
      'expected_share_to',
      'wins',
      'losses',
      'ties',
      'answers',
      'tasks',
      'share_on_side_a',
      ...dimensions.map((key) => `mean_${key}`),
    ],
    // a model that was only compared with itself has scores and no place
    rows: results.scores.map(({ model, means }) => {
      const s = standings.get(model);
      return [
        s?.group ?? null,
        s?.place ?? null,
        s?.places?.from ?? null,
        s?.places?.to ?? null,
        model,
        fine(s?.share),
        fine(s?.shares?.from),
        fine(s?.shares?.to),
        s?.wins ?? 0,
        s?.losses ?? 0,
        s?.ties ?? 0,
        s?.answers ?? 0,
        s?.tasks ?? 0,
        fine(s?.onSideA),
        ...dimensions.map((key) => fine(means[key]?.mean)),
      ];
    }),
  };
}

/** The address of the page or the download with its filter. */
export function resultsQuery(filter: FieldFilter | null, table?: ResultTable): string {
  const params = new URLSearchParams();
  if (filter) {
    params.set('field', filter.field);
    params.set('op', filter.op);
    params.set('value', filter.value);
  }
  if (table) params.set('table', table);
  return params.size > 0 ? `?${params}` : '';
}
