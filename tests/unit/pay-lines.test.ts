import { describe, expect, it } from 'vitest';

import { describeActivity } from '~/domain/activity';
import { reviewsToFinish } from '~/domain/cost-forecast';
import { parseCsv } from '~/domain/csv';
import { describeNotification } from '~/domain/notifications';
import { payCsv, type PayRow } from '~/domain/pay-csv';
import {
  approversOf,
  carriedOf,
  momentOf,
  needsSecondAdmin,
  paidOf,
  parseLineLimit,
  parsePayLine,
  parseReviewRate,
  payStatements,
  totalCarried,
  totalPaid,
  type PayEntry,
} from '~/domain/pay-lines';
import { computePayouts, type PaidWork } from '~/domain/payouts';
import { plannedReviews } from '~/domain/review-stages';

const TODAY = '2026-12-22';

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  const all = {
    userId: 'u1',
    direction: 'add',
    amount: '12.50',
    reason: 'Helped train the new people',
    day: TODAY,
    requestKey: 'k1',
    ...values,
  };
  for (const [key, value] of Object.entries(all)) data.set(key, value);
  return data;
}

const errorsOf = (values: Record<string, string>) => {
  const parsed = parsePayLine(form(values), TODAY);
  return parsed.ok ? [] : Object.keys(parsed.errors);
};

const person = (id: string, name: string) => ({
  userId: id,
  name,
  email: `${name.toLowerCase()}@example.test`,
});
const work = (over: Partial<PaidWork> = {}): PaidWork => ({
  ...person('u1', 'Ann'),
  projectId: 'p1',
  projectName: 'Sentiment',
  payMode: 'PER_TASK',
  rateCents: 25,
  activeSeconds: 60,
  ...over,
});
const entry = (amountCents: number, over: Partial<PayEntry> = {}): PayEntry => ({
  ...person('u1', 'Ann'),
  id: `e${amountCents}`,
  kind: 'line',
  amountCents,
  reason: 'A reason',
  projectId: null,
  projectName: null,
  day: '2026-03-10',
  madeBy: 'Ada',
  runId: null,
  ...over,
});

describe('the form of a pay line', () => {
  it('reads whole cents, and takes the sign from the choice', () => {
    expect(parsePayLine(form({}), TODAY)).toMatchObject({
      ok: true,
      value: { amountCents: 1250, projectId: null, day: TODAY },
    });
    expect(parsePayLine(form({ direction: 'take', amount: '0.1' }), TODAY)).toMatchObject({
      value: { amountCents: -10 },
    });
    // no float on the way: 1.1 + 2.2 style numbers stay what they say
    expect(parsePayLine(form({ amount: '1,234.29' }), TODAY)).toMatchObject({
      value: { amountCents: 123_429 },
    });
  });

  it('refuses an amount with a sign, of nothing, with a third decimal or too large', () => {
    for (const amount of ['-5', '+5', '0', '0.00', '1.005', '', 'five', '1e3', '100000.01']) {
      expect(errorsOf({ amount }), amount).toEqual(['amount']);
    }
    expect(errorsOf({ amount: '100000' })).toEqual([]);
  });

  it('asks for a person, a direction and a reason', () => {
    expect(errorsOf({ userId: '', direction: '', reason: '  \n ' })).toEqual([
      'userId',
      'direction',
      'reason',
    ]);
    expect(errorsOf({ reason: 'x'.repeat(501) })).toEqual(['reason']);
  });

  it('takes a day up to 92 days back, none to come and none that is not there', () => {
    expect(errorsOf({ day: '2026-12-23' })).toEqual(['day']);
    expect(errorsOf({ day: '2026-02-30' })).toEqual(['day']);
    expect(errorsOf({ day: '2025-12-22' })).toEqual(['day']);
    expect(errorsOf({ day: '2026-09-21' })).toEqual([]);
    expect(errorsOf({ day: '2026-09-20' })).toEqual(['day']);
    expect(parsePayLine(form({ day: '' }), TODAY)).toMatchObject({ value: { day: TODAY } });
  });

  it('counts from now for today and from noon for a day before', () => {
    const now = new Date('2026-12-22T00:03:00Z');
    expect(momentOf(TODAY, now)).toBe(now);
    expect(momentOf('2026-12-21', now)).toEqual(new Date('2026-12-21T12:00:00Z'));
  });
});

describe('the second admin', () => {
  it('is needed over the amount, either way, and not at it', () => {
    expect(needsSecondAdmin(10_000, 10_000)).toBe(false);
    expect(needsSecondAdmin(10_001, 10_000)).toBe(true);
    expect(needsSecondAdmin(-10_001, 10_000)).toBe(true);
    expect(needsSecondAdmin(1, 0)).toBe(true);
    expect(needsSecondAdmin(9_999_999, null)).toBe(false);
  });

  it('is neither who made the line nor who it is for', () => {
    const admins = ['a', 'b', 'c'].map((userId) => ({ userId }));
    expect(approversOf(admins, { madeById: 'a', userId: 'b' })).toEqual([{ userId: 'c' }]);
    expect(approversOf(admins.slice(0, 2), { madeById: 'a', userId: 'b' })).toEqual([]);
  });

  it('reads the amount: empty is never and 0 is always', () => {
    expect(parseLineLimit(' ')).toEqual({ ok: true, value: null });
    expect(parseLineLimit('0')).toEqual({ ok: true, value: 0 });
    expect(parseLineLimit('1,000')).toEqual({ ok: true, value: 100_000 });
    expect(parseLineLimit('-1').ok).toBe(false);
    expect(parseLineLimit('999999999').ok).toBe(false);
  });
});

describe('the rate for a review decision', () => {
  it('is off when empty or 0, and stays as it is when the form has no field', () => {
    expect(parseReviewRate('')).toEqual({ ok: true, value: null });
    expect(parseReviewRate('0.00')).toEqual({ ok: true, value: null });
    expect(parseReviewRate(null)).toEqual({ ok: true, value: undefined });
    expect(parseReviewRate('0.05')).toEqual({ ok: true, value: 5 });
    expect(parseReviewRate('abc').ok).toBe(false);
    expect(parseReviewRate('1000.01').ok).toBe(false);
  });
});

describe('a period, person by person', () => {
  const statements = (paid: PaidWork[], reviews: PaidWork[], entries: PayEntry[]) =>
    payStatements(computePayouts(paid).lines, computePayouts(reviews).lines, entries);

  it('is the pay report as it was when there is nothing but work', () => {
    const { lines, totalCents } = computePayouts([work(), work({ rateCents: 40 })]);
    const [only] = payStatements(lines, [], []);
    expect(only).toMatchObject(lines[0]);
    expect(only.balanceCents).toBe(65);
    expect(totalPaid([only])).toBe(totalCents);
  });

  it('adds reviews and lines to the work, for people who have only one of them too', () => {
    const all = statements(
      [work()],
      [
        work({ ...person('u2', 'Rita'), rateCents: 5, count: 3, activeSeconds: 0 }),
        work({ rateCents: 5, activeSeconds: 0 }),
      ],
      [entry(100), entry(700, person('u3', 'Zoe'))],
    );
    expect(all.map((s) => [s.name, s.amountCents, s.reviewCents, s.entryCents])).toEqual([
      ['Ann', 25, 5, 100],
      ['Rita', 0, 15, 0],
      ['Zoe', 0, 0, 700],
    ]);
    expect(all.map((s) => s.balanceCents)).toEqual([130, 15, 700]);
    // decisions are not tasks
    expect(all[1]).toMatchObject({ tasks: 0, decisions: 3 });
    expect(totalPaid(all)).toBe(845);
  });

  it('never takes one person’s minus off what others get', () => {
    const all = statements([work({ ...person('u2', 'Ben') })], [], [entry(-300)]);
    expect(all.map((s) => s.balanceCents)).toEqual([-300, 25]);
    expect(totalPaid(all)).toBe(25);
    expect(totalCarried(all)).toBe(-300);
    expect([paidOf(-300), carriedOf(-300), paidOf(25), carriedOf(25)]).toEqual([0, -300, 25, 0]);
  });
});

describe('the pay file', () => {
  const row = { ...computePayouts([work()]).lines[0].projects[0], name: 'Ann', email: 'a@b.test' };
  const rows: PayRow[] = [{ ...row, type: 'work' }];

  it('has the columns it always had while there is nothing but work', () => {
    expect(payCsv(rows)).toBe(
      'name,email,project,pay_mode,rate_usd,tasks,hours,amount_usd\r\n' +
        'Ann,a@b.test,Sentiment,per task,0.25,1,0.02,0.25\r\n',
    );
  });

  it('puts the type, the day and the reason behind them, and an amount below zero is a number', () => {
    const file = payCsv([
      ...rows,
      { ...row, type: 'review', rateCents: 5, tasks: 2, amountCents: 10 },
      { ...entry(-510, { reason: '=HYPERLINK("x")' }), type: 'entry' },
    ]);
    const { header, rows: lines } = parseCsv(file);
    expect(header.slice(8)).toEqual(['type', 'day', 'reason']);
    expect(lines.map((l) => l.values.slice(3))).toEqual([
      ['per task', '0.25', '1', '0.02', '0.25', 'work', '', ''],
      ['per decision', '0.05', '2', '', '0.10', 'review', '', ''],
      // the reason is text somebody wrote, so it is guarded against being run
      ['', '', '', '', '-5.10', 'adjustment', '2026-03-10', '\'=HYPERLINK("x")'],
    ]);
  });
});

describe('the estimate for reviews still to come', () => {
  const day = { day: '2026-12-01', handedIn: 0, seconds: 0, gold: 0, paused: false };
  const input = {
    status: 'ACTIVE' as const,
    rateCents: 5,
    planned: 1.5,
    decisions: 40,
    days: [{ ...day, accepted: 20 }],
    left: { tasks: 10, toHandIn: 5, toAccept: 11, expectedExtras: 3, adjudication: 0 },
  };

  it('goes from the settings to what happened lately, in whole cents', () => {
    // 11 x 1.5 = 16.5 decisions at least, 14 x 2 = 28 at most
    expect(reviewsToFinish(input)).toEqual({ lowCents: 80, highCents: 140 });
    // too little was accepted to say how it went
    expect(reviewsToFinish({ ...input, days: [{ ...day, accepted: 3 }] })).toEqual({
      lowCents: 80,
      highCents: 105,
    });
    expect(reviewsToFinish({ ...input, rateCents: null })).toEqual({ lowCents: 0, highCents: 0 });
  });

  it('counts the shares of the stages', () => {
    const stage = (key: string, share: number) => ({
      key,
      name: key,
      who: { kind: 'reviewers' },
      share,
      sendBack: 'annotator',
    });
    const project = {
      reviewRequired: true,
      reviewSamplePercent: 50,
      reviewStages: null as unknown,
    };
    expect(plannedReviews(project)).toBe(0.5);
    expect(plannedReviews({ ...project, reviewStages: [stage('a', 100), stage('b', 25)] })).toBe(
      0.75,
    );
    expect(plannedReviews({ ...project, reviewRequired: false })).toBe(0);
  });
});

describe('what is written down', () => {
  it('says in the trail what was done, with the amount', () => {
    const line = { userName: 'Ann', amountCents: -500, projectName: 'Sentiment' };
    expect(describeActivity('payline.made', line)).toBe(
      'took $5.00 off the pay of Ann for the project “Sentiment”',
    );
    expect(
      describeActivity('payline.made', { userName: 'Ann', amountCents: 500, waits: true }),
    ).toBe('added $5.00 to the pay of Ann, which waits for a second admin');
    expect(describeActivity('payline.decided', { ...line, decision: 'approve' })).toBe(
      'approved a pay line: -$5.00 for Ann',
    );
    expect(describeActivity('org.pay_line_limit', { from: 10_000, to: null })).toBe(
      'changed what needs a second admin from lines over $100.00 to no line',
    );
    expect(
      describeActivity('payrun.closed', {
        from: '2026-03-01',
        to: '2026-03-31',
        totalCents: 105,
        people: 2,
        carriedCents: -300,
      }),
    ).toContain('$1.05 for 2 people, with -$3.00 carried over into the next period');
  });

  it('names no amount in a notification', () => {
    for (const kind of ['pay.line', 'pay.carried', 'pay.line_waiting', 'pay.line_decided']) {
      const text = describeNotification(kind, {
        actorName: 'Ada',
        amountCents: 500,
        reason: 'Secret',
        from: '2026-03-01',
        to: '2026-03-31',
      });
      expect(text).not.toBe(kind);
      expect(text).not.toMatch(/\$|500|5\.00|Secret/);
    }
  });
});
