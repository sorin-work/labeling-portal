import { describe, expect, it } from 'vitest';

import { outline, type LabelNode } from '~/domain/label-tree';
import {
  describeTree,
  listFromTree,
  outlineOf,
  readOutline,
  readTreeCsv,
  treeFromList,
} from '~/domain/label-tree-text';
import { parseTaskSchema } from '~/domain/task-schema';

import { TREE, treeSchema } from './label-tree-fixture';

const lines = (...text: string[]) => text.join('\n');
const read = (text: string, current: string[] | LabelNode[] = []) => readOutline(text, current);
const csv = (text: string, current: string[] | LabelNode[] = []) => readTreeCsv(text, current);

describe('a tree from indented lines', () => {
  it('reads levels, whatever the width of the step', () => {
    const { tree, problems } = read(
      lines('Shoes', '   Boots', '      Chelsea', '   Sandals', 'Bags'),
    );
    expect(problems).toEqual([]);
    expect(outline(tree)).toBe(
      lines(
        'Shoes [shoes]',
        '  Boots [boots]',
        '    Chelsea [chelsea]',
        '  Sandals [sandals]',
        'Bags [bags]',
      ),
    );
  });

  it('takes tabs, bullets and empty lines', () => {
    const { tree, problems } = read(lines('- Shoes', '', '\t- Boots', '\t* Sandals', '• Bags'));
    expect(problems).toEqual([]);
    expect(outline(tree)).toBe(
      lines('Shoes [shoes]', '  Boots [boots]', '  Sandals [sandals]', 'Bags [bags]'),
    );
  });

  it('gives the text of a tree back as the same tree', () => {
    expect(read(outlineOf(TREE), TREE)).toEqual({ tree: TREE, problems: [] });
    expect(read(outlineOf(TREE))).toEqual({ tree: TREE, problems: [] });
  });

  it('makes ids that say which “Other” it is, and that are never used twice', () => {
    const { tree } = read(lines('Shoes', '  Other', 'Bags', '  Other', 'Shoes 2', '  Other'));
    expect(outline(tree)).toBe(
      lines(
        'Shoes [shoes]',
        '  Other [other]',
        'Bags [bags]',
        '  Other [bags_other]',
        'Shoes 2 [shoes_2]',
        '  Other [shoes_2_other]',
      ),
    );
    expect(parseTaskSchema(treeSchema({ labels: tree })).ok).toBe(true);
  });

  it('keeps the id of a label that is renamed or moved with it, and of one that stands where it stood', () => {
    const changed = outline(TREE)
      .replace('Sandals [sandals]', 'Open shoes [sandals]')
      .replace('  Totes [totes]\n', '')
      .replace('Nothing of these [none]', 'Totes [totes]\nNothing of these');
    const { tree, problems } = read(changed, TREE);
    expect(problems).toEqual([]);
    expect(outline(tree)).toContain('  Open shoes [sandals]');
    expect(outline(tree)).toContain('\nTotes [totes]\nNothing of these [none]');
  });

  it('never gives a new label the id of one that was there before', () => {
    const old = [
      { id: 'boots', name: 'Boots' },
      { id: 'bags', name: 'Bags' },
    ];
    // Boots is gone, and a label of the same name comes up somewhere else
    const { tree } = read(lines('Bags', 'Shoes', '  Boots'), old);
    expect(outline(tree)).toBe(lines('Bags [bags]', 'Shoes [shoes]', '  Boots [shoes_boots]'));
  });

  it('turns a list into a tree without losing what its answers say', () => {
    const { tree, problems } = read(lines('Good', '  positive', 'Bad', '  Very bad'), [
      'positive',
      'Very bad',
    ]);
    expect(problems).toEqual([]);
    expect(outline(tree)).toBe(
      lines('Good [good]', '  positive [positive]', 'Bad [bad]', '  Very bad [Very bad]'),
    );
  });

  it('says which line it did not understand', () => {
    const messages = (text: string) => read(text).problems;
    expect(messages(lines('Shoes', '    Boots', '  Sandals'))).toEqual([
      { line: 3, message: 'it does not line up with any label above it' },
    ]);
    expect(messages(lines('Shoes', 'shoes'))).toEqual([
      { line: 2, message: '“shoes” is in the same branch already, on line 1' },
    ]);
    expect(messages(lines('Shoes > Boots'))[0].message).toMatch(/has > or \| in it/);
    expect(messages(lines('Shoes [a]', 'Bags [A]'))).toEqual([
      { line: 2, message: 'the id “A” is used twice' },
    ]);
    expect(messages('x'.repeat(65))[0].message).toMatch(/at most 64/);
    const deep = Array.from({ length: 9 }, (_, i) => `${' '.repeat(i)}L${i}`).join('\n');
    expect(messages(deep)).toEqual([
      { line: 9, message: '“L8” is on level 9; labels go at most 8 levels deep' },
    ]);
  });

  it('refuses more labels than a tree can have, and is quick about hundreds', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `Label ${i}`).join('\n');
    expect(read(many(2001)).problems[0].message).toMatch(/2001 labels/);
    const same = Array.from({ length: 600 }, (_, i) => `Group ${i}\n  Other`).join('\n');
    const { tree, problems } = read(same);
    expect(problems).toEqual([]);
    expect(parseTaskSchema(treeSchema({ labels: tree })).ok).toBe(true);
  });
});

describe('a tree from a CSV', () => {
  const shoes = lines(
    'Shoes [shoes]',
    '  Boots [boots]',
    '  Sandals [sandals]',
    'Bags [bags]',
    '  Totes [totes]',
  );

  it('has a column for each level, where an empty cell means “as above”', () => {
    const full = csv(lines('group,label', 'Shoes,Boots', 'Shoes,Sandals', 'Bags,Totes'));
    expect(full).toMatchObject({ form: 'levels', columns: ['group', 'label'], problems: [] });
    expect(outline(full.tree)).toBe(shoes);
    const sparse = csv(lines('group;label', 'Shoes;Boots', ';Sandals', 'Bags;', ';Totes'));
    expect(outline(sparse.tree)).toBe(shoes);
    // the way cells of a spreadsheet are pasted
    expect(outline(csv(lines('a\tb', 'Shoes\tBoots', '\tSandals', 'Bags\tTotes')).tree)).toBe(
      shoes,
    );
  });

  it('has a path in one column', () => {
    const { tree, form } = csv(
      lines('id,path', ',Shoes > Boots', 's1,Shoes>Sandals', ',Bags > Totes'),
    );
    expect(form).toBe('path');
    expect(outline(tree)).toBe(shoes.replace('[sandals]', '[s1]'));
  });

  it('has a row for each label with its parent, in any order', () => {
    const { tree, form, problems } = csv(
      lines('id,name,parent', '11,Boots,1', '1,Shoes,', '12,Other,1', '2,Bags,', '21,Other,Bags'),
    );
    expect(problems).toEqual([]);
    expect(form).toBe('parent');
    expect(outline(tree)).toBe(
      lines('Shoes [1]', '  Boots [11]', '  Other [12]', 'Bags [2]', '  Other [21]'),
    );
  });

  it('keeps ids of labels that stand where they stood', () => {
    const { tree } = csv(lines('a,b', 'Bags,Totes', 'Bags,Other', 'Bags,New'), TREE);
    expect(outline(tree)).toBe(
      lines('Bags [bags]', '  Totes [totes]', '  Other [bags_other]', '  New [new]'),
    );
  });

  it('says which line is wrong', () => {
    const messages = (...text: string[]) => csv(lines(...text)).problems;
    expect(messages('name,parent', 'Boots,Shoes')).toEqual([
      { line: 2, message: 'there is no label “Shoes” to be the parent of “Boots”' },
    ]);
    expect(messages('id,name,parent', '1,A,2', '2,B,1')).toEqual([
      { line: 3, message: '“B” would be under itself' },
    ]);
    expect(messages('id,name,parent', '1,A,', '2,B,', '3,X,1', '4,X,2', '5,Y,X')).toEqual([
      { line: 6, message: '2 labels are called “X”; name the parent by its id' },
    ]);
    expect(messages('id,parent', '1,')).toEqual([
      { line: 1, message: 'next to “parent” there has to be a column “name”' },
    ]);
    expect(messages('a,b,c', 'A,,C')).toEqual([
      { line: 2, message: 'a level in the middle is empty' },
    ]);
    expect(messages('a,b', '"A,B')).toEqual([
      { line: 2, message: 'a quote opens here and is never closed' },
    ]);
    expect(messages('id,path', '1,A > B', '2,A > B')).toEqual([
      { line: 3, message: '“B” has two ids, “1” and “2”' },
    ]);
  });
});

describe('between a list and a tree', () => {
  it('makes the names the ids, and gives the list back', () => {
    const tree = treeFromList(['Very bad', 'good', '']);
    expect(tree).toEqual([
      { id: 'Very bad', name: 'Very bad' },
      { id: 'good', name: 'good' },
    ]);
    expect(listFromTree({ labels: tree })).toEqual(['Very bad', 'good']);
  });

  it('starts with a small tree where there is no name to take', () => {
    expect(parseTaskSchema(treeSchema({ labels: treeFromList([]) })).ok).toBe(true);
  });

  it('puts the branch in front of names that come twice', () => {
    expect(listFromTree({ labels: TREE })).toEqual([
      'Chelsea',
      'Hiking',
      'Sandals',
      'Shoes Other',
      'Totes',
      'Bags Other',
      'Nothing of these',
    ]);
  });

  it('says how large a tree is', () => {
    expect(describeTree({ labels: TREE })).toBe('10 labels on 3 levels, 7 to pick from');
    expect(describeTree({ labels: TREE, stopAtBranch: true })).toBe(
      '10 labels on 3 levels, all of them to pick from',
    );
    expect(describeTree({ labels: [] })).toBe('No labels');
  });
});
