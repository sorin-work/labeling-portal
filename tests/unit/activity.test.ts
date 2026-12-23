import { describe, expect, it } from 'vitest';

import {
  ACTIVITY_ACTIONS,
  describeActivity,
  describeSettingsChanges,
  isActivityAction,
  settingsChanges,
  type ProjectSettings,
} from '~/domain/activity';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';

const settings: ProjectSettings = {
  name: 'Sentiment',
  description: '',
  instructions: 'Read the text.',
  overlap: 1,
  timeLimitMinutes: 30,
  reviewRequired: true,
  reviewSamplePercent: 100,
  disputeWindowDays: 14,
  goldFeedback: true,
  queueOrder: 'IN_ORDER',
  goldEvery: null,
  agreementThreshold: null,
  maxExtraAnnotators: 1,
  dailyTaskLimit: null,
  workLayout: 'STANDARD',
  workLayoutLocked: false,
  qualificationRequired: false,
  qualificationPassPercent: 80,
  payMode: 'PER_TASK',
  rateCents: 8,
};

describe('settingsChanges', () => {
  it('maps each changed field to before and after, and leaves the rest out', () => {
    expect(settingsChanges(settings, { ...settings })).toEqual({});
    expect(settingsChanges(settings, { ...settings, rateCents: 10, goldEvery: 20 })).toEqual({
      goldEvery: [null, 20],
      rateCents: [8, 10],
    });
  });

  it('keeps the instructions as two lengths, never the text', () => {
    const changes = settingsChanges(settings, { ...settings, instructions: 'A secret plan.' });
    expect(changes).toEqual({ instructions: [14, 14] });
    expect(JSON.stringify(changes)).not.toContain('secret');
    // only whitespace around it is no change
    expect(settingsChanges(settings, { ...settings, instructions: ' Read the text.\n' })).toEqual(
      {},
    );
  });
});

describe('describeSettingsChanges', () => {
  it('words every kind of field', () => {
    expect(
      describeSettingsChanges({
        rateCents: [8, 10],
        payMode: ['PER_TASK', 'HOURLY'],
        reviewRequired: [true, false],
        timeLimitMinutes: [30, 45],
        goldEvery: [null, 20],
        name: ['A', 'B'],
        instructions: [10, 25],
      }),
    ).toEqual([
      'the rate from $0.08 to $0.10',
      'the pay mode from per task to hourly',
      'review from on to off',
      'the time limit from 30 minutes to 45 minutes',
      'gold spacing from none to one in 20',
      'the name from “A” to “B”',
      'the instructions (10 to 25 characters)',
    ]);
  });

  it('diffs a schema pair again', () => {
    const before = SCHEMA_TEMPLATES.text_classification;
    const after = { ...before, labels: [...before.labels, 'spam'] };
    expect(describeSettingsChanges({ schema: [before, after] })).toEqual([
      'the task schema (added the label “spam”)',
    ]);
  });

  it('skips what is not a pair', () => {
    expect(describeSettingsChanges(null)).toEqual([]);
    expect(describeSettingsChanges({ rateCents: 5, name: ['only one'] })).toEqual([]);
  });
});

describe('describeActivity', () => {
  it('has a sentence for every action it records', () => {
    for (const action of Object.keys(ACTIVITY_ACTIONS)) {
      const text = describeActivity(action, {});
      expect(text, action).not.toBe(action);
      expect(text.length, action).toBeGreaterThan(5);
    }
  });

  it('tells signing out everywhere apart from an admin ending the sessions', () => {
    expect(describeActivity('person.sessions_ended', { userName: 'Dana', own: true })).toBe(
      'signed out everywhere',
    );
    expect(describeActivity('person.sessions_ended', { userName: 'Dana', own: false })).toBe(
      'ended every session of Dana',
    );
    expect(
      describeActivity('token.revoked', { name: 'Nightly', prefix: 'lp_ab', userName: 'Dana' }),
    ).toBe('revoked the API token “Nightly” (lp_ab…) of Dana');
  });

  it('names the person from the entry, so it reads the same once they are gone', () => {
    expect(describeActivity('person.password', { userId: 'u1', userName: 'Dana' })).toBe(
      'set a new password for Dana',
    );
    expect(
      describeActivity('person.role', {
        userName: 'Dana',
        from: 'ANNOTATOR',
        to: 'PROJECT_MANAGER',
      }),
    ).toBe('changed the role of Dana from annotator to project manager');
    expect(
      describeActivity('review.decided', {
        userName: 'Ann',
        decision: 'SEND_BACK',
        position: 4,
        qaScore: 2,
      }),
    ).toBe('sent back the work of Ann on task #4 (QA 2)');
    expect(describeActivity('project.settings', { changes: { rateCents: [8, 10] } })).toBe(
      'changed the rate from $0.08 to $0.10',
    );
  });

  it('falls back to the action name for an action it does not know', () => {
    expect(describeActivity('something.new', null)).toBe('something.new');
    expect(isActivityAction('something.new')).toBe(false);
    expect(isActivityAction('toString')).toBe(false);
    expect(isActivityAction('auth.locked')).toBe(true);
  });
});

describe('the daily limit and released claims in the trail', () => {
  it('reads as sentences', () => {
    expect(settingsChanges(settings, { ...settings, dailyTaskLimit: 40 })).toEqual({
      dailyTaskLimit: [null, 40],
    });
    expect(describeSettingsChanges({ dailyTaskLimit: [null, 40] })).toEqual([
      'the daily limit from none to 40 tasks a day',
    ]);
    expect(
      describeActivity('assignment.released', { userName: 'Ann', position: 7, seconds: 720 }),
    ).toBe('released the claim of Ann on task #7, crediting 12 minutes of their time');
    expect(
      describeActivity('assignment.released', { userName: 'Ann', position: 7, seconds: 0 }),
    ).toBe('released the claim of Ann on task #7');
  });
});

describe('spot checks and released reservations in the trail', () => {
  it('reads as sentences', () => {
    expect(
      describeActivity('review.spot_checked', {
        userName: 'Ann',
        position: 3,
        decision: 'SEND_BACK',
        qaScore: 2,
      }),
    ).toBe('spot checked the work of Ann on task #3: would have sent it back (QA 2)');
    expect(
      describeActivity('review.hold_released', {
        userName: 'Ann',
        holderName: 'Rita',
        position: 3,
      }),
    ).toBe('released the reservation Rita had on the work of Ann on task #3');
  });
});

describe('the due date and the budget in the trail', () => {
  it('names only what changed, with none for a limit that was not there', () => {
    expect(
      describeActivity('project.limits', {
        dueDate: [null, '2027-01-10'],
        budgetCents: [2000, null],
      }),
    ).toBe('changed the due date from none to 2027-01-10 and the budget from $20.00 to none');
    expect(describeActivity('project.limits', { budgetCents: [null, 123_456] })).toBe(
      'changed the budget from none to $1234.56',
    );
  });
});

describe('the client and the labels in the trail', () => {
  it('names only what changed, with none for what was empty', () => {
    expect(
      describeActivity('project.sorting', { client: ['', 'Acme'], labels: [['pilot'], []] }),
    ).toBe('changed the client from none to “Acme” and the labels from pilot to none');
    expect(describeActivity('project.sorting', { labels: [[], ['a', 'b']] })).toBe(
      'changed the labels from none to a, b',
    );
  });

  it('says which table of all projects was downloaded', () => {
    expect(describeActivity('export.numbers', { table: 'projects' })).toBe(
      'downloaded the numbers of all projects',
    );
    expect(describeActivity('export.numbers', { table: 'months' })).toBe(
      'downloaded the numbers of all projects by month',
    );
  });
});

describe('the task table in the trail', () => {
  it('says how many tasks were moved, from where, and which', () => {
    const detail = {
      tasks: 3,
      to: 'Second',
      from: [{ batchId: 'b1', name: 'First', tasks: 3 }],
      numbers: '#1–#3',
    };
    expect(describeActivity('task.moved', detail)).toBe(
      'moved 3 tasks to “Second” from “First” (3): #1–#3',
    );
  });

  it('tells sharing a view from changing, unsharing and deleting it', () => {
    const say = (change: string) => describeActivity('view.shared', { name: 'Mine', change });
    expect(new Set(['shared', 'changed', 'unshared', 'deleted'].map(say)).size).toBe(4);
    expect(say('deleted')).toBe('deleted the shared task view “Mine”');
  });

  it('says how many tasks an export of a selection held', () => {
    expect(describeActivity('export.labels', { format: 'jsonl', tasks: 1 })).toContain(
      '1 task chosen in the task table',
    );
  });
});

describe('automations in the trail', () => {
  it('says what one did after its own name, and what a manager decided', () => {
    const about = { kind: 'review_all', userName: 'Ann', name: 'Gold' };
    expect(describeActivity('automation.proposed', about)).toBe(
      'proposed to review all of the work of Ann from now on',
    );
    expect(describeActivity('automation.accepted', about)).toBe(
      'accepted a proposal of the automation “Gold”: review all of the work of Ann from now on',
    );
    expect(describeActivity('hold.ended', { ...about, kind: 'take_off_queue' })).toBe(
      'put Ann back on the queue',
    );
    expect(describeActivity('automation.turned_off', { failures: 3, why: 'It is gone' })).toBe(
      'turned itself off after 3 failed runs in a row: It is gone',
    );
  });
});
