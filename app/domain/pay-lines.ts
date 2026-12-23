import { formatCents, parseMoney, type PayoutLine, type ProjectPayout } from './payouts';

/**
 * What somebody is paid besides their work: the pay for reviews, the pay for
 * practice where a project has it, and amounts an admin added or took off
 * (`PayLine`). A pay line is made once and never changed; another line puts it
 * right. See docs/architecture.md, "Pay lines".
 */

/** What one line can be, either way. A typing mistake should not become a year's pay. */
export const MAX_LINE_CENTS = 10_000_000;
export const MAX_LINE_REASON = 500;
/** How far back a line can be dated: a quarter that has not been closed yet. */
export const MAX_BACKDATE_DAYS = 92;

export type PayLineInput = {
  userId: string;
  /** below zero takes off */
  amountCents: number;
  reason: string;
  projectId: string | null;
  /** YYYY-MM-DD in UTC, the day it is meant for */
  day: string;
  /** from the form: the same form posted twice makes one line */
  requestKey: string;
};

export type PayLineErrors = Partial<
  Record<'userId' | 'direction' | 'amount' | 'reason' | 'day', string>
>;

const DAY_MS = 24 * 3600_000;

/** A real day as YYYY-MM-DD, or null. */
function readDay(raw: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const date = new Date(`${raw}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw ? null : raw;
}

/**
 * Reads the form of a pay line. The amount is typed without a sign and the
 * form asks whether it adds or takes off, so that a forgotten minus cannot
 * turn a correction into a bonus.
 */
export function parsePayLine(
  form: FormData,
  today: string,
): { ok: true; value: PayLineInput } | { ok: false; errors: PayLineErrors } {
  const text = (name: string) => String(form.get(name) ?? '').trim();
  const errors: PayLineErrors = {};
  const userId = text('userId');
  if (!userId) errors.userId = 'Choose whose pay it is';

  const direction = text('direction');
  if (direction !== 'add' && direction !== 'take') {
    errors.direction = 'Say whether it adds to the pay or takes off';
  }
  const cents = parseMoney(text('amount').replace(/,/g, ''));
  if (cents === null || cents === 0) {
    errors.amount = 'Enter an amount above zero, like 12.50, without a sign';
  } else if (cents > MAX_LINE_CENTS) {
    errors.amount = `One line can be ${formatCents(MAX_LINE_CENTS)} at most`;
  }

  const reason = text('reason').replace(/\s+/g, ' ');
  if (!reason) errors.reason = 'Say why: the person reads it on their earnings page';
  else if (reason.length > MAX_LINE_REASON) {
    errors.reason = `Keep the reason under ${MAX_LINE_REASON} characters`;
  }

  const day = text('day') === '' ? today : readDay(text('day'));
  if (day === null) errors.day = 'Enter a day like 2027-03-31';
  else if (day > today) errors.day = 'A line cannot count in the future';
  else if (Date.parse(today) - Date.parse(day) > MAX_BACKDATE_DAYS * DAY_MS) {
    errors.day = `A line can go back ${MAX_BACKDATE_DAYS} days at most`;
  }

  if (Object.keys(errors).length > 0 || day === null || cents === null) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    value: {
      userId,
      amountCents: direction === 'take' ? -cents : cents,
      reason,
      projectId: text('projectId') || null,
      day,
      requestKey: text('requestKey'),
    },
  };
}

/** The moment a line for `day` counts from: now for today, noon UTC for a day before. */
export function momentOf(day: string, now: Date): Date {
  return day === now.toISOString().slice(0, 10) ? now : new Date(`${day}T12:00:00Z`);
}

/** Whether a line needs a second admin. The limit itself does not; null is no limit. */
export function needsSecondAdmin(amountCents: number, limitCents: number | null): boolean {
  return limitCents !== null && Math.abs(amountCents) > limitCents;
}

/** Who of the admins may approve or decline a line: not its maker, and not who it is for. */
export function approversOf<A extends { userId: string }>(
  admins: readonly A[],
  line: { madeById: string; userId: string },
): A[] {
  return admins.filter((a) => a.userId !== line.madeById && a.userId !== line.userId);
}

export type LineRefusal =
  | 'own'
  | 'person'
  | 'project'
  | 'nobody'
  | 'form_used'
  | 'not_admin'
  | 'not_waiting'
  | 'own_decision'
  | 'not_maker'
  | 'not_found';

export const LINE_REFUSALS: Record<LineRefusal, string> = {
  own: 'Nobody makes a line for their own pay. Another admin has to make this one.',
  person: 'This person is not part of the organisation and was never paid by it.',
  project: 'This project is not part of the organisation.',
  nobody:
    'This amount needs a second admin, and there is no other admin who may approve it: it cannot be you, and it cannot be the person it is for. Make someone else an admin, or raise the amount from which a second admin is needed. Both are in the audit trail. Nothing was saved.',
  form_used:
    'This form has already made a line, with other values. Look at the list below, and reload the page to make another one.',
  not_admin: 'Only admins make and decide on pay lines.',
  not_waiting: 'This line was decided or withdrawn in the meantime. Nothing was changed.',
  own_decision:
    'A second admin has to decide on this line: not the one who made it, and not the person it is for.',
  not_maker: 'Only the admin who made a line can withdraw it.',
  not_found: 'This line does not exist.',
};

/** The form for the amount from which a second admin is needed. Empty is never. */
export function parseLineLimit(
  raw: unknown,
): { ok: true; value: number | null } | { ok: false; error: string } {
  const text = String(raw ?? '')
    .trim()
    .replace(/,/g, '');
  if (text === '') return { ok: true, value: null };
  const cents = parseMoney(text);
  if (cents === null) {
    return { ok: false, error: 'Enter an amount like 100 or 100.00, or leave it empty' };
  }
  // no line is larger, so more would only look like a rule
  if (cents > MAX_LINE_CENTS) {
    return { ok: false, error: `No line is over ${formatCents(MAX_LINE_CENTS)}` };
  }
  return { ok: true, value: cents };
}

export const MAX_REVIEW_RATE_CENTS = 100_000;

/**
 * The project's rate for a review decision. Empty and 0 are both "reviews are
 * not paid". `undefined` is a form without the field, which changes nothing.
 */
export function parseReviewRate(
  raw: unknown,
): { ok: true; value: number | null | undefined } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: true, value: undefined };
  const text = String(raw).trim();
  if (text === '') return { ok: true, value: null };
  const cents = parseMoney(text);
  if (cents === null) {
    return { ok: false, error: 'Enter an amount like 0.05, or leave it empty' };
  }
  if (cents > MAX_REVIEW_RATE_CENTS) {
    return {
      ok: false,
      error: `A decision can pay ${formatCents(MAX_REVIEW_RATE_CENTS)} at most`,
    };
  }
  return { ok: true, value: cents === 0 ? null : cents };
}

/**
 * An amount in somebody's pay that is not work. A total below zero makes a
 * pair: `carried_out` in the run that came out below zero, which brings it to
 * nothing, and `carried_in` in the period after it, which takes it off there.
 */
export type PayEntry = {
  id: string;
  kind: 'line' | 'carried_in' | 'carried_out';
  userId: string;
  name: string;
  email: string;
  amountCents: number;
  reason: string;
  projectId: string | null;
  projectName: string | null;
  /** the day it counts on */
  day: string;
  /** who made a line; null for what a run carried over */
  madeBy: string | null;
  /** the closed run it is in */
  runId: string | null;
};

/** One person's pay for a period: their work as before, and what is new next to it. */
export type PayStatement = PayoutLine & {
  /** pay for reviews; `tasks` of a block is the number of decisions */
  reviews: ProjectPayout[];
  decisions: number;
  reviewCents: number;
  /** pay for practice; `tasks` of a block is the number of first tries */
  practice: ProjectPayout[];
  practised: number;
  practiceCents: number;
  entries: PayEntry[];
  entryCents: number;
  /** all of it together; can be below zero */
  balanceCents: number;
};

/** What is paid of a balance: nothing when it is below zero. */
export function paidOf(balanceCents: number): number {
  return Math.max(0, balanceCents);
}

/** What a balance carries over into the next period: what is below zero, else nothing. */
export function carriedOf(balanceCents: number): number {
  return Math.min(0, balanceCents);
}

/**
 * Puts together what a period holds for each person. `work`, `reviews` and
 * `practice` come from `computePayouts`, which prices them and does all the
 * rounding; here whole cents are only added up.
 */
export function payStatements(
  work: readonly PayoutLine[],
  reviews: readonly PayoutLine[],
  entries: readonly PayEntry[],
  practice: readonly PayoutLine[] = [],
): PayStatement[] {
  const statements = new Map<string, PayStatement>();
  const of = (person: { userId: string; name: string; email: string }) => {
    const known = statements.get(person.userId);
    if (known) return known;
    const { userId, name, email } = person;
    const empty: PayStatement = {
      ...{ userId, name, email, tasks: 0, seconds: 0, amountCents: 0, projects: [] },
      ...{ reviews: [], decisions: 0, reviewCents: 0, entries: [], entryCents: 0, balanceCents: 0 },
      ...{ practice: [], practised: 0, practiceCents: 0 },
    };
    statements.set(userId, empty);
    return empty;
  };
  for (const line of work) Object.assign(of(line), line);
  for (const line of reviews) {
    const statement = of(line);
    statement.reviews = line.projects;
    statement.decisions = line.tasks;
    statement.reviewCents = line.amountCents;
  }
  for (const line of practice) {
    const statement = of(line);
    statement.practice = line.projects;
    statement.practised = line.tasks;
    statement.practiceCents = line.amountCents;
  }
  for (const entry of entries) {
    const statement = of(entry);
    statement.entries.push(entry);
    statement.entryCents += entry.amountCents;
  }
  const all = [...statements.values()];
  for (const s of all) {
    s.balanceCents = s.amountCents + s.reviewCents + s.practiceCents + s.entryCents;
    s.entries.sort((a, b) => a.day.localeCompare(b.day) || a.id.localeCompare(b.id));
  }
  return all.sort((a, b) => a.name.localeCompare(b.name));
}

/** What a period pays in all: nobody's minus is taken off what others get. */
export function totalPaid(statements: readonly PayStatement[]): number {
  return statements.reduce((sum, s) => sum + paidOf(s.balanceCents), 0);
}

/** What a period carries over in all, at or below zero. */
export function totalCarried(statements: readonly PayStatement[]): number {
  return statements.reduce((sum, s) => sum + carriedOf(s.balanceCents), 0);
}
