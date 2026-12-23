import { describe, expect, it } from 'vitest';

import {
  ACTION_KINDS,
  ACTIONS,
  actionsFor,
  countsOn,
  crossing,
  describeEvent,
  describeNumbers,
  describeRule,
  emptyDraft,
  EXAMPLES,
  FACTS,
  factsFor,
  firstUnmet,
  fromRuleDraft,
  holds,
  newAction,
  operatorsFor,
  outsideNumbers,
  parseRule,
  PERSON_ACTIONS,
  storedRule,
  toRuleDraft,
  TRIGGER_KINDS,
  TRIGGERS,
  withTrigger,
  type FactName,
  type Known,
  type Rule,
} from '~/domain/automations';

const known: Known = {
  batches: new Set(['b1']),
  annotators: new Set(['u1']),
  recipients: new Set(['m1']),
  webhooks: new Set(['w1']),
  exports: new Set(['e1']),
};
const names = {
  batches: { b1: 'March' },
  people: { u1: 'Ann', m1: 'Max' },
  webhooks: { w1: 'hooks.example.test' },
  exports: { e1: 'Monday file' },
};

const tell = { kind: 'notify', to: 'managers', message: '' };
const rule = (over: Record<string, unknown> = {}) => ({
  trigger: { kind: 'batch.completed' },
  conditions: [],
  actions: [tell],
  ...over,
});

describe('conditions', () => {
  const at = (
    fact: FactName,
    op: 'at_least' | 'at_most' | 'is' | 'is_not',
    value: number | string,
  ) => ({
    fact,
    op,
    value,
  });

  it('compares numbers, the value itself included', () => {
    expect(holds(at('toReview', 'at_least', 50), { toReview: 50 })).toBe(true);
    expect(holds(at('toReview', 'at_least', 50), { toReview: 49 })).toBe(false);
    expect(holds(at('qaScore', 'at_most', 2), { qaScore: 2 })).toBe(true);
    expect(holds(at('qaScore', 'at_most', 2), { qaScore: 3 })).toBe(false);
  });

  it('compares the batch and the person by id, never by name', () => {
    expect(holds(at('batch', 'is', 'b1'), { batchId: 'b1', batchName: 'March' })).toBe(true);
    expect(holds(at('batch', 'is', 'March'), { batchId: 'b1', batchName: 'March' })).toBe(false);
    expect(holds(at('person', 'is_not', 'u1'), { userId: 'u2' })).toBe(true);
    expect(holds(at('person', 'is_not', 'u1'), { userId: 'u1' })).toBe(false);
  });

  it('does not hold when the fact is not known, whichever way it is asked', () => {
    expect(holds(at('qaScore', 'at_most', 5), { qaScore: null })).toBe(false);
    expect(holds(at('qaScore', 'at_most', 5), {})).toBe(false);
    expect(holds(at('batch', 'is_not', 'b1'), {})).toBe(false);
  });

  it('counts a zero as known', () => {
    expect(holds(at('tasksLeft', 'at_most', 0), { tasksLeft: 0 })).toBe(true);
  });

  it('all of them must hold, and the first that does not is named', () => {
    const conditions = [at('toReview', 'at_least', 1), at('toAdjudicate', 'at_least', 5)];
    expect(firstUnmet(conditions, { toReview: 1, toAdjudicate: 5 })).toBeNull();
    expect(firstUnmet(conditions, { toReview: 1, toAdjudicate: 4 })).toBe(conditions[1]);
    expect(firstUnmet([], {})).toBeNull();
  });
});

describe('crossing a value', () => {
  const rule = { under: 70, count: 5 };

  it('fires on the way down, once, and again only after it was back', () => {
    expect(crossing({ value: 69.99, count: 5 }, rule, false)).toBe('fire');
    expect(crossing({ value: 40, count: 9 }, rule, true)).toBe('none');
    expect(crossing({ value: 70, count: 9 }, rule, true)).toBe('back');
    expect(crossing({ value: 70, count: 9 }, rule, false)).toBe('none');
  });

  it('says nothing with too few scores or none', () => {
    expect(crossing({ value: 0, count: 4 }, rule, false)).toBe('none');
    // retiring gold tasks can take scores away: that is not being back
    expect(crossing({ value: 100, count: 4 }, rule, true)).toBe('none');
    expect(crossing({ value: null, count: 0 }, rule, true)).toBe('none');
  });

  it('needs no count when the rule has none', () => {
    expect(crossing({ value: 0 }, { under: 1 }, false)).toBe('fire');
  });
});

describe('reading a rule', () => {
  it('reads numbers that were typed', () => {
    const parsed = parseRule(
      rule({
        trigger: { kind: 'gold.accuracy', under: '70', scored: '5' },
        conditions: [{ fact: 'toReview', op: 'at_least', value: '10' }],
        actions: [{ kind: 'review_all' }],
      }),
      known,
    );
    expect(parsed).toEqual({
      ok: true,
      rule: {
        trigger: { kind: 'gold.accuracy', under: 70, scored: 5 },
        conditions: [{ fact: 'toReview', op: 'at_least', value: 10 }],
        actions: [{ kind: 'review_all' }],
      },
    });
  });

  it('puts every error at its place', () => {
    const parsed = parseRule(
      rule({
        conditions: [
          { fact: 'toReview', op: 'at_least', value: '' },
          { fact: 'batch', op: 'is', value: 'b1' },
          { fact: 'batch', op: 'is', value: 'elsewhere' },
        ],
        actions: [tell, { kind: 'batch_priority', batch: 'event', priority: '1.5' }],
      }),
      known,
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(Object.keys(parsed.errors.conditions)).toEqual(['0', '2']);
    expect(parsed.errors.conditions[0]).toContain('whole number');
    expect(Object.keys(parsed.errors.actions)).toEqual(['1']);
  });

  it.each([
    ['nothing', undefined],
    ['text', 'rule'],
    ['an unknown trigger', rule({ trigger: { kind: 'toString' } })],
    ['no time', rule({ trigger: { kind: 'time', at: '24:00', days: 'every' } })],
    ['too few scores', rule({ trigger: { kind: 'gold.accuracy', under: 70, scored: 2 } })],
    ['no action', rule({ actions: [] })],
    ['too many actions', rule({ actions: Array(6).fill(tell) })],
    ['the same action twice', rule({ actions: [tell, tell] })],
    ['an unknown action', rule({ actions: [{ kind: 'constructor' }] })],
    ['an action on a person without one', rule({ actions: [{ kind: 'take_off_queue' }] })],
    [
      'that batch without one',
      rule({
        trigger: { kind: 'queue.low', under: 5 },
        actions: [{ kind: 'batch_pause', batch: 'event' }],
      }),
    ],
    ['a batch of another project', rule({ actions: [{ kind: 'batch_pause', batch: 'b2' }] })],
    ['a webhook of another project', rule({ actions: [{ kind: 'webhook', webhook: 'w2' }] })],
    ['an export of another project', rule({ actions: [{ kind: 'export', schedule: 'e2' }] })],
    ['no export', rule({ actions: [{ kind: 'export', schedule: '' }] })],
    [
      'a webhook about gold accuracy',
      rule({
        trigger: { kind: 'gold.accuracy', under: 70, scored: 5 },
        actions: [{ kind: 'webhook', webhook: 'w1' }],
      }),
    ],
    ['an annotator to tell', rule({ actions: [{ ...tell, to: 'person:u1' }] })],
    ['a group that is none', rule({ actions: [{ ...tell, to: 'annotators' }] })],
    [
      'a fact of another trigger',
      rule({ conditions: [{ fact: 'qaScore', op: 'at_most', value: 2 }] }),
    ],
    [
      'a comparison of another type',
      rule({ conditions: [{ fact: 'batch', op: 'at_least', value: 'b1' }] }),
    ],
  ])('refuses %s', (_what, raw) => {
    expect(parseRule(raw, known).ok).toBe(false);
  });

  it('a stored rule stays readable when its batch is gone', () => {
    const stored = storedRule({
      trigger: 'batch.completed',
      settings: {},
      conditions: [],
      actions: [{ kind: 'batch_pause', batch: 'gone' }],
    });
    expect(stored && describeRule(stored, names)).toBe(
      'When a batch is done, then pause a batch that is gone.',
    );
    expect(storedRule({ trigger: 'x', settings: null, conditions: [], actions: [] })).toBeNull();
  });
});

describe('the tables', () => {
  it('an action about a person is a proposal, and only that', () => {
    for (const kind of ACTION_KINDS) {
      expect(ACTIONS[kind].proposal, kind).toBe(ACTIONS[kind].person);
      expect((PERSON_ACTIONS as readonly string[]).includes(kind), kind).toBe(ACTIONS[kind].person);
    }
  });

  it('every trigger can be asked something and can do something', () => {
    for (const kind of TRIGGER_KINDS) {
      expect(factsFor(kind).length, kind).toBeGreaterThan(0);
      expect(actionsFor(kind), kind).toContain('notify');
      expect(actionsFor(kind).includes('review_all'), kind).toBe(TRIGGERS[kind].person);
    }
  });

  it('every fact has a way to compare it', () => {
    for (const fact of Object.keys(FACTS) as FactName[]) {
      expect(operatorsFor(fact)).toHaveLength(2);
    }
  });
});

describe('the form', () => {
  it('a rule comes back from the form as it was', () => {
    const rules: Rule[] = [
      {
        trigger: { kind: 'time', at: '08:30', days: 'workdays' },
        conditions: [{ fact: 'toReview', op: 'at_least', value: 50 }],
        actions: [
          { kind: 'notify', to: 'person:m1', message: 'Please look.' },
          { kind: 'batch_priority', batch: 'b1', priority: -3 },
          { kind: 'webhook', webhook: 'w1' },
        ],
      },
      {
        trigger: { kind: 'gold.accuracy', under: 70, scored: 8 },
        conditions: [{ fact: 'person', op: 'is_not', value: 'u1' }],
        actions: [{ kind: 'review_all' }, { kind: 'take_off_queue' }],
      },
    ];
    for (const rule of rules) {
      expect(parseRule(fromRuleDraft(toRuleDraft(rule)), known)).toEqual({ ok: true, rule });
    }
  });

  it('every example can be saved as it is', () => {
    for (const [key, example] of Object.entries(EXAMPLES)) {
      expect(parseRule(fromRuleDraft(example.draft()), known).ok, key).toBe(true);
    }
  });

  it('a new trigger keeps what fits it and counts what does not', () => {
    const start = {
      ...emptyDraft('submission.sent_back'),
      conditions: [
        { id: '1', fact: 'qaScore' as const, op: 'at_most' as const, value: '2' },
        { id: '2', fact: 'toReview' as const, op: 'at_least' as const, value: '2' },
      ],
      actions: [
        newAction('review_all', 'submission.sent_back', '3'),
        newAction('batch_pause', 'submission.sent_back', '4'),
      ],
    };
    const { draft, dropped } = withTrigger(start, 'queue.low');
    expect(dropped).toBe(2);
    expect(draft.conditions.map((c) => c.id)).toEqual(['2']);
    // "that batch" is none any more, so one has to be picked
    expect(draft.actions).toMatchObject([{ id: '4', batch: '' }]);
    expect(draft.trigger).toMatchObject({ kind: 'queue.low', under: '20' });
  });
});

describe('sentences', () => {
  it('says the whole rule', () => {
    const parsed = parseRule(
      rule({
        trigger: { kind: 'gold.accuracy', under: 70, scored: 5 },
        conditions: [
          { fact: 'person', op: 'is_not', value: 'u1' },
          { fact: 'toReview', op: 'at_most', value: 1500 },
        ],
        actions: [{ kind: 'review_all' }, { ...tell, to: 'person:m1' }],
      }),
      known,
    );
    expect(parsed.ok && describeRule(parsed.rule, names)).toBe(
      'When someone’s gold accuracy drops under 70%, with at least 5 gold tasks scored, if the annotator is not Ann and the number of submissions waiting for review is at most 1,500, then propose to review all of their work, and tell Max.',
    );
  });

  it('names the scheduled export it writes, also when that is gone', () => {
    const said = (schedule: string) =>
      describeRule(
        {
          trigger: { kind: 'batch.completed' },
          conditions: [],
          actions: [{ kind: 'export', schedule }],
        },
        names,
      );
    expect(said('e1')).toBe('When a batch is done, then write the scheduled export “Monday file”.');
    expect(said('e2')).toBe('When a batch is done, then write a scheduled export that is gone.');
  });

  it('an event names no measured number, and the numbers are apart', () => {
    const facts = { userName: 'Ann', accuracy: 0.6996, scored: 1, under: 70 };
    expect(describeEvent('gold.accuracy', facts)).toBe(
      'the gold accuracy of Ann dropped under 70%',
    );
    // 69.96, and not a 70 that would look like a mistake next to the 70
    expect(describeNumbers(facts)).toEqual(['gold accuracy 69.96% over 1 scored gold task']);
  });

  it('what leaves the portal says nothing about a person', () => {
    const facts = { userId: 'u1', userName: 'Ann', sentBackLately: 4, accuracy: 0.5, scored: 9 };
    expect(outsideNumbers({ ...facts, qaScore: 2, agreement: null, tasksLeft: 0 })).toEqual({
      qaScore: 2,
      tasksLeft: 0,
    });
  });

  it('has one for every trigger', () => {
    for (const kind of TRIGGER_KINDS) {
      expect(describeEvent(kind, {}), kind).not.toBe('something happened');
    }
  });
});

it('days are counted in UTC', () => {
  // 2026-12-20 is a Sunday
  expect(countsOn('7', '2026-12-20')).toBe(true);
  expect(countsOn('workdays', '2026-12-20')).toBe(false);
  expect(countsOn('1', '2026-12-21')).toBe(true);
  expect(countsOn('workdays', '2026-12-25')).toBe(true);
  expect(countsOn('every', '2026-12-20')).toBe(true);
});
