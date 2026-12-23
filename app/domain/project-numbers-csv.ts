import { toCsv } from './csv';
import { centsToDecimal } from './payouts';
import { hoursOf, noteText, type MonthNumbers, type ProjectNumbers } from './project-numbers';

/**
 * The tables of the page over all projects as files. Every column is in them,
 * whatever somebody chose to see, but money only for who may see it: the
 * columns are missing then and not empty.
 */

const amount = (cents: number | null | undefined) =>
  cents == null ? null : Number(centsToDecimal(cents));

export function numbersCsv(rows: readonly ProjectNumbers[], money: boolean): string {
  return toCsv(
    [
      'project',
      'status',
      'client',
      'labels',
      'tasks',
      'tasks_done',
      'answers_last_7_days',
      'forecast_first_day',
      'forecast_last_day',
      'due_date',
      'agreement_measure',
      'agreement',
      'gold_accuracy',
      'gold_answers',
      'waiting_for_review',
      ...(money ? ['cost_so_far', 'budget'] : []),
      'needs_attention',
    ],
    rows.map((row) => [
      row.name,
      row.status.toLowerCase(),
      row.clientName,
      row.ownLabels.join(', '),
      row.tasks,
      row.complete,
      row.pace,
      row.forecast.kind === 'range' ? row.forecast.earliest : null,
      row.forecast.kind === 'range' ? row.forecast.latest : null,
      row.dueDate,
      row.agreement.value === null ? null : row.agreement.kind,
      row.agreement.value,
      row.gold.accuracy,
      row.gold.answers,
      row.waiting,
      ...(money ? [amount(row.money?.soFarCents), amount(row.money?.budgetCents)] : []),
      row.attention.map(noteText).join('; '),
    ]),
  );
}

export function monthsCsv(months: readonly MonthNumbers[], money: boolean): string {
  return toCsv(
    ['month', 'tasks_done', 'answers', 'hours', ...(money ? ['cost'] : []), 'people_active'],
    months.map((row) => [
      row.month,
      row.tasks,
      row.answers,
      hoursOf(row.seconds),
      ...(money ? [amount(row.costCents)] : []),
      row.people,
    ]),
  );
}
