import type { SchemaKind } from './task-schema';

/**
 * What can be wrong with an answer. Reviewers and auditors pick from a list
 * that belongs to the project; a project that never edited its list has the
 * standard one below. What is stored with a review or a finding is the key,
 * never the words, so a category can be renamed and keeps its counts. One that
 * was taken off the list stays in it as `removed`: nobody can pick it, and
 * what was recorded with it still reads as before.
 */
export type ErrorCategory = {
  key: string;
  label: string;
  /** says too little on its own, so it needs words next to it */
  needsNote?: boolean;
  /** off the list: not to be picked, only to be read */
  removed?: boolean;
};

type StandardCategory = ErrorCategory & {
  /** the labeling kinds it makes sense for; left out: every kind */
  kinds?: readonly SchemaKind[];
};

const MARKED: readonly SchemaKind[] = [
  'ner',
  'bbox',
  'text_classification',
  'image_classification',
  'conversation',
];

/**
 * The standard list. Audits from before projects had lists of their own read
 * their findings from here, so an entry is never taken out or reworded.
 */
export const ERROR_CATEGORIES: readonly StandardCategory[] = [
  { key: 'wrong_choice', label: 'Wrong label or choice' },
  { key: 'missed', label: 'Something was missed', kinds: MARKED },
  { key: 'extra', label: 'Something extra', kinds: MARKED },
  { key: 'boundary', label: 'Wrong edges or position', kinds: ['ner', 'bbox'] },
  { key: 'scores', label: 'Scores do not fit', kinds: ['pairwise', 'conversation', 'ranking'] },
  { key: 'rationale', label: 'Weak or wrong rationale', kinds: ['pairwise', 'ranking'] },
  { key: 'instructions', label: 'Instructions not followed' },
  { key: 'other', label: 'Something else', needsNote: true },
];

/** The standard list for a kind, in the order of the keys on the keyboard. */
export function categoriesFor(kind: SchemaKind): ErrorCategory[] {
  return ERROR_CATEGORIES.filter((c) => !c.kinds || c.kinds.includes(kind)).map(
    ({ key, label, needsNote }) => ({ key, label, ...(needsNote ? { needsNote } : {}) }),
  );
}

/** The words of a key in the standard list; a key that is not in it reads as itself. */
export function categoryLabel(key: string): string {
  return ERROR_CATEGORIES.find((c) => c.key === key)?.label ?? key;
}

/** One key of the keyboard for each category that can be picked. */
export const MAX_CATEGORIES = 9;
/** With the removed ones, which are kept for good. */
export const MAX_KEPT_CATEGORIES = 60;
export const MAX_CATEGORY_LABEL = 60;

/**
 * A list as stored, on a project or on an audit. Nothing stored means the
 * standard list: the project never changed it, or the audit is from before
 * projects could.
 */
export function readCategories(stored: unknown, kind: SchemaKind): ErrorCategory[] {
  if (!Array.isArray(stored)) return categoriesFor(kind);
  return stored.flatMap((raw: unknown) => {
    if (typeof raw !== 'object' || raw === null) return [];
    const c = raw as Record<string, unknown>;
    if (typeof c.key !== 'string' || typeof c.label !== 'string') return [];
    return [
      {
        key: c.key,
        label: c.label,
        ...(c.needsNote === true ? { needsNote: true } : {}),
        ...(c.removed === true ? { removed: true } : {}),
      },
    ];
  });
}

/** The ones that can be picked, in the order of their number keys. */
export function activeCategories(list: readonly ErrorCategory[]): ErrorCategory[] {
  return list.filter((c) => !c.removed);
}

/**
 * The words of keys in a list, removed ones included. A key the list does not
 * have is looked up in the standard one.
 */
export function labelsIn(list: readonly ErrorCategory[]): (key: string) => string {
  const labels = new Map(list.map((c) => [c.key, c.label]));
  return (key) => labels.get(key) ?? categoryLabel(key);
}

// ---------- editing the list ----------

/** A row of the editor. Without a key it is new; the key is made when it is saved. */
export type CategoryRow = { key?: string; label: string; needsNote: boolean };

export type CategoryErrors = {
  /** what is wrong with the list as a whole */
  list?: string;
  /** by the place in the posted rows */
  rows: Record<number, string>;
};

const plain = (label: string) => label.trim().toLowerCase();

/** "Missed entity!" as a key: `missed_entity`, or with a number when that is taken. */
function newKey(label: string, taken: ReadonlySet<string>): string {
  const base =
    label
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40)
      .replace(/_+$/, '') || 'category';
  let key = base;
  for (let n = 2; taken.has(key); n += 1) key = `${base}_${n}`;
  return key;
}

/**
 * The list that a save of the editor makes from the one there is. The editor
 * posts only the rows that can be picked: what is missing from them is
 * removed, and a removed one that is among them is back. A new row with the
 * name of one the list has, removed or not, is that one, so its counts go on,
 * and a form that is posted twice adds nothing the second time.
 */
export function parseCategories(
  text: string,
  current: readonly ErrorCategory[],
): { ok: true; list: ErrorCategory[] } | { ok: false; errors: CategoryErrors } {
  const refuse = (list: string) => ({ ok: false as const, errors: { list, rows: {} } });
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = null;
  }
  if (!Array.isArray(raw)) return refuse('The list did not arrive. Send it again.');
  if (raw.length > MAX_CATEGORIES) {
    return refuse(`A project has at most ${MAX_CATEGORIES} categories, one for each number key.`);
  }
  const byKey = new Map(current.map((c) => [c.key, c]));
  const rows: Record<number, string> = {};
  const active: ErrorCategory[] = [];
  const taken = new Set(byKey.keys());
  const posted = raw.map((value: unknown) => {
    const row = (typeof value === 'object' && value !== null ? value : {}) as Partial<CategoryRow>;
    return {
      key: typeof row.key === 'string' && row.key !== '' ? row.key : null,
      label: typeof row.label === 'string' ? row.label.trim().replace(/\s+/g, ' ') : '',
      needsNote: row.needsNote === true,
    };
  });
  const named = new Set(posted.flatMap((row) => row.key ?? []));
  for (const [i, row] of posted.entries()) {
    const twice = row.key !== null && posted.findIndex((other) => other.key === row.key) < i;
    if (twice || (row.key !== null && !byKey.has(row.key))) {
      return refuse('This list is out of date. Reload the page and try again.');
    }
    if (!row.label) {
      rows[i] = 'Give the category a name.';
      continue;
    }
    if (row.label.length > MAX_CATEGORY_LABEL) {
      rows[i] = `Keep the name under ${MAX_CATEGORY_LABEL} characters.`;
      continue;
    }
    if (posted.findIndex((other) => plain(other.label) === plain(row.label)) < i) {
      rows[i] = 'Another category has this name.';
      continue;
    }
    // the name of one that is not among the rows: a new row brings it back,
    // but two different categories never have one name
    const same = current.find((c) => plain(c.label) === plain(row.label) && !named.has(c.key));
    if (row.key !== null && same) {
      rows[i] = 'A removed category has this name. Bring that one back instead.';
      continue;
    }
    const key = row.key ?? same?.key ?? newKey(row.label, taken);
    taken.add(key);
    active.push({ key, label: row.label, ...(row.needsNote ? { needsNote: true } : {}) });
  }
  if (Object.keys(rows).length > 0) return { ok: false, errors: { rows } };
  const kept = new Set(active.map((c) => c.key));
  const removed = current.filter((c) => !kept.has(c.key)).map((c) => ({ ...c, removed: true }));
  if (active.length + removed.length > MAX_KEPT_CATEGORIES) {
    return refuse(
      `A project keeps at most ${MAX_KEPT_CATEGORIES} categories, the removed ones included. Bring one back instead of adding another.`,
    );
  }
  return { ok: true, list: [...active, ...removed] };
}

/** A list from a template file or a posted form, held against the rules of the editor. */
export function readCategoryList(
  value: unknown,
): { ok: true; value: ErrorCategory[] } | { ok: false; error: string } {
  if (!Array.isArray(value)) return { ok: false, error: 'must be a list or null' };
  const list = value as Array<Partial<ErrorCategory> | null>;
  if (!list.every((c) => typeof c?.key === 'string' && /^[a-z0-9_]{1,60}$/.test(c.key))) {
    return { ok: false, error: 'every category needs a key of small letters, digits and _' };
  }
  if (new Set(list.map((c) => c!.key)).size < list.length) {
    return { ok: false, error: 'two categories have the same key' };
  }
  const parsed = parseCategories(JSON.stringify(list), list as ErrorCategory[]);
  if (parsed.ok) return { ok: true, value: activeCategories(parsed.list) };
  const [first] = Object.entries(parsed.errors.rows);
  return {
    ok: false,
    error: parsed.errors.list ?? `category ${Number(first[0]) + 1}: ${first[1]}`,
  };
}

/** The list as one text, to tell whether two are the same. */
export function categoriesText(list: readonly ErrorCategory[]): string {
  return JSON.stringify(
    list.map((c) => [c.key, c.label, c.needsNote === true, c.removed === true]),
  );
}

/** What a save changed, by name, for the audit trail. */
export type CategoryChanges = {
  added?: string[];
  restored?: string[];
  removed?: string[];
  renamed?: Array<[string, string]>;
  /** now needs words next to it, or not any more */
  needsNote?: string[];
  needsNoNote?: string[];
  reordered?: true;
  required?: boolean;
};

export function categoryChanges(
  before: readonly ErrorCategory[],
  after: readonly ErrorCategory[],
): CategoryChanges {
  const old = new Map(before.map((c) => [c.key, c]));
  const names = (list: readonly ErrorCategory[]) => list.map((c) => c.label);
  const known = after.filter((c) => old.has(c.key));
  const both = known.filter((c) => !c.removed && !old.get(c.key)!.removed);
  const order = before.filter((c) => both.some((b) => b.key === c.key)).map((c) => c.key);
  const changes: Required<Omit<CategoryChanges, 'reordered' | 'required'>> = {
    added: names(after.filter((c) => !old.has(c.key))),
    restored: names(known.filter((c) => !c.removed && old.get(c.key)!.removed)),
    removed: names(known.filter((c) => c.removed && !old.get(c.key)!.removed)),
    renamed: known
      .filter((c) => c.label !== old.get(c.key)!.label)
      .map((c) => [old.get(c.key)!.label, c.label]),
    needsNote: names(known.filter((c) => c.needsNote && !old.get(c.key)!.needsNote)),
    needsNoNote: names(known.filter((c) => !c.needsNote && old.get(c.key)!.needsNote)),
  };
  return {
    ...Object.fromEntries(Object.entries(changes).filter(([, list]) => list.length > 0)),
    ...(both.some((c, i) => c.key !== order[i]) ? { reordered: true as const } : {}),
  };
}

/** The changes as the trail says them, after the name of who made them. */
export function describeCategoryChanges(detail: Record<string, unknown>): string {
  const names = (value: unknown) =>
    Array.isArray(value) ? value.map((name) => `“${String(name)}”`).join(', ') : '';
  const pairs = Array.isArray(detail.renamed)
    ? detail.renamed.filter((pair): pair is unknown[] => Array.isArray(pair) && pair.length === 2)
    : [];
  const parts = [
    names(detail.added) && `added ${names(detail.added)}`,
    names(detail.restored) && `brought back ${names(detail.restored)}`,
    names(detail.removed) && `removed ${names(detail.removed)}`,
    pairs.length > 0 &&
      `renamed ${pairs.map(([from, to]) => `“${String(from)}” to “${String(to)}”`).join(', ')}`,
    names(detail.needsNote) && `made ${names(detail.needsNote)} need words`,
    names(detail.needsNoNote) && `let ${names(detail.needsNoNote)} stand without words`,
    detail.reordered === true && 'changed the order',
    detail.required === true && 'required one on work that is sent back or fixed',
    detail.required === false && 'made picking one optional',
  ].filter(Boolean);
  return `changed the categories for what was wrong${parts.length ? `: ${parts.join('; ')}` : ''}`;
}

// ---------- picking ----------

/**
 * One category on a review, as `Review.categories` stores them: a list of
 * objects and not of keys, so that a pick can say more about itself later,
 * for example that the language model check proposed it.
 */
export type PickedCategory = { category: string };

/**
 * Reads the categories a reviewer picked for work they send back, fix or would
 * have sent back. An approval has none, whatever was ticked before it: it says
 * that nothing was wrong. A category that was removed while the page was open
 * still counts. `feedback` is what was written next to them.
 */
export function parsePicked(
  form: FormData,
  options: {
    decision: 'APPROVE' | 'SEND_BACK' | 'FIX';
    feedback: string;
    list: readonly ErrorCategory[];
    required: boolean;
  },
): { ok: true; picked: PickedCategory[] } | { ok: false; error: string } {
  const { decision, feedback, list, required } = options;
  if (decision === 'APPROVE') return { ok: true, picked: [] };
  const keys = [...new Set(form.getAll('category').map(String))];
  const found = list.filter((c) => keys.includes(c.key));
  if (found.length < keys.length) {
    return { ok: false, error: 'A category is not one of this project. Reload the page.' };
  }
  if (required && found.length === 0 && activeCategories(list).length > 0) {
    return { ok: false, error: 'Pick at least one category that says what was wrong.' };
  }
  const wordless = found.find((c) => c.needsNote);
  if (wordless && !feedback) {
    return { ok: false, error: `“${wordless.label}” needs feedback that says what is wrong.` };
  }
  return { ok: true, picked: found.map((c) => ({ category: c.key })) };
}

/** The keys stored on a review, read back without trusting them. */
export function readPicked(stored: unknown): string[] {
  if (!Array.isArray(stored)) return [];
  const keys = stored.flatMap((raw: unknown) => {
    const key = (raw as { category?: unknown } | null)?.category;
    return typeof key === 'string' ? [key] : [];
  });
  return [...new Set(keys)];
}

/** The names of what was picked on a review, for a page that shows its feedback. */
export function pickedLabels(stored: unknown, list: readonly ErrorCategory[]): string[] {
  return readPicked(stored).map(labelsIn(list));
}

/** Like `pickedLabels`, with nothing for a decision that a dispute overturned. */
export function shownCategories(
  review: { categories: unknown; overturnedAt: Date | null } | null | undefined,
  list: readonly ErrorCategory[],
): string[] {
  return !review || review.overturnedAt ? [] : pickedLabels(review.categories, list);
}

// ---------- counting ----------

/** How many weeks the quality page looks back. */
export const CATEGORY_WEEKS = 12;

/** One category, person and week, with how often it was picked. */
export type CategoryCount = {
  userId: string;
  name: string;
  /** the Monday (UTC) of the week of the decision, as YYYY-MM-DD */
  week: string;
  category: string;
  count: number;
};

export type CategoryTable = {
  columns: Array<{ key: string; label: string; removed: boolean }>;
  annotators: Array<{ userId: string; name: string; counts: number[]; total: number }>;
  weeks: Array<{ week: string; counts: number[]; total: number }>;
};

/** The Monday of the week of a date, in UTC, as YYYY-MM-DD. */
export function weekOf(date: Date): string {
  const day = (date.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - day))
    .toISOString()
    .slice(0, 10);
}

/**
 * The two tables of the quality page. Columns are the categories that were
 * picked at least once, in the order of the list and removed ones after it.
 * The weeks are the last ones up to `now`, from the first with a count, and
 * the empty ones between them are rows too.
 */
export function categoryTable(
  counts: readonly CategoryCount[],
  list: readonly ErrorCategory[],
  now: Date,
): CategoryTable {
  const used = new Set(counts.map((c) => c.category));
  const unknown = [...used].filter((key) => !list.some((c) => c.key === key)).sort();
  const labelOf = labelsIn(list);
  const columns = [
    ...activeCategories(list),
    ...list.filter((c) => c.removed),
    ...unknown.map((key) => ({ key, label: labelOf(key), removed: true })),
  ]
    .filter((c) => used.has(c.key))
    .map((c) => ({ key: c.key, label: c.label, removed: c.removed === true }));
  const row = (mine: readonly CategoryCount[]) => {
    const perColumn = columns.map(({ key }) =>
      mine.reduce((sum, c) => sum + (c.category === key ? c.count : 0), 0),
    );
    return { counts: perColumn, total: perColumn.reduce((sum, n) => sum + n, 0) };
  };
  const people = new Map(counts.map((c) => [c.userId, c.name]));
  const monday = Date.parse(`${weekOf(now)}T00:00:00Z`);
  const weeks = Array.from({ length: CATEGORY_WEEKS }, (_, i) =>
    weekOf(new Date(monday - (CATEGORY_WEEKS - 1 - i) * 7 * 24 * 60 * 60_000)),
  );
  const first = weeks.findIndex((week) => counts.some((c) => c.week === week));
  return {
    columns,
    annotators: [...people]
      .map(([userId, name]) => ({
        userId,
        name,
        ...row(counts.filter((c) => c.userId === userId)),
      }))
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)),
    weeks:
      first < 0
        ? []
        : weeks
            .slice(first)
            .map((week) => ({ week, ...row(counts.filter((c) => c.week === week)) })),
  };
}

/** One annotator's counts in one cell of the CSV: `Something was missed: 4 | …`. */
export function countsText(table: CategoryTable, userId: string): string {
  const mine = table.annotators.find((a) => a.userId === userId);
  if (!mine) return '';
  return table.columns
    .map(({ label }, i) => (mine.counts[i] > 0 ? `${label}: ${mine.counts[i]}` : ''))
    .filter(Boolean)
    .join(' | ');
}
