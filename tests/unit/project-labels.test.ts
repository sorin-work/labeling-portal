import { describe, expect, it } from 'vitest';

import {
  knownSpelling,
  MAX_CLIENT_NAME,
  MAX_OWN_LABEL,
  MAX_OWN_LABELS,
  parseProjectSorting,
} from '~/domain/project-labels';

function parse(clientName: string, ownLabels: string) {
  const form = new FormData();
  form.set('clientName', clientName);
  form.set('ownLabels', ownLabels);
  return parseProjectSorting(form);
}

describe('the client and the labels of a project', () => {
  it('are tidied: spaces, case and what is there twice', () => {
    expect(parse('  Acme \n  Research ', 'Pilot, medical;  pilot,, ,\nLong  Name')).toEqual({
      ok: true,
      value: { clientName: 'Acme Research', ownLabels: ['long name', 'medical', 'pilot'] },
    });
    expect(parse('', '')).toEqual({ ok: true, value: { clientName: '', ownLabels: [] } });
    expect(parseProjectSorting(new FormData())).toMatchObject({ ok: true });
  });

  it('are refused when they are too long or too many', () => {
    expect(parse('x'.repeat(MAX_CLIENT_NAME), 'y'.repeat(MAX_OWN_LABEL)).ok).toBe(true);
    expect(parse('x'.repeat(MAX_CLIENT_NAME + 1), 'y'.repeat(MAX_OWN_LABEL + 1))).toMatchObject({
      ok: false,
      errors: { clientName: expect.any(String), ownLabels: expect.any(String) },
    });
    const many = Array.from({ length: MAX_OWN_LABELS + 1 }, (_, i) => `l${i}`);
    expect(parse('', many.join(',')).ok).toBe(false);
    expect(parse('', many.slice(1).join(',')).ok).toBe(true);
  });

  it('take the spelling that is there already', () => {
    expect(knownSpelling('acme', ['Beta', 'Acme'])).toBe('Acme');
    expect(knownSpelling('Gamma', ['Beta', 'Acme'])).toBe('Gamma');
    expect(knownSpelling('', ['Acme'])).toBe('');
  });
});
