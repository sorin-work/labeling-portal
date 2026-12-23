import { describe, expect, it } from 'vitest';

import {
  arrangeResults,
  cleanQuery,
  matchScore,
  MAX_QUERY,
  MAX_RECENT,
  pairScore,
  readPlace,
  readRecent,
  recentPlace,
  searchWords,
  typedNumber,
  withRecent,
  type RecentPlace,
  type Scored,
} from '~/domain/search';

const score = (query: string, name: string, also?: string) =>
  matchScore(searchWords(query), name, also);

describe('what was typed', () => {
  it('is one line of a bounded length', () => {
    expect(cleanQuery('  a\u0000b\n\tc ')).toBe('a b c');
    expect(cleanQuery('x'.repeat(500))).toHaveLength(MAX_QUERY);
  });

  it('can be a task number', () => {
    expect(typedNumber('12')).toBe(12);
    expect(typedNumber(' #12 ')).toBe(12);
    expect(typedNumber('Task 12')).toBe(12);
    expect(typedNumber('task #12')).toBe(12);
    for (const other of ['', '#', '1.5', '12a', '-3', '9999999999']) {
      expect(typedNumber(other), other).toBeNull();
    }
  });
});

describe('how well a name fits', () => {
  it('ranks the whole name, its beginning, the beginnings of words and the rest', () => {
    expect(score('Quality', 'quality')).toBe(4);
    expect(score('support t', 'Support tickets')).toBe(3);
    expect(score('tick supp', 'Support tickets')).toBe(2);
    expect(score('port', 'Support tickets')).toBe(1);
    expect(score('download', 'Export', 'download')).toBe(1);
    expect(score('support invoices', 'Support tickets')).toBe(0);
    expect(score('', 'Support tickets')).toBe(0);
  });

  it('takes what was typed as plain text', () => {
    expect(score('.*', 'Support tickets')).toBe(0);
    expect(score('100%', 'Batch 100% done')).toBe(1);
  });

  it('puts a project and a page together only when both are named', () => {
    const fits = (query: string) => pairScore(searchWords(query), 'Customer reviews', 'Quality');
    expect(fits('reviews quality')).toBe(2);
    expect(fits('qual cust')).toBe(2);
    expect(fits('quality')).toBe(0);
    expect(fits('customer reviews')).toBe(0);
    expect(fits('reviews export')).toBe(0);
    expect(pairScore(['reviews', 'kappa'], 'Customer reviews', 'Quality', 'kappa')).toBe(1);
  });
});

describe('the order of results', () => {
  const result = (group: Scored['group'], label: string, points: number): Scored => ({
    group,
    label,
    to: `/${label}`,
    score: points,
  });

  it('keeps groups together and puts the one with the best result first', () => {
    const order = arrangeResults([
      result('projects', 'a', 1),
      result('pages', 'b', 3),
      result('projects', 'c', 4),
      result('here', 'd', 3),
      result('here', 'e', 1),
    ]);
    expect(order.map((r) => r.label)).toEqual(['c', 'a', 'd', 'e', 'b']);
    expect(order[0]).not.toHaveProperty('score');
  });
});

describe('where somebody is', () => {
  it('is read from the address of the page', () => {
    expect(readPlace('/projects/p1')).toEqual({ kind: 'project', id: 'p1' });
    expect(readPlace('/projects/p1/tasks/t1?q=x')).toEqual({ kind: 'project', id: 'p1' });
    expect(readPlace('/client/projects/p1/quality')).toEqual({ kind: 'clientProject', id: 'p1' });
    expect(readPlace('/work/a1')).toEqual({ kind: 'work', id: 'a1' });
    expect(readPlace('/my-work/a1')).toEqual({ kind: 'revise', id: 'a1' });
    expect(readPlace('/review/a1')).toEqual({ kind: 'review', id: 'a1' });
    for (const other of ['', '/', '/projects', '/projects/new', '/client', '/my-work', 'x']) {
      expect(readPlace(other), other).toEqual({ kind: 'elsewhere' });
    }
  });
});

describe('what was opened last', () => {
  const place = (n: number) => ({ to: `/projects/p${n}`, label: `Project ${n}` });

  it('moves up what is opened again and keeps a few', () => {
    let list: RecentPlace[] = [];
    for (let n = 1; n <= MAX_RECENT + 1; n++) list = withRecent(list, place(n));
    expect(list).toHaveLength(MAX_RECENT);
    list = withRecent(list, place(4));
    expect(list.map((p) => p.label).slice(0, 3)).toEqual(['Project 4', 'Project 7', 'Project 6']);
    expect(list).toHaveLength(MAX_RECENT);
  });

  it('is read back only when it is a list of ours, with addresses of this app', () => {
    expect(readRecent(JSON.stringify([place(1)]))).toEqual([place(1)]);
    expect(readRecent(null)).toEqual([]);
    expect(readRecent('{')).toEqual([]);
    expect(readRecent('{"to":"/"}')).toEqual([]);
    for (const to of ['https://example.test', '//example.test', '/\\example.test', 'projects']) {
      expect(readRecent(JSON.stringify([{ to, label: 'x' }])), to).toEqual([]);
    }
  });

  it('keeps no action, no address of a person, no id from a file and nothing typed', () => {
    const task = { group: 'tasks' as const, label: 'Task 3', to: '/projects/p1/tasks/t3' };
    expect(recentPlace({ ...task, detail: 'Reviews', note: 'row-17' })).toEqual({
      label: 'Task 3',
      detail: 'Reviews',
      to: task.to,
    });
    expect(recentPlace({ ...task, post: {} })).toBeNull();
    expect(recentPlace({ ...task, keep: false })).toBeNull();
  });
});
