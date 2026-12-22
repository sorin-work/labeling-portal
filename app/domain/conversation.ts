import type {
  ConversationAnswer,
  ConversationSchema,
  Dimension,
  TurnAnswer,
} from './conversation-schema';

/**
 * Rated conversations (`conversation-schema.ts`): how the turns of a task are
 * read, and how an answer is checked, read back and put into words.
 *
 * Turns are numbered from 1, over all of them, and that number is what the
 * page shows, what an answer stores and what an export says. Only the turns
 * of the assistant are judged; the others are there to be read.
 *
 * As in a form, "nothing entered yet" is a missing key and never a value: a
 * wrong turn of `null` says that the conversation did not go wrong, and an
 * empty list of tags says that none fits.
 */

// ---------- the turns of a task ----------

export const ROLES = ['system', 'user', 'assistant', 'tool'] as const;
export type Role = (typeof ROLES)[number];

export type Turn = {
  role: Role;
  text: string;
  /** who or what spoke, when the file says so: the name of a tool */
  name?: string;
  /** everything else the file says about the turn, as JSON: shown apart, never dropped in silence */
  more?: string;
};

export const MAX_TURNS = 200;
export const MAX_TURN_LENGTH = 20_000;
/** All turns together. */
export const MAX_CONVERSATION_LENGTH = 100_000;
/** All rewrites of one answer together, so that a draft with them can still be saved. */
export const MAX_REWRITES_LENGTH = 50_000;

/** What other tools call the four roles. */
const ROLE_NAMES: ReadonlyMap<string, Role> = new Map<string, Role>([
  ...ROLES.map((role) => [role, role] as const),
  ['developer', 'system'],
  ['human', 'user'],
  ['model', 'assistant'],
  ['ai', 'assistant'],
  ['function', 'tool'],
]);

export type ReadTurns = { ok: true; turns: Turn[] } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const count = (n: number) => n.toLocaleString('en');

/** The one character PostgreSQL cannot store; the text about it, a backslash and "u0000", is fine. */
function hasNul(value: unknown): boolean {
  if (typeof value === 'string') return value.includes('\0');
  if (typeof value !== 'object' || value === null) return false;
  return Object.entries(value).some(([key, part]) => hasNul(key) || hasNul(part));
}

function readTurn(value: unknown): Turn | string {
  if (!isRecord(value)) return 'it has to be an object with a role and a text';
  const { role: said, text, content, name, ...rest } = value;
  if (typeof said !== 'string' || said.trim() === '') return 'it has no role';
  const role = ROLE_NAMES.get(said.trim().toLowerCase());
  if (!role) {
    return `the role is “${said.slice(0, 40)}”; it can be system, user, assistant or tool`;
  }
  if (typeof text === 'string' && typeof content === 'string' && text !== content) {
    return 'it has a text and a content, and they differ';
  }
  const own = text ?? content;
  const more = Object.keys(rest).length > 0 ? JSON.stringify(rest, null, 2) : undefined;
  // a model that only calls a tool says nothing; the call is in the rest
  const silent = (own === undefined || own === null) && more !== undefined && role === 'assistant';
  if (typeof own !== 'string' && !silent) return 'it needs a text, in “text” or “content”';
  if (hasNul(value)) return 'it has a character no text can have (U+0000)';
  const turn: Turn = { role, text: typeof own === 'string' ? own : '' };
  if (typeof name === 'string' && name.trim() !== '') turn.name = name.trim().slice(0, 100);
  if (more) turn.more = more;
  return turn;
}

/**
 * The turns of a conversation, from the field of a row: an array of turns, or
 * the same as JSON text, which is how a CSV cell holds it. The error names
 * the turn it is about.
 */
export function readTurns(value: unknown): ReadTurns {
  const fail = (error: string): ReadTurns => ({ ok: false, error });
  let list = value;
  if (typeof value === 'string') {
    try {
      list = JSON.parse(value);
    } catch {
      return fail('The conversation is not valid JSON; it has to be an array of turns');
    }
  }
  if (!Array.isArray(list)) {
    return fail('The conversation has to be an array of turns, each with a role and a text');
  }
  if (list.length === 0) return fail('The conversation has no turns');
  if (list.length > MAX_TURNS) {
    return fail(`The conversation has ${count(list.length)} turns; ${MAX_TURNS} is the most`);
  }
  const turns: Turn[] = [];
  let total = 0;
  for (const [i, item] of list.entries()) {
    const turn = readTurn(item);
    if (typeof turn === 'string') return fail(`Turn ${i + 1}: ${turn}`);
    const length = turn.text.length + (turn.more?.length ?? 0);
    if (length > MAX_TURN_LENGTH) {
      return fail(
        `Turn ${i + 1}: it has ${count(length)} characters; ${count(MAX_TURN_LENGTH)} is the most`,
      );
    }
    total += length;
    turns.push(turn);
  }
  if (total > MAX_CONVERSATION_LENGTH) {
    return fail(
      `The conversation has ${count(total)} characters; ${count(MAX_CONVERSATION_LENGTH)} is the most`,
    );
  }
  if (!turns.some((turn) => turn.role === 'assistant')) {
    return fail('The conversation has no turn of the assistant, so there is nothing to rate');
  }
  return { ok: true, turns };
}

/** The turns of a task, or why there are none to read. */
export function turnsOf(schema: ConversationSchema, data: unknown): ReadTurns {
  const field = schema.turnsField;
  return readTurns(isRecord(data) && Object.hasOwn(data, field) ? data[field] : undefined);
}

/** The numbers of the turns that are judged. */
export function ratedTurns(turns: readonly Turn[]): number[] {
  return turns.flatMap((turn, i) => (turn.role === 'assistant' ? [i + 1] : []));
}

/** "Turn 4, assistant", "Turn 5, tool (get_weather)" */
export function turnName(turn: Turn, number: number): string {
  return `Turn ${number}, ${turn.role}${turn.name ? ` (${turn.name})` : ''}`;
}

/** What a conversation is about, for lists: what the user says first. */
export function firstWords(value: unknown): string | null {
  const read = readTurns(value);
  if (!read.ok) return null;
  const { turns } = read;
  return (turns.find((t) => t.role === 'user' && t.text.trim() !== '') ?? turns[0]).text;
}

export type TextPiece = { code: boolean; text: string };

/**
 * A plain text cut at its code fences, for turns whose text is shown as it
 * was typed: what is between two fences keeps its columns. A fence that is
 * never closed is text.
 */
export function splitFences(text: string): TextPiece[] {
  const pieces: TextPiece[] = [];
  const lines = text.split('\n');
  let plain: string[] = [];
  const endPlain = () => {
    const before = plain.join('\n').trim();
    if (before) pieces.push({ code: false, text: before });
    plain = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const close = /^```[^`]*$/.test(lines[i])
      ? lines.findIndex((line, j) => j > i && /^```\s*$/.test(line))
      : -1;
    if (close === -1) {
      // no fence closes after this line, so none opens after it either
      if (lines[i].startsWith('```')) {
        plain.push(...lines.slice(i));
        break;
      }
      plain.push(lines[i]);
      continue;
    }
    endPlain();
    pieces.push({ code: true, text: lines.slice(i + 1, close).join('\n') });
    i = close;
  }
  if (pieces.length === 0) return [{ code: false, text }];
  endPlain();
  return pieces;
}

// ---------- parts of an answer ----------

/** A rating the answer itself holds. Keys can be names like `toString`. */
export function ratingOf(ratings: unknown, key: string): number | undefined {
  if (!isRecord(ratings) || !Object.hasOwn(ratings, key)) return undefined;
  const value = ratings[key];
  return typeof value === 'number' ? value : undefined;
}

export function turnAnswer(answer: ConversationAnswer | null, turn: number) {
  return answer?.turns.find((t) => t.turn === turn);
}

/** The ratings that are still missing, in the order of the page. */
export function openRatings(
  dimensions: readonly Dimension[],
  ratings: Record<string, number> | undefined,
): Dimension[] {
  return dimensions.filter((d) => ratingOf(ratings, d.key) === undefined);
}

/** How many of the turns that are judged have all their ratings. */
export function ratedCount(
  schema: ConversationSchema,
  answer: ConversationAnswer | null,
  numbers: readonly number[],
): number {
  return numbers.filter(
    (n) => openRatings(schema.dimensions, turnAnswer(answer, n)?.ratings).length === 0,
  ).length;
}

export const NOTHING_SAID: ConversationAnswer = { turns: [], overall: {} };

/** Changes what is said about one turn. A turn nothing is said about has no entry. */
export function withTurn(
  answer: ConversationAnswer | null,
  turn: number,
  change: Partial<Omit<TurnAnswer, 'turn'>>,
): ConversationAnswer {
  const now = answer ?? NOTHING_SAID;
  const next: TurnAnswer = { ...(turnAnswer(now, turn) ?? { turn, ratings: {} }), ...change };
  if (next.tags === undefined) delete next.tags;
  if (!next.rewrite) delete next.rewrite;
  const empty =
    Object.keys(next.ratings).length === 0 && next.tags === undefined && next.rewrite === undefined;
  return {
    ...now,
    turns: [...now.turns.filter((t) => t.turn !== turn), ...(empty ? [] : [next])].sort(
      (a, b) => a.turn - b.turn,
    ),
  };
}

/** Changes where it went wrong; `undefined` takes the answer back. */
export function withWrongTurn(
  answer: ConversationAnswer | null,
  wrongTurn: number | null | undefined,
): ConversationAnswer {
  const { wrongTurn: _, ...rest } = answer ?? NOTHING_SAID;
  return wrongTurn === undefined ? rest : { ...rest, wrongTurn };
}

/** The tags in the order of the schema, so answers compare equal however they were clicked. */
const inOrder = (schema: ConversationSchema, tags: readonly unknown[]) =>
  schema.tags.filter((tag) => tags.includes(tag));

// ---------- checking ----------

export type ConversationCheck =
  { ok: true; answer: ConversationAnswer } | { ok: false; error: string };

/**
 * What is being checked:
 * - `answer`: what someone hands in. Every rating is needed, and where it
 *   went wrong. The result has an entry for every turn that is judged, with
 *   its tags, none included.
 * - `gold`: an expected answer. It can leave anything out, which is then not
 *   scored, but needs something that can be. It is written by hand or by a
 *   script, so a rating nobody asks for is an error and not dropped.
 * - `suggestion`: like gold, and a rewrite alone is fine: nothing is scored.
 */
export type ConversationPurpose = 'answer' | 'gold' | 'suggestion';

const listed = (numbers: number[], max = 6): string =>
  numbers.slice(0, max).join(', ') +
  (numbers.length > max ? ` and ${numbers.length - max} more` : '');

export function validateConversation(
  schema: ConversationSchema,
  data: unknown,
  input: unknown,
  purpose: ConversationPurpose = 'answer',
): ConversationCheck {
  const fail = (error: string): ConversationCheck => ({ ok: false, error });
  const read = turnsOf(schema, data);
  if (!read.ok) return fail(read.error);
  if (!isRecord(input) || !(Array.isArray(input.turns) || purpose !== 'answer')) {
    return fail(
      purpose === 'answer'
        ? 'Rate the conversation'
        : 'It has to be an object such as {"turns": [{"turn": 2, …}]}',
    );
  }
  const numbers = ratedTurns(read.turns);
  const strict = purpose !== 'answer';

  const ratings = (
    dimensions: readonly Dimension[],
    raw: unknown,
    where: string,
  ): Record<string, number> | string => {
    if (raw !== undefined && !isRecord(raw)) return `${where}: the ratings are malformed`;
    const unknown = Object.keys(raw ?? {}).find((key) => !dimensions.some((d) => d.key === key));
    if (strict && unknown !== undefined) return `${where}: there is no rating “${unknown}”`;
    const kept: Record<string, number> = {};
    for (const { key, label } of dimensions) {
      const value = raw && Object.hasOwn(raw, key) ? raw[key] : undefined;
      if (value === undefined || value === null) continue;
      if (!isRating(schema, value)) {
        return `${where}: rate ${label} with a whole number from 1 to ${schema.scale}`;
      }
      kept[key] = value;
    }
    return kept;
  };

  const said = new Map<number, TurnAnswer>();
  let rewritten = 0;
  const entries = input.turns ?? [];
  if (!Array.isArray(entries)) return fail('The turns have to be a list');
  for (const raw of entries) {
    if (!isRecord(raw)) return fail('The turns are malformed');
    const turn = raw.turn;
    if (typeof turn !== 'number' || !numbers.includes(turn)) {
      return fail(`Turn ${String(turn).slice(0, 20)} is not a turn of the assistant`);
    }
    if (said.has(turn)) return fail(`Turn ${turn} is there twice`);
    const where = `Turn ${turn}`;
    const scores = ratings(schema.dimensions, raw.ratings, where);
    if (typeof scores === 'string') return fail(scores);
    const entry: TurnAnswer = { turn, ratings: scores };
    if (raw.tags !== undefined) {
      if (!Array.isArray(raw.tags)) return fail(`${where}: the tags have to be a list`);
      const unknown = raw.tags.find((tag) => !schema.tags.includes(tag as string));
      if (unknown !== undefined) return fail(`${where}: unknown tag: ${String(unknown)}`);
      if (schema.tags.length > 0) entry.tags = inOrder(schema, raw.tags);
    }
    if (raw.rewrite !== undefined && raw.rewrite !== null) {
      if (typeof raw.rewrite !== 'string') return fail(`${where}: the rewrite has to be a text`);
      const text = raw.rewrite.trim();
      if (strict && !schema.rewrite) return fail(`${where}: this project asks for no rewrites`);
      if (text.length > MAX_TURN_LENGTH) {
        return fail(`${where}: the rewrite can have at most ${count(MAX_TURN_LENGTH)} characters`);
      }
      // opened and left as it was: nothing was rewritten
      if (schema.rewrite && text !== '' && text !== read.turns[turn - 1].text.trim()) {
        entry.rewrite = text;
        rewritten += text.length;
      }
    }
    said.set(turn, entry);
  }
  if (rewritten > MAX_REWRITES_LENGTH) {
    return fail(
      `The rewrites can have at most ${count(MAX_REWRITES_LENGTH)} characters together; these have ${count(rewritten)}`,
    );
  }

  const overall = ratings(schema.overall, input.overall, 'The whole conversation');
  if (typeof overall === 'string') return fail(overall);
  const answer: ConversationAnswer = { turns: [], overall };

  const { wrongTurn } = input;
  if (wrongTurn !== undefined) {
    if (strict && !schema.markWrongTurn) {
      return fail('This project does not ask where the conversation went wrong');
    }
    if (wrongTurn !== null && !(typeof wrongTurn === 'number' && numbers.includes(wrongTurn))) {
      return fail('Where it went wrong has to be a turn of the assistant, or none');
    }
    if (schema.markWrongTurn) answer.wrongTurn = wrongTurn;
  }

  if (purpose === 'answer') {
    const unrated = numbers.filter(
      (n) => openRatings(schema.dimensions, said.get(n)?.ratings).length > 0,
    );
    if (unrated.length > 0) {
      return fail(`Still to rate: ${unrated.length === 1 ? 'turn' : 'turns'} ${listed(unrated)}`);
    }
    const open = openRatings(schema.overall, overall);
    if (open.length > 0) {
      return fail(
        `Still to rate for the whole conversation: ${open.map((d) => d.label).join(', ')}`,
      );
    }
    if (schema.markWrongTurn && answer.wrongTurn === undefined) {
      return fail('Say where the conversation went wrong, or that it did not');
    }
    // whoever hands in has looked at every turn: no tags is said, not left open
    if (schema.tags.length > 0) {
      for (const turn of numbers) {
        const entry = said.get(turn) ?? { turn, ratings: {} };
        said.set(turn, { ...entry, tags: entry.tags ?? [] });
      }
    }
  }

  answer.turns = [...said.values()]
    .filter((t) => Object.keys(t.ratings).length > 0 || t.tags || t.rewrite)
    .sort((a, b) => a.turn - b.turn);
  if (purpose === 'suggestion' && isEmpty(answer)) return fail('It is empty');
  if (purpose === 'gold' && nothingToScore(answer)) {
    return fail(
      schema.dimensions.length + schema.tags.length + schema.overall.length > 0 ||
        schema.markWrongTurn
        ? 'Give at least one rating, the tags of a turn or the turn where it went wrong'
        : 'Rewrites cannot be scored, so this project can have no gold tasks',
    );
  }
  return { ok: true, answer };
}

function isRating(schema: ConversationSchema, value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= schema.scale
  );
}

/** True for an answer that says nothing at all, not even that no tag fits. */
export const isEmpty = (answer: ConversationAnswer) =>
  answer.turns.length === 0 &&
  answer.wrongTurn === undefined &&
  Object.keys(answer.overall).length === 0;

/** True for an answer with nothing gold could score: it is empty, or only holds rewrites. */
export function nothingToScore(answer: ConversationAnswer): boolean {
  return (
    answer.wrongTurn === undefined &&
    Object.keys(answer.overall).length === 0 &&
    answer.turns.every((t) => t.tags === undefined && Object.keys(t.ratings).length === 0)
  );
}

/**
 * Reads something stored back: keeps what fits the schema and the task as
 * they are now, and counts the rest, each rating and each tag on its own. Null
 * when it is no such answer, or when the task has no conversation to rate.
 */
export function fitConversation(
  schema: ConversationSchema,
  data: unknown,
  stored: Record<string, unknown>,
): { answer: ConversationAnswer; dropped: number } | null {
  const read = turnsOf(schema, data);
  if (!read.ok || !Array.isArray(stored.turns)) return null;
  const numbers = ratedTurns(read.turns);
  let dropped = 0;
  const fitRatings = (dimensions: readonly Dimension[], raw: unknown) => {
    const kept: Record<string, number> = {};
    if (!isRecord(raw)) return kept;
    for (const { key } of dimensions) {
      const value = Object.hasOwn(raw, key) ? raw[key] : undefined;
      if (isRating(schema, value)) kept[key] = value;
    }
    dropped += Object.keys(raw).length - Object.keys(kept).length;
    return kept;
  };
  let answer: ConversationAnswer = {
    turns: [],
    overall: fitRatings(schema.overall, stored.overall),
  };
  const seen = new Set<number>();
  for (const raw of stored.turns as unknown[]) {
    if (!isRecord(raw) || typeof raw.turn !== 'number' || !numbers.includes(raw.turn)) {
      dropped += 1;
      continue;
    }
    if (seen.has(raw.turn)) {
      dropped += 1;
      continue;
    }
    seen.add(raw.turn);
    const change: Partial<TurnAnswer> = { ratings: fitRatings(schema.dimensions, raw.ratings) };
    if (Array.isArray(raw.tags)) {
      const tags = inOrder(schema, raw.tags);
      dropped += raw.tags.length - tags.length;
      if (schema.tags.length > 0) change.tags = tags;
    }
    if (typeof raw.rewrite === 'string' && raw.rewrite !== '') {
      if (schema.rewrite) change.rewrite = raw.rewrite;
      else dropped += 1;
    }
    answer = withTurn(answer, raw.turn, change);
  }
  const { wrongTurn } = stored;
  if (wrongTurn !== undefined) {
    const fits = wrongTurn === null || (numbers as unknown[]).includes(wrongTurn);
    if (schema.markWrongTurn && fits) answer = withWrongTurn(answer, wrongTurn as number | null);
    else dropped += 1;
  }
  return { answer, dropped };
}

/**
 * An answer without what the schema no longer asks for. For merging: a rating
 * that was taken out of the project is not carried into new results.
 */
export function asked(schema: ConversationSchema, answer: ConversationAnswer): ConversationAnswer {
  const pick = (dimensions: readonly Dimension[], ratings: unknown) =>
    Object.fromEntries(
      dimensions.flatMap(({ key }) => {
        const value = ratingOf(ratings, key);
        return value === undefined ? [] : [[key, value]];
      }),
    );
  let kept: ConversationAnswer = { turns: [], overall: pick(schema.overall, answer.overall) };
  for (const t of answer.turns) {
    kept = withTurn(kept, t.turn, {
      ratings: pick(schema.dimensions, t.ratings),
      tags: schema.tags.length > 0 && t.tags ? inOrder(schema, t.tags) : undefined,
      rewrite: schema.rewrite ? t.rewrite : undefined,
    });
  }
  return schema.markWrongTurn ? withWrongTurn(kept, answer.wrongTurn) : kept;
}

// ---------- counting ----------

const mean = (values: readonly number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

/**
 * One number for a conversation out of its parts, for agreement and for gold.
 * Each turn is a number by itself and the turns are averaged, so that a turn
 * with more to say about it does not count for more. The turns together, the
 * whole and the turn where it went wrong then count the same: in one average
 * over everything, a long conversation would leave nothing of the last two.
 * Null when there is no part.
 */
export function meanOfParts(parts: {
  turns: ReadonlyArray<readonly number[]>;
  overall: readonly number[];
  wrongTurn: number | null;
}): number | null {
  const turns = parts.turns.filter((values) => values.length > 0).map(mean);
  const all = [
    ...(turns.length > 0 ? [mean(turns)] : []),
    ...(parts.overall.length > 0 ? [mean(parts.overall)] : []),
    ...(parts.wrongTurn === null ? [] : [parts.wrongTurn]),
  ];
  return all.length > 0 ? mean(all) : null;
}

// ---------- in words ----------

/** The two results of `markWrongTurn` that a task can be filtered by. */
export const WENT_WRONG = 'Went wrong';
export const WENT_WELL = 'Did not go wrong';

export function describeWrongTurn(wrongTurn: number | null | undefined): string {
  if (wrongTurn === undefined) return 'not answered';
  return wrongTurn === null ? 'nowhere' : `turn ${wrongTurn}`;
}

/** "Helpfulness 4, Accuracy 2, tagged made up, rewritten": what is said about a turn. */
export function describeTurn(schema: ConversationSchema, entry: TurnAnswer | undefined): string {
  if (!entry) return '';
  return [
    ...schema.dimensions.flatMap((d) => {
      const value = ratingOf(entry.ratings, d.key);
      return value === undefined ? [] : [`${d.label} ${value}`];
    }),
    ...(entry.tags?.length ? [`tagged ${entry.tags.join(', ')}`] : []),
    ...(entry.rewrite ? ['rewritten'] : []),
  ].join(', ');
}

/** An answer in a few words: the mean of each rating, the tags used, and the whole. */
export function describeConversation(schema: ConversationSchema, answer: unknown): string {
  const { turns, overall, wrongTurn } = (answer ?? {}) as Partial<ConversationAnswer>;
  const list = Array.isArray(turns) ? turns : [];
  const parts: string[] = [];
  const means = schema.dimensions.flatMap((d) => {
    const values = list.flatMap((t) => ratingOf(t.ratings, d.key) ?? []);
    return values.length > 0 ? [`${d.label} ${Number(mean(values).toFixed(1))}`] : [];
  });
  if (means.length > 0) parts.push(`${means.join(', ')} on average`);
  const tagged = schema.tags.flatMap((tag) => {
    const n = list.filter((t) => t.tags?.includes(tag)).length;
    return n > 0 ? [n > 1 ? `${tag} (${n} turns)` : tag] : [];
  });
  if (tagged.length > 0) parts.push(`tagged ${tagged.join(', ')}`);
  else if (list.some((t) => t.tags)) parts.push('no tags');
  if (schema.markWrongTurn && wrongTurn !== undefined) {
    parts.push(wrongTurn === null ? 'did not go wrong' : `went wrong at turn ${wrongTurn}`);
  }
  for (const d of schema.overall) {
    const value = ratingOf(overall, d.key);
    if (value !== undefined) parts.push(`${d.label} ${value} for the whole`);
  }
  const rewritten = list.filter((t) => t.rewrite).length;
  if (rewritten > 0) parts.push(`${rewritten} ${rewritten === 1 ? 'turn' : 'turns'} rewritten`);
  return parts.join('; ') || 'nothing';
}
