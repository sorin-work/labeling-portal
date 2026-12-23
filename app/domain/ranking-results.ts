import { ENOUGH_TASKS, MAX_MODELS, type ModelScore, type Range } from './model-results';
import { midRanks } from './ranking';
import type { Ranking } from './ranking-schema';

/**
 * Which model is better, from the answers of a ranking project: the average
 * place of each model, how often it came first, and how many of the other
 * responses it was placed above. Everyone sees the responses in an order of
 * their own, so there is no side to allow for as in a comparison of two.
 *
 * - Two that share a place get the mean of the places they fill, and a first
 *   place that is shared counts in part: one half for each of two.
 * - Average places can only be compared where every task has the same number
 *   of responses. The share a model was placed above can always be, so it
 *   decides the order; where the number is the same, both give the same one.
 * - The ranges allow for people who answered the same task: their answers are
 *   no independent ones, so it is the tasks that are counted.
 */

/** One accepted answer to one task, with the model behind each response. */
export type RankedAnswer = {
  taskId: string;
  models: Record<string, string | null>;
  ranking: Ranking;
  scores?: Record<string, Record<string, number>>;
};

export type RankedModel = {
  model: string;
  /** 1 is the best there is */
  place: number;
  places: Range | null;
  /** share of its responses that came first */
  first: number;
  firsts: Range | null;
  /** share of the other responses of the same tasks that it was placed above, ties as one half */
  above: number;
  /** responses of the model that were ranked, once per answer */
  responses: number;
  tasks: number;
};

export type RankingResults = {
  models: RankedModel[];
  scores: ModelScore[];
  answers: number;
  tasks: number;
  /** different names in the columns */
  names: number;
  tooMany: boolean;
  /** responses whose row does not name a model; the others keep their place beside them */
  unnamed: number;
  /** true when the tasks have different numbers of responses */
  uneven: boolean;
};

type Observation = { taskId: string; place: number; first: number; above: number };

const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * A 95% range around the mean, with the tasks as what was drawn. Null with too
 * few of them, and where every task said the same: that is no certainty.
 */
function rangeOf(
  seen: readonly Observation[],
  of: 'place' | 'first',
  [least, most]: [number, number],
): Range | null {
  const middle = mean(seen.map((o) => o[of]));
  const byTask = new Map<string, number>();
  for (const o of seen) byTask.set(o.taskId, (byTask.get(o.taskId) ?? 0) + (o[of] - middle));
  const tasks = byTask.size;
  if (tasks < ENOUGH_TASKS) return null;
  const squares = [...byTask.values()].reduce((sum, off) => sum + off ** 2, 0);
  const error = (Math.sqrt(squares) / seen.length) * Math.sqrt(tasks / (tasks - 1));
  if (error < 1e-9) return null;
  return {
    from: Math.max(least, middle - 1.96 * error),
    to: Math.min(most, middle + 1.96 * error),
  };
}

export function rankingResults(
  answers: readonly RankedAnswer[],
  dimensions: readonly string[],
): RankingResults {
  const seen = new Map<string, Observation[]>();
  const scored = new Map<string, Map<string, number[]>>();
  const sizes = new Set<number>();
  let unnamed = 0;
  for (const { taskId, models, ranking, scores } of answers) {
    const ranks = midRanks(ranking);
    const n = ranks.size;
    sizes.add(n);
    for (const [field, place] of ranks) {
      const model = models[field] ?? null;
      if (model === null) {
        unnamed += 1;
        continue;
      }
      const best = ranking[0];
      const list = seen.get(model) ?? [];
      seen.set(model, list);
      list.push({
        taskId,
        place,
        first: best.includes(field) ? 1 / best.length : 0,
        above: n < 2 ? 0.5 : (n - place) / (n - 1),
      });
      const mine = scored.get(model) ?? new Map<string, number[]>();
      scored.set(model, mine);
      for (const key of dimensions) {
        const score = scores?.[field]?.[key];
        if (typeof score === 'number') mine.set(key, [...(mine.get(key) ?? []), score]);
      }
    }
  }
  const base = {
    answers: answers.length,
    tasks: new Set(answers.map((a) => a.taskId)).size,
    names: seen.size,
    unnamed,
    uneven: sizes.size > 1,
  };
  if (seen.size > MAX_MODELS) return { ...base, tooMany: true, models: [], scores: [] };
  const last = Math.max(1, ...sizes);
  const models = [...seen]
    .map(([model, list]): RankedModel => ({
      model,
      place: mean(list.map((o) => o.place)),
      places: rangeOf(list, 'place', [1, last]),
      first: mean(list.map((o) => o.first)),
      firsts: rangeOf(list, 'first', [0, 1]),
      above: mean(list.map((o) => o.above)),
      responses: list.length,
      tasks: new Set(list.map((o) => o.taskId)).size,
    }))
    .sort((a, b) => b.above - a.above || a.place - b.place || (a.model < b.model ? -1 : 1));
  return {
    ...base,
    tooMany: false,
    models,
    scores: models.map(({ model }) => ({
      model,
      means: Object.fromEntries(
        [...scored.get(model)!].map(([key, given]) => [
          key,
          { mean: mean(given), answers: given.length },
        ]),
      ),
    })),
  };
}

const fine = (value: number | null | undefined) =>
  value == null ? null : Math.round(value * 10_000) / 10_000;

/** The table of the results page as a header and rows. Shares are from 0 to 1. */
export function rankingTable(
  results: RankingResults,
  dimensions: readonly string[],
): { header: string[]; rows: Array<Array<string | number | null>> } {
  const means = new Map(results.scores.map((s) => [s.model, s.means]));
  return {
    header: [
      'model',
      'average_place',
      'average_place_from',
      'average_place_to',
      'share_first',
      'share_first_from',
      'share_first_to',
      'share_placed_above',
      'responses',
      'tasks',
      ...dimensions.map((key) => `mean_${key}`),
    ],
    rows: results.models.map((m) => [
      m.model,
      fine(m.place),
      fine(m.places?.from),
      fine(m.places?.to),
      fine(m.first),
      fine(m.firsts?.from),
      fine(m.firsts?.to),
      fine(m.above),
      m.responses,
      m.tasks,
      ...dimensions.map((key) => fine(means.get(m.model)?.[key]?.mean)),
    ]),
  };
}
