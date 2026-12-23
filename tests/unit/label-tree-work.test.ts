import { describe, expect, it } from 'vitest';

import {
  categoricalValue,
  cohensKappa,
  fleissKappa,
  likenessFor,
  pairwiseKappas,
} from '~/domain/agreement';
import { diffAnswers } from '~/domain/answer-diff';
import { validateAnswer } from '~/domain/answers';
import { runChecks } from '~/domain/checks';
import { consensus } from '~/domain/consensus';
import { fitDraft } from '~/domain/drafts';
import { jsonlLine, toCsvExport, type ExportTask } from '~/domain/export';
import {
  describeGoldAnswer,
  exactMatches,
  goldFeedback,
  parseGold,
  scoreAgainstGold,
} from '~/domain/gold';
import { interfaceAction, interfaceKeys } from '~/domain/hotkeys';
import { parseImport } from '~/domain/import';
import { checkContent } from '~/domain/llm-check';
import { readSuggestion, suggesterFor } from '~/domain/llm-suggest';
import { describeSuggestion, parsePrelabel, suggest } from '~/domain/prelabel';
import { diffSchema, NO_USAGE, type SchemaUsage } from '~/domain/schema-diff';
import { filterParts, readTaskView } from '~/domain/task-filters';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';
import { sampleRows } from '~/domain/template';
import { countedAnswer } from '~/domain/work-signs';

import { pick, TREE, treeSchema } from './label-tree-fixture';

const one = treeSchema();
const stops = treeSchema({ stopAtBranch: true });
const several = treeSchema({ multiple: true, stopAtBranch: true });
const flat = SCHEMA_TEMPLATES.text_classification;

describe('an answer', () => {
  it('holds ids of labels that can be one', () => {
    expect(validateAnswer(one, {}, pick('chelsea'))).toEqual({ ok: true, answer: pick('chelsea') });
    expect(validateAnswer(one, {}, pick('Chelsea'))).toEqual({
      ok: false,
      error: 'Unknown label: Chelsea',
    });
    expect(validateAnswer(one, {}, pick('boots'))).toEqual({
      ok: false,
      error: '“Shoes > Boots” has labels under it: pick one of those',
    });
    expect(validateAnswer(stops, {}, pick('boots')).ok).toBe(true);
  });

  it('is kept in the order of the tree, without a branch that says nothing more', () => {
    expect(validateAnswer(several, {}, pick('totes', 'shoes', 'hiking'))).toEqual({
      ok: true,
      answer: pick('hiking', 'totes'),
    });
  });

  it('is fitted when a draft has a label that is no answer any more', () => {
    expect(fitDraft(one, {}, pick('boots'))).toEqual({ answer: pick(), dropped: 1 });
    expect(fitDraft(several, {}, pick('gone', 'totes'))).toEqual({
      answer: pick('totes'),
      dropped: 1,
    });
  });

  it('is told by its paths', () => {
    expect(describeGoldAnswer(one, pick('bags_other'))).toBe('Bags > Other');
    expect(describeSuggestion(one, {}, pick('bags_other'))).toBe('Bags > Other');
    expect(diffAnswers(one, {}, pick('shoes_other'), pick('bags_other')).entries).toEqual([
      { change: 'changed', what: 'Label', before: 'Shoes > Other', after: 'Bags > Other' },
    ]);
    expect(countedAnswer(one, pick('shoes_other'))?.value).toBe('Shoes > Other');
    expect(checkContent(one, { text: 'x' }, pick('totes'), '')).toMatchObject({
      answer: { labels: ['Bags > Totes'] },
      labeling_setup: { labels: expect.stringContaining('  Totes [totes]') },
    });
    const { filter } = readTaskView(new URLSearchParams('label=totes'));
    const name = () => '';
    const names = { batch: name, annotator: name, status: name, review: name, run: null };
    expect(filterParts(filter, names)[0].label).toBe('Result has: totes');
    expect(filterParts(filter, { ...names, label: () => 'Bags > Totes' })[0].label).toBe(
      'Result has: Bags > Totes',
    );
  });
});

describe('the consensus of labels in a tree', () => {
  const merge = (...labels: string[]) =>
    consensus(
      stops,
      labels.map((l) => pick(l)),
    );

  it('goes level by level with most of the answers', () => {
    // three say Shoes, and of these two say Boots, although Totes has two as well
    expect(merge('chelsea', 'chelsea', 'sandals', 'totes', 'totes').answer).toEqual(
      pick('chelsea'),
    );
    expect(merge('shoes', 'shoes', 'sandals').answer).toEqual(pick('shoes'));
  });

  it('counts an answer in the right branch in part', () => {
    // two said Sandals (1 each), one said Shoes > Other (0.5): 2.5 / 3
    expect(merge('sandals', 'sandals', 'shoes_other')).toEqual({
      answer: pick('sandals'),
      agreement: 0.8333,
      annotators: 3,
    });
    expect(merge('sandals', 'sandals', 'totes').agreement).toBe(0.6667);
    expect(merge('sandals', 'sandals').agreement).toBe(1);
  });

  it('leaves a tie to a person, also one far down, with what the best guess shares', () => {
    expect(merge('sandals', 'shoes_other')).toEqual({
      answer: null,
      agreement: 0.75,
      annotators: 2,
    });
    expect(merge('sandals', 'totes')).toEqual({ answer: null, agreement: 0.5, annotators: 2 });
    // to stop at the branch is not the same as going on
    expect(merge('shoes', 'sandals').answer).toBeNull();
    expect(consensus(stops, []).answer).toBeNull();
  });

  it('gives what a list gives where the tree has one level', () => {
    const level = ['a', 'b', 'c'].map((id) => ({ id, name: id }));
    const list = { ...flat, labels: ['a', 'b', 'c'] };
    for (const multiple of [false, true]) {
      for (const labels of ['aab', 'ab', 'abc', 'aabb', 'a', 'cca']) {
        const answers = [...labels].map((l) => pick(l));
        expect(consensus(treeSchema({ labels: level, multiple }), answers), labels).toEqual(
          consensus({ ...list, multiple }, answers),
        );
      }
    }
  });

  it('takes, of several labels, the deepest that most people are behind', () => {
    const answers = [pick('chelsea', 'totes'), pick('hiking', 'totes'), pick('sandals')];
    // all three have Shoes, two have Boots and two have Totes, nobody else agrees on a boot
    const merged = consensus(several, answers);
    expect(merged.answer).toEqual(pick('boots', 'totes'));
    // Shoes 3, Boots 2, Bags 2, Totes 2, Chelsea 1, Hiking 1, Sandals 1: 12 of 21
    expect(merged.agreement).toBe(0.5714);
    const leaves = treeSchema({ multiple: true });
    expect(consensus(leaves, answers).answer).toEqual(pick('totes'));
  });
});

describe('kappa for labels in a tree', () => {
  const likeness = likenessFor(one)!;

  it('is not weighted for any other project', () => {
    expect(likenessFor(flat)).toBeNull();
    for (const schema of Object.values(SCHEMA_TEMPLATES)) expect(likenessFor(schema)).toBeNull();
  });

  it('knows an answer by its ids', () => {
    expect(categoricalValue(several, pick('totes', 'chelsea'))).toBe('chelsea|totes');
    expect(likeness.of('chelsea|totes', 'chelsea|totes')).toBe(1);
    expect(likeness.of('sandals', 'shoes_other')).toBe(0.5);
  });

  it('gives half for half right, above what chance gives', () => {
    // A says Sandals, Sandals, Totes, Totes and B says Sandals, Other, Totes, Totes.
    // Seen: (1 + 0.5 + 1 + 1) / 4 = 0.875
    // By chance: Sandals (1/2) meets Sandals (1/4) for 1 and Other (1/4) for 0.5, and
    // Totes (1/2) meets Totes (1/2): 0.125 + 0.0625 + 0.25 = 0.4375
    const pairs: Array<[string, string]> = [
      ['sandals', 'sandals'],
      ['sandals', 'shoes_other'],
      ['totes', 'totes'],
      ['totes', 'totes'],
    ];
    expect(cohensKappa(pairs, likeness)).toBeCloseTo((0.875 - 0.4375) / (1 - 0.4375), 10);
    // when only the same label counts it is less: (0.75 - 0.375) / (1 - 0.375)
    expect(cohensKappa(pairs)).toBeCloseTo(0.6, 10);
  });

  it('works out chance the way going through every pair would', () => {
    const values = ['sandals', 'chelsea', 'hiking', 'totes|sandals', 'none', 'shoes', 'bags|boots'];
    const counts = new Map(values.map((v, i) => [v, i + 1]));
    const other = new Map(values.map((v, i) => [v, 2 * values.length - i]));
    const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
    let expected = 0;
    for (const [a, n] of counts) {
      for (const [b, m] of other) {
        expected += (n / sum(counts)) * (m / sum(other)) * likeness.of(a, b);
      }
    }
    expect(likeness.byChance(counts, other)).toBeCloseTo(expected, 12);
  });

  it('is Fleiss’ kappa too, and the plain one when nothing is alike', () => {
    const items = [
      ['sandals', 'sandals', 'shoes_other'],
      ['totes', 'totes', 'totes'],
      ['none', 'none', 'totes'],
    ];
    // Seen: (1 + 0.5 + 0.5) / 3 = 2/3, then 1, then 1/3: mean 2/3
    // By chance: Sandals 2/9, Other 1/9, Totes 4/9, Nothing 2/9:
    // (4 + 1 + 16 + 4) / 81 + 2 × 2/81 × 0.5 = 27/81
    expect(fleissKappa(items, likeness)).toBeCloseTo((2 / 3 - 1 / 3) / (1 - 1 / 3), 10);
    const top = [
      ['none', 'bags'],
      ['bags', 'bags'],
      ['none', 'none'],
    ];
    expect(fleissKappa(top, likeness)).toBeCloseTo(fleissKappa(top)!, 10);
    expect(fleissKappa([['none', 'none']], likeness)).toBe(1);
    expect(fleissKappa([['none']], likeness)).toBeNull();
  });

  it('says the exact one next to it for each pair of annotators, and only for trees', () => {
    const ratings = new Map([
      [
        'a',
        new Map([
          ['1', 'sandals'],
          ['2', 'totes'],
          ['3', 'none'],
        ]),
      ],
      [
        'b',
        new Map([
          ['1', 'shoes_other'],
          ['2', 'totes'],
          ['3', 'none'],
        ]),
      ],
    ]);
    const [pair] = pairwiseKappas(ratings, 3, likeness);
    expect(pair.kappa).toBeGreaterThan(pair.exact!);
    expect(pairwiseKappas(ratings)[0]).not.toHaveProperty('exact');
  });

  it('is quick with thousands of labels in use', () => {
    const labels = Array.from({ length: 40 }, (_, i) => ({
      id: `g${i}`,
      name: `G${i}`,
      children: Array.from({ length: 49 }, (_, j) => ({ id: `g${i}_${j}`, name: `L${j}` })),
    }));
    const big = likenessFor(treeSchema({ labels }))!;
    const items = Array.from({ length: 6000 }, (_, i) => [
      `g${i % 40}_${i % 49}`,
      `g${i % 40}_${(i * 7) % 49}`,
    ]);
    const started = performance.now();
    expect(fleissKappa(items, big)).toBeGreaterThan(0.4);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('gold answers', () => {
  it('can be written with a path, a name that is there once, or an id', () => {
    for (const raw of ['chelsea', 'Chelsea', 'Shoes > Boots > Chelsea', { labels: ['chelsea'] }]) {
      expect(parseGold(one, {}, raw), JSON.stringify(raw)).toEqual({
        ok: true,
        answer: pick('chelsea'),
      });
    }
    expect(parseGold(several, {}, 'Bags > Other | Sandals')).toEqual({
      ok: true,
      answer: pick('sandals', 'bags_other'),
    });
    expect(parseGold(one, {}, 'Other')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/write the whole path/),
    });
    expect(parseGold(one, {}, { labels: [3] })).toEqual({ ok: false, error: 'Pick a label' });
  });

  it('are half met by the right branch with the wrong label', () => {
    const score = (label: string, gold: string) => scoreAgainstGold(stops, pick(label), pick(gold));
    expect(score('sandals', 'sandals')).toBe(1);
    expect(score('sandals', 'shoes_other')).toBe(0.5);
    expect(score('hiking', 'chelsea')).toBe(0.6667);
    expect(score('shoes', 'chelsea')).toBe(0.5);
    expect(score('bags_other', 'shoes_other')).toBe(0);
  });

  it('score a list as they always did', () => {
    const list = { ...flat, labels: ['a', 'b', 'c'], multiple: true };
    expect(scoreAgainstGold(list, pick('a', 'b'), pick('b', 'c'))).toBe(0.3333);
  });

  it('give feedback while the score is the one of today, and none after a label has moved', () => {
    const submission = {
      status: 'SUBMITTED',
      answer: pick('sandals'),
      goldScore: 0.5,
      task: { isGold: true, goldAnswer: pick('shoes_other'), goldRetiredAt: null },
      project: { goldFeedback: true },
    };
    expect(goldFeedback(submission, one)).toEqual({ score: 0.5, expected: pick('shoes_other') });
    const moved = [...TREE.slice(1), { id: 'sandals', name: 'Sandals' }];
    expect(goldFeedback(submission, treeSchema({ labels: moved }))).toBeNull();
  });

  it('count what is exactly the result', () => {
    expect(exactMatches(pick('a'), [pick('a'), pick('b'), pick('a')])).toEqual({ same: 2, of: 3 });
  });
});

describe('rules and suggestions', () => {
  it('hold a rule about a branch for everything in it', () => {
    const check = {
      id: 'x',
      rule: 'needs' as const,
      severity: 'block' as const,
      settings: { when: 'shoes', needs: 'choice:bags' },
    };
    const found = (...labels: string[]) =>
      runChecks([check], {
        schema: several,
        answer: pick(...labels),
        seconds: 60,
        timeLimitMinutes: 10,
      });
    expect(found('chelsea')).toHaveLength(1);
    expect(found('chelsea')[0].message).toContain('“Shoes” needs “Bags”');
    expect(found('chelsea', 'totes')).toHaveLength(0);
    expect(found('totes')).toHaveLength(0);
  });

  it('take keywords for paths and keep ids', () => {
    const rule = { rule: 'keywords', labels: { 'Bags > Other': ['bag'], Sandals: ['sandal'] } };
    const read = parsePrelabel(rule, one);
    expect(read).toEqual({
      ok: true,
      config: { rule: 'keywords', labels: { bags_other: ['bag'], sandals: ['sandal'] } },
    });
    expect(read.ok && suggest(one, { text: 'A bag' }, read.config!)).toEqual(pick('bags_other'));
    // what is stored is read the same way again
    expect(read.ok && parsePrelabel(read.config, one)).toEqual(read);
    expect(parsePrelabel({ rule: 'keywords', labels: { Shoes: ['shoe'], X: [] } }, one)).toEqual({
      ok: false,
      errors: ['“Shoes” has labels under it and is no answer', 'Unknown label: X'],
    });
  });
});

describe('a language model that suggests', () => {
  it('is shown the tree with its ids, and whether it may stop at a branch', () => {
    const how = suggesterFor(one);
    const guide = how.ok ? how.suggester.guide : '';
    expect(guide).toContain('Shoes [shoes]\n  Boots [boots]\n    Chelsea [chelsea]');
    expect(guide).toContain('A label that has others under it is no answer');
  });

  it('is held to the tree, whether it answers with an id or a path', () => {
    const read = (...labels: unknown[]) => readSuggestion(one, { text: 'x' }, { labels });
    expect(read('bags_other')).toEqual({ ok: true, answer: pick('bags_other') });
    expect(read('[bags_other]')).toEqual({ ok: true, answer: pick('bags_other') });
    expect(read('Bags > Other')).toEqual({ ok: true, answer: pick('bags_other') });
    expect(read('Other').ok).toBe(false);
    expect(read('shoes').ok).toBe(false);
    expect(read('hats').ok).toBe(false);
    expect(read().ok).toBe(false);
  });
});

describe('the keys of a tree', () => {
  const context = { page: null, dialog: false, typing: false, readOnly: false };

  it('are nine numbers for what is on the screen and letters for the way around', () => {
    const keys = (schema: typeof one) => interfaceKeys(schema).map((b) => b.action);
    expect(keys(one)).toEqual(['label', 'up', 'find', 'walk']);
    expect(keys(stops)).toEqual(['label', 'stop', 'up', 'find', 'walk']);
    // no level has more than three labels
    expect(interfaceKeys(one)[0].keys).toEqual(['1', '2', '3']);
    expect(interfaceAction(stops, '0', context)?.action).toBe('stop');
    expect(interfaceAction(one, '0', context)).toBeNull();
    expect(interfaceAction(one, 'f', { ...context, typing: true })).toBeNull();
  });
});

describe('an export', () => {
  const task: ExportTask = {
    id: 't1',
    externalId: 'e1',
    batch: 'Batch',
    status: 'COMPLETE',
    data: { id: 'e1', text: 'A bag' },
    consensus: pick('bags_other'),
    agreement: 1,
    annotations: [
      {
        annotator: 'A',
        answer: pick('bags_other'),
        reviewStatus: 'APPROVED',
        qaScore: null,
        activeSeconds: 3,
        submittedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  } as unknown as ExportTask;

  it('has the whole path and the name next to the id', () => {
    const line = JSON.parse(jsonlLine(one, task));
    const written = { labels: ['bags_other'], paths: [['Bags', 'Other']], names: ['Other'] };
    expect(line.consensus).toEqual(written);
    expect(line.annotations[0].answer).toEqual(written);
    const [header, row] = toCsvExport(one, [task]).split('\r\n');
    expect(header).toContain(',labels,label_paths,label_names,');
    expect(row).toContain(',bags_other,Bags > Other,Other,');
  });

  it('is imported again with its result as the expected answer', () => {
    for (const [format, text] of [
      ['JSONL', jsonlLine(one, task)],
      ['CSV', toCsvExport(one, [task])],
    ] as const) {
      const { rows, errors } = parseImport(text, format, one);
      expect(errors, format).toEqual([]);
      expect(rows[0].gold, format).toEqual(pick('bags_other'));
      expect(rows[0].data, format).toMatchObject({ text: 'A bag' });
    }
  });

  it('is byte for byte the old one for a list', () => {
    const list = { ...flat, labels: ['a', 'b'] };
    const plain = { ...task, consensus: pick('a'), annotations: [] };
    expect(jsonlLine(list, plain)).toContain('"consensus":{"labels":["a"]}');
    expect(toCsvExport(list, [plain]).split('\r\n')[0]).toContain(',labels,submitted_at,');
  });

  it('has an example file that can be imported', () => {
    const { rows, errors } = parseImport(JSON.stringify(sampleRows(one)), 'JSON', one);
    expect(errors).toEqual([]);
    expect(rows[1].gold).toEqual(pick('chelsea'));
  });
});

describe('an edit of the tree', () => {
  const usage = (names: Record<string, number>, answers = 9): SchemaUsage => ({
    ...NO_USAGE,
    tasks: 9,
    answers: { submission: answers },
    names: new Map(Object.entries(names).map(([id, n]) => [id, { submission: n }])),
  });
  const without =
    (id: string) =>
    (labels: typeof TREE): typeof TREE =>
      labels
        .filter((l) => l.id !== id)
        .map((l) => ({ ...l, ...(l.children ? { children: without(id)(l.children) } : {}) }));
  const diff = (labels: typeof TREE, names: Record<string, number>, more = {}, from = stops) =>
    diffSchema(from, { ...from, labels, ...more }, usage(names)).map(
      (c) => `${c.impact}: ${c.reason || c.summary}`,
    );

  it('may rename a label that answers use, since they hold its id', () => {
    const renamed = JSON.parse(JSON.stringify(TREE).replace('"Boots"', '"Ankle boots"'));
    expect(diff(renamed, { boots: 3, chelsea: 2 })).toEqual([
      'safe: renamed the label “Shoes > Boots” to “Ankle boots”',
    ]);
  });

  it('may move one, and says what stays as it was', () => {
    const moved = [...without('sandals')(TREE), { id: 'sandals', name: 'Sandals' }];
    expect(diff(moved, {})).toEqual(['safe: moved the label “Shoes > Sandals” to “Sandals”']);
    expect(diff(moved, { sandals: 2 })).toEqual([
      'warning: 2 stored answers have it or a label under it; gold scores and agreement worked out before the move stay as they are',
    ]);
  });

  it('may not take out a label that answers use', () => {
    expect(diff(without('sandals')(TREE), { sandals: 2 })).toEqual([
      'breaking: the label “Shoes > Sandals” (id sandals) cannot be removed while 2 stored answers use it (2 submissions); it can be renamed or moved, as long as it keeps its id',
    ]);
    expect(diff(without('sandals')(TREE), { totes: 2 })).toEqual([
      'safe: removed the label “Shoes > Sandals”',
    ]);
  });

  it('may not leave answers on a branch that is no answer', () => {
    const under = TREE.map((l) =>
      l.id === 'none' ? { ...l, children: [{ id: 'x', name: 'X' }] } : l,
    );
    expect(diff(under, { none: 1 }, {}, one)).toEqual([
      'safe: added the label “Nothing of these > X”',
      'breaking: “Nothing of these” cannot get labels under it while 1 stored answer uses it (1 submission), unless an answer may stop at a branch',
    ]);
    expect(diff(under, { none: 1 })).toEqual(['safe: added the label “Nothing of these > X”']);
    expect(diff(TREE, { shoes: 1, totes: 1 }, { stopAtBranch: undefined })).toEqual([
      'breaking: “stopAtBranch” cannot be turned off while 1 stored answer stops at a branch (1 submission)',
    ]);
    expect(diff(TREE, { totes: 1 }, { stopAtBranch: false })).toEqual([
      'safe: turned off “stopAtBranch”',
    ]);
    expect(diff(TREE, {}, { stopAtBranch: true }, one)).toEqual(['safe: turned on “stopAtBranch”']);
  });

  it('counts long lists of labels instead of writing them out', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ id: `n${i}`, name: `New ${i}` }));
    expect(diff([...TREE, ...many], {})).toEqual([
      'safe: added 300 labels: “New 0”, “New 1”, “New 2” and 297 more',
    ]);
  });

  it('sees another order, and nothing where nothing is different', () => {
    expect(diff([...TREE].reverse(), { totes: 1 })).toEqual(['safe: reordered the labels']);
    expect(diff(structuredClone(TREE), { totes: 1 })).toEqual([]);
  });

  it('makes a tree of a list when no label that is used gets lost', () => {
    const list = { ...flat, labels: ['a', 'b'] };
    const tree = treeSchema({
      labels: [
        {
          id: 'g',
          name: 'G',
          children: [
            { id: 'a', name: 'A!' },
            { id: 'b', name: 'b' },
          ],
        },
      ],
    });
    const changes = diffSchema(list, { ...tree, textField: flat.textField }, usage({ a: 9 }));
    expect(changes.map((c) => [c.impact, c.summary])).toEqual([
      ['warning', 'made the list of labels a tree'],
      ['safe', 'added the label “G”'],
      ['safe', 'renamed the label “a” to “A!”'],
    ]);
    const back = diffSchema({ ...tree, textField: flat.textField }, list, usage({}, 0));
    expect(back.every((c) => c.impact === 'safe')).toBe(true);
  });

  it('has a summary of its own for every change', () => {
    const moved = [...without('sandals')(without('totes')(TREE)), { id: 'sandals', name: 'S' }];
    const changes = diffSchema(stops, { ...one, labels: moved }, usage({ sandals: 1, shoes: 1 }));
    expect(new Set(changes.map((c) => c.summary)).size).toBe(changes.length);
  });
});
