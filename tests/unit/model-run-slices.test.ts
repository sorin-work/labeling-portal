import { describe, expect, it } from 'vitest';

import {
  otherRuns,
  readRunFilter,
  readSlice,
  sliceWords,
  writeRunFilter,
  writeSlice,
  type RunSlice,
} from '~/domain/model-run-slices';
import { runParts } from '~/domain/model-runs';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';

const slices: RunSlice[] = [
  { of: 'right' },
  { of: 'wrong' },
  { of: 'agreed' },
  { of: 'open' },
  { of: 'missing' },
  { of: 'cell', part: 'label', truth: 'very "positive"', model: 'été, [1]' },
  { of: 'cell', part: 'label', truth: null, model: 'neutral' },
  { of: 'cell', part: 'label', truth: 'neutral', model: null },
  { of: 'off', part: 'entity', value: 'ORG' },
  { of: 'found', part: 'label', value: 'neutral' },
  { of: 'missed', part: 'label', value: 'neutral' },
  { of: 'extra', part: 'label', value: 'neutral' },
  { of: 'than', other: 'r2', among: ['r1', 'r2'] },
  { of: 'all', right: false, among: ['r1', 'r2'] },
];

describe('slices of a run', () => {
  it('come back from an address as they were written', () => {
    for (const slice of slices) {
      expect(readSlice(writeSlice(slice))).toEqual(slice);
      const filter = { run: 'r1', slice };
      expect(readRunFilter(writeRunFilter(filter))).toEqual(filter);
    }
  });

  it('are nothing when somebody wrote the address by hand', () => {
    const bad = [
      null,
      '',
      'wrong',
      '{"of":"wrong"}',
      '["other"]',
      '["wrong","more"]',
      '["cell","label"]',
      '["cell","label",1,"b"]',
      '["found","label","a\\u0000b"]',
      '["than","r2; DROP TABLE","r1"]',
      '["all",true,["r1"]]',
      `["found","label","${'x'.repeat(3000)}"]`,
    ];
    for (const raw of bad) expect(readSlice(raw), String(raw)).toBeNull();
    expect(readRunFilter('["wrong"]')).toBeNull();
    expect(readRunFilter('["bad id!",["wrong"]]')).toBeNull();
  });

  it('are said in words, each in its own', () => {
    const parts = runParts(SCHEMA_TEMPLATES.text_classification);
    const words = slices.map((slice) => sliceWords(slice, parts, (id) => `run ${id}`));
    expect(new Set(words).size).toBe(slices.length);
    expect(words).toContain('the model got right and “run r2” got wrong');
    expect(words).toContain('with “neutral” that the model did not find');
  });

  it('name the other runs they need', () => {
    expect(slices.filter((slice) => otherRuns(slice).length > 0)).toHaveLength(2);
  });
});
