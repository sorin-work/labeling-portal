import { describe, expect, it } from 'vitest';

import type { ExportTask } from '~/domain/export';
import type { LabelNode } from '~/domain/label-tree';
import { countLabels } from '~/domain/moving/prepare';
import type { TaskSchema } from '~/domain/task-schema';

import { TREE, treeSchema } from '../label-tree-fixture';

import { bytes, exported, found, prepared, refusal } from './helpers';

const target = treeSchema({ stopAtBranch: true });
const results = (from: Awaited<ReturnType<typeof found>>, schema: TaskSchema = target) =>
  prepared(from, {}, schema).rows.map(({ result }) => (result as { labels: string[] })?.labels);

const taxonomy = (id: number, ...picked: string[][]) => ({
  id,
  data: { text: `Item number ${id}` },
  annotations: [
    {
      id,
      was_cancelled: false,
      result: [
        {
          id: 'c',
          from_name: 'topic',
          to_name: 'text',
          type: 'taxonomy',
          value: { taxonomy: picked },
        },
      ],
    },
  ],
});
const studio = (...tasks: unknown[]) => bytes(JSON.stringify(tasks));

describe('a file whose labels are in a tree', () => {
  it('names them by id, by path or by a name only one label has', async () => {
    const csv = bytes(
      [
        'text,label',
        'One thing here,chelsea',
        'Two things here,shoes > other',
        'Three things here,Sandals',
        'Four things here,Shoes',
        'Five things here,Other',
        'Six things here,Hats',
      ].join('\n'),
    );
    const from = await found(csv, 'x.csv', { target });
    const { rows, problems } = prepared(from, {}, target);
    expect(rows.map((row) => (row.result as { labels: string[] } | undefined)?.labels)).toEqual([
      ['chelsea'],
      ['shoes_other'],
      ['sandals'],
      ['shoes'],
      undefined,
      undefined,
    ]);
    expect(problems.map(({ line, message }) => [line, message])).toEqual([
      [6, expect.stringContaining('2 labels are called “Other”')],
      [7, 'The project has no label “Hats”'],
    ]);
    // the thousands of labels nobody used are not listed
    expect(countLabels(target, from.rows)).toEqual([
      { label: 'Shoes > Boots > Chelsea', count: 1, known: true },
      { label: 'Shoes > Other', count: 1, known: true },
      { label: 'Shoes > Sandals', count: 1, known: true },
      { label: 'Shoes', count: 1, known: true },
      { label: 'Other', count: 1, known: false },
      { label: 'Hats', count: 1, known: false },
    ]);
  });

  it('refuses a branch where an answer has to be the end of one', async () => {
    const strict = treeSchema();
    const from = await found(bytes('text,label\nOne thing here,Shoes\n'), 'x.csv', {
      target: strict,
    });
    expect(prepared(from, {}, strict).problems[0].message).toContain('has labels under it');
  });
});

describe('a taxonomy of Label Studio', () => {
  const content = studio(
    taxonomy(1, ['Shoes', 'Boots', 'Hiking']),
    taxonomy(2, ['Bags', 'Other']),
    taxonomy(3, ['Shoes']),
  );

  it('goes into a project with that tree', async () => {
    expect(results(await found(content, 'x.json', { target }))).toEqual([
      ['hiking'],
      ['bags_other'],
      ['shoes'],
    ]);
  });

  it('makes a project with a tree of its own', async () => {
    const from = await found(content, 'x.json', { moreLabels: ['Shoes > Sandals'] });
    expect(from.schema).toEqual({
      kind: 'text_classification',
      textField: 'text',
      multiple: false,
      stopAtBranch: true,
      labels: [
        {
          id: 'shoes',
          name: 'Shoes',
          children: [
            { id: 'boots', name: 'Boots', children: [{ id: 'hiking', name: 'Hiking' }] },
            { id: 'sandals', name: 'Sandals' },
          ],
        },
        { id: 'bags', name: 'Bags', children: [{ id: 'other', name: 'Other' }] },
      ],
    });
    expect(results(from, from.schema!)).toEqual([['hiking'], ['other'], ['shoes']]);
  });

  it('takes several labels, and asks for an end of a branch when nobody stopped before', async () => {
    const two = studio(taxonomy(1, ['A', 'One'], ['B', 'Two']), taxonomy(2, ['B', 'Two']));
    const from = await found(two, 'x.json');
    expect(from.schema).toMatchObject({ multiple: true });
    expect(from.schema).not.toMatchObject({ stopAtBranch: true });
    expect(results(from, from.schema!)).toEqual([['one', 'two'], ['two']]);
  });

  it('says so when the names cannot be a tree', async () => {
    const long = await refusal(studio(taxonomy(1, ['x'.repeat(65)], ['y'])), 'x.json');
    expect(long.error).toMatch(/^The labels make no tree: /);
  });

  it('stays a question of a form next to other questions', async () => {
    const task = taxonomy(1, ['A', 'One'], ['B']);
    task.annotations[0].result.push({
      id: 'd',
      from_name: 'stars',
      to_name: 'text',
      type: 'rating',
      value: { rating: 4 },
    } as never);
    const from = await found(studio(task), 'x.json');
    expect(from.schema).toMatchObject({ kind: 'form' });
  });
});

describe('an export of a project with a tree', () => {
  const task: ExportTask = {
    id: 'task1',
    externalId: 'a-1',
    data: { text: 'Walking boots' },
    status: 'COMPLETE',
    consensus: { labels: ['hiking'] },
    agreement: 1,
    adjudicated: false,
    importedFrom: null,
    batch: null,
    annotations: [],
  } as unknown as ExportTask;

  it.each(['jsonl', 'csv'])('comes back from %s, also where the ids are others', async (name) => {
    const file = await exported(name, target, [task]);
    expect(results(await found(file, `x.${name}`, { target }))).toEqual([['hiking']]);

    const renamed = (nodes: LabelNode[]): LabelNode[] =>
      nodes.map((node) => ({
        ...node,
        id: `n_${node.id}`,
        ...(node.children ? { children: renamed(node.children) } : {}),
      }));
    const other = treeSchema({ labels: renamed(TREE) });
    const from = await found(file, `x.${name}`, { target: other });
    expect(results(from, other)).toEqual([['n_hiking']]);
  });
});
