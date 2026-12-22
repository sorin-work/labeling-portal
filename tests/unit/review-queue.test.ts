import { describe, expect, it } from 'vitest';

import { isFiltered, readReviewFilter, sampleFilterOf, withFilter } from '~/domain/review-queue';

const read = (query: string) => readReviewFilter(new URLSearchParams(query));

describe('review queue filters', () => {
  it('reads the filters it knows and nothing else', () => {
    expect(read('annotator=u1&batch=b1&sample=FLAGGED&page=3')).toEqual({
      annotator: 'u1',
      batch: 'b1',
      sample: 'FLAGGED',
    });
    expect(read('annotator=&batch=&sample=')).toEqual({});
    expect(read('sample=NOT_DRAWN')).toEqual({});
    expect(read('sample=constructor')).toEqual({});
  });

  it('writes them back into an address', () => {
    expect(withFilter('/review/a1', {})).toBe('/review/a1');
    expect(withFilter('/review/a1', read('annotator=u1&sample=ALL'))).toBe(
      '/review/a1?annotator=u1&sample=ALL',
    );
    expect(withFilter('/projects/p1/review', {}, { done: '1' })).toBe('/projects/p1/review?done=1');
    expect(isFiltered({})).toBe(false);
    expect(isFiltered({ batch: 'b1' })).toBe(true);
  });

  it('files a submission under the reason it waits', () => {
    expect(sampleFilterOf(null)).toBe('ALL');
    expect(sampleFilterOf('DRAWN')).toBe('DRAWN');
  });
});
