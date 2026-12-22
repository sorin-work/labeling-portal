import { describe, expect, it } from 'vitest';

import {
  checkChoice,
  coverageProblem,
  describeAudience,
  joinNames,
  parseTags,
  parseTeamName,
  readAudience,
  readAudienceNames,
  type Coverage,
} from '~/domain/audience';
import { describeActivity } from '~/domain/activity';

function form(fields: Array<[string, string]>) {
  const data = new FormData();
  for (const [name, value] of fields) data.append(name, value);
  return data;
}

describe('parseTags', () => {
  it('makes one tag of the ways to write it, sorted', () => {
    expect(parseTags(' French, medical ;french\n Night   shift,,')).toEqual({
      ok: true,
      tags: ['french', 'medical', 'night shift'],
    });
    expect(parseTags('  ')).toEqual({ ok: true, tags: [] });
  });

  it('refuses a tag that is too long, and too many', () => {
    expect(parseTags('x'.repeat(41)).ok).toBe(false);
    expect(parseTags('x'.repeat(40)).ok).toBe(true);
    expect(parseTags(Array.from({ length: 21 }, (_, i) => `t${i}`).join(',')).ok).toBe(false);
  });
});

describe('parseTeamName', () => {
  it('trims, and wants something of a sensible length', () => {
    expect(parseTeamName('  Night   shift ')).toEqual({ ok: true, name: 'Night shift' });
    expect(parseTeamName('   ').ok).toBe(false);
    expect(parseTeamName('x'.repeat(61)).ok).toBe(false);
  });
});

describe('readAudience', () => {
  it('reads everyone, also from a form without the fields', () => {
    expect(readAudience(form([]))).toEqual({ ok: true, choice: null });
    expect(
      readAudience(
        form([
          ['audience', 'everyone'],
          ['audienceTeam', 't1'],
        ]),
      ),
    ).toEqual({ ok: true, choice: null });
  });

  it('reads what is ticked, once each', () => {
    expect(
      readAudience(
        form([
          ['audience', 'chosen'],
          ['audienceTeam', 't2'],
          ['audienceTeam', 't1'],
          ['audienceTeam', 't1'],
          ['audienceTag', 'French'],
          ['audiencePerson', 'u1'],
        ]),
      ),
    ).toEqual({ ok: true, choice: { teamIds: ['t1', 't2'], tags: ['french'], userIds: ['u1'] } });
  });

  it('refuses a batch for nobody and a value it does not know', () => {
    expect(readAudience(form([['audience', 'chosen']])).ok).toBe(false);
    expect(readAudience(form([['audience', 'some']])).ok).toBe(false);
    expect(checkChoice({ teamIds: [], tags: [' '], userIds: [] }).ok).toBe(false);
  });
});

describe('describeAudience', () => {
  it('names teams, tags and people', () => {
    expect(describeAudience(null)).toBe('everyone');
    expect(describeAudience({ teams: [], tags: [], people: [] })).toBe('nobody');
    expect(describeAudience({ teams: ['Nurses'], tags: ['french'], people: ['Ana'] })).toBe(
      'the team “Nurses”, the tag “french” and Ana',
    );
  });

  it('cuts a long list', () => {
    expect(joinNames(['a', 'b', 'c', 'd'], 3)).toBe('a, b and 2 more');
    expect(joinNames(['a', 'b', 'c'], 3)).toBe('a, b and c');
  });

  it('reads back what the audit trail kept', () => {
    expect(readAudienceNames(null)).toBeNull();
    expect(readAudienceNames({ teams: ['A'] })).toEqual({ teams: ['A'], tags: [], people: [] });
  });
});

describe('coverageProblem', () => {
  const fine: Coverage = {
    everyone: false,
    inAudience: 3,
    onProject: 3,
    able: 3,
    overlap: 2,
    open: 10,
    stuck: 0,
  };

  it('says nothing about a batch that can be finished or is done', () => {
    expect(coverageProblem(fine)).toBeNull();
    expect(coverageProblem({ ...fine, able: 0, open: 0 })).toBeNull();
  });

  it('says why nobody can work on it', () => {
    const nobody = { ...fine, able: 0, stuck: 10 };
    expect(coverageProblem({ ...nobody, inAudience: 0, onProject: 0 })).toBe(
      'Nobody can work on it: 10 open tasks. Nobody who labels is among those it is for.',
    );
    expect(coverageProblem({ ...nobody, onProject: 0 })).toContain(
      'None of the 3 people it is for is on this project.',
    );
    expect(coverageProblem({ ...nobody, inAudience: 1, onProject: 0 })).toContain(
      'The one person it is for is not on this project.',
    );
    expect(coverageProblem(nobody)).toContain('has passed the qualification test');
    expect(coverageProblem({ ...nobody, everyone: true, onProject: 0 })).toContain(
      'no annotator on this project',
    );
  });

  it('says that the overlap asks for more people than there are', () => {
    expect(coverageProblem({ ...fine, able: 2, overlap: 3, stuck: 10 })).toBe(
      '10 open tasks can never be finished. A task needs answers from 3 different people, and only 2 people can get this batch.',
    );
  });

  it('says that some tasks ran out of people', () => {
    expect(coverageProblem({ ...fine, stuck: 1 })).toBe(
      '1 of 10 open tasks can never be finished. Too few of the 3 people who can get this batch are left who have not done or skipped it already.',
    );
  });
});

describe('the audit trail', () => {
  it('reads as sentences', () => {
    const nurses = { teams: ['Nurses'], tags: [], people: [] };
    expect(describeActivity('batch.audience', { name: 'B', from: null, to: nurses })).toBe(
      'changed who “B” is for, from everyone to the team “Nurses”',
    );
    expect(describeActivity('batch.imported', { name: 'B', tasks: 2, audience: nurses })).toBe(
      'imported 2 tasks as “B”, for the team “Nurses”',
    );
    expect(describeActivity('member.tags', { userName: 'Ana', from: [], to: ['a', 'b'] })).toBe(
      'changed the tags of Ana on the project from none to “a” and “b”',
    );
    expect(describeActivity('team.members', { name: 'N', added: ['Ana'], removed: ['Ben'] })).toBe(
      'added Ana to the team “N” and took Ben out of the team “N”',
    );
    expect(describeActivity('person.removed', { userName: 'Ana', teams: ['A', 'B'] })).toBe(
      'removed Ana from the organisation and from the teams “A” and “B”',
    );
  });
});
