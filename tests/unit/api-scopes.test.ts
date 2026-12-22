import { describe, expect, it } from 'vitest';

import { describeActivity } from '~/domain/activity';
import { API_SCOPES, describeScopes, readScopes, scopeRefusal } from '~/domain/api-scopes';

describe('the scopes of a token', () => {
  it('are read from a form in one order, each once, without what is no scope', () => {
    expect(readScopes(['manage', 'read', 'read', 'label', 'READ', null])).toEqual([
      'READ',
      'MANAGE',
    ]);
    expect(readScopes([])).toEqual([]);
  });

  it('are said in words', () => {
    expect(describeScopes(['READ'])).toBe('read');
    expect(describeScopes(['IMPORT', 'READ'])).toBe('read and import');
    expect(describeScopes(['MANAGE', 'IMPORT', 'READ'])).toBe('read, import and manage');
    expect(describeScopes([])).toBe('nothing');
  });

  it('say what is missing when they are refused', () => {
    // what a script that imports was told before there were scopes
    expect(scopeRefusal(['READ'], 'IMPORT')).toBe('This token is read-only.');
    expect(scopeRefusal(['READ'], 'MANAGE')).toContain('needs the scope manage');
    expect(scopeRefusal(['IMPORT', 'MANAGE'], 'READ')).toBe(
      'This token may import and manage. This call needs the scope read.',
    );
  });

  it('are each explained', () => {
    for (const { label, explains } of Object.values(API_SCOPES)) {
      expect(label).not.toBe('');
      expect(explains).toMatch(/\.$/);
    }
  });
});

describe('the audit trail', () => {
  const apiToken = { id: 't', name: 'Nightly' };

  it('names the token of a change, once, and nothing for a change on a page', () => {
    const paused = describeActivity('batch.paused', { name: 'March', apiToken });
    expect(paused).toMatch(/, through the API with the token “Nightly”$/);
    expect(describeActivity('batch.paused', { name: 'March' })).not.toContain('API');
    const imported = { name: 'March', tasks: 3, via: 'api', apiToken };
    expect(describeActivity('batch.imported', imported).match(/API/g)).toHaveLength(1);
  });

  it('says the scopes of a new token, and still reads the entries from before', () => {
    const made = (detail: object) => describeActivity('token.created', { name: 'x', ...detail });
    expect(made({ scopes: ['READ', 'MANAGE'] })).toContain('read and manage');
    expect(made({ readOnly: true })).toContain('read');
    expect(made({ readOnly: true })).not.toBe(made({ readOnly: false }));
  });
});
