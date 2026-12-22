import { parseMoney } from './payouts';

/** The optional due date and budget of a project, as its settings form sends them. */
export type ProjectLimits = {
  /** YYYY-MM-DD in UTC, the last day that is in time */
  dueDate: string | null;
  budgetCents: number | null;
};

/** What fits in the column: a little over 21 million dollars. */
export const MAX_BUDGET_CENTS = 2_000_000_000;

export type LimitErrors = { dueDate?: string; budget?: string };

/** Reads the form. An empty field takes the limit away. */
export function parseProjectLimits(
  form: FormData,
): { ok: true; value: ProjectLimits } | { ok: false; errors: LimitErrors } {
  const errors: LimitErrors = {};
  const day = String(form.get('dueDate') ?? '').trim();
  const date = new Date(`${day}T00:00:00Z`);
  const real =
    /^2\d{3}-\d{2}-\d{2}$/.test(day) &&
    !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === day;
  if (day !== '' && !real) errors.dueDate = 'Enter the due date as a day like 2027-03-31';

  const money = String(form.get('budget') ?? '')
    .trim()
    .replace(/,/g, '');
  const budgetCents = money === '' ? null : parseMoney(money);
  if (money !== '' && (budgetCents === null || budgetCents < 1)) {
    errors.budget = 'Enter the budget as an amount above zero, like 2500 or 2500.00';
  } else if (budgetCents !== null && budgetCents > MAX_BUDGET_CENTS) {
    errors.budget = 'The budget is too large';
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { dueDate: day === '' ? null : day, budgetCents } };
}
