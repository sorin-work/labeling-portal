import { z } from 'zod';

/**
 * What the search (Ctrl+K) works with: how well a text fits what was typed,
 * the order of the results, and the list of what was opened last. The
 * queries, and who may find what, are in models/search.server.ts.
 */

export const MAX_QUERY = 100;

/** Wait this long after the last key before asking the server. */
export const SEARCH_AFTER_MS = 150;

export type ResultGroup =
  /** the project whose page is open */
  'here' | 'tasks' | 'projects' | 'pages' | 'you' | 'batches' | 'people' | 'templates';

export const GROUP_TITLES: Record<ResultGroup, string> = {
  here: 'This project',
  tasks: 'Tasks and submissions',
  projects: 'Projects',
  pages: 'Pages',
  you: 'Your settings',
  batches: 'Batches',
  people: 'People',
  templates: 'Templates',
};

export type SearchResult = {
  group: ResultGroup;
  label: string;
  /** where it belongs, such as the name of the project */
  detail?: string;
  /** shown like `detail`, but never kept in the browser: an address, an id from a file */
  note?: string;
  /** the page it opens, or where `post` goes */
  to: string;
  /** the fields of a form that a page posts; left out: a link */
  post?: Record<string, string>;
  /** what it means for others; a second Enter is needed */
  confirm?: string;
  /** false for a link that holds what was typed */
  keep?: false;
};

export type Scored = SearchResult & { score: number };

// ---------- matching ----------

/** What was typed, on one line and not longer than a search reads. */
export function cleanQuery(text: string): string {
  return text
    .slice(0, MAX_QUERY)
    .replace(/\p{Cc}+/gu, ' ')
    .trim();
}

/** What was typed as single words in lower case; every one of them has to be found. */
export function searchWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/** Something looked up by its number, id or reference: there is no better match. */
export const EXACT = 5;

/**
 * How well a name fits, 0 for not at all: the whole name (4), its beginning
 * (3), the beginnings of its words (2), anywhere in it or in the other words
 * it is known by (1). Every word has to be found, in any order.
 */
export function matchScore(words: readonly string[], name: string, also = ''): number {
  if (words.length === 0) return 0;
  const text = name.toLowerCase();
  const typed = words.join(' ');
  if (text === typed) return 4;
  if (text.startsWith(typed)) return 3;
  const starts = text.split(/[^\p{L}\p{N}]+/u);
  if (words.every((word) => starts.some((start) => start.startsWith(word)))) return 2;
  const known = `${text} ${also}`;
  return words.every((word) => known.includes(word)) ? 1 : 0;
}

/**
 * How well "reviews quality" fits the page "Quality" of the project "Reviews".
 * 0 unless the project has a part in it that the page has not: words for the
 * page alone would find that page in every project.
 */
export function pairScore(
  words: readonly string[],
  project: string,
  page: string,
  also = '',
): number {
  const [owner, known] = [project.toLowerCase(), `${page} ${also}`.toLowerCase()];
  const ofPage = words.filter((word) => known.includes(word));
  if (words.length < 2 || ofPage.length === 0 || ofPage.length === words.length) return 0;
  if (words.some((word) => !known.includes(word) && !owner.includes(word))) return 0;
  return ofPage.every((word) => page.toLowerCase().includes(word)) ? 2 : 1;
}

const GROUP_ORDER = Object.keys(GROUP_TITLES) as ResultGroup[];

/**
 * Best first, but one group stays together: the groups in the order of their
 * best result, and among equals in the order of `GROUP_TITLES`.
 */
export function arrangeResults(found: readonly Scored[]): SearchResult[] {
  const groups = GROUP_ORDER.map((group) => {
    const results = found.filter((r) => r.group === group).sort((a, b) => b.score - a.score);
    return { results, best: results[0]?.score ?? 0 };
  });
  return groups
    .sort((a, b) => b.best - a.best)
    .flatMap(({ results }) => results)
    .map(({ score: _, ...result }) => result);
}

/** A task's number as people type it here: "12", "#12" or "task 12". */
export function typedNumber(query: string): number | null {
  const match = /^(?:task\s*)?#?(\d{1,9})$/i.exec(query.trim());
  return match ? Number(match[1]) : null;
}

// ---------- where the person is ----------

export type Place =
  | { kind: 'project' | 'clientProject' | 'work' | 'revise' | 'review'; id: string }
  | { kind: 'elsewhere' };

/** What the address of a page says about the project it belongs to. */
export function readPlace(path: string): Place {
  const [first, second, third] = path.split(/[?#]/)[0].split('/').slice(1);
  if (first === 'projects' && second && second !== 'new') return { kind: 'project', id: second };
  if (first === 'client' && second === 'projects' && third) {
    return { kind: 'clientProject', id: third };
  }
  if (first === 'work' && second) return { kind: 'work', id: second };
  if (first === 'my-work' && second) return { kind: 'revise', id: second };
  if (first === 'review' && second) return { kind: 'review', id: second };
  return { kind: 'elsewhere' };
}

// ---------- what was opened last ----------

export const MAX_RECENT = 6;

const recentPlaces = z.array(
  z.object({
    // an address of this app, whatever somebody wrote into the browser's storage
    to: z.string().regex(/^\/(?![/\\])/),
    label: z.string(),
    detail: z.string().optional(),
  }),
);
export type RecentPlace = z.infer<typeof recentPlaces>[number];

/** The stored list, or none when it is missing or not a list of ours. */
export function readRecent(stored: string | null): RecentPlace[] {
  if (!stored) return [];
  try {
    const parsed = recentPlaces.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data.slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

/** The list with a place at its front; one that was there moves up. */
export function withRecent(list: readonly RecentPlace[], place: RecentPlace): RecentPlace[] {
  return [place, ...list.filter((other) => other.to !== place.to)].slice(0, MAX_RECENT);
}

/** What of a result is kept: never what it does, a mail address or an id from a file. */
export function recentPlace(result: SearchResult): RecentPlace | null {
  if (result.post || result.keep === false) return null;
  const { to, label, detail } = result;
  return { to, label, ...(detail ? { detail } : {}) };
}
