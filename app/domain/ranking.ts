import {
  MIN_RESPONSES,
  type Ranking,
  type RankingAnswer,
  type RankingSchema,
} from './ranking-schema';
import { TOP_SCORE } from './rubric';

/**
 * Ranking several responses (`ranking-schema.ts`): how the responses of a task
 * are read and named, how an answer is checked, changed and put into words,
 * and the numbers that are worked out from several of them.
 *
 * An answer names a response by its column and never by its place on the
 * screen. Every annotator sees the responses in an order of their own
 * (`models/ranking-order.server.ts`) and calls them Response A, B, C by that
 * order. Reviewers and managers see the names of the columns.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const own = (value: unknown, key: string): unknown =>
  isRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined;

// ---------- the responses of a task ----------

/** The text of a column as the page shows it. */
export function responseText(data: unknown, field: string): string {
  const value = own(data, field);
  if (value === undefined || value === null) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** The responses this row has, in the order of the schema. An empty cell is no response. */
export function presentResponses(schema: RankingSchema, data: unknown): string[] {
  return schema.responseFields.filter((field) => responseText(data, field).trim() !== '');
}

/** Why a row cannot be ranked, or null. */
export function rowProblem(schema: RankingSchema, data: unknown): string | null {
  const present = presentResponses(schema, data);
  if (present.length >= MIN_RESPONSES) return null;
  const missing = schema.responseFields.filter((field) => !present.includes(field));
  return `A ranking needs at least two responses; this row has no ${missing.join(', ')}`;
}

/**
 * The key under which a page gets the order for its reader. No imported row
 * can have it: the import drops every column that starts with `_`.
 */
export const SHOWN_KEY = '_shown';

function permutationOf(fields: readonly string[], value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length !== fields.length) return null;
  if (new Set(value).size !== fields.length) return null;
  return value.every((field) => fields.includes(field as string)) ? (value as string[]) : null;
}

/** A row as an annotator would see it, for trying the page out: in the order of the schema. */
export function asAnnotator(
  schema: RankingSchema,
  data: Record<string, unknown>,
): Record<string, unknown> {
  return { ...data, [SHOWN_KEY]: presentResponses(schema, data) };
}

/** The order for the annotator whose page this is, or null on every other page. */
export function ownOrder(schema: RankingSchema, data: unknown): string[] | null {
  return permutationOf(presentResponses(schema, data), own(data, SHOWN_KEY));
}

export const letterOf = (index: number) => String.fromCharCode(65 + index);

export type ShownResponse = {
  field: string;
  /** what its author called it; null where nobody saw letters */
  letter: string | null;
  /** its heading on this page */
  name: string;
};

/**
 * The responses in the order to show them, with what to call them. The
 * letters are those of whoever wrote the answer, so that "B is wrong about the
 * date" can be followed on every page. An annotator's page has letters alone;
 * the others also say which column it is.
 */
export function shownResponses(
  schema: RankingSchema,
  data: unknown,
  answer: Pick<RankingAnswer, 'shown'> | null,
): ShownResponse[] {
  const present = presentResponses(schema, data);
  const mine = ownOrder(schema, data);
  const order = permutationOf(present, answer?.shown) ?? mine;
  return (order ?? present).map((field, i) => {
    const letter = order ? letterOf(i) : null;
    return { field, letter, name: mine ? `Response ${letter}` : field };
  });
}

// ---------- changing an order ----------

const placeIndex = (ranking: Ranking, field: string) =>
  ranking.findIndex((group) => group.includes(field));

export const isPlaced = (ranking: Ranking, field: string) => placeIndex(ranking, field) >= 0;

export function takeOut(ranking: Ranking, field: string): Ranking {
  return ranking
    .map((group) => group.filter((other) => other !== field))
    .filter((group) => group.length > 0);
}

/** Puts a response in a place of its own before the one that is now at `index`; the end by default. */
export function placeAt(ranking: Ranking, field: string, index = ranking.length): Ranking {
  const from = placeIndex(ranking, field);
  const alone = from >= 0 && ranking[from].length === 1;
  const rest = takeOut(ranking, field);
  const at = alone && from < index ? index - 1 : index;
  return [...rest.slice(0, at), [field], ...rest.slice(at)];
}

/**
 * One place better (-1) or worse (1). Out of a shared place it moves next to
 * those it shared with; otherwise it passes the whole place beside it. The
 * same list comes back when there is nowhere to go.
 */
export function moveBy(ranking: Ranking, field: string, by: -1 | 1): Ranking {
  const at = placeIndex(ranking, field);
  if (at < 0) return ranking;
  if (ranking[at].length > 1) return placeAt(ranking, field, by === -1 ? at : at + 1);
  if (ranking[at + by] === undefined) return ranking;
  return placeAt(ranking, field, by === -1 ? at - 1 : at + 2);
}

/**
 * Shares the place above. A response that shares its place already leaves it
 * and comes right after, so the same key takes it back.
 */
export function toggleTie(ranking: Ranking, field: string): Ranking {
  const at = placeIndex(ranking, field);
  if (at < 0) return ranking;
  if (ranking[at].length > 1) return placeAt(ranking, field, at + 1);
  if (at === 0) return ranking;
  return ranking.flatMap((group, i) =>
    i === at ? [] : [i === at - 1 ? [...group, field] : group],
  );
}

/** Shares the place of another response. */
export function joinPlace(ranking: Ranking, field: string, other: string): Ranking {
  if (field === other) return ranking;
  return takeOut(ranking, field).map((group) =>
    group.includes(other) ? [...group, field] : group,
  );
}

/** The place of a response, 1 for the best. After two that share the first comes the third. */
export function placeOf(
  ranking: Ranking,
  field: string,
): { place: number; sharedWith: string[] } | null {
  const at = placeIndex(ranking, field);
  if (at < 0) return null;
  return {
    place: 1 + ranking.slice(0, at).reduce((sum, group) => sum + group.length, 0),
    sharedWith: ranking[at].filter((other) => other !== field),
  };
}

// ---------- checking ----------

/** `response_b > response_a = response_c`: how a cell of a CSV file holds a ranking. */
export function rankingText(ranking: Ranking, nameOf = (field: string) => field): string {
  return ranking.map((group) => group.map(nameOf).join(' = ')).join(' > ');
}

/** Reads a ranking as a list of places, of names, or as `rankingText` writes it. */
export function readRanking(value: unknown): Ranking | null {
  if (typeof value === 'string') {
    if (value.trim() === '') return null;
    return value.split('>').map((group) => group.split('=').map((name) => name.trim()));
  }
  if (!Array.isArray(value)) return null;
  const groups = value.map((group: unknown) => (Array.isArray(group) ? group : [group]));
  const names = groups.flat();
  if (names.length === 0 || !names.every((name) => typeof name === 'string')) return null;
  return groups.every((group) => group.length > 0) ? (groups as Ranking) : null;
}

export type RankingCheck = { ok: true; answer: RankingAnswer } | { ok: false; error: string };

/**
 * What is being checked:
 * - `answer`: what someone hands in. Every response is placed, every one is
 *   scored on the whole rubric and the rationale is long enough.
 * - `gold`: an expected answer. Only the order counts, so only that is kept.
 * - `suggestion`: the order has to be whole; scores and a rationale may be
 *   missing, and somebody still goes through them.
 * - `merged`: a result from elsewhere, whose scores can be means.
 */
export type RankingPurpose = 'answer' | 'gold' | 'suggestion' | 'merged';

const isScore = (value: unknown, whole: boolean): value is number =>
  typeof value === 'number' &&
  value >= 1 &&
  value <= TOP_SCORE &&
  (!whole || Number.isInteger(value));

/** The names of a shared place in the order of the schema, so that equal answers are equal. */
const settled = (schema: RankingSchema, ranking: Ranking): Ranking =>
  ranking.map((group) => schema.responseFields.filter((field) => group.includes(field)));

export function validateRanking(
  schema: RankingSchema,
  data: unknown,
  input: unknown,
  purpose: RankingPurpose = 'answer',
): RankingCheck {
  const fail = (error: string): RankingCheck => ({ ok: false, error });
  const problem = rowProblem(schema, data);
  if (problem) return fail(problem);
  const present = presentResponses(schema, data);
  const given = isRecord(input) ? input : purpose === 'answer' ? {} : { ranking: input };
  const ranking = readRanking(given.ranking);
  if (!ranking) {
    return fail(
      purpose === 'answer'
        ? 'Put the responses in order'
        : 'It has to be an order such as "response_b > response_a = response_c"',
    );
  }
  const shown = permutationOf(present, given.shown);
  const nameOf = (field: string) =>
    shown ? `Response ${letterOf(shown.indexOf(field))}` : `“${field}”`;

  const placed = ranking.flat();
  const unknown = placed.find((field) => !present.includes(field));
  if (unknown !== undefined) {
    return fail(`“${unknown.slice(0, 64)}” is not one of the responses of this task`);
  }
  const twice = placed.find((field, i) => placed.indexOf(field) !== i);
  if (twice !== undefined) return fail(`${nameOf(twice)} is there twice`);
  const missing = present.filter((field) => !placed.includes(field));
  if (missing.length > 0) return fail(`Still to place: ${missing.map(nameOf).join(', ')}`);
  if (!schema.allowTies && ranking.some((group) => group.length > 1)) {
    return fail('Ties are not allowed here: give every response a place of its own');
  }

  const answer: RankingAnswer = {
    ranking: settled(schema, ranking),
    scores: {},
    rationale: '',
  };
  if (purpose === 'gold') return { ok: true, answer };

  if (given.scores !== undefined && !isRecord(given.scores))
    return fail('The scores are malformed');
  for (const field of present) {
    const scores: Record<string, number> = {};
    for (const { key, label } of schema.dimensions) {
      const score = own(own(given.scores, field), key);
      if (score === undefined || score === null) {
        if (purpose === 'answer') return fail(`Score ${label} for every response`);
      } else if (isScore(score, purpose !== 'merged')) scores[key] = score;
      else return fail(`Score ${label} from 1 to ${TOP_SCORE}`);
    }
    if (Object.keys(scores).length > 0) answer.scores[field] = scores;
  }

  if (given.rationale !== undefined && typeof given.rationale !== 'string') {
    return fail('The rationale has to be a text');
  }
  answer.rationale = (given.rationale ?? '').trim();
  if (purpose === 'answer' && answer.rationale.length < schema.minRationaleLength) {
    return fail(`Explain your order in at least ${schema.minRationaleLength} characters`);
  }
  if (shown) answer.shown = shown;
  return { ok: true, answer };
}

/**
 * Reads something stored back: keeps what fits the schema and the row as they
 * are now and counts the rest. Responses that shared a place, which is not
 * allowed any more, go back to those without one: which is better nobody said.
 */
export function fitRanking(
  schema: RankingSchema,
  data: unknown,
  stored: Record<string, unknown>,
): { answer: RankingAnswer; dropped: number } | null {
  const { ranking, scores, rationale, shown } = stored;
  if (!Array.isArray(ranking)) return null;
  const present = presentResponses(schema, data);
  let dropped = 0;
  const seen = new Set<string>();
  const kept: Ranking = [];
  for (const group of ranking as unknown[]) {
    const names = Array.isArray(group) ? (group as unknown[]) : [group];
    const fitting = names.filter((name): name is string => {
      const fits = typeof name === 'string' && present.includes(name) && !seen.has(name);
      if (fits) seen.add(name);
      return fits;
    });
    dropped += names.length - fitting.length;
    if (fitting.length > 1 && !schema.allowTies) dropped += fitting.length;
    else if (fitting.length > 0) kept.push(fitting);
  }
  const answer: RankingAnswer = {
    ranking: settled(schema, kept),
    scores: {},
    rationale: typeof rationale === 'string' ? rationale : '',
  };
  for (const [field, given] of Object.entries(isRecord(scores) ? scores : {})) {
    const fitting = Object.fromEntries(
      schema.dimensions.flatMap(({ key }) => {
        const score = present.includes(field) ? own(given, key) : undefined;
        return isScore(score, true) ? [[key, score]] : [];
      }),
    );
    const had = isRecord(given) ? Object.keys(given).length : 0;
    dropped += had - Object.keys(fitting).length;
    if (Object.keys(fitting).length > 0) answer.scores[field] = fitting;
  }
  const order = permutationOf(present, shown);
  if (order) answer.shown = order;
  return { answer, dropped };
}

/** A score the answer itself holds. Columns can have names like `toString`. */
export function scoreOf(
  answer: Pick<RankingAnswer, 'scores'> | null,
  field: string,
  key: string,
): number | undefined {
  const score = own(own(answer?.scores, field), key);
  return typeof score === 'number' ? score : undefined;
}

// ---------- numbers ----------

/** The rank of each response; those that share a place get the mean of the places they fill. */
export function midRanks(ranking: Ranking): Map<string, number> {
  const ranks = new Map<string, number>();
  let before = 0;
  for (const group of ranking) {
    for (const field of group) ranks.set(field, before + (group.length + 1) / 2);
    before += group.length;
  }
  return ranks;
}

/**
 * How alike two orders are, from 0 (turned around) to 1 (the same): one less
 * the Kendall distance over the number of pairs. Each pair of responses is
 * right when both orders say the same about it, wrong when they say the
 * opposite, and half wrong when only one of them has the two in one place. With
 * two responses that is the score of a comparison. Only responses both have
 * count.
 */
export function orderLikeness(a: Ranking, b: Ranking): number {
  const [first, second] = [midRanks(a), midRanks(b)];
  const fields = [...first.keys()].filter((field) => second.has(field));
  let apart = 0;
  let pairs = 0;
  for (let i = 0; i < fields.length; i++) {
    for (let j = i + 1; j < fields.length; j++) {
      const one = Math.sign(first.get(fields[i])! - first.get(fields[j])!);
      const other = Math.sign(second.get(fields[i])! - second.get(fields[j])!);
      apart += Math.abs(one - other) / 2;
      pairs += 1;
    }
  }
  return pairs === 0 ? 1 : 1 - apart / pairs;
}

/** The mean of `orderLikeness` over every pair of answers; 1 for one answer alone. */
function meanLikeness(rankings: readonly Ranking[]): number {
  let sum = 0;
  let pairs = 0;
  for (let i = 0; i < rankings.length; i++) {
    for (let j = i + 1; j < rankings.length; j++) {
      sum += orderLikeness(rankings[i], rankings[j]);
      pairs += 1;
    }
  }
  return pairs === 0 ? 1 : sum / pairs;
}

/**
 * Merges several orders by the average rank of each response. One rule for
 * equal averages: they share a place. Where the project allows no ties there is
 * then no result, as in a comparison whose answers split evenly, and never one
 * that the order of the columns decided.
 *
 * Scores are means over the answers that have one, on the rubric as it is now.
 * Reasons are not merged.
 */
export function mergeRankings(
  schema: RankingSchema,
  answers: readonly RankingAnswer[],
): { answer: RankingAnswer | null; agreement: number } {
  if (answers.length === 0) return { answer: null, agreement: 0 };
  const agreement = meanLikeness(answers.map((a) => a.ranking));
  const ranks = answers.map((a) => midRanks(a.ranking));
  // halves add up without a rounding error, so equal sums are equal
  const sums = schema.responseFields
    .filter((field) => ranks.every((of) => of.has(field)))
    .map((field) => ({ field, sum: ranks.reduce((total, of) => total + of.get(field)!, 0) }));
  const ranking: Ranking = [...new Set(sums.map(({ sum }) => sum))]
    .sort((a, b) => a - b)
    .map((at) => sums.flatMap(({ field, sum }) => (sum === at ? [field] : [])));
  if (ranking.length === 0) return { answer: null, agreement };
  if (!schema.allowTies && ranking.some((group) => group.length > 1)) {
    return { answer: null, agreement };
  }
  const scores: RankingAnswer['scores'] = {};
  for (const { field } of sums) {
    const means = schema.dimensions.flatMap(({ key }) => {
      const given = answers.flatMap((a) => scoreOf(a, field, key) ?? []);
      if (given.length === 0) return [];
      return [[key, Number((given.reduce((s, n) => s + n, 0) / given.length).toFixed(2))]];
    });
    if (means.length > 0) scores[field] = Object.fromEntries(means) as Record<string, number>;
  }
  return { answer: { ranking, scores, rationale: '' }, agreement };
}

/**
 * Kendall's coefficient of concordance W with the correction for ties: how far
 * several people put the same things in the same order, 0 to 1. Null with
 * fewer than two people or two things. When everybody gave every response the
 * same place there is nothing to divide by, and they agree.
 *
 * W = 12 S / (m²(n³ - n) - m ΣT), with S the squared distances of the sums of
 * ranks from their mean and T = Σ(t³ - t) over the shared places of a person.
 */
export function kendallsW(rankings: readonly Ranking[]): number | null {
  const ranks = rankings.map(midRanks);
  const fields = [...(ranks[0]?.keys() ?? [])].filter((f) => ranks.every((of) => of.has(f)));
  const [m, n] = [rankings.length, fields.length];
  if (m < 2 || n < 2) return null;
  const sums = fields.map((field) => ranks.reduce((sum, of) => sum + of.get(field)!, 0));
  const mean = (m * (n + 1)) / 2;
  const spread = sums.reduce((total, sum) => total + (sum - mean) ** 2, 0);
  const ties = rankings.reduce(
    (total, ranking) => total + ranking.reduce((t, { length }) => t + length ** 3 - length, 0),
    0,
  );
  const most = m ** 2 * (n ** 3 - n) - m * ties;
  return most === 0 ? 1 : Math.min(1, (12 * spread) / most);
}

/** Under this many tasks with two answers W says little, and none is given. */
export const MIN_RANKED_TASKS = 10;

export type Concordance = {
  /** the mean over the tasks, or null with fewer than `MIN_RANKED_TASKS` */
  w: number | null;
  /** about what W would be if everybody ordered at random: one over the number of people */
  byChance: number | null;
  /** tasks that two or more people ordered */
  tasks: number;
};

/** W of each task and then the mean, since every task has responses of its own. */
export function concordance(tasks: Iterable<readonly Ranking[]>): Concordance {
  const all = [...tasks].flatMap((rankings) => {
    const w = kendallsW(rankings);
    return w === null ? [] : [{ w, chance: 1 / rankings.length }];
  });
  if (all.length < MIN_RANKED_TASKS) return { w: null, byChance: null, tasks: all.length };
  const mean = (of: (task: { w: number; chance: number }) => number) =>
    all.reduce((sum, task) => sum + of(task), 0) / all.length;
  return { w: mean((t) => t.w), byChance: mean((t) => t.chance), tasks: all.length };
}

export type PairConcordance = { a: string; b: string; shared: number; w: number };

/** W for every two people who ordered at least `MIN_RANKED_TASKS` of the same tasks. */
export function pairConcordance(
  byPerson: ReadonlyMap<string, ReadonlyMap<string, Ranking>>,
): PairConcordance[] {
  const people = [...byPerson.keys()].sort();
  return people.flatMap((a, i) =>
    people.slice(i + 1).flatMap((b) => {
      const theirs = byPerson.get(b)!;
      const { w, tasks } = concordance(
        [...byPerson.get(a)!].flatMap(([task, ranking]) => {
          const other = theirs.get(task);
          return other ? [[ranking, other]] : [];
        }),
      );
      return w === null ? [] : [{ a, b, shared: tasks, w }];
    }),
  );
}

// ---------- pairs for training ----------

export type PreferencePair = {
  prompt: string;
  chosen: string;
  rejected: string;
  /** the columns the two came from */
  chosen_response: string;
  rejected_response: string;
};

/**
 * Every two responses of which one was placed higher. Two that share a place
 * make no pair, and neither do two with the same text: it cannot be better
 * than itself.
 */
export function preferencePairs(
  schema: RankingSchema,
  data: unknown,
  ranking: Ranking,
): PreferencePair[] {
  const prompt = responseText(data, schema.promptField);
  return ranking.flatMap((better, i) =>
    better.flatMap((chosen) =>
      ranking.slice(i + 1).flatMap((worse) =>
        worse.flatMap((rejected) => {
          const [good, bad] = [responseText(data, chosen), responseText(data, rejected)];
          if (good === bad) return [];
          return [
            {
              prompt,
              chosen: good,
              rejected: bad,
              chosen_response: chosen,
              rejected_response: rejected,
            },
          ];
        }),
      ),
    ),
  );
}

// ---------- in words ----------

/** `B > A = C` by the letters of an annotator's own page, else by the names of the columns. */
export function describeRanking(schema: RankingSchema, answer: unknown, data?: unknown): string {
  const ranking = readRanking(own(answer, 'ranking'));
  if (!ranking) return 'nothing';
  const mine = data === undefined ? null : ownOrder(schema, data);
  return rankingText(ranking, (field) =>
    mine?.includes(field) ? letterOf(mine.indexOf(field)) : field,
  );
}

/**
 * The order by the letters its author saw: "B > A = C" is another order of
 * columns in every task, but somebody who always gives "A > B > C" did not
 * read. Null when it is not known what they saw.
 */
export function orderOnScreen(answer: RankingAnswer): string | null {
  const { ranking, shown } = answer;
  if (!shown || !ranking.flat().every((field) => shown.includes(field))) return null;
  const letters = ranking.map((group) => group.map((field) => letterOf(shown.indexOf(field))));
  return rankingText(letters.map((group) => group.sort()));
}

/** "1st", "2nd", "3rd", "4th" */
export function ordinal(place: number): string {
  return `${place}${['st', 'nd', 'rd'][place - 1] ?? 'th'}`;
}
