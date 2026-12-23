import {
  marginFor,
  MIN_ANSWERS,
  paceDays,
  stretches,
  type ForecastInput,
  type LimitState,
  type WorkDay,
} from './forecast';
import { amountCents, formatCents, type PayMode } from './payouts';

/**
 * What it costs to finish a project, as an estimate. What it cost so far is
 * not computed here: that is the pay report (`projectCost` in
 * `models/payouts.server.ts`). The price of work still to come goes through
 * `amountCents` too, so both use one rule for money.
 */

export type CostInput = Pick<ForecastInput, 'today' | 'days' | 'firstDay' | 'left' | 'status'> & {
  payMode: PayMode;
  /** the project's rate now, which new submissions get */
  rateCents: number;
  /** handed in and not accepted yet, at the rates frozen on it */
  notPayableCents: number;
};

export type CostEstimate =
  { kind: 'range'; lowCents: number; highCents: number } | { kind: 'none'; reason: string };

const total = (days: WorkDay[], of: 'handedIn' | 'seconds' | 'gold') =>
  days.reduce((sum, d) => sum + d[of], 0);

/** Seconds of paid time per answer, quickest and slowest seven days; null with too little work. */
function secondsPerAnswer(input: CostInput): { low: number; high: number } | null {
  const days = paceDays(input);
  if (total(days, 'handedIn') < MIN_ANSWERS) return null;
  const weeks = stretches(days).filter((week) => total(week, 'handedIn') >= MIN_ANSWERS);
  const means = (weeks.length > 0 ? weeks : [days]).map(
    (week) => total(week, 'seconds') / total(week, 'handedIn'),
  );
  const margin = marginFor(days.length);
  return { low: Math.min(...means) * (1 - margin), high: Math.max(...means) * (1 + margin) };
}

/**
 * From now to the end. The low end pays for what was handed in and for every
 * answer still needed. The high end adds the extra annotators to expect and
 * the gold tasks that come with the work, at their share of the last weeks.
 * Hourly projects also need the time an answer takes, from the same days as
 * the forecast.
 */
export function costToFinish(input: CostInput): CostEstimate {
  const { left } = input;
  if (input.status === 'ARCHIVED' && left.toAccept > 0) {
    return { kind: 'none', reason: 'The project is archived, so nobody works on what is left.' };
  }
  if (left.toHandIn === 0 && left.expectedExtras === 0) {
    return { kind: 'range', lowCents: input.notPayableCents, highCents: input.notPayableCents };
  }
  let pace = { low: 0, high: 0 };
  if (input.payMode === 'HOURLY') {
    const seconds = secondsPerAnswer(input);
    if (!seconds) {
      return {
        kind: 'none',
        reason: `Too little was handed in lately to know how long an answer takes. An estimate needs at least ${MIN_ANSWERS} answers.`,
      };
    }
    pace = seconds;
  }
  const answers = total(input.days, 'handedIn');
  const ordinary = left.toHandIn + left.expectedExtras;
  const gold = answers > 0 ? Math.ceil((ordinary * total(input.days, 'gold')) / answers) : 0;
  const most = ordinary + gold;
  const price = (count: number, seconds: number) =>
    amountCents(input.payMode, input.rateCents, count, Math.round(count * seconds));
  return {
    kind: 'range',
    lowCents: input.notPayableCents + price(left.toHandIn, pace.low),
    highCents: input.notPayableCents + price(most, pace.high),
  };
}

export type ReviewCostInput = Pick<CostInput, 'status' | 'days' | 'left'> & {
  /** what a decision pays now; null when reviews are not paid */
  rateCents: number | null;
  /** decisions an answer goes through by the settings: the shares of its reviews added up */
  planned: number;
  /** decisions made in `days` */
  decisions: number;
};

/**
 * What the reviews still to come cost, as if reviewers make every decision.
 * An answer goes through as many as the settings say, or as many as it did in
 * the last weeks, when work was sent back and reviewed again; the low end
 * takes the smaller number and the high end the larger one, with the answers
 * of extra annotators. Decisions that were made are in the cost so far.
 */
export function reviewsToFinish(input: ReviewCostInput): { lowCents: number; highCents: number } {
  const { rateCents, planned, left } = input;
  if (rateCents === null || input.status === 'ARCHIVED') return { lowCents: 0, highCents: 0 };
  const accepted = input.days.reduce((sum, d) => sum + d.accepted, 0);
  const lately = accepted < MIN_ANSWERS ? planned : input.decisions / accepted;
  return {
    lowCents: rateCents * Math.floor(left.toAccept * Math.min(planned, lately)),
    highCents:
      rateCents * Math.ceil((left.toAccept + left.expectedExtras) * Math.max(planned, lately)),
  };
}

/** How the cost so far plus the estimate stands to the budget. */
export function budgetState(
  soFarCents: number,
  estimate: CostEstimate,
  budgetCents: number,
): LimitState {
  if (soFarCents > budgetCents) return 'past';
  if (estimate.kind === 'none') return 'unknown';
  const low = soFarCents + estimate.lowCents;
  const high = soFarCents + estimate.highCents;
  if (high <= budgetCents) return 'within';
  return low + high > 2 * budgetCents ? 'past' : 'part';
}

/**
 * An estimate for the page, without the digits that mean nothing: $1,234.56 to
 * $1,490.10 reads "about $1,230 to $1,500". Three digits of the high end are
 * kept, so that it does not read as over a budget it is inside of. The low end
 * goes down and the high end up.
 */
export function formatEstimate(lowCents: number, highCents: number): string {
  const step = Math.max(1, 10 ** (String(highCents).length - 3));
  const low = Math.floor(lowCents / step) * step;
  const high = Math.ceil(highCents / step) * step;
  const text = (cents: number) =>
    step >= 100 ? formatCents(cents).replace(/\.00$/, '') : formatCents(cents);
  return low === high ? `about ${text(low)}` : `about ${text(low)} to ${text(high)}`;
}
