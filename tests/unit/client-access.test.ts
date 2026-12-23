import { describe, expect, it } from 'vitest';

import {
  acceptRefusal,
  clientBatchState,
  parseClientText,
  sendBackRefusal,
  shareAuditRefusal,
  withoutNames,
  type BatchStanding,
} from '~/domain/client-access';
import { CLIENT_NOTIFICATIONS, describeNotification } from '~/domain/notifications';
import { maySeeThread, threadScope } from '~/domain/comments';
import { can, ROLES, type Capability } from '~/lib/permissions';

describe('what a client may do', () => {
  it('is following projects and deciding on batches, and nothing else', () => {
    // a capability that is added has to be named here, and is not theirs
    const everything: Record<Capability, true> = {
      manageUsers: true,
      manageProjects: true,
      viewPayouts: true,
      viewEarnings: true,
      deleteAnyVersion: true,
      review: true,
      annotate: true,
      viewQuality: true,
      exportLabels: true,
      viewAudit: true,
      manageTeams: true,
      followProjects: true,
      decideOnBatches: true,
    };
    expect((Object.keys(everything) as Capability[]).filter((c) => can('CLIENT', c))).toEqual([
      'followProjects',
      'decideOnBatches',
    ]);
    for (const role of ROLES.filter((r) => r !== 'CLIENT')) {
      expect(can(role, 'followProjects')).toBe(false);
      expect(can(role, 'decideOnBatches')).toBe(false);
    }
  });
});

describe('withoutNames', () => {
  const mark = { name: 'Mark O’Neil', email: 'mark@staff.test', label: 'Reviewer 1', close: true };
  const lea = { name: 'Léa Marchetti', email: 'lea@staff.test', label: 'someone' };

  it('replaces full names, mail addresses and mentions in any case', () => {
    expect(withoutNames('LÉA  MARCHETTI said so', [lea])).toBe('someone said so');
    expect(withoutNames('Ask lea@staff.test.', [lea])).toBe('Ask someone.');
    expect(withoutNames('le\u0301a marchetti', [lea])).toBe('someone');
    expect(
      withoutNames('@Lea M. knows', [lea], [{ text: '@Lea M.', label: 'Annotator 4' }]),
    ).toContain('Annotator 4');
  });

  it('replaces a first name only of those who take part, and only as a name', () => {
    expect(withoutNames('Mark, please mark the span.', [mark])).toBe(
      'Reviewer 1, please mark the span.',
    );
    expect(withoutNames('Markus and Léa', [mark, lea])).toBe('Markus and Léa');
  });

  it('takes the longest name, and leaves signs of a pattern alone', () => {
    const people = [
      { name: 'Ann', label: 'Annotator 1' },
      { name: 'Ann Lee', label: 'Annotator 2' },
      { name: 'J. (Jo) Doe', label: 'Annotator 3' },
    ];
    expect(withoutNames('Ann Lee and Ann, not Joanna', people)).toBe(
      'Annotator 2 and Annotator 1, not Joanna',
    );
    expect(withoutNames('J. (Jo) Doe wrote', people)).not.toContain('Jo');
    expect(withoutNames('nobody here', [])).toBe('nobody here');
  });
});

describe('where a batch stands', () => {
  const batch = (more: Partial<BatchStanding> = {}): BatchStanding => ({
    total: 3,
    finished: 3,
    decision: null,
    changed: 0,
    ...more,
  });

  it('has a word for every case', () => {
    expect(clientBatchState(batch({ total: 0, finished: 0 }))).toBe('empty');
    expect(clientBatchState(batch({ finished: 2 }))).toBe('working');
    expect(clientBatchState(batch())).toBe('ready');
    expect(clientBatchState(batch({ decision: 'SENT_BACK' }))).toBe('sent_back');
    expect(clientBatchState(batch({ decision: 'ACCEPTED' }))).toBe('accepted');
    expect(clientBatchState(batch({ decision: 'ACCEPTED', changed: 1 }))).toBe('accepted_changed');
    expect(clientBatchState(batch({ decision: 'ACCEPTED', finished: 2 }))).toBe('accepted_changed');
  });

  it('can be accepted when finished, unmarked and not accepted as it is', () => {
    expect(acceptRefusal(batch(), 0)).toBeNull();
    expect(acceptRefusal(batch(), 1)).toBe('has_marks');
    expect(acceptRefusal(batch({ finished: 2 }), 0)).toBe('not_finished');
    expect(acceptRefusal(batch({ total: 0, finished: 0 }), 0)).toBe('not_finished');
    expect(acceptRefusal(batch({ decision: 'SENT_BACK' }), 0)).toBe('with_reviewers');
    expect(acceptRefusal(batch({ decision: 'ACCEPTED' }), 0)).toBe('already_accepted');
    expect(acceptRefusal(batch({ decision: 'ACCEPTED', changed: 1 }), 0)).toBeNull();
  });

  it('can be sent back when finished, accepted or not', () => {
    expect(sendBackRefusal(batch(), 0, 'all')).toBeNull();
    expect(sendBackRefusal(batch(), 0, 'marked')).toBe('nothing_marked');
    expect(sendBackRefusal(batch(), 2, 'marked')).toBeNull();
    expect(sendBackRefusal(batch({ decision: 'ACCEPTED' }), 0, 'all')).toBeNull();
    expect(sendBackRefusal(batch({ decision: 'SENT_BACK' }), 0, 'all')).toBe('with_reviewers');
    expect(sendBackRefusal(batch({ finished: 1 }), 1, 'marked')).toBe('not_finished');
  });
});

describe('parseClientText', () => {
  it('takes out what cannot be seen, and says what is missing or too long', () => {
    expect(parseClientText(' a\r\nb\u0000\u202e ', { max: 10 })).toEqual({
      ok: true,
      value: 'a\nb',
    });
    expect(parseClientText('  ', { max: 10 })).toEqual({ ok: true, value: '' });
    expect(parseClientText(null, { max: 10, required: 'Say why.' })).toEqual({
      ok: false,
      error: 'Say why.',
    });
    expect(parseClientText('x'.repeat(11), { max: 10 }).ok).toBe(false);
  });
});

describe('what else is opened to clients', () => {
  const viewer = {
    userId: 'c1',
    orgId: 'o1',
    manages: false,
    reviews: false,
    annotates: false,
    onProject: false,
    client: true,
  };

  it('is a thread a manager opened, while the project runs', () => {
    expect(threadScope(viewer, { orgId: 'o1', status: 'ACTIVE' })).toBe('opened');
    expect(threadScope(viewer, { orgId: 'o1', status: 'ARCHIVED' })).toBe('none');
    const see = (thread: { ownerId: string | null; toClients?: boolean }) =>
      maySeeThread(viewer, { orgId: 'o1', status: 'ACTIVE' }, thread);
    expect(see({ ownerId: null })).toBe(false);
    expect(see({ ownerId: 'a1', toClients: false })).toBe(false);
    expect(see({ ownerId: 'a1', toClients: true })).toBe(true);
  });

  it('is an audit that is closed and about no single person', () => {
    const closedAt = new Date();
    expect(shareAuditRefusal({ closedAt, scope: {} })).toBeNull();
    expect(shareAuditRefusal({ closedAt: null, scope: {} })).toBe('open');
    expect(shareAuditRefusal({ closedAt, scope: { annotatorId: 'a' } })).toBe('about_a_person');
    expect(shareAuditRefusal({ closedAt, scope: { reviewerId: 'r' } })).toBe('about_a_person');
  });

  it('is told in notices that name nobody, whatever is in them', () => {
    const detail = { projectName: 'P', batchName: 'B', actorName: 'Rita', annotatorName: 'Ann' };
    for (const kind of CLIENT_NOTIFICATIONS) {
      const text = describeNotification(kind, detail);
      expect(text).toContain('P');
      expect(text).not.toMatch(/Rita|Ann/);
    }
  });
});
