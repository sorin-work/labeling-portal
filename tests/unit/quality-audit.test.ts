import { describe, expect, it } from 'vitest';

import { categoriesFor, categoryLabel, ERROR_CATEGORIES } from '~/domain/error-categories';
import {
  auditFileName,
  auditResults,
  changesSinceDraw,
  describeScope,
  drawSample,
  expectedInterval,
  findingsText,
  MIN_FOR_RATE,
  nextToAudit,
  nobodyMayAudit,
  parseAuditEntry,
  parseAuditForm,
  parseScope,
  percent,
  readFindings,
  readingNotes,
  startIndex,
  wilson,
  worstSeverity,
  type AuditedItem,
  type Hand,
} from '~/domain/quality-audit';
import { submissionTimeline, type TimelineInput } from '~/domain/quality-audit-timeline';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `sub-${String(i).padStart(4, '0')}`);

function form(fields: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    for (const v of Array.isArray(value) ? value : [value]) data.append(key, v);
  }
  return data;
}

describe('the draw', () => {
  it('gives the same sample for the same seed and pool, whatever order the pool came in', () => {
    const pool = ids(100);
    const first = drawSample(pool, 10, 'seed-1');
    expect(first).toHaveLength(10);
    expect(new Set(first).size).toBe(10);
    expect(drawSample([...pool].reverse(), 10, 'seed-1')).toEqual(first);
    expect(drawSample(pool, 10, 'seed-2')).not.toEqual(first);
  });

  it('stays what it is: a stored seed must draw the same in every version', () => {
    expect(drawSample(ids(10), 4, 'a-stored-seed')).toEqual([
      'sub-0003',
      'sub-0002',
      'sub-0008',
      'sub-0005',
    ]);
  });

  it('draws a smaller sample as the start of a larger one', () => {
    expect(drawSample(ids(50), 20, 's').slice(0, 5)).toEqual(drawSample(ids(50), 5, 's'));
  });

  it('takes the whole pool when it is smaller than the sample, and nothing from nothing', () => {
    expect(drawSample(ids(3), 10, 's').sort()).toEqual(ids(3));
    expect(drawSample([], 10, 's')).toEqual([]);
    expect(drawSample(ids(3), 0, 's')).toEqual([]);
    // an id given twice is one item
    expect(drawSample(['a', 'a', 'b'], 5, 's').sort()).toEqual(['a', 'b']);
  });

  it('does not touch the list it is given', () => {
    const pool = ['c', 'a', 'b'];
    drawSample(pool, 2, 's');
    expect(pool).toEqual(['c', 'a', 'b']);
  });

  it('draws every item about equally often', () => {
    const times = new Map<string, number>();
    for (let seed = 0; seed < 4000; seed++) {
      for (const id of drawSample(ids(20), 5, `seed ${seed}`)) {
        times.set(id, (times.get(id) ?? 0) + 1);
      }
    }
    // 1000 expected each; five standard deviations are about 137
    for (const id of ids(20)) expect(Math.abs((times.get(id) ?? 0) - 1000)).toBeLessThan(140);
  });
});

describe('the Wilson interval', () => {
  it('gives the published values', () => {
    // 10 of 100: 5.52% to 17.44%
    expect(wilson(10, 100)!.low).toBeCloseTo(0.0552, 4);
    expect(wilson(10, 100)!.high).toBeCloseTo(0.1744, 4);
    // none of 20 still allows for 16%
    expect(wilson(0, 20)!.low).toBe(0);
    expect(wilson(0, 20)!.high).toBeCloseTo(0.1611, 4);
    expect(wilson(20, 20)!.low).toBeCloseTo(0.8389, 4);
    expect(wilson(20, 20)!.high).toBe(1);
  });

  it('is nothing without items, stays inside 0 to 1 and holds the rate', () => {
    expect(wilson(0, 0)).toBeNull();
    for (let n = 1; n <= 40; n++) {
      for (let wrong = 0; wrong <= n; wrong++) {
        const { low, high } = wilson(wrong, n)!;
        expect(low).toBeGreaterThanOrEqual(0);
        expect(high).toBeLessThanOrEqual(1);
        expect(low).toBeLessThanOrEqual(wrong / n);
        expect(high).toBeGreaterThanOrEqual(wrong / n);
      }
    }
  });

  it('gets narrower with more items', () => {
    const width = (n: number) => {
      const { low, high } = expectedInterval(n)!;
      return high - low;
    };
    expect(width(200)).toBeLessThan(width(50));
    expect(expectedInterval(0)).toBeNull();
    expect(expectedInterval(2.5)).toBeNull();
  });
});

describe('the results', () => {
  const ann = { id: 'ann', name: 'Ann' };
  const ben = { id: 'ben', name: 'Ben' };
  const rita = { id: 'rita', name: 'Rita' };
  const item = (more: Partial<AuditedItem>): AuditedItem => ({
    annotator: ann,
    reviewer: rita,
    verdict: 'RIGHT',
    findings: [],
    ...more,
  });

  it('counts only audited items in the rate, and each category once per item', () => {
    const missed = { category: 'missed', severity: 'MAJOR' as const, note: '' };
    const results = auditResults(
      [
        item({}),
        item({ verdict: 'WRONG', findings: [missed, { ...missed, severity: 'CRITICAL' }] }),
        item({
          annotator: ben,
          reviewer: null,
          findings: [{ ...missed, severity: 'MINOR' }],
        }),
        item({ annotator: ben, verdict: null }),
      ],
      40,
    );
    expect(results).toMatchObject({ drawn: 4, audited: 3, wrong: 1, few: true, census: false });
    expect(results.rate).toBeCloseTo(1 / 3);
    expect(results.interval).toEqual(wilson(1, 3));
    expect(results.categories).toEqual([
      { category: 'missed', items: 2, bySeverity: { MINOR: 1, MAJOR: 1, CRITICAL: 1 } },
    ]);
    expect(results.annotators.map((g) => [g.name, g.drawn, g.audited, g.wrong])).toEqual([
      ['Ann', 2, 2, 1],
      ['Ben', 2, 1, 0],
    ]);
    expect(results.reviewers.map((g) => [g.name, g.audited])).toEqual([
      ['Rita', 2],
      ['No reviewer decided', 1],
    ]);
  });

  it('keeps two people of the same name apart', () => {
    const twin = { id: 'ann-2', name: 'Ann' };
    expect(auditResults([item({}), item({ annotator: twin })], 9).annotators).toHaveLength(2);
  });

  it('marks a group with few items, and says so for the whole audit too', () => {
    const many = Array.from({ length: MIN_FOR_RATE }, () => item({}));
    const results = auditResults([...many, item({ annotator: ben })], 100);
    expect(results.few).toBe(false);
    expect(results.annotators.map((g) => g.few)).toEqual([false, true]);
  });

  it('is exact, not an estimate, once everything that matched was audited', () => {
    const all = auditResults([item({}), item({ verdict: 'WRONG' })], 2);
    expect(all.census).toBe(true);
    expect(readingNotes(all, { population: 2, closed: true })[0]).toMatch(/not an estimate/);
    // drawn whole, but not audited whole
    expect(auditResults([item({}), item({ verdict: null })], 2).census).toBe(false);
  });

  it('has nothing to say without an audited item', () => {
    const none = auditResults([item({ verdict: null })], 10);
    expect(none).toMatchObject({ audited: 0, rate: null, interval: null, census: false });
    expect(readingNotes(none, { population: 10, closed: false })).toEqual([]);
  });

  it('says how the numbers are to be read', () => {
    const results = auditResults([item({}), item({ verdict: null })], 10);
    const open = readingNotes(results, { population: 10, closed: false });
    expect(open[0]).toMatch(/^If all 10 submissions .* between 0% and 79% \(95% confidence/);
    expect(open[1]).toMatch(/^1 of the 2 drawn items are not yet audited/);
    expect(readingNotes(results, { population: 10, closed: true })[1]).toMatch(/were never/);
  });

  it('writes shares with a decimal only where it matters', () => {
    expect([0, 0.004, 0.05, 0.0552, 0.1744, 1].map(percent)).toEqual([
      '0%',
      '0.4%',
      '5%',
      '5.5%',
      '17%',
      '100%',
    ]);
  });
});

describe('who may audit what', () => {
  const hands = new Map<string, Map<string, Hand>>([
    ['i1', new Map([['rita', 'reviewed']])],
    [
      'i2',
      new Map<string, Hand>([
        ['rita', 'reviewed'],
        ['pm', 'settled'],
      ]),
    ],
  ]);

  it('finds the items that nobody there may take', () => {
    expect(nobodyMayAudit(['i1', 'i2', 'i3'], hands, ['rita', 'pm'])).toEqual(['i2']);
    expect(nobodyMayAudit(['i1', 'i2', 'i3'], hands, ['rita', 'pm', 'omar'])).toEqual([]);
    expect(nobodyMayAudit([], hands, ['rita'])).toEqual([]);
  });

  const slots = [
    { id: 'a', audited: false, barred: false },
    { id: 'b', audited: true, barred: false },
    { id: 'c', audited: false, barred: true },
    { id: 'd', audited: false, barred: false },
  ];

  it('goes on to the next open item one may take, once round', () => {
    expect(nextToAudit(slots, 0)?.id).toBe('d');
    expect(nextToAudit(slots, 3)?.id).toBe('a');
    expect(nextToAudit(slots, -1)?.id).toBe('a');
    expect(nextToAudit(slots.slice(1, 3), 0)).toBeNull();
    expect(nextToAudit([], -1)).toBeNull();
  });

  it('starts people at places of their own, the same each time', () => {
    const starts = Array.from({ length: 30 }, (_, i) => startIndex(`user-${i}`, 50));
    expect(new Set(starts).size).toBeGreaterThan(15);
    expect(startIndex('user-1', 50)).toBe(starts[1]);
    for (const start of starts) expect(start >= -1 && start < 49).toBe(true);
    expect(startIndex('user-1', 0)).toBe(-1);
  });
});

describe('the form that makes an audit', () => {
  const fields = { name: ' May ', size: '50', requestKey: 'k1' };

  it('reads the name, the size, the filters and who to ask', () => {
    const parsed = parseAuditForm(
      form({ ...fields, batch: 'b1', from: '2026-05-01', auditor: ['r1', 'r1', 'r2'] }),
    );
    expect(parsed).toEqual({
      ok: true,
      value: {
        name: 'May',
        size: 50,
        requestKey: 'k1',
        auditorIds: ['r1', 'r2'],
        scope: {
          batchId: 'b1',
          annotatorId: null,
          reviewerId: null,
          from: '2026-05-01',
          to: null,
        },
      },
    });
  });

  it.each([
    [{ name: '' }, /name/],
    [{ name: 'x'.repeat(121) }, /120/],
    [{ size: '0' }, /1 to 500/],
    [{ size: '501' }, /1 to 500/],
    [{ size: '2.5' }, /1 to 500/],
    [{ size: '' }, /1 to 500/],
    [{ requestKey: '' }, /out of date/],
    [{ from: '2026-02-30' }, /days/],
    [{ from: '2026-05-02', to: '2026-05-01' }, /after/],
  ])('refuses %j', (change, message) => {
    const parsed = parseAuditForm(form({ ...fields, ...change }));
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.error).toMatch(message);
  });

  it('puts the filters in words', () => {
    const none = { batchId: null, annotatorId: null, reviewerId: null, from: null, to: null };
    expect(describeScope(none)).toBe('All accepted work in the project');
    expect(
      describeScope({
        ...none,
        annotatorId: 'a',
        annotatorName: 'Ann',
        reviewerId: 'r',
        reviewerName: 'Rita',
        from: '2026-05-01',
      }),
    ).toBe('All accepted work by Ann, that Rita accepted, accepted since 2026-05-01');
    expect(parseScope(form({})).ok).toBe(true);
  });
});

describe("the auditor's form", () => {
  const finding = {
    findingCategory: 'wrong_choice',
    findingSeverity: 'MAJOR',
    findingNote: ' it is sarcasm ',
  };
  const read = (fields: Record<string, string | string[]>) =>
    parseAuditEntry(form({ revision: '0', ...fields }), 'text_classification');

  it('reads a verdict with its findings', () => {
    expect(read({ verdict: 'WRONG', note: ' hm ', ...finding })).toEqual({
      ok: true,
      value: {
        verdict: 'WRONG',
        note: 'hm',
        revision: 0,
        findings: [{ category: 'wrong_choice', severity: 'MAJOR', note: 'it is sarcasm' }],
      },
    });
    expect(read({ verdict: 'RIGHT' }).ok).toBe(true);
    expect(read({ verdict: 'RIGHT', ...finding, findingSeverity: 'MINOR' }).ok).toBe(true);
  });

  it.each([
    [{}, /right or wrong/],
    [{ verdict: 'MAYBE' }, /right or wrong/],
    [{ verdict: 'WRONG' }, /at least one finding/],
    [{ verdict: 'RIGHT', ...finding }, /only have minor/],
    [{ verdict: 'WRONG', ...finding, findingCategory: 'nonsense' }, /choose a category/],
    // boundaries are for spans and boxes
    [{ verdict: 'WRONG', ...finding, findingCategory: 'boundary' }, /choose a category/],
    [{ verdict: 'WRONG', ...finding, findingSeverity: 'HUGE' }, /choose a severity/],
    [{ verdict: 'WRONG', ...finding, findingNote: 'x'.repeat(501) }, /500/],
    [{ verdict: 'WRONG', ...finding, findingCategory: 'other', findingNote: ' ' }, /what is wrong/],
    [{ verdict: 'WRONG', ...finding, findingNote: ['a', 'b'] }, /complete/],
    [{ verdict: 'RIGHT', note: 'x'.repeat(2001) }, /2000/],
    [{ verdict: 'RIGHT', revision: '' }, /out of date/],
    [{ verdict: 'RIGHT', revision: '-1' }, /out of date/],
  ])('refuses %j', (fields, message) => {
    const parsed = read(fields);
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.error).toMatch(message);
  });

  it('refuses more findings than anyone reads', () => {
    const many = Array.from({ length: 21 }, () => 'missed');
    const parsed = read({
      verdict: 'WRONG',
      findingCategory: many,
      findingSeverity: many.map(() => 'MINOR'),
      findingNote: many.map(() => ''),
    });
    expect(!parsed.ok && parsed.error).toMatch(/at most 20/);
  });

  it('reads stored findings without trusting them', () => {
    expect(readFindings(null)).toEqual([]);
    expect(readFindings([null, 'x', { severity: 'MAJOR' }])).toEqual([]);
    expect(readFindings([{ category: 'gone', severity: '?', note: 4 }])).toEqual([
      { category: 'gone', severity: 'MINOR', note: '' },
    ]);
  });

  it('names the worst severity and puts findings into one cell', () => {
    const findings = readFindings([
      { category: 'missed', severity: 'MINOR', note: '' },
      { category: 'other', severity: 'CRITICAL', note: 'a slur' },
    ]);
    expect(worstSeverity(findings)).toBe('CRITICAL');
    expect(worstSeverity([])).toBeNull();
    expect(findingsText(findings, categoryLabel)).toBe(
      'Something was missed (minor) | Something else (critical): a slur',
    );
  });

  it('makes a file name out of any audit name', () => {
    expect(auditFileName('Été 2026: "May"\r\n')).toBe('quality-audit-e-te-2026-may.csv');
    expect(auditFileName('審査')).toBe('quality-audit-results.csv');
  });
});

describe('the error categories', () => {
  it('have keys of their own, and few enough for a digit each', () => {
    const keys = ERROR_CATEGORIES.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const kind of [
      'text_classification',
      'image_classification',
      'ner',
      'pairwise',
      'bbox',
    ] as const) {
      const list = categoriesFor(kind);
      expect(list.length).toBeGreaterThan(2);
      expect(list.length).toBeLessThanOrEqual(9);
    }
    expect(categoryLabel('a-key-from-later')).toBe('a-key-from-later');
  });
});

describe('work that changed after the draw', () => {
  const drawnAt = new Date('2026-05-10T10:00:00Z');
  const now = { reviewStatus: 'APPROVED', openDispute: false, adjudicatedAt: null };
  const answer = { labels: ['a'] };

  it('says nothing while nothing did', () => {
    expect(changesSinceDraw({ answer, drawnAt }, { ...now, answer: { labels: ['a'] } })).toEqual(
      [],
    );
    // settled before the draw: that was known then
    const before = new Date('2026-05-09T10:00:00Z');
    expect(
      changesSinceDraw({ answer, drawnAt }, { ...now, answer, adjudicatedAt: before }),
    ).toEqual([]);
  });

  it('names what did', () => {
    const changes = changesSinceDraw(
      { answer, drawnAt },
      {
        answer: { labels: ['b'] },
        reviewStatus: 'SENT_BACK',
        openDispute: true,
        adjudicatedAt: new Date('2026-05-11T10:00:00Z'),
      },
    );
    expect(changes).toHaveLength(4);
  });
});

describe('the timeline', () => {
  const at = (hour: number) => new Date(Date.UTC(2026, 4, 1, hour));
  const review = {
    id: 'r1',
    reviewer: 'Rita',
    decision: 'SEND_BACK' as const,
    qaScore: 2,
    feedback: 'Read it again',
    createdAt: at(3),
    overturnedAt: null,
    spotCheck: false,
    hasCorrection: false,
    hasAnswer: false,
  };
  const input: TimelineInput = {
    annotator: 'Ann',
    claimedAt: at(1),
    submittedAt: at(2),
    takenBackAt: null,
    reviews: [],
    disputes: [],
    adjudication: null,
    drawnAt: at(20),
  };
  const keys = (more: Partial<TimelineInput>) =>
    submissionTimeline({ ...input, ...more }).map((e) => e.key);

  it('puts everything in the order it happened', () => {
    const events = submissionTimeline({
      ...input,
      submittedAt: at(6),
      takenBackAt: at(5),
      reviews: [
        review,
        { ...review, id: 'r2', decision: 'FIX', createdAt: at(8), hasCorrection: true },
      ],
      disputes: [
        {
          id: 'd1',
          openedBy: 'Ann',
          reason: 'It was right',
          createdAt: at(9),
          status: 'OVERTURNED',
          resolvedBy: 'Paula',
          resolution: 'So it was',
          resolvedAt: at(21),
        },
      ],
      adjudication: { by: 'Omar', at: at(12), note: 'majority' },
    });
    expect(events.map((e) => e.key)).toEqual([
      'claimed',
      'review:r1',
      'taken-back',
      'submitted',
      'review:r2',
      'dispute:d1',
      'adjudicated',
      'drawn',
      'resolved:d1',
    ]);
    expect(events.filter((e) => e.afterDraw).map((e) => e.key)).toEqual(['resolved:d1']);
    expect(events.filter((e) => e.answer).map((e) => e.answer)).toEqual([
      'submitted',
      'review:r2',
      'dispute:d1',
      'adjudicated',
      'drawn',
    ]);
    // only the last version is stored, and it says so
    const submitted = events.find((e) => e.key === 'submitted')!;
    expect(submitted.text).toBe('Ann handed in a changed answer');
    expect(submitted.note).toMatch(/not stored/);
  });

  it('shows the version a review was about once another took its place', () => {
    const kept = { ...review, hasAnswer: true };
    const events = submissionTimeline({ ...input, submittedAt: at(6), reviews: [kept] });
    expect(events.find((e) => e.key === 'review:r1')!.answer).toBe('review:r1');
    expect(events.find((e) => e.key === 'submitted')!.note).toBeNull();
    // still the current one: nothing else to show
    const current = submissionTimeline({ ...input, submittedAt: at(1), reviews: [kept] });
    expect(current.find((e) => e.key === 'review:r1')!.answer).toBeNull();
  });

  it('calls a first version what it is, also when a spot check came later', () => {
    expect(submissionTimeline(input).find((e) => e.key === 'submitted')!.note).toBeNull();
    const checked = submissionTimeline({
      ...input,
      reviews: [{ ...review, spotCheck: true, decision: 'SEND_BACK' }],
    });
    expect(checked.find((e) => e.key === 'review:r1')!.text).toMatch(/spot checked.*would have/);
  });

  it('leaves out what did not happen, and puts events of one moment in a sensible order', () => {
    expect(keys({ submittedAt: null })).toEqual(['claimed', 'drawn']);
    expect(keys({ submittedAt: at(3), reviews: [{ ...review, decision: 'APPROVE' }] })).toEqual([
      'claimed',
      'submitted',
      'review:r1',
      'drawn',
    ]);
  });

  it('words a dispute that is open, upheld or withdrawn', () => {
    const dispute = {
      id: 'd1',
      openedBy: 'Ann',
      reason: 'No',
      createdAt: at(4),
      resolvedBy: null,
      resolution: null,
      resolvedAt: null,
    };
    expect(keys({ disputes: [{ ...dispute, status: 'OPEN' }] })).toEqual([
      'claimed',
      'submitted',
      'dispute:d1',
      'drawn',
    ]);
    const text = (status: 'UPHELD' | 'WITHDRAWN') =>
      submissionTimeline({
        ...input,
        disputes: [{ ...dispute, status, resolvedAt: at(5) }],
      }).find((e) => e.key === 'resolved:d1')!.text;
    expect(text('WITHDRAWN')).toBe('Ann withdrew the dispute');
    expect(text('UPHELD')).toBe('Someone upheld the decision after the dispute');
  });
});
