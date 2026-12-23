import { describe, expect, it } from 'vitest';

import {
  answerLabels,
  findLabel,
  isTree,
  labelsAt,
  labelsOfBoth,
  labelText,
  labelTree,
  levelOf,
  MAX_TREE_DEPTH,
  MAX_TREE_LABELS,
  outline,
  searchLabels,
  settleLabels,
  sharedPart,
  togglePick,
  withUnder,
  type LabelNode,
} from '~/domain/label-tree';
import { parseTaskSchema, SCHEMA_TEMPLATES } from '~/domain/task-schema';

import { TREE, treeSchema } from './label-tree-fixture';

const parse = (labels: unknown, more: object = {}) =>
  parseTaskSchema({ kind: 'text_classification', textField: 'text', labels, ...more });
const errors = (labels: unknown, more: object = {}) => {
  const read = parse(labels, more);
  return read.ok ? [] : read.errors;
};

describe('a schema with labels in a tree', () => {
  it('is read as it is written, for texts and pictures', () => {
    expect(parse(TREE)).toEqual({ ok: true, schema: treeSchema() });
    const image = { kind: 'image_classification', imageField: 'url', labels: TREE };
    expect(parseTaskSchema(image)).toEqual({ ok: true, schema: { ...image, multiple: false } });
  });

  it('leaves a list of names as it was, down to the text it is stored as', () => {
    const flat = {
      kind: 'text_classification',
      textField: 'text',
      labels: ['a', 'b'],
      multiple: false,
    };
    const read = parseTaskSchema(flat);
    expect(JSON.stringify(read.ok && read.schema)).toBe(JSON.stringify(flat));
  });

  it('says what is wrong with a list the way it did before there were trees', () => {
    expect(errors(undefined)).toEqual([
      'labels: Invalid input: expected array, received undefined',
    ]);
    expect(errors([])).toEqual(['labels: Add at least two labels']);
    expect(errors(['a', ''])).toEqual(['labels.1: Labels cannot be empty']);
    expect(errors(['a', 'A'])).toEqual(['labels: Duplicate label: A']);
    expect(errors(['a', 2])).toEqual(['labels.1: Invalid input: expected string, received number']);
  });

  it('wants ids that are unique in the whole tree, and names that are in one branch', () => {
    expect(
      errors([
        { id: 'x', name: 'A' },
        { id: 'X', name: 'B' },
      ]),
    ).toEqual(['labels: Duplicate id: X']);
    const twice = [
      {
        id: 'a',
        name: 'A',
        children: [
          { id: 'b', name: 'Same' },
          { id: 'c', name: 'same' },
        ],
      },
    ];
    expect(errors(twice)).toEqual(['labels: Duplicate label in “A”: same']);
    expect(
      errors([
        { id: 'a|b', name: 'A' },
        { id: 'c', name: 'C > D' },
      ]),
    ).toEqual([
      'labels.0.id: Ids cannot have >, |, [ or ] in them',
      'labels.1.name: Labels of a tree cannot have > or | in them',
    ]);
  });

  it('needs two labels to pick from, not two at the top', () => {
    const chain = [{ id: 'a', name: 'A', children: [{ id: 'b', name: 'B' }] }];
    expect(errors(chain)).toEqual(['labels: Add at least two labels']);
    expect(errors(chain, { stopAtBranch: true })).toEqual([]);
  });

  it('takes 2,000 labels and 8 levels, and no more', () => {
    const wide = (n: number): LabelNode[] =>
      Array.from({ length: n }, (_, i) => ({ id: `l${i}`, name: `Label ${i}` }));
    expect(errors(wide(MAX_TREE_LABELS))).toEqual([]);
    expect(errors(wide(MAX_TREE_LABELS + 1))).toEqual([
      'labels: A tree can have at most 2000 labels',
    ]);
    const deep = (levels: number): LabelNode[] => {
      let nodes = wide(2);
      for (let i = 1; i < levels; i += 1) nodes = [{ id: `d${i}`, name: 'D', children: nodes }];
      return nodes;
    };
    expect(errors(deep(MAX_TREE_DEPTH))).toEqual([]);
    expect(errors(deep(MAX_TREE_DEPTH + 1)).join()).toMatch(/at most 8 levels deep/);
    // however deep it is, it is refused and nothing runs out of room
    expect(errors(deep(5000)).join()).toMatch(/at most 8 levels deep/);
  });
});

describe('asking about labels', () => {
  it('names a label by its path, and one in a list by itself', () => {
    expect(labelText(TREE, 'chelsea')).toBe('Shoes > Boots > Chelsea');
    expect(labelText(TREE, 'gone')).toBe('gone');
    expect(labelText(['a > b'], 'a > b')).toBe('a > b');
    expect(isTree([])).toBe(false);
  });

  it('knows which labels can be an answer', () => {
    expect(answerLabels(treeSchema())).toEqual([
      'chelsea',
      'hiking',
      'sandals',
      'shoes_other',
      'totes',
      'bags_other',
      'none',
    ]);
    expect(answerLabels(treeSchema({ stopAtBranch: true }))).toHaveLength(
      labelTree(TREE).all.length,
    );
  });

  it('finds everything under a label', () => {
    expect(withUnder(TREE, 'shoes')).toEqual([
      'shoes',
      'boots',
      'chelsea',
      'hiking',
      'sandals',
      'shoes_other',
    ]);
    expect(withUnder(TREE, 'totes')).toEqual(['totes']);
    expect(withUnder(TREE, 'gone')).toEqual(['gone']);
  });

  it('names labels of an older schema that the newer one has lost', () => {
    const newer = TREE.slice(1);
    const both = labelsOfBoth(newer, TREE);
    expect(labelText(both, 'chelsea')).toBe('Shoes > Boots > Chelsea');
    expect(labelText(both, 'totes')).toBe('Bags > Totes');
    expect(labelText(labelsOfBoth(['a'], TREE), 'totes')).toBe('Bags > Totes');
    expect(labelsOfBoth(['a'], ['b'])).toEqual(['a']);
  });
});

describe('finding a label somebody wrote', () => {
  const found = (written: string) => findLabel(TREE, written);

  it('takes an id, a path, or a name only one label has', () => {
    expect(found('bags_other')).toEqual({ ok: true, id: 'bags_other' });
    expect(found('shoes>  boots > CHELSEA')).toEqual({ ok: true, id: 'chelsea' });
    expect(found('sandals ')).toEqual({ ok: true, id: 'sandals' });
  });

  it('does not guess which “Other” is meant', () => {
    expect(found('Other')).toEqual({
      ok: false,
      error:
        '2 labels are called “Other”: write the whole path, such as “Shoes > Other” or “Bags > Other”',
    });
    expect(found('Hats')).toEqual({ ok: false, error: 'Unknown label: Hats' });
    expect(found('Boots > Chelsea')).toEqual({
      ok: false,
      error: 'Unknown label: Boots > Chelsea',
    });
  });

  it('compares a list exactly, as before', () => {
    expect(findLabel(['Yes', 'No'], 'yes')).toEqual({ ok: false, error: 'Unknown label: yes' });
  });
});

describe('the search over all labels', () => {
  const ids = (query: string) => searchLabels(TREE, query).map((label) => label.id);

  it('has labels by their own name first, then those in such a branch', () => {
    expect(ids('boots')).toEqual(['boots', 'chelsea', 'hiking']);
    expect(ids('othe')).toEqual(['shoes_other', 'bags_other']);
  });

  it('wants every word, somewhere on the way to the label', () => {
    expect(ids('bags other')).toEqual(['bags_other']);
    expect(ids('Shoes > Other')).toEqual(['shoes_other']);
    expect(ids('bags chelsea')).toEqual([]);
  });

  it('minds neither capitals nor accents, and finds nothing for nothing', () => {
    const cafes = [{ id: 'a', name: 'Café' }];
    expect(searchLabels(cafes, 'CAFE')).toHaveLength(1);
    expect(ids('  ')).toEqual([]);
    expect(ids('>')).toEqual([]);
  });

  it('puts the exact name before longer ones, whatever the order of the tree', () => {
    const tree = [
      { id: '1', name: 'Bootlaces' },
      { id: '2', name: 'Rubber boot' },
      { id: '3', name: 'Boot' },
    ];
    expect(searchLabels(tree, 'boot').map((l) => l.name)).toEqual([
      'Boot',
      'Bootlaces',
      'Rubber boot',
    ]);
  });
});

describe('going through the tree', () => {
  it('shows one level at a time', () => {
    expect(labelsAt(TREE, null).map((l) => l.id)).toEqual(['shoes', 'bags', 'none']);
    expect(labelsAt(TREE, 'boots').map((l) => l.id)).toEqual(['chelsea', 'hiking']);
    expect(levelOf(TREE, 'chelsea')).toBe('boots');
    expect(levelOf(TREE, 'boots')).toBe('boots');
    expect(levelOf(TREE, 'none')).toBeNull();
  });

  it('replaces the pick where one label is asked for', () => {
    expect(togglePick(treeSchema(), ['totes'], 'chelsea')).toEqual(['chelsea']);
    expect(togglePick(treeSchema(), ['totes'], 'totes')).toEqual(['totes']);
  });

  it('never keeps a branch next to something in it', () => {
    const several = treeSchema({ multiple: true, stopAtBranch: true });
    expect(togglePick(several, ['totes'], 'chelsea')).toEqual(['chelsea', 'totes']);
    expect(togglePick(several, ['totes', 'shoes'], 'chelsea')).toEqual(['chelsea', 'totes']);
    expect(togglePick(several, ['chelsea', 'sandals', 'totes'], 'shoes')).toEqual([
      'shoes',
      'totes',
    ]);
    expect(togglePick(several, ['chelsea', 'totes'], 'chelsea')).toEqual(['totes']);
    expect(settleLabels(TREE, ['none', 'shoes', 'chelsea', 'boots'])).toEqual(['chelsea', 'none']);
  });

  it('is written as indented lines with the ids', () => {
    expect(outline(TREE.slice(1))).toBe(
      ['Bags [bags]', '  Totes [totes]', '  Other [bags_other]', 'Nothing of these [none]'].join(
        '\n',
      ),
    );
  });
});

describe('what two labels share', () => {
  const share = (a: string[], b: string[]) => sharedPart(TREE, a, b);

  it('is the part of both ways that is the same', () => {
    // Shoes > Sandals against Shoes > Other: Shoes is on both, 2 × 1 of 2 + 2
    expect(share(['sandals'], ['shoes_other'])).toBe(0.5);
    // Shoes > Boots > Chelsea against Shoes > Boots > Hiking: 2 × 2 of 3 + 3
    expect(share(['chelsea'], ['hiking'])).toBeCloseTo(2 / 3);
    // Shoes > Boots > Chelsea against Shoes > Sandals: 2 × 1 of 3 + 2
    expect(share(['chelsea'], ['sandals'])).toBe(0.4);
    // stopped at Shoes, against Shoes > Sandals: 2 × 1 of 1 + 2
    expect(share(['shoes'], ['sandals'])).toBeCloseTo(2 / 3);
  });

  it('is nothing for another branch, also when the names are the same, and 1 only for the same', () => {
    expect(share(['shoes_other'], ['bags_other'])).toBe(0);
    expect(share(['chelsea'], ['chelsea'])).toBe(1);
    expect(share(['chelsea'], ['boots'])).toBeLessThan(1);
  });

  it('counts every label on the way to several once', () => {
    // {Shoes, Sandals, Other} and {Shoes, Sandals, Bags, Totes}: 2 × 2 of 3 + 4
    expect(share(['sandals', 'shoes_other'], ['sandals', 'totes'])).toBeCloseTo(4 / 7);
    expect(share([], [])).toBe(1);
  });
});

describe('a list and the functions for both', () => {
  it('has names that are their own ids', () => {
    const { labels } = SCHEMA_TEMPLATES.text_classification;
    expect(answerLabels(SCHEMA_TEMPLATES.text_classification)).toBe(labels);
  });
});
