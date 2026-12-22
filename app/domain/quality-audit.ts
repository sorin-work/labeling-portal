/**
 * Quality audits: a random sample of accepted work that people who had no
 * hand in it look at, to say how good the work is. Everything here is pure:
 * the draw, who may audit what, the form, and what the results can say.
 *
 * Not the audit trail (`domain/activity.ts`, `/audit`), which records what
 * people did in the app.
 */
import { categoriesFor, type ErrorCategory } from './error-categories';
import { sameAnswer } from './gold';
import { isAccepted } from './outcome';
import type { SchemaKind } from './task-schema';

export const DEFAULT_SAMPLE = 50;
/** An audit is loaded and counted in one go, and nobody looks at more by hand. */
export const MAX_SAMPLE = 500;
export const MAX_AUDIT_NAME = 120;

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

// ---------- the draw ----------

/** Four 32-bit numbers out of a text (cyrb128), to start the generator from. */
function seedState(seed: string): [number, number, number, number] {
  let a = 1779033703;
  let b = 3144134277;
  let c = 1013904242;
  let d = 2773480762;
  for (let i = 0; i < seed.length; i++) {
    const k = seed.charCodeAt(i);
    a = b ^ Math.imul(a ^ k, 597399067);
    b = c ^ Math.imul(b ^ k, 2869860233);
    c = d ^ Math.imul(c ^ k, 951274213);
    d = a ^ Math.imul(d ^ k, 2716044179);
  }
  a = Math.imul(c ^ (a >>> 18), 597399067);
  b = Math.imul(d ^ (b >>> 22), 2869860233);
  c = Math.imul(a ^ (c >>> 17), 951274213);
  d = Math.imul(b ^ (d >>> 19), 2716044179);
  a ^= b ^ c ^ d;
  return [a >>> 0, (b ^ a) >>> 0, (c ^ a) >>> 0, (d ^ a) >>> 0];
}

/** The generator sfc32: the same seed gives the same 32-bit numbers on every machine. */
function generator(seed: string): () => number {
  let [a, b, c, d] = seedState(seed);
  const next = () => {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return t >>> 0;
  };
  // the first numbers still show the seed
  for (let i = 0; i < 12; i++) next();
  return next;
}

/** A whole number from 0 up to and not including `n`, each equally likely. */
function below(next: () => number, n: number): number {
  const limit = Math.floor(2 ** 32 / n) * n;
  let value = next();
  // the few numbers at the top would favour the low results
  while (value >= limit) value = next();
  return value % n;
}

/**
 * Draws `size` of the ids at random, each set equally likely, in a random
 * order. A function of the seed and the ids alone: they are sorted first, so
 * the order they came in does not matter, and the same draw can be made again
 * for as long as the pool is known. A pool smaller than `size` is drawn whole.
 */
export function drawSample(ids: readonly string[], size: number, seed: string): string[] {
  const pool = [...new Set(ids)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const next = generator(seed);
  const count = Math.min(Math.max(0, Math.floor(size)), pool.length);
  for (let i = 0; i < count; i++) {
    const j = i + below(next, pool.length - i);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

// ---------- what it draws from ----------

/** What an audit draws from. Every part is optional and they narrow each other down. */
export type AuditScope = {
  batchId: string | null;
  annotatorId: string | null;
  /** the reviewer whose decision accepted the work */
  reviewerId: string | null;
  /** UTC days on which the work was accepted, both included */
  from: string | null;
  to: string | null;
};

/** The scope as stored: the names are kept as they were at the draw. */
export type StoredScope = AuditScope & {
  batchName?: string | null;
  annotatorName?: string | null;
  reviewerName?: string | null;
};

/** "accepted work by Ben, accepted by Rafael, in the batch “May”, from 1 May to 31 May". */
export function describeScope(scope: StoredScope): string {
  const parts = ['All accepted work'];
  if (scope.annotatorId) parts.push(`by ${scope.annotatorName ?? 'one annotator'}`);
  if (scope.batchId) parts.push(`in the batch “${scope.batchName ?? 'one batch'}”`);
  if (scope.reviewerId) parts.push(`that ${scope.reviewerName ?? 'one reviewer'} accepted`);
  if (scope.from && scope.to) parts.push(`accepted from ${scope.from} to ${scope.to}`);
  else if (scope.from) parts.push(`accepted since ${scope.from}`);
  else if (scope.to) parts.push(`accepted up to ${scope.to}`);
  const [first, ...rest] = parts;
  return rest.length ? `${first} ${rest.join(', ')}` : `${first} in the project`;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function day(raw: unknown): string | null | undefined {
  const text = String(raw ?? '').trim();
  if (text === '') return null;
  const date = new Date(`${text}T00:00:00Z`);
  if (!DAY.test(text) || Number.isNaN(date.getTime())) return undefined;
  return date.toISOString().slice(0, 10) === text ? text : undefined;
}

type Fields = { get(name: string): unknown };

/** Reads the filters, from the form or from the address of the form page. */
export function parseScope(fields: Fields): Parsed<AuditScope> {
  const id = (name: string) => String(fields.get(name) ?? '').trim() || null;
  const from = day(fields.get('from'));
  const to = day(fields.get('to'));
  if (from === undefined || to === undefined) {
    return { ok: false, error: 'Give the dates as days, like 2026-05-31, or leave them empty.' };
  }
  if (from && to && from > to) {
    return { ok: false, error: 'The first day is after the last one.' };
  }
  return {
    ok: true,
    value: {
      batchId: id('batch'),
      annotatorId: id('annotator'),
      reviewerId: id('reviewer'),
      from,
      to,
    },
  };
}

export type AuditForm = {
  name: string;
  size: number;
  scope: AuditScope;
  /** made by the form page; the same form posted twice carries the same one */
  requestKey: string;
  /** reviewers to ask */
  auditorIds: string[];
};

export function parseAuditForm(form: FormData): Parsed<AuditForm> {
  const name = String(form.get('name') ?? '').trim();
  if (!name) return { ok: false, error: 'Give the audit a name.' };
  if (name.length > MAX_AUDIT_NAME) {
    return { ok: false, error: `Keep the name under ${MAX_AUDIT_NAME} characters.` };
  }
  const size = Number(String(form.get('size') ?? '').trim() || Number.NaN);
  if (!Number.isInteger(size) || size < 1 || size > MAX_SAMPLE) {
    return { ok: false, error: `The sample must be a whole number from 1 to ${MAX_SAMPLE}.` };
  }
  const requestKey = String(form.get('requestKey') ?? '').trim();
  if (!requestKey || requestKey.length > 64) {
    return { ok: false, error: 'This form is out of date. Reload the page and try again.' };
  }
  const scope = parseScope(form);
  if (!scope.ok) return scope;
  const auditorIds = [...new Set(form.getAll('auditor').map(String).filter(Boolean))];
  return { ok: true, value: { name, size, scope: scope.value, requestKey, auditorIds } };
}

// ---------- who may audit an item ----------

/** What someone had to do with a piece of work, which keeps them from auditing it. */
export type Hand = 'annotated' | 'reviewed' | 'adjudicated' | 'settled';

export const HAND_REFUSALS: Record<Hand, string> = {
  annotated: 'You answered this task yourself, so someone else has to audit it.',
  reviewed: 'You reviewed this work, so someone else has to audit it.',
  adjudicated: 'You settled this task in adjudication, so someone else has to audit it.',
  settled: 'You settled a dispute about this work, so someone else has to audit it.',
};

/** For each item, everyone who had a hand in it. */
export type Hands = ReadonlyMap<string, ReadonlyMap<string, Hand>>;

/** The open items that none of these people may audit. */
export function nobodyMayAudit(
  openItemIds: readonly string[],
  hands: Hands,
  auditorIds: readonly string[],
): string[] {
  return openItemIds.filter((id) => auditorIds.every((person) => hands.get(id)?.has(person)));
}

/** An item as far as finding the next one needs it, in the drawn order. */
export type AuditSlot = { id: string; audited: boolean; barred: boolean };

/** The next item after `index` that is open and this person may audit, going round once. */
export function nextToAudit<S extends AuditSlot>(slots: readonly S[], index: number): S | null {
  for (let step = 1; step <= slots.length; step++) {
    const slot = slots[(index + step + slots.length) % slots.length];
    if (!slot.audited && !slot.barred) return slot;
  }
  return null;
}

/**
 * Where a person starts: at a place of their own in the drawn order, so two
 * auditors who begin together are not on the same item, and everyone goes on
 * from there. Which items get looked at first does not matter, since the
 * order is random already.
 */
export function startIndex(userId: string, count: number): number {
  if (count === 0) return -1;
  return below(generator(userId), count) - 1;
}

// ---------- the auditor's form ----------

export type Verdict = 'RIGHT' | 'WRONG';
export const VERDICTS: Record<Verdict, string> = { RIGHT: 'Right', WRONG: 'Wrong' };

export const SEVERITIES = ['MINOR', 'MAJOR', 'CRITICAL'] as const;
export type Severity = (typeof SEVERITIES)[number];
export const SEVERITY_LABELS: Record<Severity, string> = {
  MINOR: 'Minor',
  MAJOR: 'Major',
  CRITICAL: 'Critical',
};
export const SEVERITY_HINTS: Record<Severity, string> = {
  MINOR: 'could be better, does no harm',
  MAJOR: 'the answer is not usable as it is',
  CRITICAL: 'does harm if it is used',
};

export type Finding = { category: string; severity: Severity; note: string };

export const MAX_FINDINGS = 20;
export const MAX_FINDING_NOTE = 500;
export const MAX_AUDIT_NOTE = 2000;

export type AuditRecord = { verdict: Verdict; findings: Finding[]; note: string };
export type AuditEntry = AuditRecord & { revision: number };

const isSeverity = (value: string): value is Severity =>
  (SEVERITIES as readonly string[]).includes(value);

/**
 * Reads what an auditor recorded. "Wrong" needs a finding that says what is
 * wrong, or nobody can count it. "Right" can carry minor findings only:
 * anything worse is an error, and calls for the other verdict.
 */
export function parseAuditEntry(
  form: FormData,
  kind: SchemaKind,
  /** the audit's own list */
  categories: readonly ErrorCategory[] = categoriesFor(kind),
): Parsed<AuditEntry> {
  const verdict = String(form.get('verdict') ?? '');
  if (verdict !== 'RIGHT' && verdict !== 'WRONG') {
    return { ok: false, error: 'Say whether the answer is right or wrong.' };
  }
  const revision = Number(String(form.get('revision') ?? '').trim() || Number.NaN);
  if (!Number.isInteger(revision) || revision < 0) {
    return { ok: false, error: 'This form is out of date. Reload the page and try again.' };
  }
  const keys = form.getAll('findingCategory').map(String);
  const severities = form.getAll('findingSeverity').map(String);
  const notes = form.getAll('findingNote').map((n) => String(n).trim());
  if (keys.length !== severities.length || keys.length !== notes.length) {
    return { ok: false, error: 'The findings did not arrive complete. Send them again.' };
  }
  if (keys.length > MAX_FINDINGS) {
    return { ok: false, error: `Record at most ${MAX_FINDINGS} findings for one item.` };
  }
  const findings: Finding[] = [];
  for (const [i, key] of keys.entries()) {
    const category = categories.find((c) => c.key === key);
    const severity = severities[i];
    if (!category) return { ok: false, error: `Finding ${i + 1}: choose a category.` };
    if (!isSeverity(severity)) return { ok: false, error: `Finding ${i + 1}: choose a severity.` };
    if (notes[i].length > MAX_FINDING_NOTE) {
      return {
        ok: false,
        error: `Finding ${i + 1}: keep the note under ${MAX_FINDING_NOTE} characters.`,
      };
    }
    if (category.needsNote && !notes[i]) {
      return { ok: false, error: `Finding ${i + 1}: say in the note what is wrong.` };
    }
    findings.push({ category: key, severity, note: notes[i] });
  }
  if (verdict === 'WRONG' && findings.length === 0) {
    return { ok: false, error: 'Add at least one finding that says what is wrong.' };
  }
  if (verdict === 'RIGHT' && findings.some((f) => f.severity !== 'MINOR')) {
    return {
      ok: false,
      error: 'A right answer can only have minor findings. Change the severity, or the verdict.',
    };
  }
  const note = String(form.get('note') ?? '').trim();
  if (note.length > MAX_AUDIT_NOTE) {
    return { ok: false, error: `Keep the note under ${MAX_AUDIT_NOTE} characters.` };
  }
  return { ok: true, value: { verdict, findings, note, revision } };
}

/** Findings as stored, read back without trusting them. */
export function readFindings(value: unknown): Finding[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw: unknown) => {
    if (typeof raw !== 'object' || raw === null) return [];
    const f = raw as Record<string, unknown>;
    if (typeof f.category !== 'string') return [];
    const severity = String(f.severity);
    return [
      {
        category: f.category,
        severity: isSeverity(severity) ? severity : 'MINOR',
        note: typeof f.note === 'string' ? f.note : '',
      },
    ];
  });
}

export function worstSeverity(findings: readonly Finding[]): Severity | null {
  return [...SEVERITIES].reverse().find((s) => findings.some((f) => f.severity === s)) ?? null;
}

// ---------- the work after the draw ----------

/**
 * What is different about the work since it was drawn. An audit is about the
 * answer as it stood at the draw: that is what the page shows, what the
 * findings are about and what the results count, whatever happens to the work
 * later. This only says that something did.
 */
export function changesSinceDraw(
  drawn: { answer: unknown; drawnAt: Date },
  now: {
    answer: unknown;
    reviewStatus: string | null;
    openDispute: boolean;
    adjudicatedAt: Date | null;
  },
): string[] {
  const changes: string[] = [];
  if (!isAccepted(now.reviewStatus as Parameters<typeof isAccepted>[0])) {
    changes.push('The work is not accepted any more: it went back to the annotator.');
  }
  if (!sameAnswer(drawn.answer, now.answer)) {
    changes.push('The answer that counts now is a different one.');
  }
  if (now.openDispute) changes.push('The annotator disputes a decision on it.');
  if (now.adjudicatedAt && now.adjudicatedAt > drawn.drawnAt) {
    changes.push('The task was settled in adjudication.');
  }
  return changes;
}

// ---------- the results ----------

/** z for 95%. */
const Z = 1.959963984540054;

export type Interval = { low: number; high: number };

/**
 * The Wilson score interval for a share: with `n` items looked at and `wrong`
 * of them wrong, where the true error rate lies in 95 of 100 samples like
 * this one. Unlike the textbook "plus or minus" it holds for small samples
 * and for rates near 0: none wrong of 20 still allows for up to 16%.
 */
export function wilson(wrong: number, n: number): Interval | null {
  if (n <= 0) return null;
  const p = wrong / n;
  const z2 = Z * Z;
  const middle = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (Z / (1 + z2 / n)) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return {
    low: wrong === 0 ? 0 : Math.max(0, middle - half),
    high: wrong === n ? 1 : Math.min(1, middle + half),
  };
}

/** Under this many audited items a rate says next to nothing, and none is shown. */
export const MIN_FOR_RATE = 20;

export type AuditedItem = {
  annotator: { id: string; name: string };
  /** null: no reviewer's decision had accepted the work */
  reviewer: { id: string; name: string } | null;
  verdict: Verdict | null;
  findings: Finding[];
};

export type GroupResult = {
  id: string;
  name: string;
  drawn: number;
  audited: number;
  wrong: number;
  /** null while nothing is audited */
  rate: number | null;
  interval: Interval | null;
  /** too few items for the rate to say anything about this group */
  few: boolean;
};

export type CategoryResult = {
  category: string;
  /** items with at least one finding of the category; an item can be in several */
  items: number;
  bySeverity: Record<Severity, number>;
};

export type AuditResults = Omit<GroupResult, 'id' | 'name'> & {
  /**
   * everything that matched was drawn and looked at, so the rate is the rate
   * and there is no sample to be unsure about
   */
  census: boolean;
  categories: CategoryResult[];
  annotators: GroupResult[];
  reviewers: GroupResult[];
};

export const NO_REVIEWER = 'No reviewer decided';

function count(items: readonly AuditedItem[]) {
  const audited = items.filter((i) => i.verdict !== null).length;
  const wrong = items.filter((i) => i.verdict === 'WRONG').length;
  return {
    drawn: items.length,
    audited,
    wrong,
    rate: audited > 0 ? wrong / audited : null,
    interval: wilson(wrong, audited),
    few: audited < MIN_FOR_RATE,
  };
}

function groups(
  items: readonly AuditedItem[],
  of: (item: AuditedItem) => { id: string; name: string },
): GroupResult[] {
  const byId = new Map<string, { name: string; items: AuditedItem[] }>();
  for (const item of items) {
    const { id, name } = of(item);
    const group = byId.get(id) ?? { name, items: [] };
    group.items.push(item);
    byId.set(id, group);
  }
  // by how much there is to go on, never by the rate: a ranking of small
  // samples is mostly a ranking of luck
  return [...byId.entries()]
    .map(([id, g]) => ({ id, name: g.name, ...count(g.items) }))
    .sort((a, b) => b.audited - a.audited || b.drawn - a.drawn || a.name.localeCompare(b.name));
}

/**
 * The results of an audit, over the items that were audited. `population` is
 * how many submissions the sample was drawn from.
 */
export function auditResults(items: readonly AuditedItem[], population: number): AuditResults {
  const total = count(items);
  const categories = new Map<string, CategoryResult>();
  for (const item of items) {
    if (item.verdict === null) continue;
    const seen = new Set<string>();
    for (const finding of item.findings) {
      const row = categories.get(finding.category) ?? {
        category: finding.category,
        items: 0,
        bySeverity: { MINOR: 0, MAJOR: 0, CRITICAL: 0 },
      };
      if (!seen.has(finding.category)) row.items += 1;
      seen.add(finding.category);
      row.bySeverity[finding.severity] += 1;
      categories.set(finding.category, row);
    }
  }
  return {
    ...total,
    census: total.audited > 0 && total.audited >= population,
    categories: [...categories.values()].sort(
      (a, b) => b.items - a.items || a.category.localeCompare(b.category),
    ),
    annotators: groups(items, (i) => i.annotator),
    reviewers: groups(items, (i) => i.reviewer ?? { id: '', name: NO_REVIEWER }),
  };
}

/** A share as a percentage; one decimal under 10%, where it matters. */
export function percent(share: number): string {
  const value = share * 100;
  const text = value > 0 && value < 10 ? value.toFixed(1) : String(Math.round(value));
  return `${text.replace(/\.0$/, '')}%`;
}

export function describeInterval({ low, high }: Interval): string {
  return `${percent(low)} to ${percent(high)}`;
}

/**
 * How to read the results: what the sample can say, and what it cannot. Shown
 * next to the numbers, so nobody takes a rate from nine items for a fact.
 */
export function readingNotes(
  results: Pick<AuditResults, 'drawn' | 'audited' | 'interval' | 'census'>,
  audit: { population: number; closed: boolean },
): string[] {
  const { drawn, audited, interval, census } = results;
  if (audited === 0 || !interval) return [];
  const notes = [
    census
      ? 'Everything that matched was audited, so this is the error rate of that work and not an estimate.'
      : `If all ${audit.population} submissions that matched were audited, the error rate would most likely be between ${describeInterval(interval).replace(' to ', ' and ')} (95% confidence, Wilson interval).`,
  ];
  if (audited < drawn) {
    notes.push(
      `${drawn - audited} of the ${drawn} drawn items ${audit.closed ? 'were never' : 'are not yet'} audited. If those are the harder ones, the rate shown is too low.`,
    );
  }
  notes.push(
    'Each item is one submission as it stood when it was drawn, judged by one auditor. It is not the merged result of a task with several annotators.',
    'It says nothing about other work: what did not match, gold tasks, disputed work, or work accepted since the draw.',
  );
  return notes;
}

/** What a sample of `size` would tell if one in ten were wrong, for the form. */
export function expectedInterval(size: number): Interval | null {
  if (!Number.isInteger(size) || size < 1) return null;
  return wilson(Math.round(size / 10), size);
}

// ---------- the CSV ----------

/** All findings of an item in one cell. */
export function findingsText(findings: readonly Finding[], label: (key: string) => string): string {
  return findings
    .map(
      (f) =>
        `${label(f.category)} (${SEVERITY_LABELS[f.severity].toLowerCase()})${f.note ? `: ${f.note}` : ''}`,
    )
    .join(' | ');
}

/** "Quality audit: May!" as part of a file name. */
export function auditFileName(name: string): string {
  const slug = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `quality-audit-${slug || 'results'}.csv`;
}
