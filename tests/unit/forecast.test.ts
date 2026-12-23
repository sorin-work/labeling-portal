import { describe, expect, it } from 'vitest';

import { budgetState, costToFinish, formatEstimate } from '~/domain/cost-forecast';
import {
  addDays,
  daysBetween,
  dueState,
  forecast,
  forecastBasis,
  noForecastReason,
  openEndReason,
  pausedDays,
  type Forecast,
  type ForecastInput,
  type ForecastRange,
  type WorkDay,
  type WorkLeft,
  weekPace,
} from '~/domain/forecast';
import { parseProjectLimits } from '~/domain/project-limits';

/** A Tuesday. */
const TODAY = '2026-12-22';

/** Days up to yesterday with these counts, oldest first, and an empty today. */
function days(counts: Array<number | [number, number]>, over: Partial<WorkDay> = {}): WorkDay[] {
  const all = counts.map((c, i) => ({
    day: addDays(TODAY, i - counts.length),
    handedIn: typeof c === 'number' ? c : c[0],
    accepted: typeof c === 'number' ? c : c[1],
    seconds: 0,
    gold: 0,
    paused: false,
    ...over,
  }));
  return [...all, { day: TODAY, handedIn: 0, accepted: 0, seconds: 0, gold: 0, paused: false }];
}

const left = (toHandIn: number, toAccept = toHandIn, over: Partial<WorkLeft> = {}): WorkLeft => ({
  tasks: 1000,
  toHandIn,
  toAccept,
  expectedExtras: 0,
  adjudication: 0,
  ...over,
});

function input(over: Partial<ForecastInput>): ForecastInput {
  const history = over.days ?? days(Array<number>(14).fill(10));
  return {
    status: 'ACTIVE',
    today: TODAY,
    days: history,
    firstDay: history[0].day,
    left: left(100),
    ...over,
  };
}

function range(result: Forecast): ForecastRange {
  if (result.kind !== 'range') throw new Error(`no range: ${JSON.stringify(result)}`);
  return result;
}

describe('forecast', () => {
  it('gives a steady project a range, never one date', () => {
    // 100 left at 10 a day: 100 / 11 = 9.1, so ten days with today as the
    // first; 100 / 9 = 11.1, so twelve days from tomorrow on
    const result = range(forecast(input({})));
    expect(result).toMatchObject({
      earliest: '2026-12-31',
      latest: '2027-01-03',
      slowest: 70,
      fastest: 70,
      days: 14,
      margin: 0.1,
      daysOff: [],
    });
    // even for one answer
    const one = range(forecast(input({ left: left(1) })));
    expect([one.earliest, one.latest]).toEqual(['2026-12-22', '2026-12-23']);
  });

  it('takes the ends from the best and the slowest seven days in a row', () => {
    const uneven = days([5, 5, 5, 5, 5, 5, 5, 20, 20, 20, 20, 20, 20, 20]);
    const result = range(forecast(input({ days: uneven })));
    expect(result).toMatchObject({ slowest: 35, fastest: 140 });
    // 100 / 22 = 4.5 days from today, 100 / 4.5 = 22.2 days from tomorrow
    expect(result.earliest).toBe('2026-12-26');
    expect(result.latest).toBe('2027-01-14');
  });

  it('counts a day without work as a day with nothing done', () => {
    const gaps = days([10, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10, 0, 10]);
    const result = range(forecast(input({ days: gaps })));
    expect(result.slowest).toBe(50);
    expect(result.daysOff).toEqual([]);
  });

  it('takes weekends off when nobody worked on them, and ends on no day off', () => {
    // 14 days up to Monday 21 December; Saturdays and Sundays are empty
    const weeks = days([12, 12, 12, 12, 0, 0, 12, 12, 12, 12, 12, 0, 0, 12]);
    expect(weeks[4].day).toBe('2026-12-12');
    const result = range(forecast(input({ days: weeks, left: left(48) })));
    expect(result.daysOff).toEqual([0, 6]);
    // 12 a working day; 48 / 13.2 = 3.6: Tue Wed Thu Fri
    expect(result.earliest).toBe('2026-12-25');
    // 48 / 10.8 = 4.4: Wed Thu Fri, then Mon Tue
    expect(result.latest).toBe('2026-12-29');
    expect(forecastBasis(result)).toBe(
      'Based on the last 14 full days in UTC: the first date keeps up the best seven days in a row, the last date the slowest seven, with 10% of room on both ends and no work on Saturdays and Sundays.',
    );
  });

  it('keeps a range when both ends would land on the day after a weekend', () => {
    // looked at on Saturday the 26th, with one answer left
    const saturday = days([0, 0, 12, 12, 12, 12, 12, 0, 0, 12, 12, 12, 12, 12]).map((d) => ({
      ...d,
      day: addDays(d.day, 4),
    }));
    const result = range(
      forecast(
        input({ today: '2026-12-26', days: saturday, left: left(1), firstDay: '2026-12-01' }),
      ),
    );
    expect(result.daysOff).toEqual([0, 6]);
    expect([result.earliest, result.latest]).toEqual(['2026-12-28', '2026-12-29']);
  });

  it('leaves out the days of a pause and looks further back instead', () => {
    const before = days(Array<number>(24).fill(10));
    const history = before.map((d, i) =>
      i >= 10 && i < 20 ? { ...d, handedIn: 0, accepted: 0, paused: true } : d,
    );
    const result = range(forecast(input({ days: history })));
    expect(result).toMatchObject({ days: 14, slowest: 70, fastest: 70 });
    // without the marks, the same days would have no last date
    const unmarked = history.map((d) => ({ ...d, paused: false }));
    expect(range(forecast(input({ days: unmarked }))).latest).toBeNull();
  });

  it('counts answers and not tasks, and adds the extra annotators to expect to the last date', () => {
    const plain = range(forecast(input({ left: left(100) })));
    const extras = range(forecast(input({ left: left(100, 100, { expectedExtras: 18 }) })));
    expect(extras.earliest).toBe(plain.earliest);
    // 118 / 9 = 13.1 days instead of 11.1
    expect(extras.latest).toBe(addDays(plain.latest!, 2));
  });

  it('lets the slower stage decide: review that lags behind, or labeling that ran dry', () => {
    const lagging = days(Array<[number, number]>(14).fill([20, 5]));
    const review = range(forecast(input({ days: lagging, left: left(20, 100) })));
    expect(review).toMatchObject({ stage: 'review', slowest: 35 });
    // a backlog reviewed fast says nothing about the answers still to come
    const dry = days(Array<[number, number]>(14).fill([4, 50]));
    const labeling = range(forecast(input({ days: dry, left: left(100, 120) })));
    expect(labeling).toMatchObject({ stage: 'labeling', slowest: 28 });
    expect(daysBetween(TODAY, labeling.latest!)).toBe(28);
  });

  it('has sent-back work in what is left, after the last answer was handed in', () => {
    const result = range(forecast(input({ left: left(0, 30) })));
    expect(result.stage).toBe('review');
    expect(result.latest).toBe('2026-12-26');
  });

  it('gives no last date when a week of the last two stood still', () => {
    const history = days([10, 10, ...Array<number>(8).fill(0), 10, 10, 10, 10]);
    const result = range(forecast(input({ days: history })));
    expect(result).toMatchObject({ latest: null, openEnd: 'idle-week' });
    expect(openEndReason(result)).toContain('seven of those days in a row');
    expect(forecastBasis(result)).toContain('there is no last date');
  });

  it('gives no date that is years away', () => {
    expect(forecast(input({ left: left(1_000_000) }))).toEqual({ kind: 'none', reason: 'far' });
    const slow = days([...Array<number>(13).fill(1), 40]);
    const result = range(forecast(input({ days: slow, left: left(2000) })));
    expect(result).toMatchObject({ latest: null, openEnd: 'far' });
  });

  it('says when there is too little to go on, and why', () => {
    const reason = (over: Partial<ForecastInput>) => {
      const result = forecast(input(over));
      if (result.kind !== 'none') throw new Error('a range');
      expect(noForecastReason(result)).toMatch(/^[A-Z].*\.$/);
      return result;
    };
    expect(reason({ days: days(Array<number>(6).fill(50)) })).toMatchObject({
      reason: 'new',
      days: 6,
    });
    // the days before the first answer are not days without work
    const late = days([...Array<number>(10).fill(0), 50, 50, 50, 50]);
    expect(reason({ days: late, firstDay: late[10].day })).toMatchObject({
      reason: 'new',
      days: 4,
    });
    expect(reason({ firstDay: null })).toMatchObject({ reason: 'new', days: 0 });
    expect(reason({ days: days([...Array<number>(11).fill(0), 3, 3, 3]) }).reason).toBe('little');
    expect(reason({ days: days([...Array<number>(12).fill(0), 90, 90]) }).reason).toBe('little');
    expect(reason({ days: days([9, 9, 9, 9, 0, 0, 0, 0, 0, 0, 0]) })).toMatchObject({
      reason: 'stalled',
      stage: 'labeling',
    });
    const unreviewed = days(Array<[number, number]>(14).fill([10, 0]));
    expect(reason({ days: unreviewed })).toMatchObject({ reason: 'little', stage: 'review' });
    expect(reason({ status: 'PAUSED' }).reason).toBe('paused');
    expect(reason({ status: 'DRAFT' }).reason).toBe('draft');
    expect(reason({ status: 'ARCHIVED' }).reason).toBe('archived');
    expect(reason({ left: left(0, 0, { tasks: 0 }) }).reason).toBe('no-tasks');
    expect(reason({ left: left(0, 0, { adjudication: 2 }) }).reason).toBe('adjudication');
  });

  it('leaves more room while there are less than two weeks', () => {
    const week = range(forecast(input({ days: days(Array<number>(7).fill(10)) })));
    expect(week).toMatchObject({ days: 7, margin: 0.25 });
  });

  it('is done when every answer is accepted, whatever the state of the project', () => {
    expect(forecast(input({ left: left(0), status: 'ARCHIVED' }))).toEqual({ kind: 'done' });
  });
});

describe('pausedDays', () => {
  const list = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'];
  const at = (text: string) => new Date(`2026-12-${text}Z`);

  it('takes only days that were paused from start to end', () => {
    const changes = [
      { at: at('01T12:00:00'), from: 'ACTIVE', to: 'PAUSED' },
      { at: at('04T09:00:00'), from: 'PAUSED', to: 'ACTIVE' },
    ];
    expect([...pausedDays(list, changes, 'ACTIVE')]).toEqual(['2026-12-02', '2026-12-03']);
  });

  it('knows the state before the first change, and without any change', () => {
    const launched = [{ at: at('03T00:00:00'), from: 'DRAFT', to: 'ACTIVE' }];
    expect([...pausedDays(list, launched, 'ACTIVE')]).toEqual(['2026-12-01', '2026-12-02']);
    expect([...pausedDays(list, [], 'ACTIVE')]).toEqual([]);
    expect([...pausedDays(list, [], 'PAUSED')]).toEqual(list);
  });
});

describe('dueState', () => {
  const result = range(forecast(input({}))); // 31 December to 3 January
  it('is past once more than half of the range is', () => {
    expect(dueState(result, '2027-01-03', TODAY)).toBe('within');
    expect(dueState(result, '2027-01-02', TODAY)).toBe('part');
    expect(dueState(result, '2027-01-01', TODAY)).toBe('past');
    expect(dueState(result, '2026-12-30', TODAY)).toBe('past');
  });

  it('does not guess without a last date or a forecast, except when the day has gone', () => {
    expect(dueState({ ...result, latest: null }, '2027-06-01', TODAY)).toBe('part');
    expect(dueState({ ...result, latest: null }, '2026-12-25', TODAY)).toBe('past');
    const none = forecast(input({ status: 'PAUSED' }));
    expect(dueState(none, TODAY, TODAY)).toBe('unknown');
    expect(dueState(none, '2026-12-21', TODAY)).toBe('past');
    expect(dueState({ kind: 'done' }, '2026-12-21', TODAY)).toBe('within');
  });
});

describe('costToFinish', () => {
  const base = { ...input({}), payMode: 'PER_TASK' as const, rateCents: 12, notPayableCents: 50 };

  it('prices the answers still needed, then extras and gold on the high end', () => {
    expect(costToFinish(base)).toEqual({ kind: 'range', lowCents: 1250, highCents: 1250 });
    const history = days(Array<number>(14).fill(10), { gold: 1 });
    expect(
      costToFinish({ ...base, days: history, left: left(100, 100, { expectedExtras: 10 }) }),
      // 110 answers and a gold task with every ten of them: 121
    ).toEqual({ kind: 'range', lowCents: 1250, highCents: 50 + 121 * 12 });
  });

  it('needs the time an answer takes for an hourly project', () => {
    const hourly = { ...base, payMode: 'HOURLY' as const, rateCents: 3600 };
    const slow = days(Array<number>(14).fill(10), { seconds: 600 });
    // a minute an answer, at a cent a second, with 10% either way
    expect(costToFinish({ ...hourly, days: slow })).toEqual({
      kind: 'range',
      lowCents: 50 + 5400,
      highCents: 50 + 6600,
    });
    expect(costToFinish({ ...hourly, firstDay: null }).kind).toBe('none');
    // nothing left to hand in needs no such time
    expect(costToFinish({ ...hourly, firstDay: null, left: left(0, 5) })).toEqual({
      kind: 'range',
      lowCents: 50,
      highCents: 50,
    });
  });

  it('compares the total with the budget', () => {
    const estimate = { kind: 'range' as const, lowCents: 100, highCents: 200 };
    expect(budgetState(1000, estimate, 1200)).toBe('within');
    expect(budgetState(1000, estimate, 1150)).toBe('part');
    expect(budgetState(1000, estimate, 1149)).toBe('past');
    const none = { kind: 'none' as const, reason: '' };
    expect(budgetState(1000, none, 1200)).toBe('unknown');
    expect(budgetState(1300, none, 1200)).toBe('past');
  });

  it('drops the digits an estimate cannot know', () => {
    expect(formatEstimate(123_456, 149_010)).toBe('about $1,230 to $1,500');
    expect(formatEstimate(800, 800)).toBe('about $8.00');
    expect(formatEstimate(5, 12)).toBe('about $0.05 to $0.12');
    expect(formatEstimate(13_920, 14_410)).toBe('about $139 to $145');
  });
});

describe('parseProjectLimits', () => {
  const form = (dueDate: string, budget: string) => {
    const data = new FormData();
    data.set('dueDate', dueDate);
    data.set('budget', budget);
    return data;
  };

  it('reads a day and an amount, and empty as none', () => {
    expect(parseProjectLimits(form('2027-03-31', '$2,500.50'))).toEqual({
      ok: true,
      value: { dueDate: '2027-03-31', budgetCents: 250_050 },
    });
    expect(parseProjectLimits(form('', ' '))).toEqual({
      ok: true,
      value: { dueDate: null, budgetCents: null },
    });
  });

  it('refuses a day that is none and an amount that is no budget', () => {
    for (const day of ['2027-02-30', '31.03.2027', '0001-01-01']) {
      expect(parseProjectLimits(form(day, ''))).toMatchObject({ ok: false });
    }
    for (const amount of ['0', '-5', 'a lot', '99999999999']) {
      expect(parseProjectLimits(form('', amount))).toMatchObject({ ok: false });
    }
  });
});

describe('weekPace', () => {
  const day = (handedIn: number, paused = false) => ({
    day: '2026-12-01',
    handedIn,
    accepted: 0,
    seconds: 0,
    gold: 5,
    paused,
  });

  it('adds up the last seven full days, without today', () => {
    const days = [100, 1, 2, 3, 4, 5, 6, 7, 1000].map((n) => day(n));
    expect(weekPace(days)).toBe(28);
    // a pause counts as the days it was
    expect(weekPace([day(3), day(0, true), day(1000)])).toBe(3);
    expect(weekPace([])).toBe(0);
  });
});
