import { describe, expect, it } from 'vitest';

import {
  canonicalQuery,
  DEFAULT_COLUMNS,
  filterParams,
  filterParts,
  isFiltered,
  MAX_COLUMNS,
  MAX_FIELD_FILTERS,
  MAX_PICKED,
  MAX_VIEW_NAME,
  mayChangeView,
  numberRanges,
  parseViewName,
  readCursor,
  readSelection,
  readTaskView,
  selectionParams,
  taskNumber,
  writeCursor,
  writeTaskView,
  type TaskView,
} from '~/domain/task-filters';

const read = (query: string) => readTaskView(new URLSearchParams(query));
const empty = read('');

const full: TaskView = {
  show: 'board',
  filter: {
    q: 'broken & “quoted” #1',
    batches: ['b1', 'b2'],
    status: ['OPEN', 'COMPLETE'],
    stages: ['in_review', 'sent_back'],
    purpose: ['regular', 'retired'],
    review: ['PENDING', 'SENT_BACK'],
    annotators: ['u1'],
    labels: ['very positive', 'été'],
    agreementMin: 0,
    agreementMax: 66,
    dateField: 'submitted',
    from: '2026-01-31',
    to: '2026-02-28',
    fields: [
      { field: 'lang', op: 'is', value: 'pt BR' },
      { field: 'a.b[0]=', op: 'contains', value: '100%&x=y' },
      { field: 'source', op: 'empty', value: '' },
    ],
    run: { run: 'run1', slice: { of: 'cell', part: 'label', truth: 'a “b”', model: null } },
  },
  sort: { key: 'agreement', desc: true },
  columns: ['task', 'data.lang', 'data.a.b[0]=', 'agreement'],
};

describe('the address of the task table', () => {
  it('reads back what it wrote', () => {
    expect(read(writeTaskView(full).toString())).toEqual(full);
    expect(read(writeTaskView(empty).toString())).toEqual(empty);
  });

  it('is empty for the usual view, and leaves out what is as usual', () => {
    expect(writeTaskView(empty).toString()).toBe('');
    expect(isFiltered(empty.filter)).toBe(false);
    expect(empty.columns).toEqual(DEFAULT_COLUMNS);
    expect(canonicalQuery('q=&sort=position&min=&date=imported&field=&op=is&value=&after=x')).toBe(
      '',
    );
    expect(canonicalQuery('status=OPEN&view=v1&before=1')).toBe('status=OPEN');
  });

  it('keeps sort and columns out of the filters', () => {
    const params = filterParams(full.filter);
    for (const name of ['sort', 'dir', 'col']) expect(params.has(name)).toBe(false);
    expect(readTaskView(params).filter).toEqual(full.filter);
    expect(isFiltered(read('sort=changed&col=id').filter)).toBe(false);
  });

  it('drops junk and keeps the rest', () => {
    const view = read(
      [
        'status=OPEN&status=NOPE&status=OPEN',
        'purpose=__proto__&review=FIXED',
        'min=abc&max=140&from=2026-02-30&to=yesterday&date=never',
        'sort=password&dir=sideways',
        'col=task&col=constructor&col=data.&col=data.lang&col=task',
        'field=lang&op=drop&value=x',
        'batch=&annotator=%00',
        `label=${'x'.repeat(65)}`,
      ].join('&'),
    );
    expect(view.filter).toEqual({
      ...empty.filter,
      status: ['OPEN'],
      review: ['FIXED'],
    });
    expect(view.sort).toEqual({ key: 'position', desc: false });
    expect(view.columns).toEqual(['task', 'data.lang']);
  });

  it('never lets a NUL through, which PostgreSQL refuses in text', () => {
    const view = read('q=a%00b&field=x&op=is&value=c%00d&field=y%00&op=is&value=z&label=l%00');
    expect(JSON.stringify(view)).not.toContain('\\u0000');
  });

  it('puts ranges the right way round', () => {
    const { filter } = read('min=80&max=20&from=2026-05-02&to=2026-05-01&date=completed');
    expect([filter.agreementMin, filter.agreementMax]).toEqual([20, 80]);
    expect([filter.from, filter.to]).toEqual(['2026-05-01', '2026-05-02']);
    expect(filter.dateField).toBe('completed');
  });

  it('is bounded, whatever is asked for', () => {
    const many = (name: string, n: number) =>
      Array.from({ length: n }, (_, i) => `${name}=data.f${i}`).join('&');
    expect(read(many('col', 100)).columns).toHaveLength(MAX_COLUMNS);
    expect(read(many('batch', 500)).filter.batches.length).toBeLessThanOrEqual(50);
    const rows = Array.from({ length: 20 }, () => 'field=a&op=is&value=b').join('&');
    expect(read(rows).filter.fields).toHaveLength(MAX_FIELD_FILTERS);
    expect(read(`q=${'x'.repeat(5000)}`).filter.q.length).toBeLessThanOrEqual(200);
  });
});

describe('selections', () => {
  it('reads back what it wrote', () => {
    const filter = { kind: 'filter' as const, filter: full.filter };
    expect(readSelection(selectionParams(filter))).toEqual(filter);
    const picked = { kind: 'picked' as const, ids: ['t1', 't2'] };
    expect(readSelection(selectionParams(picked))).toEqual(picked);
  });

  it('is never everything by accident', () => {
    expect(readSelection(new URLSearchParams(''))).toBeNull();
    expect(readSelection(new URLSearchParams('status=OPEN'))).toBeNull();
    expect(readSelection(new URLSearchParams('select=picked'))).toBeNull();
    expect(readSelection(new URLSearchParams('select=all&task=t1'))).toBeNull();
  });

  it('holds a bounded number of picked tasks', () => {
    const ids = Array.from({ length: MAX_PICKED + 50 }, (_, i) => `t${i}`);
    const read = readSelection(selectionParams({ kind: 'picked', ids }));
    expect(read?.kind === 'picked' && read.ids).toHaveLength(MAX_PICKED);
  });
});

describe('cursors', () => {
  const sort = { key: 'agreement' as const, desc: false };

  it('reads back what it wrote, empty values too', () => {
    for (const key of [0.5, null]) {
      const cursor = { key, position: 12, id: 't12' };
      expect(readCursor(sort, writeCursor(sort, cursor))).toEqual(cursor);
    }
  });

  it('takes nothing that is not a cursor of the same sort', () => {
    const other = writeCursor({ key: 'id', desc: false }, { key: 'a', position: 1, id: 't1' });
    for (const raw of [null, '', 'x', '{}', '[]', '["agreement"]', other, 'null']) {
      expect(readCursor(sort, raw)).toBeNull();
    }
    expect(readCursor(sort, '["agreement","0.5",1,"t1"]')).toBeNull();
    expect(readCursor(sort, '["agreement",0.5,99999999999,"t1"]')).toBeNull();
    const changed = { key: 'changed' as const, desc: true };
    expect(readCursor(changed, '["changed","tomorrow",1,"t1"]')).toBeNull();
    expect(readCursor(changed, '["changed",null,1,"t1"]')).toBeNull();
  });
});

describe('small readers', () => {
  it('finds a task number', () => {
    expect(taskNumber(' #12 ')).toBe(12);
    for (const q of ['12', '#', '#1a', '#99999999999', '#-1']) expect(taskNumber(q)).toBeNull();
  });

  it('writes numbers as ranges and stops somewhere', () => {
    expect(numberRanges([5, 1, 2, 3, 3, 9])).toBe('#1–#3, #5, #9');
    expect(numberRanges([])).toBe('');
    expect(numberRanges([1, 3, 5, 7], 2)).toBe('#1, #3 and 2 more ranges');
  });

  it('checks the name of a view', () => {
    expect(parseViewName('  Mine ')).toEqual({ ok: true, name: 'Mine' });
    expect(parseViewName(' ').ok).toBe(false);
    expect(parseViewName(null).ok).toBe(false);
    expect(parseViewName('x'.repeat(MAX_VIEW_NAME + 1)).ok).toBe(false);
  });

  it('gives a private view to its owner and a shared one to the managers', () => {
    expect(mayChangeView({ mine: true, shared: false }, false)).toBe(true);
    expect(mayChangeView({ mine: false, shared: false }, true)).toBe(false);
    expect(mayChangeView({ mine: false, shared: true }, true)).toBe(true);
    // someone who shared a view and is no manager any more
    expect(mayChangeView({ mine: true, shared: true }, false)).toBe(false);
  });

  it('puts every filter into words, each with a way to remove just that one', () => {
    const parts = filterParts(full.filter, {
      batch: (id) => `Batch ${id}`,
      annotator: () => 'Ana',
      status: (s) => s.toLowerCase(),
      review: (s) => s.toLowerCase(),
      run: 'Model run “cedar-1”: tasks the model got wrong',
    });
    expect(parts.map((p) => p.label)).toContain('Model run “cedar-1”: tasks the model got wrong');
    expect(parts.map((p) => p.label)).toContain('Agreement: 0% to 66%');
    expect(parts.map((p) => p.label)).toContain('Annotator: Ana');
    // taking them away one after the other ends at no filter
    let filter = full.filter;
    for (let n = parts.length; n > 0; n--) {
      const now = filterParts(filter, {
        batch: String,
        annotator: String,
        status: String,
        review: String,
        run: null,
      });
      expect(now).toHaveLength(n);
      filter = now[0].without;
    }
    expect(isFiltered(filter)).toBe(false);
  });
});
