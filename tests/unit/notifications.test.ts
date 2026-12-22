import { describe, expect, it } from 'vitest';

import { describeNotification, NOTIFICATION_KINDS } from '~/domain/notifications';

describe('describeNotification', () => {
  it('says what happened without any answer or reason', () => {
    const base = { projectName: 'Sentiment', position: 7, actorName: 'Rafael' };
    expect(describeNotification('review.sent_back', base)).toBe(
      'Rafael sent back your work on task #7 in “Sentiment”. It needs changes.',
    );
    expect(describeNotification('review.fixed', base)).toBe(
      'Rafael corrected your work on task #7 in “Sentiment”.',
    );
    expect(describeNotification('dispute.resolved', { ...base, outcome: 'OVERTURNED' })).toBe(
      'Rafael overturned the decision you disputed on task #7 in “Sentiment”.',
    );
    expect(
      describeNotification('dispute.resolved', { ...base, outcome: 'UPHELD', role: 'reviewer' }),
    ).toBe('Rafael upheld your decision on task #7 in “Sentiment” after a dispute.');
    expect(
      describeNotification('gold.rescored', { projectName: 'Sentiment', from: 0, to: 1 }),
    ).toBe(
      'Your score on a gold task in “Sentiment” changed from 0% to 100% after its expected answer was corrected.',
    );
  });

  it('names the due date that the forecast passed, and never an amount', () => {
    expect(
      describeNotification('forecast.due', { projectName: 'Sentiment', dueDate: '2027-01-10' }),
    ).toBe('The forecast for “Sentiment” is past its due date (2027-01-10).');
    expect(
      describeNotification('forecast.budget', { projectName: 'Sentiment', budgetCents: 5000 }),
    ).toBe('The cost of “Sentiment”, with the estimate for what is left, is over its budget.');
  });

  it('names one’s own work by its reference and other work by the task', () => {
    const own = { projectName: 'Sentiment', actorName: 'Rafael', ref: 'ABC123' };
    const other = { projectName: 'Sentiment', actorName: 'Ana', position: 7 };
    expect(describeNotification('comment.opened', own)).toBe(
      'Rafael commented on your work ABC123 in “Sentiment”.',
    );
    expect(describeNotification('comment.opened', other)).toBe(
      'Ana asked a question about task #7 in “Sentiment”.',
    );
    expect(describeNotification('comment.reply', own)).toBe(
      'Rafael replied to a comment on your work ABC123 in “Sentiment”.',
    );
    expect(describeNotification('comment.mention', other)).toBe(
      'Ana mentioned you in a comment on task #7 in “Sentiment”.',
    );
  });

  it('says what an automation saw and proposes, without a measured number', () => {
    const about = { projectName: 'Sentiment', name: 'Gold', userName: 'Ann' };
    expect(
      describeNotification('automation.message', {
        ...about,
        what: 'the batch “March” is done',
        message: 'Export it.',
      }),
    ).toBe('In “Sentiment”, the batch “March” is done. Export it.');
    expect(
      describeNotification('automation.proposal', { ...about, proposal: 'take_off_queue' }),
    ).toBe(
      'The automation “Gold” in “Sentiment” proposes to give Ann no new tasks. It needs a decision.',
    );
  });

  it('reads an unknown kind as its name, and has a sentence for every kind', () => {
    expect(describeNotification('something.new', {})).toBe('something.new');
    for (const kind of Object.keys(NOTIFICATION_KINDS)) {
      expect(describeNotification(kind, {})).not.toBe(kind);
    }
  });
});
