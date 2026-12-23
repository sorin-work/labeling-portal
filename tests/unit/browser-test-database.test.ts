import { describe, expect, it } from 'vitest';

import { DEFAULT_URL, readTestDatabase } from '../browser/database';

describe('the database of the browser tests', () => {
  it('takes one that is named for them', () => {
    expect(readTestDatabase(DEFAULT_URL)).toEqual({
      url: DEFAULT_URL,
      name: 'labeling_e2e',
      serverUrl: 'postgresql://labeling:labeling@localhost:5432/postgres',
    });
  });

  it.each([
    'postgresql://labeling:labeling@localhost:5432/labeling',
    'postgresql://labeling:labeling@localhost:5432/labeling_test',
    'postgresql://labeling:labeling@localhost:5432/labeling_e2e_backup',
    'postgresql://labeling:labeling@localhost:5432/_e2e',
    'postgresql://labeling:labeling@localhost:5432/',
    'postgresql://labeling:labeling@localhost:5432/a%22;drop_e2e',
    'postgresql://labeling:labeling@localhost:5432/labeling?x=_e2e',
  ])('leaves %s alone', (address) => {
    expect(() => readTestDatabase(address)).toThrow(/has to end in _e2e/);
  });

  it('refuses another schema and what is no address', () => {
    expect(() => readTestDatabase(`${DEFAULT_URL}?schema=other`)).toThrow(/schema "public"/);
    expect(() => readTestDatabase('labeling_e2e')).toThrow(/is not an address/);
  });
});
