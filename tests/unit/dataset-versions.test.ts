import { describe, expect, it } from 'vitest';

import type { Answer } from '~/domain/answers';
import {
  answersSideBySide,
  DATASET_PARTS,
  DEFAULT_SHARES,
  describeShares,
  detailChanges,
  finishedOnly,
  parseShares,
  parseVersionName,
  partOf,
  pointsOf,
  readShares,
  type ResultFacts,
} from '~/domain/dataset-versions';
import { csvHeader, csvRows, jsonlLine, type ExportTask } from '~/domain/export';
import { readTaskView } from '~/domain/task-filters';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';

import { KINDS } from '../dom/fixtures';

const fields = (values: Record<string, string>) => new URLSearchParams(values);

describe('the split', () => {
  it('gives every point one part, in the shares that were asked for', () => {
    for (const shares of [
      DEFAULT_SHARES,
      { train: 0, validation: 0, test: 100 },
      { train: 100, validation: 0, test: 0 },
      { train: 33, validation: 0, test: 67 },
    ]) {
      const points = Array.from({ length: 100 }, (_, point) => partOf(point, shares));
      for (const part of DATASET_PARTS) {
        expect(points.filter((p) => p === part)).toHaveLength(shares[part]);
        const { from, to } = pointsOf(part, shares);
        expect(points.slice(from, to).every((p) => p === part)).toBe(true);
      }
    }
  });

  it('reads whole percentages that add up to 100, and nothing else', () => {
    expect(parseShares(fields({ train: '70', validation: ' 20 ', test: '10%' }))).toEqual({
      ok: true,
      value: { train: 70, validation: 20, test: 10 },
    });
    // a form for a project whose shares are fixed does not ask
    expect(parseShares(fields({ name: 'x' }))).toEqual({ ok: true, value: null });
    for (const wrong of [
      { train: '70', validation: '20', test: '11' },
      { train: '70.5', validation: '19.5', test: '10' },
      { train: '110', validation: '-10', test: '0' },
      { train: '100' },
      { train: '1e2', validation: '0', test: '0' },
    ] as Array<Record<string, string>>) {
      expect(parseShares(fields(wrong)).ok).toBe(false);
    }
    expect(describeShares(DEFAULT_SHARES)).toBe('80% train, 10% validation, 10% test');
    expect(readShares({ train: 80, validation: 10, test: 10 })).toEqual(DEFAULT_SHARES);
    expect(() => readShares({ train: 80 })).toThrow();
  });
});

describe('the forms', () => {
  it('needs a name, and keeps both in bounds', () => {
    expect(parseVersionName(fields({ name: '  May\u0000  delivery ', note: ' a\r\nb ' }))).toEqual({
      ok: true,
      value: { name: 'May delivery', note: 'a\nb' },
    });
    expect(parseVersionName(fields({ name: '  ' })).ok).toBe(false);
    expect(parseVersionName(fields({ name: 'x'.repeat(81) })).ok).toBe(false);
    expect(parseVersionName(fields({ name: 'x', note: 'x'.repeat(1001) })).ok).toBe(false);
  });

  it('narrows a filter to finished tasks', () => {
    const filter = (query: string) => readTaskView(new URLSearchParams(query)).filter;
    expect(finishedOnly(filter('min=60'))).toMatchObject({
      agreementMin: 60,
      status: ['COMPLETE'],
    });
    expect(finishedOnly(filter('status=OPEN&status=COMPLETE'))?.status).toEqual(['COMPLETE']);
    expect(finishedOnly(filter('status=OPEN'))).toBeNull();
  });
});

describe('answers side by side', () => {
  const answers: Record<keyof typeof KINDS, [Answer, Answer]> = {
    text_classification: [{ labels: ['positive'] }, { labels: ['negative'] }],
    image_classification: [{ labels: ['person'] }, { labels: ['person', 'car'] }],
    ner: [
      { spans: [{ start: 0, end: 3, label: 'PERSON' }] },
      { spans: [{ start: 0, end: 3, label: 'ORG' }] },
    ],
    pairwise: [
      { preference: 'A', scores: { a: {}, b: {} }, rationale: 'A is right' },
      { preference: 'A', scores: { a: {}, b: {} }, rationale: 'A is shorter' },
    ],
    bbox: [
      { boxes: [], imageWidth: 640, imageHeight: 480 },
      { boxes: [{ x: 1, y: 2, w: 3, h: 4, label: 'car' }], imageWidth: 640, imageHeight: 480 },
    ],
    form: [{ values: { fits: false } }, { values: { fits: true } }],
    conversation: [
      { turns: [], overall: { overall: 4 } },
      { turns: [], overall: { overall: 2 } },
    ],
    ranking: [
      { ranking: [['r1'], ['r3'], ['r2']], scores: {}, rationale: 'Nine is not prime' },
      { ranking: [['r1', 'r3'], ['r2']], scores: {}, rationale: 'Nine is not prime' },
    ],
  };

  it.each(Object.keys(answers) as Array<keyof typeof KINDS>)('says what differs: %s', (kind) => {
    const { schema, data } = KINDS[kind];
    const [before, after] = answers[kind];
    const lines = answersSideBySide(schema, data, before, after);
    const differing = lines.filter((line) => !line.same);
    expect(differing.length).toBeGreaterThan(0);
    for (const line of differing) expect(line.before).not.toBe(line.after);
    // the same answer twice has no difference
    expect(answersSideBySide(schema, data, after, after).every((line) => line.same)).toBe(true);
    // one side only
    for (const line of answersSideBySide(schema, data, null, after)) {
      expect(line.before).toBe('');
      expect(line.after).not.toBe('');
    }
    expect(answersSideBySide(schema, data, null, null)).toEqual([]);
  });

  it('puts the words of a text back together on either side', () => {
    const { schema, data } = KINDS.pairwise;
    const line = answersSideBySide(schema, data, ...answers.pairwise).find(
      (entry) => entry.what === 'Rationale',
    );
    expect(line).toMatchObject({ before: 'A is right', after: 'A is shorter' });
  });
});

describe('details that differ under the same label', () => {
  const facts: ResultFacts = {
    batch: 'May',
    agreement: 1,
    consensusSource: 'majority',
    annotations: [
      {
        user: 'u1',
        answer: 'k1',
        review: 'APPROVED',
        qa: 4,
        seconds: 10,
        at: null,
        suggested: false,
        unchanged: null,
        claimed: null,
        handedIn: null,
      },
    ],
  };
  it('are named, and small ones summed up', () => {
    const [one] = facts.annotations;
    expect(
      detailChanges(facts, {
        ...facts,
        batch: 'June',
        agreement: 0.6667,
        consensusSource: 'adjudicated',
      }),
    ).toEqual([
      'Batch: May, then June',
      'Agreement: 100%, then 66.7%',
      'Settled by: the answers, then a reviewer',
    ]);
    expect(
      detailChanges(facts, { ...facts, annotations: [{ ...one, answer: 'k2', qa: 1 }] }),
    ).toEqual(['The answers of the annotators', 'What the reviews say']);
    expect(detailChanges({ ...facts, consensusSource: 'imported' }, facts)).toEqual([
      'Settled by: another tool, then the answers',
    ]);
    expect(detailChanges(facts, { ...facts, annotations: [{ ...one, seconds: 11 }] })).toEqual([
      'Working time, dates or the suggestion',
    ]);
  });
});

describe('the part of a task in a file', () => {
  const task: ExportTask = {
    id: 't1',
    externalId: null,
    batch: 'b',
    data: { text: 'x' },
    status: 'COMPLETE',
    consensus: { labels: ['positive'] },
    agreement: 1,
    annotations: [
      {
        annotator: 'a',
        answer: { labels: ['positive'] },
        reviewStatus: null,
        qaScore: null,
        activeSeconds: 1,
        submittedAt: null,
      },
    ],
  };
  const schema = SCHEMA_TEMPLATES.text_classification;

  it('comes last, and only when it was asked for', () => {
    const with_ = { ...task, split: 'test' };
    expect(Object.keys(JSON.parse(jsonlLine(schema, with_))).at(-1)).toBe('split');
    expect(jsonlLine(schema, task)).not.toContain('split');
    const header = csvHeader(schema, true, true);
    expect(header.at(-1)).toBe('split');
    for (const row of csvRows(schema, with_, true)) {
      expect(row).toHaveLength(header.length);
      expect(row.at(-1)).toBe('test');
    }
    for (const row of csvRows(schema, task)) expect(row).toHaveLength(csvHeader(schema).length);
  });
});
