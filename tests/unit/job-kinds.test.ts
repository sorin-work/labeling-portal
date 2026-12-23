import { describe, expect, it } from 'vitest';

import { JOB_KIND_NAMES, jobKindLabel } from '~/domain/job-kinds';
import { JOB_HANDLERS } from '~/models/jobs.server';

describe('the kinds of jobs', () => {
  it('are the ones there is a handler for', () => {
    expect(
      [...JOB_KIND_NAMES].sort(),
      'a new job needs a line in domain/job-kinds.ts: its words, and how to find its organisation',
    ).toEqual(Object.keys(JOB_HANDLERS).sort());
  });

  it('are the only labels', () => {
    expect(jobKindLabel('webhook')).toBe('webhook');
    expect(jobKindLabel('constructor')).toBe('other');
  });
});
