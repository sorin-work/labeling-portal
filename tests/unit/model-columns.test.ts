import { describe, expect, it } from 'vitest';

import {
  columnsProblem,
  countUnnamed,
  modelsOf,
  parseColumnsForm,
  readColumns,
  viewWithoutModels,
  withoutModels,
} from '~/domain/model-columns';
import { readTaskView } from '~/domain/task-filters';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';
import { sampleFile } from '~/domain/template';

const schema = SCHEMA_TEMPLATES.pairwise;
const columns = { a: 'model_a', b: 'model_b' };
const project = { modelColumns: columns };

const parse = (modelA: string, modelB: string) => {
  const form = new FormData();
  form.set('modelA', modelA);
  form.set('modelB', modelB);
  return parseColumnsForm(form, schema);
};

describe('naming the columns', () => {
  it('takes two names, or none', () => {
    expect(parse(' model_a ', 'model_b')).toEqual({ ok: true, value: columns });
    expect(parse('', ' ')).toEqual({ ok: true, value: null });
  });

  it('refuses names that could not be hidden or are never there', () => {
    const refused = (a: string, b: string) => {
      const parsed = parse(a, b);
      return parsed.ok ? null : parsed.errors;
    };
    expect(refused('model_a', '')).toEqual({ b: 'Name both columns, or leave both empty' });
    expect(refused('model', 'Model')).toEqual({ b: 'Each side needs a column of its own' });
    expect(refused('_model', 'id')).toEqual({
      a: expect.stringContaining('start with _'),
      b: expect.stringContaining('id column'),
    });
    expect(refused('x'.repeat(101), 'model_b')).toEqual({ a: expect.stringContaining('100') });
    expect(refused(schema.promptField.toUpperCase(), 'model_b')).toEqual({
      a: expect.stringContaining('Annotators read this column'),
    });
  });

  it('belongs to comparisons only', () => {
    expect(columnsProblem(columns, schema)).toBeNull();
    for (const [kind, other] of Object.entries(SCHEMA_TEMPLATES)) {
      if (kind !== 'pairwise') expect(columnsProblem(columns, other), kind).not.toBeNull();
    }
  });

  it('is read from a template file with care', () => {
    expect(readColumns(columns)).toEqual({ ok: true, value: columns });
    for (const bad of [5, 'x', {}, { a: 'x' }, { a: 'x', b: 5 }, { a: 'x', b: 'X ' }]) {
      expect(readColumns(bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('hiding the columns', () => {
  it('takes both out of a row, however the heading is written', () => {
    const row = { prompt: 'p', model_a: 'one', 'Model_B ': 'two', topic: 'code' };
    expect(withoutModels(project, row)).toEqual({ prompt: 'p', topic: 'code' });
    expect(withoutModels({ modelColumns: null }, row)).toEqual(row);
    expect(withoutModels(project, null)).toEqual({});
  });

  it('takes them out of a view of the task table, as a column and as a condition', () => {
    const query =
      'col=status&col=data.model_a&field=model_b&op=is&value=two&field=topic&op=is&value=x';
    const view = viewWithoutModels(project, readTaskView(new URLSearchParams(query)));
    expect(view.columns).toEqual(['status']);
    expect(view.filter.fields).toEqual([{ field: 'topic', op: 'is', value: 'x' }]);
    const only = readTaskView(new URLSearchParams('col=data.model_a'));
    expect(viewWithoutModels(project, only).columns.length).toBeGreaterThan(1);
  });
});

describe('the models of a row', () => {
  it('are texts, and nothing where the row does not say', () => {
    expect(modelsOf(columns, { model_a: ' one ', model_b: 4 })).toEqual({ a: 'one', b: '4' });
    expect(modelsOf(columns, { model_a: ' ', model_b: { name: 'x' } })).toEqual({
      a: null,
      b: null,
    });
  });

  it('are counted for the import, which never compares gold rows', () => {
    const named = { data: { model_a: 'one', model_b: 'two' } };
    const half = { data: { model_a: 'one' } };
    expect(countUnnamed(columns, [named, half, { ...half, gold: { preference: 'A' } }])).toBe(1);
  });

  it('are in the example file of a project that names the columns', () => {
    expect(sampleFile(schema, 'csv', columns).split('\n')[0]).toContain('model_a,model_b');
    expect(sampleFile(schema, 'csv')).not.toContain('model_a');
  });
});
