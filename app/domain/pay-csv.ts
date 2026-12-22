import { guardFormula, toCsv, type CsvCell } from './csv';
import type { PayEntry } from './pay-lines';
import { centsToDecimal, type ProjectPayout } from './payouts';

/**
 * The pay report as a file, for a period and for a closed run alike. A report
 * of nothing but work has the columns it always had, so the file of a run
 * closed before there was anything else stays the same to the byte. As soon as
 * one row is not work, every row gets three more columns behind the old ones.
 */

export type PayRow = { name: string; email: string } & (
  | ({ type: 'work' | 'review' } & Omit<ProjectPayout, 'projectId'>)
  | ({ type: 'entry' } & Pick<PayEntry, 'kind' | 'amountCents' | 'reason' | 'projectName' | 'day'>)
);

const COLUMNS = [
  'name',
  'email',
  'project',
  'pay_mode',
  'rate_usd',
  'tasks',
  'hours',
  'amount_usd',
];
const MORE_COLUMNS = ['type', 'day', 'reason'];

const TYPES: Record<PayEntry['kind'], string> = {
  line: 'adjustment',
  carried_in: 'carried over from before',
  carried_out: 'carried over to the next period',
};

export function payCsv(rows: readonly PayRow[]): string {
  const more = rows.some((row) => row.type !== 'work');
  return toCsv(
    more ? [...COLUMNS, ...MORE_COLUMNS] : COLUMNS,
    rows.map((row) => {
      const { cells, extra } = cellsOf(row);
      return more ? [...cells, ...extra] : cells;
    }),
    // text is guarded here: the guard would put a quote in front of "-5.00" too,
    // and no payroll program reads that as an amount
    'keep',
  );
}

function cellsOf(row: PayRow): { cells: CsvCell[]; extra: CsvCell[] } {
  const person = [guardFormula(row.name), guardFormula(row.email)];
  if (row.type === 'entry') {
    return {
      cells: [
        ...person,
        guardFormula(row.projectName ?? ''),
        ...['', '', '', ''],
        centsToDecimal(row.amountCents),
      ],
      extra: [TYPES[row.kind], row.day, guardFormula(row.reason)],
    };
  }
  const review = row.type === 'review';
  return {
    cells: [
      ...person,
      guardFormula(row.projectName),
      review ? 'per decision' : row.payMode === 'HOURLY' ? 'hourly' : 'per task',
      centsToDecimal(row.rateCents),
      row.tasks,
      // the time of a review is not measured
      review ? '' : (row.seconds / 3600).toFixed(2),
      centsToDecimal(row.amountCents),
    ],
    extra: [review ? 'review' : 'work', '', ''],
  };
}
