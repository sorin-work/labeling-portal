import { describe, expect, it } from 'vitest';

import {
  columnInput,
  columnsProblem,
  countUnnamed,
  isModelColumn,
  parseColumnsForm,
  readColumns,
  withoutModels,
} from '~/domain/model-columns';
import type { Ranking, RankingSchema } from '~/domain/ranking-schema';
import { rankingResults, rankingTable, type RankedAnswer } from '~/domain/ranking-results';
import { sampleFile } from '~/domain/template';

const schema: RankingSchema = {
  kind: 'ranking',
  promptField: 'prompt',
  responseFields: ['r1', 'r2', 'r3'],
  allowTies: true,
  dimensions: [],
  minRationaleLength: 0,
};
const columns = { r1: 'm1', r2: 'm2', r3: 'm3' };
const models = { r1: 'ash', r2: 'birch', r3: 'cedar' };
const given = (taskId: string, ranking: Ranking, more: Partial<RankedAnswer> = {}) => ({
  taskId,
  models,
  ranking,
  ...more,
});
const of = (answers: RankedAnswer[], model: string, dimensions: string[] = []) =>
  rankingResults(answers, dimensions).models.find((m) => m.model === model)!;

describe('results of a ranking by model', () => {
  it('by hand: average place, first places with a shared one in part, and what was below', () => {
    const answers = [
      given('t1', [['r1'], ['r2'], ['r3']]),
      given('t2', [['r1', 'r2'], ['r3']]),
      given('t3', [['r3'], ['r1'], ['r2']]),
    ];
    // ash: places 1, 1.5, 2; first 1, 1/2, 0; above 2/2, 1.5/2, 1/2
    const ash = of(answers, 'ash');
    expect(ash).toMatchObject({ place: 1.5, first: 0.5, responses: 3, tasks: 3 });
    expect(ash.above).toBeCloseTo(0.75, 12);
    expect(of(answers, 'birch')).toMatchObject({ first: 1 / 6 });
    expect(rankingResults(answers, []).models.map((m) => m.model)).toEqual([
      'ash',
      'birch',
      'cedar',
    ]);
  });

  it('leaves out a response without a model, but not its place', () => {
    const answers = [given('t1', [['r1'], ['r2'], ['r3']], { models: { ...models, r1: null } })];
    const results = rankingResults(answers, []);
    expect(results).toMatchObject({ unnamed: 1, names: 2 });
    expect(results.models[0]).toMatchObject({ model: 'birch', place: 2 });
  });

  it('goes by the share below where tasks have different numbers of responses', () => {
    const answers = [
      // last of two, against second of three
      given('t1', [['r1'], ['r2']]),
      given('t2', [['r1'], ['r3'], ['r2']], { models: { r1: 'ash', r3: 'cedar', r2: 'dogwood' } }),
    ];
    const results = rankingResults(answers, []);
    expect(results.uneven).toBe(true);
    expect(of(answers, 'birch')).toMatchObject({ place: 2, above: 0 });
    expect(of(answers, 'cedar')).toMatchObject({ place: 2, above: 0.5 });
  });

  it('gives a range from twenty tasks on, and none where nothing varied', () => {
    const work = (tasks: number) =>
      Array.from({ length: tasks }, (_, i) =>
        given(`t${i}`, i % 2 ? [['r1'], ['r2'], ['r3']] : [['r2'], ['r1'], ['r3']]),
      );
    expect(of(work(19), 'ash').places).toBeNull();
    const { places } = of(work(20), 'ash');
    // a standard error of 0.5 · √(20/19) / √20
    expect(places!.from).toBeCloseTo(1.5 - (1.96 * 0.5) / Math.sqrt(19), 10);
    expect(of(work(20), 'cedar').places).toBeNull();
    // three people on the same task are no three tasks
    expect(of([...work(10), ...work(10)], 'ash').places).toBeNull();
  });

  it('has mean scores, and a table to download', () => {
    const results = rankingResults(
      [
        given('t1', [['r1'], ['r2'], ['r3']], { scores: { r1: { help: 5 }, r2: { help: 2 } } }),
        given('t2', [['r1'], ['r2'], ['r3']], { scores: { r1: { help: 4 } } }),
      ],
      ['help'],
    );
    expect(results.scores[0]).toEqual({ model: 'ash', means: { help: { mean: 4.5, answers: 2 } } });
    const { header, rows } = rankingTable(results, ['help']);
    expect(rows[0]).toHaveLength(header.length);
    expect(rows[0][header.indexOf('average_place')]).toBe(1);
    expect(rows[2][header.indexOf('mean_help')]).toBeNull();
  });
});

describe('the columns that name the models', () => {
  const form = (values: Record<string, string>) => {
    const data = new FormData();
    for (const [side, name] of Object.entries(values)) data.set(columnInput(side), name);
    return parseColumnsForm(data, schema);
  };

  it('are one for each response', () => {
    expect(form(columns)).toEqual({ ok: true, value: columns });
    expect(form({})).toEqual({ ok: true, value: null });
    expect(form({ r1: 'm1', r2: 'm2' })).toEqual({
      ok: false,
      errors: { r3: 'Name every column, or leave all of them empty' },
    });
    expect(form({ r1: 'm1', r2: 'M1', r3: 'm3' })).toMatchObject({
      ok: false,
      errors: { r2: /own/ },
    });
    expect(form({ r1: 'r2', r2: 'm2', r3: 'm3' })).toMatchObject({
      errors: { r1: /cannot be hidden/ },
    });
    expect(readColumns(columns)).toEqual({ ok: true, value: columns });
    expect(columnsProblem(columns, schema)).toBeNull();
    expect(columnsProblem({ a: 'm1', b: 'm2' }, schema)).toContain('none for r1');
    expect(columnsProblem({ ...columns, r4: 'm4' }, schema)).not.toBeNull();
  });

  it('are all hidden', () => {
    expect(isModelColumn(columns, ' M3 ')).toBe(true);
    expect(withoutModels({ modelColumns: columns }, { r1: 'x', m1: 'ash', M3: 'cedar' })).toEqual({
      r1: 'x',
    });
  });

  it('are missed only for a response the row has', () => {
    const rows = [
      { data: { r1: 'x', r2: 'y', r3: '', m1: 'ash', m2: 'birch' } },
      { data: { r1: 'x', r2: 'y', r3: 'z', m1: 'ash', m2: 'birch' } },
    ];
    expect(countUnnamed(columns, rows, schema)).toBe(1);
  });

  it('are in the sample file, which the import takes', () => {
    const file = sampleFile(schema, 'csv', columns);
    expect(JSON.stringify(file)).toContain('model-three');
  });
});
