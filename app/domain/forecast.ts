/**
 * When a project will be done, as a range of days, or why nobody can say yet.
 *
 * The unit is one answer, not one task: a task with an overlap of 3 is three
 * answers of work, and an extra annotator is one more. Two stages have to
 * finish, handing answers in and accepting them, and each has its own pace.
 * The later of the two decides.
 *
 * The pace comes from the last 14 full UTC days. The early end keeps up the
 * best seven days in a row of those, the late end the slowest seven, and both
 * get some room (`MARGIN`) so that a steady project still gets a range.
 *
 * What it does with days that are not like the others:
 *
 * - A day without work counts, as a day with nothing done.
 * - A stretch of seven days holds one weekend whatever day it starts on, so
 *   weekends slow the pace the way they really do. Weekdays on which nothing
 *   was done in either week are days off, and no end falls on one.
 * - A day on which the project was paused from start to end is left out, and
 *   the days before it take its place, up to `HISTORY_DAYS` back.
 * - Today is not over, so it is not in the pace. The early end may use it.
 * - Work that was sent back is still to be accepted, so it is in what is left.
 *   It slows the pace of accepting; handed in again, it counts on that day.
 * - Extra annotators that tasks already have are in what is left. The late end
 *   adds as many again as tasks needed so far (`expectedExtras`).
 */

/** How many days back the page and the forecast look. */
export const HISTORY_DAYS = 28;
/** How many full days the pace is taken from. */
export const PACE_DAYS = 14;
/** Days in a row that make one stretch, and the fewest days a forecast needs. */
export const STRETCH = 7;
/** Answers a stage must have seen in those days. */
export const MIN_ANSWERS = 10;
/** Days with any work there must be in them. */
export const MIN_WORK_DAYS = 3;
/** An end further away than this is not given as a date. */
export const FAR_DAYS = 730;

/** One full UTC day of work on ordinary tasks (no gold, no test questions). */
export type WorkDay = {
  /** YYYY-MM-DD */
  day: string;
  /** answers whose last hand-in was on the day */
  handedIn: number;
  /** answers that were accepted on the day */
  accepted: number;
  /** working time of the answers handed in */
  seconds: number;
  /** answers to gold tasks handed in on the day; not part of the forecast */
  gold: number;
  /** the project was not running at any time of the day */
  paused: boolean;
};

export type WorkLeft = {
  /** ordinary tasks of the project, in any state */
  tasks: number;
  /** answers nobody has handed in yet */
  toHandIn: number;
  /** answers not accepted yet: those above, waiting for review and sent back */
  toAccept: number;
  /** extra annotators to expect on tasks that have not needed one yet */
  expectedExtras: number;
  /** tasks a reviewer has to settle, which no pace says anything about */
  adjudication: number;
};

export type ForecastInput = {
  status: 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ARCHIVED';
  /** YYYY-MM-DD, in UTC */
  today: string;
  /** one entry per day without gaps, oldest first */
  days: WorkDay[];
  /** the day of the first answer ever; the days before it say nothing */
  firstDay: string | null;
  left: WorkLeft;
};

export type Stage = 'labeling' | 'review';

export type ForecastRange = {
  kind: 'range';
  earliest: string;
  /** null when the slow end is not a date; `openEnd` says why */
  latest: string | null;
  openEnd: 'idle-week' | 'far' | null;
  /** the stage that finishes last at the slow pace, so the one that decides */
  stage: Stage;
  /** answers in the best and the slowest seven days of that stage */
  fastest: number;
  slowest: number;
  /** full days the pace comes from */
  days: number;
  /** room on both ends, as a share */
  margin: number;
  /** weekdays taken as days off, 0 is Sunday */
  daysOff: number[];
};

export type Forecast =
  | ForecastRange
  | { kind: 'done' }
  | { kind: 'none'; reason: 'no-tasks' | 'draft' | 'paused' | 'archived' | 'adjudication' | 'far' }
  | { kind: 'none'; reason: 'new'; days: number }
  | { kind: 'none'; reason: 'little' | 'stalled'; stage: Stage };

const DAY_MS = 24 * 3600_000;

/** The day `n` days after `day` (or before it, for a negative `n`). */
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from `a` to `b`. */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

function weekday(day: string): number {
  return new Date(`${day}T00:00:00Z`).getUTCDay();
}

/** The full days the pace is taken from: after the start, not paused, before today. */
export function paceDays(input: Pick<ForecastInput, 'today' | 'days' | 'firstDay'>): WorkDay[] {
  const { firstDay, today } = input;
  if (firstDay === null) return [];
  return input.days
    .filter((d) => d.day >= firstDay && d.day < today && !d.paused)
    .slice(-PACE_DAYS);
}

/** Every run of `STRETCH` days in a row. */
export function stretches(days: WorkDay[]): WorkDay[][] {
  return days.slice(STRETCH - 1).map((_, i) => days.slice(i, i + STRETCH));
}

/**
 * The pace as one number: answers handed in on the last seven full days. Days
 * off and pauses are in it, since it says what was done and not what could be.
 */
export function weekPace(days: readonly WorkDay[]): number {
  // the last one is today, which is not over
  return days
    .slice(0, -1)
    .slice(-STRETCH)
    .reduce((total, d) => total + d.handedIn, 0);
}

/** Room on each end: wider while there are less than two weeks to look at. */
export function marginFor(days: number): number {
  return days >= PACE_DAYS ? 0.1 : 0.25;
}

const sum = (days: WorkDay[], of: 'handedIn' | 'accepted' | 'seconds' | 'gold') =>
  days.reduce((total, d) => total + d[of], 0);

/**
 * Weekdays with nothing done on every one of at least two of them, as a
 * Saturday and a Sunday are in many teams. With more than three of those the
 * work is irregular rather than on a weekly rhythm, and no day is taken off.
 */
function daysOff(days: WorkDay[], of: 'handedIn' | 'accepted'): number[] {
  const off = [0, 1, 2, 3, 4, 5, 6].filter((w) => {
    const same = days.filter((d) => weekday(d.day) === w);
    return same.length >= 2 && same.every((d) => d[of] === 0);
  });
  return off.length <= 3 ? off : [];
}

/** The day on which `needed` days of work are done, starting with `from`; null when too far. */
function finishDay(from: string, needed: number, off: number[]): string | null {
  let day = from;
  for (let step = 0, worked = 0; step <= FAR_DAYS; step++, day = addDays(day, 1)) {
    if (off.includes(weekday(day))) continue;
    worked += 1;
    // a hair of slack: 77 answers at 11 a day are seven days, whatever the division says
    if (worked >= needed - 1e-9) return day;
  }
  return null;
}

type StageEnd =
  | { ok: false; reason: 'little' | 'stalled'; stage: Stage }
  | {
      ok: true;
      stage: Stage;
      early: string | null;
      late: string | null;
      fastest: number;
      slowest: number;
      off: number[];
    };

function stageEnd(
  stage: Stage,
  days: WorkDay[],
  left: { early: number; late: number },
  today: string,
): StageEnd {
  const of = stage === 'labeling' ? 'handedIn' : 'accepted';
  if (sum(days, of) < MIN_ANSWERS) return { ok: false, reason: 'little', stage };
  if (sum(days.slice(-STRETCH), of) === 0) return { ok: false, reason: 'stalled', stage };
  const weeks = stretches(days).map((stretch) => sum(stretch, of));
  const fastest = Math.max(...weeks);
  const slowest = Math.min(...weeks);
  const off = daysOff(days, of);
  const working = STRETCH - off.length;
  const margin = marginFor(days.length);
  const perDay = (week: number) => week / working;
  const tomorrow = addDays(today, 1);
  const early = finishDay(today, left.early / (perDay(fastest) * (1 + margin)), off);
  let late =
    slowest === 0 ? null : finishDay(tomorrow, left.late / (perDay(slowest) * (1 - margin)), off);
  // around a day off both ends can land on one day; a range is never one date
  if (early !== null && late !== null && late <= early) {
    late = finishDay(addDays(early, 1), 1, off);
  }
  return { ok: true, stage, fastest, slowest, off, early, late };
}

/** The range, or why there is none. */
export function forecast(input: ForecastInput): Forecast {
  const { left, status, today } = input;
  if (left.tasks === 0) return { kind: 'none', reason: 'no-tasks' };
  if (left.toAccept === 0) {
    return left.adjudication > 0 ? { kind: 'none', reason: 'adjudication' } : { kind: 'done' };
  }
  if (status === 'DRAFT') return { kind: 'none', reason: 'draft' };
  if (status === 'PAUSED') return { kind: 'none', reason: 'paused' };
  if (status === 'ARCHIVED') return { kind: 'none', reason: 'archived' };

  const days = paceDays(input);
  if (days.length < STRETCH) return { kind: 'none', reason: 'new', days: days.length };
  if (days.filter((d) => d.handedIn > 0 || d.accepted > 0).length < MIN_WORK_DAYS) {
    return { kind: 'none', reason: 'little', stage: left.toHandIn > 0 ? 'labeling' : 'review' };
  }

  const ends: StageEnd[] = [];
  if (left.toHandIn > 0) {
    const handIn = { early: left.toHandIn, late: left.toHandIn + left.expectedExtras };
    ends.push(stageEnd('labeling', days, handIn, today));
  }
  const accept = { early: left.toAccept, late: left.toAccept + left.expectedExtras };
  ends.push(stageEnd('review', days, accept, today));

  const known = ends.flatMap((end) => (end.ok ? [end] : []));
  const problem = ends.find((end) => !end.ok);
  if (problem && !problem.ok) {
    return { kind: 'none', reason: problem.reason, stage: problem.stage };
  }
  const earliest = known.reduce<string | null>(
    (max, end) => (max === null || end.early === null ? null : end.early > max ? end.early : max),
    '',
  );
  if (!earliest) return { kind: 'none', reason: 'far' };
  // the stage without a last date, or with the latest one, is what decides
  const last = known.reduce((a, b) =>
    a.late === null ? a : b.late === null || b.late > a.late ? b : a,
  );
  return {
    kind: 'range',
    earliest,
    latest: last.late,
    openEnd: last.late !== null ? null : last.slowest === 0 ? 'idle-week' : 'far',
    stage: last.stage,
    fastest: last.fastest,
    slowest: last.slowest,
    days: days.length,
    margin: marginFor(days.length),
    daysOff: last.off,
  };
}

const WEEKDAYS = [
  'Sundays',
  'Mondays',
  'Tuesdays',
  'Wednesdays',
  'Thursdays',
  'Fridays',
  'Saturdays',
];

function listed(items: string[]): string {
  return items.length < 2
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** The one sentence under a range that says what it is based on. */
export function forecastBasis(range: ForecastRange): string {
  const off = [1, 2, 3, 4, 5, 6, 0].filter((w) => range.daysOff.includes(w));
  return `Based on the last ${range.days} full days in UTC: the first date keeps up the best seven days in a row, ${
    range.latest === null ? 'and there is no last date' : 'the last date the slowest seven'
  }, with ${Math.round(range.margin * 100)}% of room${
    range.latest === null ? '' : ' on both ends'
  }${off.length > 0 ? ` and no work on ${listed(off.map((w) => WEEKDAYS[w]))}` : ''}.`;
}

/** Why there is no last date, or null when there is one. */
export function openEndReason(range: ForecastRange): string | null {
  if (range.openEnd === 'idle-week') {
    return range.stage === 'labeling'
      ? 'There is no last date because nothing was handed in for seven of those days in a row.'
      : 'There is no last date because nothing was accepted for seven of those days in a row.';
  }
  if (range.openEnd === 'far') {
    return 'There is no last date because the slowest pace would take more than two years.';
  }
  return null;
}

/** Why there is no range, as a sentence. */
export function noForecastReason(none: Extract<Forecast, { kind: 'none' }>): string {
  switch (none.reason) {
    case 'no-tasks':
      return 'The project has no tasks yet.';
    case 'draft':
      return 'The project has not been launched yet.';
    case 'paused':
      return 'The project is paused. A forecast needs a project that is running.';
    case 'archived':
      return 'The project is archived, so nobody works on what is left.';
    case 'adjudication':
      return 'Every answer is in. What is left are tasks a reviewer has to settle in adjudication.';
    case 'far':
      return 'Even at its best pace the work that is left would take more than two years.';
    case 'new':
      return `There ${none.days === 1 ? 'is 1 full day' : `are ${none.days} full days`} of work in the last four weeks to go on. A forecast needs at least ${STRETCH}.`;
    case 'little':
      return none.stage === 'labeling'
        ? `Too little was handed in over the last two weeks. A forecast needs at least ${MIN_ANSWERS} answers, on ${MIN_WORK_DAYS} days.`
        : `Too little was accepted over the last two weeks. A forecast needs at least ${MIN_ANSWERS} accepted answers.`;
    case 'stalled':
      return none.stage === 'labeling'
        ? 'Nothing was handed in over the last seven days, so there is no pace to go by.'
        : 'Nothing was accepted over the last seven days, so there is no pace to go by.';
  }
}

export type StatusChange = { at: Date; from: string; to: string };

/**
 * Which of `days` the project was not running for, from start to end. The
 * changes are the ones since the first of the days, oldest first; without any,
 * the project was all along what it is now.
 */
export function pausedDays(
  days: string[],
  changes: StatusChange[],
  current: string,
): ReadonlySet<string> {
  const paused = new Set<string>();
  for (const day of days) {
    const start = Date.parse(`${day}T00:00:00Z`);
    const before = changes.filter((c) => c.at.getTime() <= start).at(-1);
    const status = before ? before.to : (changes[0]?.from ?? current);
    const started = changes.some(
      (c) => c.to === 'ACTIVE' && c.at.getTime() >= start && c.at.getTime() < start + DAY_MS,
    );
    if (status !== 'ACTIVE' && !started) paused.add(day);
  }
  return paused;
}

/**
 * How a forecast stands to a due date or a budget. `past`: more than half of
 * the range is beyond it, or it has been passed already. `part`: some of the
 * range is, or the range has no end. `within`: all of it fits.
 */
export type LimitState = 'within' | 'part' | 'past' | 'unknown';

/** The due day itself is still in time. */
export function dueState(result: Forecast, due: string, today: string): LimitState {
  if (result.kind === 'done') return 'within';
  if (today > due) return 'past';
  if (result.kind === 'none') return 'unknown';
  if (result.earliest > due) return 'past';
  if (result.latest === null) return 'part';
  if (result.latest <= due) return 'within';
  return daysBetween(due, result.latest) > daysBetween(result.earliest, due) ? 'past' : 'part';
}
