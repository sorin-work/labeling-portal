import { describe, expect, it } from 'vitest';

import { describeActivity } from '~/domain/activity';
import {
  activeCategories,
  categoriesFor,
  categoriesText,
  categoryChanges,
  categoryTable,
  countsText,
  ERROR_CATEGORIES,
  labelsIn,
  MAX_CATEGORIES,
  MAX_CATEGORY_LABEL,
  MAX_KEPT_CATEGORIES,
  parseCategories,
  parsePicked,
  pickedLabels,
  readCategories,
  readPicked,
  shownCategories,
  weekOf,
  type CategoryCount,
  type CategoryRow,
  type ErrorCategory,
} from '~/domain/error-categories';

const LIST: ErrorCategory[] = [
  { key: 'missed', label: 'Missed entity' },
  { key: 'other', label: 'Something else', needsNote: true },
  { key: 'short', label: 'Too short', removed: true },
];

const row = (label: string, key?: string, needsNote = false): CategoryRow => ({
  key,
  label,
  needsNote,
});
const save = (rows: unknown, current = LIST) => parseCategories(JSON.stringify(rows), current);
const saved = (rows: CategoryRow[], current = LIST) => {
  const result = save(rows, current);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.list;
};

describe('the standard list', () => {
  it('keeps its keys and words, which audits from before project lists read', () => {
    expect(ERROR_CATEGORIES.map((c) => [c.key, c.label])).toEqual([
      ['wrong_choice', 'Wrong label or choice'],
      ['missed', 'Something was missed'],
      ['extra', 'Something extra'],
      ['boundary', 'Wrong edges or position'],
      ['scores', 'Scores do not fit'],
      ['rationale', 'Weak or wrong rationale'],
      ['instructions', 'Instructions not followed'],
      ['other', 'Something else'],
    ]);
  });

  it('stands in for a list that was never stored, and only for that', () => {
    expect(readCategories(null, 'ner')).toEqual(categoriesFor('ner'));
    expect(readCategories(undefined, 'pairwise')).toEqual(categoriesFor('pairwise'));
    expect(readCategories([], 'ner')).toEqual([]);
  });
});

describe('a stored list', () => {
  it('is read without trusting it', () => {
    expect(
      readCategories([...LIST, null, 'x', { key: 'a' }, { key: 1, label: 'b' }], 'ner'),
    ).toEqual(LIST);
  });

  it('offers what is not removed, and reads everything', () => {
    expect(activeCategories(LIST).map((c) => c.key)).toEqual(['missed', 'other']);
    const labelOf = labelsIn(LIST);
    expect(labelOf('short')).toBe('Too short');
    // not in the list: the standard words, or the key itself
    expect(labelOf('boundary')).toBe('Wrong edges or position');
    expect(labelOf('a-key-from-later')).toBe('a-key-from-later');
  });
});

describe('saving the editor', () => {
  it('keeps the key of a renamed category and makes one for a new one', () => {
    expect(
      saved([row('Entity not marked', 'missed'), row('Wrong  type!'), row('審査')], LIST),
    ).toEqual([
      { key: 'missed', label: 'Entity not marked' },
      { key: 'wrong_type', label: 'Wrong type!' },
      { key: 'category', label: '審査' },
      { key: 'other', label: 'Something else', needsNote: true, removed: true },
      { key: 'short', label: 'Too short', removed: true },
    ]);
  });

  it('never gives a new category the key of an old one', () => {
    // "missed" is taken by one that is now called something else
    const list = saved([row('Entity', 'missed'), row('Missed'), row('Missed entity')]);
    expect(activeCategories(list).map((c) => c.key)).toEqual([
      'missed',
      'missed_2',
      'missed_entity',
    ]);
  });

  it('hides what is missing from the rows, and brings back what is among them again', () => {
    const list = saved([row('Something else', 'other', true)]);
    expect(list.find((c) => c.key === 'missed')).toEqual({ ...LIST[0], removed: true });
    const back = saved([row('Something else', 'other', true), row('Too short', 'short')], list);
    expect(activeCategories(back).map((c) => c.key)).toEqual(['other', 'short']);
  });

  it('takes a new row with the name of a removed one as that one', () => {
    const list = saved([row('Missed entity', 'missed'), row('too short')]);
    expect(list).toContainEqual({ key: 'short', label: 'too short' });
    expect(list.filter((c) => c.key.startsWith('too'))).toEqual([]);
  });

  it('adds nothing when the same form is posted twice', () => {
    const rows = [row('Missed entity', 'missed'), row('Wrong type')];
    const once = saved(rows);
    expect(categoriesText(saved(rows, once))).toBe(categoriesText(once));
    // also when a rename made room for the name of the new one
    const renamed = [row('Entity', 'missed'), row('Missed entity')];
    const first = saved(renamed);
    expect(categoriesText(saved(renamed, first))).toBe(categoriesText(first));
  });

  it('lets two categories swap their names', () => {
    const list = saved([row('Something else', 'missed'), row('Missed entity', 'other')]);
    expect(activeCategories(list).map((c) => [c.key, c.label])).toEqual([
      ['missed', 'Something else'],
      ['other', 'Missed entity'],
    ]);
  });

  it('says which row is wrong', () => {
    const result = save([
      row(' ', 'missed'),
      row('Fine'),
      row('FINE'),
      row('Too short', 'other'),
      row('x'.repeat(MAX_CATEGORY_LABEL + 1)),
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(Object.keys(result.errors.rows)).toEqual(['0', '2', '3', '4']);
    expect(result.errors.rows[2]).toMatch(/Another category/);
    expect(result.errors.rows[3]).toMatch(/Bring that one back/);
  });

  it('refuses what the page cannot have sent, and lists that are too long', () => {
    for (const text of ['', 'null', '{}', '[']) expect(parseCategories(text, LIST).ok).toBe(false);
    expect(save([row('X', 'nonsense')])).toMatchObject({ ok: false });
    expect(save([row('X', 'missed'), row('Y', 'missed')])).toMatchObject({ ok: false });
    const many = Array.from({ length: MAX_CATEGORIES + 1 }, (_, i) => row(`Number ${i}`));
    expect(save(many)).toMatchObject({ ok: false });
    expect(save(many.slice(1)).ok).toBe(true);
    const kept = Array.from({ length: MAX_KEPT_CATEGORIES }, (_, i) => ({
      key: `k${i}`,
      label: `Old ${i}`,
      removed: true,
    }));
    expect(save([row('One more')], kept)).toMatchObject({ ok: false });
    expect(save([row('Old 3', 'k3')], kept).ok).toBe(true);
  });
});

describe('the entry in the audit trail', () => {
  const describeSave = (rows: CategoryRow[], more = {}) =>
    describeActivity('project.error_categories', {
      ...categoryChanges(LIST, saved(rows)),
      ...more,
    });

  it('names what changed', () => {
    expect(
      describeSave(
        [row('Something else', 'other'), row('Entity', 'missed', true), row('Wrong type')],
        { required: true },
      ),
    ).toBe(
      'changed the categories for what was wrong: added “Wrong type”; renamed “Missed entity” to “Entity”; made “Entity” need words; let “Something else” stand without words; changed the order; required one on work that is sent back or fixed',
    );
    expect(describeSave([row('Something else', 'other', true), row('Too short', 'short')])).toBe(
      'changed the categories for what was wrong: brought back “Too short”; removed “Missed entity”',
    );
  });

  it('says nothing changed when nothing did, and survives an odd entry', () => {
    const same = [row('Missed entity', 'missed'), row('Something else', 'other', true)];
    expect(categoryChanges(LIST, saved(same))).toEqual({});
    expect(describeActivity('project.error_categories', { added: 4, renamed: ['x'] })).toBe(
      'changed the categories for what was wrong',
    );
  });
});

describe('what a reviewer picked', () => {
  const pick = (
    keys: string[],
    options: Partial<Parameters<typeof parsePicked>[1]> = {},
  ): ReturnType<typeof parsePicked> => {
    const form = new FormData();
    for (const key of keys) form.append('category', key);
    return parsePicked(form, {
      decision: 'SEND_BACK',
      feedback: 'Look again.',
      list: LIST,
      required: false,
      ...options,
    });
  };

  it('is a list of objects in the order of the project, each once', () => {
    expect(pick(['other', 'missed', 'other'])).toEqual({
      ok: true,
      picked: [{ category: 'missed' }, { category: 'other' }],
    });
    expect(pick([])).toEqual({ ok: true, picked: [] });
  });

  it('is nothing on an approval, whatever was ticked or is required', () => {
    expect(pick(['missed', 'nonsense'], { decision: 'APPROVE', required: true })).toEqual({
      ok: true,
      picked: [],
    });
  });

  it('is required only where the project says so and has something to pick', () => {
    expect(pick([], { required: true })).toMatchObject({ ok: false });
    expect(pick([], { required: true, decision: 'FIX' })).toMatchObject({ ok: false });
    expect(pick(['missed'], { required: true }).ok).toBe(true);
    expect(pick([], { required: true, list: [LIST[2]] }).ok).toBe(true);
  });

  it('takes one that was removed while the page was open, and nothing unknown', () => {
    expect(pick(['short']).ok).toBe(true);
    expect(pick(['missed', 'nonsense'])).toMatchObject({ ok: false });
  });

  it('wants words next to a category that says too little', () => {
    expect(pick(['other'], { decision: 'FIX', feedback: '' })).toMatchObject({ ok: false });
    expect(pick(['missed'], { decision: 'FIX', feedback: '' }).ok).toBe(true);
  });

  it('is read back by name, and not at all once a dispute overturned the decision', () => {
    const stored = [{ category: 'short', from: 'later' }, { category: 'missed' }, 'x', null, {}];
    expect(readPicked(stored)).toEqual(['short', 'missed']);
    expect(readPicked(null)).toEqual([]);
    expect(pickedLabels(stored, LIST)).toEqual(['Too short', 'Missed entity']);
    expect(shownCategories({ categories: stored, overturnedAt: null }, LIST)).toHaveLength(2);
    expect(shownCategories({ categories: stored, overturnedAt: new Date() }, LIST)).toEqual([]);
    expect(shownCategories(undefined, LIST)).toEqual([]);
  });
});

describe('the counts', () => {
  const now = new Date('2026-12-22T10:00:00Z');
  const count = (name: string, week: string, category: string, n: number): CategoryCount => ({
    userId: name.toLowerCase(),
    name,
    week,
    category,
    count: n,
  });

  it('start a week on Monday in UTC', () => {
    expect(weekOf(new Date('2026-12-21T00:00:00Z'))).toBe('2026-12-21');
    expect(weekOf(new Date('2026-12-20T23:59:59Z'))).toBe('2026-12-14');
    expect(weekOf(new Date('2027-01-01T12:00:00Z'))).toBe('2026-12-28');
  });

  it('make a table by annotator and one by week, with the empty weeks between', () => {
    const table = categoryTable(
      [
        count('Ann', '2026-12-07', 'missed', 2),
        count('Ben', '2026-12-21', 'missed', 1),
        count('Ben', '2026-12-21', 'short', 3),
        count('Ben', '2026-12-21', 'gone', 1),
      ],
      LIST,
      now,
    );
    // in the order of the list, removed ones last; nobody picked "Something else"
    expect(table.columns).toEqual([
      { key: 'missed', label: 'Missed entity', removed: false },
      { key: 'short', label: 'Too short', removed: true },
      { key: 'gone', label: 'gone', removed: true },
    ]);
    expect(table.annotators).toEqual([
      { userId: 'ben', name: 'Ben', counts: [1, 3, 1], total: 5 },
      { userId: 'ann', name: 'Ann', counts: [2, 0, 0], total: 2 },
    ]);
    expect(table.weeks).toEqual([
      { week: '2026-12-07', counts: [2, 0, 0], total: 2 },
      { week: '2026-12-14', counts: [0, 0, 0], total: 0 },
      { week: '2026-12-21', counts: [1, 3, 1], total: 5 },
    ]);
    expect(countsText(table, 'ben')).toBe('Missed entity: 1 | Too short: 3 | gone: 1');
    expect(countsText(table, 'nobody')).toBe('');
  });

  it('leave weeks from before the last twelve to the table by annotator', () => {
    const table = categoryTable([count('Ann', '2026-01-05', 'missed', 2)], LIST, now);
    expect(table.weeks).toEqual([]);
    expect(table.annotators[0].total).toBe(2);
    expect(categoryTable([], LIST, now)).toEqual({ columns: [], annotators: [], weeks: [] });
  });
});
