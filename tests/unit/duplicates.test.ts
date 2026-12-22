import { describe, expect, it } from 'vitest';

import { describeActivity } from '~/domain/activity';
import {
  describeDuplicates,
  duplicateNote,
  findDuplicates,
  MAX_DUPLICATE_EXAMPLES,
  parseDuplicateChoice,
  readDuplicateCounts,
  reportDuplicates,
} from '~/domain/duplicates';

const task = (position: number) => ({ id: `t${position}`, position, batch: 'May' });
const counts = { inProject: 0, inFile: 0, leftOut: 0, complete: true };

describe('findDuplicates', () => {
  it('keeps the first row of a text and finds the ones after it', () => {
    const found = findDuplicates(['a', 'b', 'a', 'a'], new Map());
    expect([...found]).toEqual([
      [2, { first: 0 }],
      [3, { first: 0 }],
    ]);
  });

  it('counts a row once when it is in the project and twice in the file', () => {
    const found = findDuplicates(['a', 'a', 'b'], new Map([['a', task(7)]]));
    expect([...found]).toEqual([
      [0, { task: task(7) }],
      [1, { task: task(7) }],
    ]);
  });

  it('never compares a row without a hash', () => {
    expect(findDuplicates([null, null, 'a', null], new Map([['b', task(1)]])).size).toBe(0);
  });
});

describe('reportDuplicates', () => {
  const report = (hashes: string[], known: Map<string, ReturnType<typeof task>>) =>
    reportDuplicates(
      hashes.map((hash, i) => ({ line: i + 2, data: { hash } })),
      findDuplicates(hashes, known),
      { complete: true, unit: 'line', preview: (data) => String(data.hash) },
    );

  it('says where the first few of each sort are', () => {
    expect(report(['a', 'b', 'b'], new Map([['a', task(7)]]))).toEqual({
      rows: 3,
      inProject: 1,
      inFile: 1,
      leftOut: 0,
      complete: true,
      unit: 'line',
      examples: [
        { line: 2, preview: 'a', task: task(7) },
        { line: 4, preview: 'b', sameAsLine: 3 },
      ],
    });
  });

  it('has a few examples and every one in the counts', () => {
    const many = report(
      Array.from({ length: 40 }, (_, i) => (i < 20 ? 'a' : 'b')),
      new Map([['a', task(1)]]),
    );
    expect(many).toMatchObject({ inProject: 20, inFile: 19 });
    expect(many.examples).toHaveLength(2 * MAX_DUPLICATE_EXAMPLES);
  });
});

describe('what is said about them', () => {
  it('names each sort that there is', () => {
    expect(describeDuplicates({ inProject: 1, inFile: 0 })).toBe(
      '1 row is in the project already.',
    );
    expect(describeDuplicates({ inProject: 1200, inFile: 2 })).toBe(
      '1,200 rows are in the project already, and 2 rows repeat another row of the file.',
    );
  });

  it('says nothing after an import without any', () => {
    expect(duplicateNote(null)).toBe('');
    expect(duplicateNote(counts)).toBe('');
    expect(duplicateNote({ ...counts, inFile: 1, leftOut: 1 })).toBe(
      ' Left out 1 row that was there already.',
    );
    expect(duplicateNote({ ...counts, inProject: 2, complete: false })).toBe(
      ' Took in 2 rows that were there already. Not every older task could be compared yet.',
    );
  });

  it('is in the audit trail', () => {
    const of = (detail: object) => describeActivity('batch.imported', { name: 'B', ...detail });
    expect(of({ tasks: 3 })).toBe('imported 3 tasks as “B”');
    expect(of({ tasks: 3, leftOut: 1 })).toBe(
      'imported 3 tasks as “B”, leaving out 1 row that was there already',
    );
    expect(of({ tasks: 3, duplicates: 2, via: 'api' })).toBe(
      'imported 3 tasks as “B” through the API, 2 of them there already',
    );
  });

  it('reads back what a batch keeps, and nothing else', () => {
    expect(readDuplicateCounts({ ...counts, inFile: 3 })).toEqual({ ...counts, inFile: 3 });
    for (const value of [null, 'x', [], {}, { ...counts, leftOut: -1 }]) {
      expect(readDuplicateCounts(value)).toBeNull();
    }
    expect(parseDuplicateChoice('skip')).toBe('skip');
    expect(parseDuplicateChoice('SKIP')).toBeNull();
    expect(parseDuplicateChoice(null)).toBeNull();
  });
});
