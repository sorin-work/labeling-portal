import type { ProjectStatus } from '@prisma/client';

import type { Forecast, LimitState } from './forecast';

/**
 * The page over all projects: which columns there are, what its address says,
 * and how the rows are sorted, grouped and added up. The numbers themselves
 * come from the functions the project's own pages use
 * (`models/all-projects.server.ts`).
 */

// ---------- what wants a look ----------

/** The kinds of the needs-attention list that are about a project, in its order. */
export const ATTENTION_WORDS = {
  proposals: (n: number) => `${n} ${n === 1 ? 'proposal' : 'proposals'} to decide on`,
  'stale-reviews': (n: number) => `${n} waiting over a day for review`,
  'low-gold': (n: number) => `${n} ${n === 1 ? 'person' : 'people'} low on gold tasks`,
  'stuck-batch': (n: number) =>
    `${n} ${n === 1 ? 'batch' : 'batches'} without the people to finish`,
  'work-signs': (n: number) => `${n} ${n === 1 ? 'sign' : 'signs'} of careless work to look at`,
} as const;

export type AttentionKind = keyof typeof ATTENTION_WORDS;

export type AttentionNote = {
  kind: AttentionKind;
  count: number;
  /** the page of the project where something can be done about it */
  path: string;
};

export function noteText({ kind, count }: Pick<AttentionNote, 'kind' | 'count'>): string {
  return ATTENTION_WORDS[kind](count);
}

// ---------- a row ----------

export type RowMoney = {
  soFarCents: number;
  budgetCents: number | null;
  /** null without a budget */
  budget: LimitState | null;
};

export type ProjectNumbers = {
  id: string;
  name: string;
  status: ProjectStatus;
  /** empty when nobody said */
  clientName: string;
  ownLabels: string[];
  tasks: number;
  complete: number;
  /** answers handed in on the last seven full days */
  pace: number;
  /** the same for each of the last `WEEKS` stretches of seven days, oldest first */
  weeks: number[];
  forecast: Forecast;
  dueDate: string | null;
  due: LimitState | null;
  /** Fleiss' kappa where the project has it, else the mean agreement of its tasks */
  agreement: { kind: 'kappa' | 'mean'; value: number | null };
  gold: { accuracy: number | null; answers: number };
  waiting: number;
  /** null for who may not see payouts */
  money: RowMoney | null;
  attention: AttentionNote[];
};

/** How many weeks the small line goes back. */
export const WEEKS = 8;

// ---------- columns ----------

export const NUMBER_COLUMNS = {
  progress: 'Done',
  pace: 'Answers in 7 days',
  weeks: `Last ${WEEKS} weeks`,
  end: 'End',
  agreement: 'Agreement',
  gold: 'Gold accuracy',
  waiting: 'Waiting for review',
  cost: 'Cost so far',
  budget: 'Budget used',
  attention: 'Needs attention',
} as const;
export type NumberColumn = keyof typeof NUMBER_COLUMNS;
const COLUMN_KEYS = Object.keys(NUMBER_COLUMNS) as NumberColumn[];

/** Only for who may see payouts. */
const MONEY_COLUMNS: readonly NumberColumn[] = ['cost', 'budget'];

/** The columns somebody can have. */
export function offeredColumns(money: boolean): NumberColumn[] {
  return COLUMN_KEYS.filter((key) => money || !MONEY_COLUMNS.includes(key));
}

/** Kept or posted names as columns, in the order of the table; without any, all of them. */
export function readColumns(names: readonly string[], money: boolean): NumberColumn[] {
  const offered = offeredColumns(money);
  const chosen = offered.filter((key) => names.includes(key));
  return chosen.length > 0 ? chosen : offered;
}

// ---------- the address ----------

/** `current` is everything that is not archived. */
export const STATUS_CHOICES = {
  current: 'Not archived',
  DRAFT: 'Draft',
  ACTIVE: 'Active',
  PAUSED: 'Paused',
  ARCHIVED: 'Archived',
  all: 'All',
} as const;
export type StatusChoice = keyof typeof STATUS_CHOICES;

export const GROUP_CHOICES = { none: 'No groups', client: 'Client', label: 'Label' } as const;
export type GroupChoice = keyof typeof GROUP_CHOICES;

export type SortColumn = 'name' | Exclude<NumberColumn, 'weeks'>;

export type NumbersView = {
  status: StatusChoice;
  /** empty for every client */
  client: string;
  label: string;
  group: GroupChoice;
  sort: { key: SortColumn; desc: boolean };
};

/** The way the first press on a header sorts: what is most worth a look comes first. */
export const FIRST_DESC: Record<SortColumn, boolean> = {
  name: false,
  progress: false,
  pace: true,
  end: true,
  agreement: false,
  gold: false,
  waiting: true,
  cost: true,
  budget: true,
  attention: true,
};

const oneOf = <T extends string>(choices: object, value: string | null, usual: T): T =>
  value !== null && Object.hasOwn(choices, value) ? (value as T) : usual;

/** Reads the address. What it does not know is as if it were not there. */
export function readNumbersView(params: URLSearchParams): NumbersView {
  const key = oneOf<SortColumn>(FIRST_DESC, params.get('sort'), 'name');
  return {
    status: oneOf<StatusChoice>(STATUS_CHOICES, params.get('status'), 'current'),
    client: params.get('client') ?? '',
    label: params.get('label') ?? '',
    group: oneOf<GroupChoice>(GROUP_CHOICES, params.get('group'), 'none'),
    sort: { key, desc: params.get('dir') === 'desc' },
  };
}

/** The address in its shortest form. */
export function writeNumbersView(view: NumbersView): URLSearchParams {
  const params = new URLSearchParams();
  if (view.status !== 'current') params.set('status', view.status);
  if (view.client) params.set('client', view.client);
  if (view.label) params.set('label', view.label);
  if (view.group !== 'none') params.set('group', view.group);
  if (view.sort.key !== 'name') params.set('sort', view.sort.key);
  if (view.sort.desc) params.set('dir', 'desc');
  return params;
}

// ---------- filter, sort, group ----------

type Listed = Pick<ProjectNumbers, 'status' | 'clientName' | 'ownLabels'>;

export function isListed(project: Listed, view: NumbersView): boolean {
  const { status, client, label } = view;
  if (status === 'current' && project.status === 'ARCHIVED') return false;
  if (status !== 'current' && status !== 'all' && project.status !== status) return false;
  if (client && project.clientName !== client) return false;
  return !label || project.ownLabels.includes(label);
}

/** What a column sorts by; null for a project that has nothing in it. */
function sortValue(row: ProjectNumbers, key: SortColumn): number | string | null {
  switch (key) {
    case 'name':
      return row.name;
    case 'progress':
      return shareDone(row);
    case 'pace':
      return row.pace;
    case 'end':
      // the last date, which is what a due date is held against; without one it is far off
      if (row.forecast.kind === 'range') return row.forecast.latest ?? '9999';
      return row.forecast.kind === 'done' ? '' : null;
    case 'agreement':
      return row.agreement.value;
    case 'gold':
      return row.gold.accuracy;
    case 'waiting':
      return row.waiting;
    case 'cost':
      return row.money?.soFarCents ?? null;
    case 'budget':
      return row.money === null ? null : budgetShare(row.money);
    case 'attention':
      return row.attention.reduce((sum, note) => sum + note.count, 0);
  }
}

/** Sorted by one column, whichever way; projects without a value come last in both. */
export function sortRows(
  rows: readonly ProjectNumbers[],
  { key, desc }: NumbersView['sort'],
): ProjectNumbers[] {
  const byName = (a: ProjectNumbers, b: ProjectNumbers) =>
    a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1);
  return [...rows].sort((a, b) => {
    const x = sortValue(a, key);
    const y = sortValue(b, key);
    if (x === null || y === null) return x === y ? byName(a, b) : x === null ? 1 : -1;
    const order =
      typeof x === 'number' && typeof y === 'number'
        ? x - y
        : key === 'name'
          ? String(x).localeCompare(String(y))
          : // days, which compare as text
            String(x) < String(y)
            ? -1
            : Number(x !== y);
    return (desc ? -order : order) || byName(a, b);
  });
}

/**
 * What a group adds up to. Counts and money can be added. An agreement, a gold
 * accuracy or the end of a project cannot: the mean of two kappas is the kappa
 * of nothing. So they are not here, and the table leaves them empty.
 */
export type Sums = {
  projects: number;
  tasks: number;
  complete: number;
  pace: number;
  weeks: number[];
  waiting: number;
  money: { soFarCents: number; budgetCents: number | null } | null;
  attention: number;
};

export function sumsOf(rows: readonly ProjectNumbers[]): Sums {
  const sum = (of: (row: ProjectNumbers) => number) =>
    rows.reduce((total, row) => total + of(row), 0);
  // a budget for some of the projects says nothing about the cost of all of them
  const budgets = rows.map((row) => row.money?.budgetCents ?? null);
  return {
    projects: rows.length,
    tasks: sum((row) => row.tasks),
    complete: sum((row) => row.complete),
    pace: sum((row) => row.pace),
    weeks: Array.from({ length: WEEKS }, (_, i) => sum((row) => row.weeks[i] ?? 0)),
    waiting: sum((row) => row.waiting),
    money: rows.some((row) => row.money === null)
      ? null
      : {
          soFarCents: sum((row) => row.money!.soFarCents),
          budgetCents:
            rows.length === 0 || budgets.includes(null)
              ? null
              : budgets.reduce<number>((total, cents) => total + cents!, 0),
        },
    attention: sum((row) => row.attention.reduce((total, note) => total + note.count, 0)),
  };
}

export type RowGroup = {
  /** the client or the label; null for the projects without one */
  name: string | null;
  rows: ProjectNumbers[];
  sums: Sums;
};

/**
 * The rows under their client or label, in the order they came in. A project
 * with two labels is under both, so the sums of labels can add up to more
 * than there is.
 */
export function groupRows(
  rows: readonly ProjectNumbers[],
  by: Exclude<GroupChoice, 'none'>,
): RowGroup[] {
  const groups = new Map<string | null, ProjectNumbers[]>();
  for (const row of rows) {
    const names = by === 'client' ? [row.clientName].filter(Boolean) : row.ownLabels;
    for (const name of names.length > 0 ? names : [null]) {
      groups.set(name, [...(groups.get(name) ?? []), row]);
    }
  }
  return [...groups]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)))
    .map(([name, list]) => ({ name, rows: list, sums: sumsOf(list) }));
}

// ---------- shares ----------

/** The share of the tasks that are complete, 0 to 1; null without tasks. */
export function shareDone(row: Pick<ProjectNumbers, 'tasks' | 'complete'>): number | null {
  return row.tasks === 0 ? null : row.complete / row.tasks;
}

/** The cost so far as a share of the budget; null without a budget. */
export function budgetShare(money: {
  soFarCents: number;
  budgetCents: number | null;
}): number | null {
  return money.budgetCents === null ? null : money.soFarCents / money.budgetCents;
}

// ---------- words ----------

/** The end of a project in a few words, where there is no range; the Progress tab says more. */
export function noEndText(none: Extract<Forecast, { kind: 'none' }>): string {
  switch (none.reason) {
    case 'no-tasks':
      return 'No tasks yet';
    case 'draft':
      return 'Not launched';
    case 'paused':
      return 'Paused';
    case 'archived':
      return 'Archived';
    case 'adjudication':
      return 'Only adjudication left';
    case 'far':
      return 'Over two years away';
    case 'new':
    case 'little':
      return 'Too little work to say';
    case 'stalled':
      return 'No work for seven days';
  }
}

// ---------- months ----------

/** What an organisation did in one month, in UTC. */
export type MonthNumbers = {
  /** YYYY-MM */
  month: string;
  /** ordinary tasks completed here in the month; not those that came in finished */
  tasks: number;
  /** answers to ordinary tasks, on the day of their last hand-in */
  answers: number;
  /** working time of everything handed in, gold tasks included */
  seconds: number;
  /** what became payable, as on the pay report; null for who may not see it */
  costCents: number | null;
  /** people who handed something in or decided on a review */
  people: number;
};

/** How many months the page shows unless it is asked for all. */
export const MONTHS_SHOWN = 12;

/** The month `n` months after `month` (or before it, for a negative `n`). */
export function addMonths(month: string, n: number): string {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number - 1 + n, 1)).toISOString().slice(0, 7);
}

/** Working time in hours, to a tenth. */
export function hoursOf(seconds: number): number {
  return Math.round(seconds / 360) / 10;
}
