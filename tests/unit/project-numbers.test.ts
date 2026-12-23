import { describe, expect, it } from 'vitest';

import {
  addMonths,
  ATTENTION_WORDS,
  groupRows,
  hoursOf,
  isListed,
  noteText,
  offeredColumns,
  readColumns,
  readNumbersView,
  sortRows,
  sumsOf,
  WEEKS,
  writeNumbersView,
  type AttentionKind,
  type NumbersView,
  type ProjectNumbers,
  type SortColumn,
} from '~/domain/project-numbers';
import { monthsCsv, numbersCsv } from '~/domain/project-numbers-csv';

const row = (name: string, part: Partial<ProjectNumbers> = {}): ProjectNumbers => ({
  id: name,
  name,
  status: 'ACTIVE',
  clientName: '',
  ownLabels: [],
  tasks: 10,
  complete: 5,
  pace: 7,
  weeks: Array<number>(WEEKS).fill(1),
  forecast: { kind: 'none', reason: 'draft' },
  dueDate: null,
  due: null,
  agreement: { kind: 'kappa', value: null },
  gold: { accuracy: null, answers: 0 },
  waiting: 0,
  money: { soFarCents: 0, budgetCents: null, budget: null },
  attention: [],
  ...part,
});

const range = (earliest: string, latest: string | null) =>
  ({ kind: 'range', earliest, latest }) as ProjectNumbers['forecast'];

const view = (query = ''): NumbersView => readNumbersView(new URLSearchParams(query));
const names = (rows: readonly ProjectNumbers[]) => rows.map((r) => r.name).join(' ');

describe('the address', () => {
  it('goes there and back, and is short', () => {
    expect(writeNumbersView(view()).toString()).toBe('');
    const query = 'status=all&client=Acme+%26+Co&label=pilot&group=client&sort=pace&dir=desc';
    expect(writeNumbersView(view(query)).toString()).toBe(query);
  });

  it('takes what it does not know as not there', () => {
    expect(view('status=GONE&group=toString&sort=constructor&dir=up')).toEqual(view());
  });
});

describe('the columns', () => {
  it('have money only for who may see it, whatever was kept', () => {
    expect(offeredColumns(true)).toEqual(expect.arrayContaining(['cost', 'budget']));
    expect(readColumns(['cost', 'pace', 'budget'], false)).toEqual(['pace']);
    expect(readColumns(['cost'], false)).toEqual(offeredColumns(false));
    expect(offeredColumns(false)).not.toContain('cost');
  });

  it('stand in their own order, and are all there without a choice', () => {
    expect(readColumns(['waiting', 'pace', 'nothing'], true)).toEqual(['pace', 'waiting']);
    expect(readColumns([], true)).toEqual(offeredColumns(true));
  });
});

describe('the filter', () => {
  const archived = row('a', { status: 'ARCHIVED', clientName: 'Acme', ownLabels: ['pilot'] });
  const active = row('b', { clientName: 'Acme', ownLabels: ['medical', 'pilot'] });

  it('leaves archived projects out until asked for', () => {
    expect(isListed(archived, view())).toBe(false);
    expect(isListed(archived, view('status=all'))).toBe(true);
    expect(isListed(archived, view('status=ARCHIVED'))).toBe(true);
    expect(isListed(active, view('status=ARCHIVED'))).toBe(false);
  });

  it('holds client and label together', () => {
    expect(isListed(active, view('client=Acme&label=medical'))).toBe(true);
    expect(isListed(active, view('client=Acme&label=legal'))).toBe(false);
    expect(isListed(active, view('client=acme'))).toBe(false);
  });
});

describe('sorting', () => {
  it('puts a project without a value last, both ways', () => {
    const rows = [
      row('none'),
      row('low', { agreement: { kind: 'kappa', value: -0.2 } }),
      row('high', { agreement: { kind: 'mean', value: 0.9 } }),
    ];
    expect(names(sortRows(rows, { key: 'agreement', desc: false }))).toBe('low high none');
    expect(names(sortRows(rows, { key: 'agreement', desc: true }))).toBe('high low none');
  });

  it('sorts ends by the last day; done comes before all, an open end after', () => {
    const rows = [
      row('open', { forecast: range('2027-01-01', null) }),
      row('draft'),
      row('late', { forecast: range('2027-01-01', '2027-03-01') }),
      row('soon', { forecast: range('2027-01-20', '2027-02-01') }),
      row('done', { forecast: { kind: 'done' } }),
    ];
    expect(names(sortRows(rows, { key: 'end', desc: false }))).toBe('done soon late open draft');
    expect(names(sortRows(rows, { key: 'end', desc: true }))).toBe('open late soon done draft');
  });

  it('goes by share for progress and budget, and by name between equals', () => {
    const money = (soFarCents: number, budgetCents: number | null) => ({
      money: { soFarCents, budgetCents, budget: null },
    });
    const rows = [
      row('c', { tasks: 1000, complete: 100, ...money(500, 1000) }),
      row('b', { tasks: 10, complete: 5, ...money(90, 100) }),
      row('a', { tasks: 2, complete: 1, ...money(9000, null) }),
      row('d', { tasks: 0, complete: 0, ...money(0, 100) }),
    ];
    expect(names(sortRows(rows, { key: 'progress', desc: true }))).toBe('a b c d');
    expect(names(sortRows(rows, { key: 'budget', desc: true }))).toBe('b c d a');
    expect(names(sortRows(rows, { key: 'cost', desc: true }))).toBe('a c b d');
  });

  it('knows every column', () => {
    const keys: SortColumn[] = ['name', 'pace', 'gold', 'waiting', 'attention'];
    for (const key of keys) {
      expect(sortRows([row('b'), row('a')], { key, desc: false }).map((r) => r.name)).toEqual([
        'a',
        'b',
      ]);
    }
  });
});

describe('groups', () => {
  const rows = [
    row('one', { clientName: 'Beta', ownLabels: ['pilot', 'medical'], pace: 1 }),
    row('two', { clientName: 'Acme', ownLabels: ['pilot'], pace: 2 }),
    row('three', { pace: 4 }),
  ];

  it('are by name, with what has none at the end', () => {
    const groups = groupRows(rows, 'client');
    expect(groups.map((g) => [g.name, names(g.rows), g.sums.pace])).toEqual([
      ['Acme', 'two', 2],
      ['Beta', 'one', 1],
      [null, 'three', 4],
    ]);
  });

  it('have a project under each of its labels', () => {
    expect(groupRows(rows, 'label').map((g) => [g.name, names(g.rows)])).toEqual([
      ['medical', 'one'],
      ['pilot', 'one two'],
      [null, 'three'],
    ]);
  });
});

describe('sums', () => {
  it('add up counts and money', () => {
    const attention = [{ kind: 'low-gold' as const, count: 2, path: '/quality' }];
    const sums = sumsOf([
      row('a', { waiting: 3, attention, money: { soFarCents: 10, budgetCents: 50, budget: null } }),
      row('b', { waiting: 4, money: { soFarCents: 5, budgetCents: 25, budget: null } }),
    ]);
    expect(sums).toEqual({
      projects: 2,
      tasks: 20,
      complete: 10,
      pace: 14,
      weeks: Array<number>(WEEKS).fill(2),
      waiting: 7,
      money: { soFarCents: 15, budgetCents: 75 },
      attention: 2,
    });
  });

  it('have no agreement, gold accuracy or end: those cannot be added up', () => {
    for (const key of ['agreement', 'gold', 'forecast', 'end', 'due']) {
      expect(sumsOf([row('a')])).not.toHaveProperty(key);
    }
  });

  it('have no budget when a project is without one, and no money when it is not known', () => {
    const with_ = row('a', { money: { soFarCents: 10, budgetCents: 50, budget: null } });
    expect(sumsOf([with_, row('b')]).money).toEqual({ soFarCents: 10, budgetCents: null });
    expect(sumsOf([with_, row('b', { money: null })]).money).toBeNull();
    expect(sumsOf([]).money).toEqual({ soFarCents: 0, budgetCents: null });
  });
});

describe('the files', () => {
  it('have what the page has, and money only when asked for', () => {
    const rows = [
      row('=cmd', {
        clientName: 'Acme, Inc.',
        ownLabels: ['a', 'b'],
        forecast: range('2027-01-01', '2027-02-01'),
        agreement: { kind: 'kappa', value: 0.5 },
        money: { soFarCents: 1234, budgetCents: null, budget: null },
        attention: [{ kind: 'low-gold', count: 1, path: '/quality' }],
      }),
    ];
    const [head, line] = numbersCsv(rows, true).trim().split(/\r?\n/);
    expect(head).toContain('cost_so_far,budget');
    // a formula in a spreadsheet is taken as text
    expect(line).toMatch(/^"?'=cmd/);
    expect(line).toContain('"Acme, Inc."');
    expect(line).toContain('2027-01-01,2027-02-01');
    expect(line).toContain('12.34');
    expect(line).toContain('1 person low on gold tasks');
    const without = numbersCsv(rows, false);
    expect(without).not.toMatch(/cost|budget|12\.34/);
  });

  it('have hours and cost by month', () => {
    const month = {
      month: '2026-12',
      tasks: 3,
      answers: 6,
      seconds: 5400,
      costCents: -150,
      people: 2,
    };
    expect(monthsCsv([month], true).trim().split(/\r?\n/)).toEqual([
      'month,tasks_done,answers,hours,cost,people_active',
      '2026-12,3,6,1.5,-1.5,2',
    ]);
    expect(monthsCsv([{ ...month, costCents: null }], false)).not.toContain('cost');
  });
});

describe('words and months', () => {
  it('has the singular and the plural of every note', () => {
    for (const kind of Object.keys(ATTENTION_WORDS) as AttentionKind[]) {
      expect(noteText({ kind, count: 1 })).toMatch(/^1 /);
      expect(noteText({ kind, count: 2 })).toMatch(/^2 /);
    }
  });

  it('goes over the turn of the year', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2026-01', -1)).toBe('2025-12');
    expect(addMonths('2026-12', -11)).toBe('2026-01');
    expect(hoursOf(0)).toBe(0);
    expect(hoursOf(3601)).toBe(1);
  });
});
