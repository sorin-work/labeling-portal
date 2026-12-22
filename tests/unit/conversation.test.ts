import { describe, expect, it } from 'vitest';

import { agreementWords, categoricalValue, isCategorical } from '~/domain/agreement';
import { diffAnswers } from '~/domain/answer-diff';
import { answerParts } from '~/domain/answer-parts';
import { emptyAnswer, validateAnswer } from '~/domain/answers';
import { runChecks, type Check, type CheckRuleName } from '~/domain/checks';
import {
  anchorChoices,
  describeAnchor,
  isOfAnswer,
  marksName,
  parseAnchor,
} from '~/domain/comments';
import { consensus } from '~/domain/consensus';
import {
  fitConversation,
  firstWords,
  MAX_CONVERSATION_LENGTH,
  MAX_TURN_LENGTH,
  MAX_TURNS,
  ratedTurns,
  readTurns,
  splitFences,
  withTurn,
  withWrongTurn,
} from '~/domain/conversation';
import type { ConversationAnswer, ConversationSchema } from '~/domain/conversation-schema';
import { fitDraft } from '~/domain/drafts';
import { csvHeader, csvRows, jsonlLine, type ExportTask } from '~/domain/export';
import { describeGoldAnswer, goldFromConsensus, parseGold, scoreAgainstGold } from '~/domain/gold';
import { interfaceKeys, TAG_KEYS } from '~/domain/hotkeys';
import { parseImport } from '~/domain/import';
import { checkContent } from '~/domain/llm-check';
import { describeSuggestion, parsePrediction } from '~/domain/prelabel';
import { taskPreview } from '~/domain/preview';
import { diffSchema, NO_USAGE, type SchemaUsage } from '~/domain/schema-diff';
import { parseTaskSchema, SCHEMA_TEMPLATES } from '~/domain/task-schema';
import { sampleFile } from '~/domain/template';

const schema: ConversationSchema = {
  kind: 'conversation',
  turnsField: 'chat',
  scale: 5,
  dimensions: [
    { key: 'help', label: 'Helpfulness' },
    { key: 'fact', label: 'Accuracy' },
  ],
  tags: ['made up', 'rude'],
  markWrongTurn: true,
  rewrite: true,
  overall: [{ key: 'all', label: 'Overall' }],
};
const only = (parts: Partial<ConversationSchema>): ConversationSchema => ({
  ...schema,
  dimensions: [],
  tags: [],
  markWrongTurn: false,
  rewrite: false,
  overall: [],
  ...parts,
});

const chat = [
  { role: 'system', text: 'Be brief.' },
  { role: 'user', text: 'Can I freeze bread?' },
  { role: 'assistant', text: 'Yes.' },
  { role: 'user', text: 'For how long?' },
  { role: 'assistant', text: 'Ten years.' },
];
const data = { chat };

const answer = (
  turns: Array<[turn: number, help: number, fact: number, tags?: string[], rewrite?: string]>,
  wrongTurn: number | null = null,
  all = 4,
): ConversationAnswer => ({
  turns: turns.map(([turn, help, fact, tags = [], rewrite]) => ({
    turn,
    ratings: { help, fact },
    tags,
    ...(rewrite ? { rewrite } : {}),
  })),
  wrongTurn,
  overall: { all },
});
const good = answer(
  [
    [3, 5, 5],
    [5, 2, 1, ['made up']],
  ],
  5,
);

describe('the schema', () => {
  it('needs only the field and one part', () => {
    const read = parseTaskSchema({ kind: 'conversation', turnsField: 'chat', rewrite: true });
    expect(read).toEqual({ ok: true, schema: only({ rewrite: true }) });
    expect(parseTaskSchema({ kind: 'conversation', turnsField: 'chat' })).toMatchObject({
      ok: false,
    });
  });

  it.each([
    [
      'two ratings with one key',
      {
        dimensions: [
          { key: 'a', label: 'A' },
          { key: 'A', label: 'B' },
        ],
      },
    ],
    ['a key that is not a plain name', { dimensions: [{ key: '__proto__', label: 'A' }] }],
    ['two tags with one name', { tags: ['rude', 'Rude'] }],
    ['more tags than there are keys', { tags: Array.from({ length: 13 }, (_, i) => `t${i}`) }],
    ['a scale that is no choice', { tags: ['a'], scale: 1 }],
    ['a scale past the digits', { tags: ['a'], scale: 11 }],
  ])('refuses %s', (_, parts) => {
    expect(parseTaskSchema({ kind: 'conversation', turnsField: 'chat', ...parts }).ok).toBe(false);
  });
});

describe('reading turns', () => {
  it('takes a list or its JSON text, and the names other tools use', () => {
    const foreign = [
      { role: 'developer', content: 'Be brief.' },
      { role: 'Human', content: 'Hi' },
      { role: 'model', content: 'Hello' },
      { role: 'function', name: 'clock', content: '12:00' },
    ];
    const read = readTurns(JSON.stringify(foreign));
    expect(read).toEqual({
      ok: true,
      turns: [
        { role: 'system', text: 'Be brief.' },
        { role: 'user', text: 'Hi' },
        { role: 'assistant', text: 'Hello' },
        { role: 'tool', text: '12:00', name: 'clock' },
      ],
    });
    expect(read.ok && ratedTurns(read.turns)).toEqual([3]);
  });

  it('shows what else a turn holds, so that a tool call is not lost', () => {
    const call = { role: 'assistant', content: null, tool_calls: [{ name: 'find' }] };
    const read = readTurns([call]);
    expect(read).toMatchObject({ ok: true, turns: [{ role: 'assistant', text: '' }] });
    expect(read.ok && read.turns[0].more).toContain('"find"');
  });

  it.each([
    ['nothing', undefined, 'has to be an array of turns'],
    ['a text', 'hello', 'is not valid JSON'],
    ['an object', { role: 'user', text: 'a' }, 'has to be an array of turns'],
    ['no turns', [], 'has no turns'],
    ['a turn that is a text', ['hi'], 'Turn 1: it has to be an object'],
    ['no role', [chat[1], { text: 'a' }], 'Turn 2: it has no role'],
    ['an unknown role', [{ role: 'narrator', text: 'a' }], 'Turn 1: the role is “narrator”'],
    ['no text', [{ role: 'assistant' }], 'Turn 1: it needs a text'],
    ['a text that is a list', [{ role: 'user', content: [{ type: 'text' }] }], 'needs a text'],
    ['two texts', [{ role: 'user', text: 'a', content: 'b' }], 'and they differ'],
    ['nobody to rate', [chat[1]], 'has no turn of the assistant'],
    ['too many turns', Array(MAX_TURNS + 1).fill(chat[2]), `${MAX_TURNS} is the most`],
    [
      'a turn that is too long',
      [chat[2], { role: 'user', text: 'x'.repeat(MAX_TURN_LENGTH + 1) }],
      'Turn 2: it has 20,001 characters',
    ],
    [
      'too much in all',
      Array(MAX_CONVERSATION_LENGTH / MAX_TURN_LENGTH + 1).fill({
        role: 'assistant',
        text: 'x'.repeat(MAX_TURN_LENGTH),
      }),
      'has 120,000 characters',
    ],
    ['a character that cannot be stored', [{ role: 'assistant', text: 'a\u0000' }], 'U+0000'],
  ])('refuses %s and says why', (_, value, reason) => {
    const read = readTurns(value);
    expect(read.ok).toBe(false);
    expect(!read.ok && read.error).toContain(reason);
  });

  it('takes a text about the character that cannot be stored', () => {
    const call = { role: 'assistant', text: 'Write \\u0000', tool_calls: ['\\u0000'] };
    expect(readTurns([call]).ok).toBe(true);
    expect(readTurns([{ ...call, tool_calls: [{ name: 'a\u0000' }] }]).ok).toBe(false);
  });

  it('cuts a typed text at its code fences', () => {
    expect(splitFences('Look:\n```js\n  a();\n```\nand this')).toEqual([
      { code: false, text: 'Look:' },
      { code: true, text: '  a();' },
      { code: false, text: 'and this' },
    ]);
    // a fence that is never closed is text
    expect(splitFences('```js\na();')).toEqual([{ code: false, text: '```js\na();' }]);
    expect(splitFences('  plain  ')).toEqual([{ code: false, text: '  plain  ' }]);
  });
});

describe('import', () => {
  const jsonl = (...rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n');

  it('stores the same task from JSON Lines and from a CSV cell', () => {
    const fromLines = parseImport(jsonl({ id: 'a', chat }), 'JSONL', schema);
    const cell = `"${JSON.stringify(chat).replaceAll('"', '""')}"`;
    const fromCsv = parseImport(`id,chat\na,${cell}`, 'CSV', schema);
    expect(fromLines.errors).toEqual([]);
    expect(fromCsv.errors).toEqual([]);
    expect(fromCsv.rows[0].data.chat).toEqual(chat);
    expect(fromCsv.rows[0].data).toEqual(fromLines.rows[0].data);
  });

  it('refuses a malformed conversation with its line and the reason', () => {
    const rows = [{ chat }, { chat: [{ role: 'narrator', text: 'a' }] }, { chat: 'hello' }];
    const { errors } = parseImport(jsonl(...rows), 'JSONL', schema);
    expect(errors.map((e) => [e.line, e.message])).toEqual([
      [2, expect.stringContaining('Turn 1: the role is “narrator”')],
      [3, expect.stringContaining('not valid JSON')],
    ]);
  });

  it('reads a suggestion and an expected answer, and refuses one about a user', () => {
    const suggested = parseImport(
      jsonl({ chat, _prediction: { turns: [{ turn: 5, rewrite: 'A month.' }] } }),
      'JSONL',
      schema,
    );
    expect(suggested.errors).toEqual([]);
    expect(suggested.rows[0].suggestion).toEqual({
      turns: [{ turn: 5, ratings: {}, rewrite: 'A month.' }],
      overall: {},
    });
    const wrong = parseImport(
      jsonl({ chat, _gold: { turns: [{ turn: 2, ratings: { help: 1 } }] } }),
      'JSONL',
      schema,
    );
    expect(wrong.errors[0].message).toContain('Turn 2 is not a turn of the assistant');
  });

  it('takes its own template file back, with and without what can be left out', () => {
    for (const one of [SCHEMA_TEMPLATES.conversation, schema, only({ rewrite: true })]) {
      for (const [kind, format] of [
        ['csv', 'CSV'],
        ['jsonl', 'JSONL'],
      ] as const) {
        const { errors, rows } = parseImport(sampleFile(one, kind), format, one);
        expect(errors).toEqual([]);
        expect(rows).toHaveLength(2);
        expect(Boolean(rows[1].gold)).toBe(one.dimensions.length > 0);
      }
    }
  });
});

describe('an answer', () => {
  it('needs every rating of every answer, the whole and where it went wrong', () => {
    const missing = (input: unknown) => {
      const result = validateAnswer(schema, data, input);
      return result.ok ? null : result.error;
    };
    expect(missing(good)).toBeNull();
    expect(missing({ ...good, turns: good.turns.slice(0, 1) })).toBe('Still to rate: turn 5');
    expect(missing({ ...good, turns: [] })).toBe('Still to rate: turns 3, 5');
    expect(missing({ ...good, overall: {} })).toContain('Overall');
    expect(missing({ ...good, wrongTurn: undefined })).toContain('where the conversation went');
    expect(missing({ ...good, wrongTurn: 4 })).toContain('turn of the assistant');
    expect(missing({ ...good, turns: [...good.turns, good.turns[0]] })).toContain('twice');
    expect(missing(answer([[3, 6, 1]]))).toContain('from 1 to 5');
    expect(missing(answer([[3, 1, 1, ['shy']]]))).toContain('unknown tag: shy');
    expect(missing(null)).toBe('Rate the conversation');
  });

  it('is stored in one form: sorted, trimmed, and with "no tags" said', () => {
    const { ok, ...result } = validateAnswer(schema, data, {
      turns: [
        { turn: 5, ratings: { help: 2, fact: 1, other: 9 }, tags: ['rude', 'made up', 'rude'] },
        { turn: 3, ratings: { help: 5, fact: 5 }, rewrite: ' Yes. ' },
      ],
      wrongTurn: null,
      overall: { all: 4 },
      extra: 1,
    });
    expect(ok).toBe(true);
    // the rewrite says what the answer said, so nothing was rewritten
    expect(result).toEqual({
      answer: answer([
        [3, 5, 5],
        [5, 2, 1, ['made up', 'rude']],
      ]),
    });
  });

  it('can be empty where nothing has to be rated', () => {
    expect(emptyAnswer(schema)).toBeNull();
    const tagsOnly = only({ tags: ['rude'] });
    const empty = emptyAnswer(tagsOnly);
    expect(validateAnswer(tagsOnly, data, empty)).toEqual({
      ok: true,
      answer: {
        turns: [
          { turn: 3, ratings: {}, tags: [] },
          { turn: 5, ratings: {}, tags: [] },
        ],
        overall: {},
      },
    });
  });

  it('comes back from a draft without what does not fit any more', () => {
    const draft = { ...good, turns: [...good.turns, { turn: 9, ratings: { help: 1 } }] };
    expect(fitDraft(schema, data, draft)).toMatchObject({ answer: good, dropped: 1 });
    const narrower = { ...schema, dimensions: schema.dimensions.slice(0, 1), tags: ['rude'] };
    const fitted = fitConversation(narrower, data, good as never);
    expect(fitted?.dropped).toBe(3);
    expect(fitted?.answer.turns[1]).toEqual({ turn: 5, ratings: { help: 2 }, tags: [] });
  });

  it('is changed one turn at a time, and forgets a turn nothing is said about', () => {
    const one = withTurn(null, 5, { ratings: { help: 2 } });
    const two = withTurn(one, 3, { tags: ['rude'] });
    expect(two.turns.map((t) => t.turn)).toEqual([3, 5]);
    expect(two.turns[1]).toBe(one.turns[0]);
    expect(withTurn(two, 3, { tags: undefined })).toEqual(one);
    expect(withWrongTurn(withWrongTurn(one, null), undefined)).toEqual(one);
  });
});

describe('consensus', () => {
  it('takes medians, majorities and no rewrite', () => {
    const merged = consensus(schema, [
      answer(
        [
          [3, 5, 5],
          [5, 1, 1, ['made up'], 'A month.'],
        ],
        5,
        4,
      ),
      answer(
        [
          [3, 4, 5],
          [5, 2, 1, ['made up', 'rude']],
        ],
        5,
        2,
      ),
      answer(
        [
          [3, 1, 5, ['rude']],
          [5, 2, 3],
        ],
        3,
        3,
      ),
    ]);
    expect(merged.answer).toEqual(
      answer(
        [
          [3, 4, 5],
          [5, 2, 1, ['made up']],
        ],
        5,
        3,
      ),
    );
  });

  it('leaves out where it went wrong on a tie', () => {
    const merged = consensus(schema, [answer([[3, 4, 4]], 3), answer([[3, 4, 4]], null)]);
    expect(merged.answer).toEqual({
      turns: [{ turn: 3, ratings: { help: 4, fact: 4 }, tags: [] }],
      overall: { all: 4 },
    });
  });

  it('measures every turn by itself and then averages', () => {
    const ratings = only({ dimensions: schema.dimensions });
    const strip = (a: ConversationAnswer) => ({
      turns: a.turns.map(({ turn, ratings: r }) => ({ turn, ratings: r })),
      overall: {},
    });
    const measured = consensus(ratings, [
      strip(
        answer([
          [3, 5, 5],
          [5, 1, 1],
        ]),
      ),
      strip(
        answer([
          [3, 5, 5],
          [5, 5, 1],
        ]),
      ),
    ]);
    // turn 3 is 1, turn 5 is the mean of 0 and 1
    expect(measured.agreement).toBe(0.75);
  });

  it('counts turns, the whole and the wrong turn the same', () => {
    const same: Array<[number, number, number]> = [
      [3, 5, 5],
      [5, 4, 4],
    ];
    const { agreement } = consensus(schema, [answer(same, 5, 1), answer(same, 3, 5)]);
    // turns 1, overall 0, wrong turn 0.5
    expect(agreement).toBe(0.5);
    expect(consensus(schema, [answer(same, 5), answer(same, 5)]).agreement).toBe(1);
  });

  it('has nothing to compare or merge when only rewrites are asked', () => {
    const rewrites = only({ rewrite: true });
    const wrote = (rewrite: string) => ({
      turns: [{ turn: 3, ratings: {}, rewrite }],
      overall: {},
    });
    expect(consensus(rewrites, [wrote('a'), wrote('b')])).toEqual({
      answer: null,
      agreement: null,
      annotators: 2,
    });
    expect(consensus(rewrites, [wrote('a')]).answer).toEqual(wrote('a'));
  });

  it('gets kappa from whether it went wrong, and says so', () => {
    expect(categoricalValue(schema, answer([], null))).toBe('fine');
    expect(categoricalValue(schema, answer([], 5))).toBe('wrong');
    expect(isCategorical(schema)).toBe(true);
    expect(agreementWords(schema).about).toBe('whether the conversation went wrong');
    const without = { ...schema, markWrongTurn: false };
    expect(isCategorical(without)).toBe(false);
    expect(agreementWords(without).meanHint).toContain('Kappa needs one category');
  });
});

describe('gold', () => {
  const gold = (value: unknown) => {
    const parsed = parseGold(schema, data, value);
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.answer;
  };

  it('scores only what the expected answer says', () => {
    const expected = gold({ turns: [{ turn: 5, ratings: { fact: 1 } }] });
    expect(scoreAgainstGold(schema, good, expected)).toBe(1);
    expect(scoreAgainstGold(schema, answer([[5, 1, 2]]), expected)).toBe(0.5);
    expect(scoreAgainstGold(schema, answer([[5, 1, 3]]), expected)).toBe(0);
    const tagged = gold({ turns: [{ turn: 5, tags: ['made up', 'rude'] }], wrongTurn: 3 });
    expect(scoreAgainstGold(schema, good, tagged)).toBe(0.25);
  });

  it('gives no half marks on a short scale', () => {
    const short = { ...schema, scale: 3 };
    const expected = { turns: [{ turn: 5, ratings: { fact: 1 } }], overall: {} };
    expect(scoreAgainstGold(short, answer([[5, 1, 2]]), expected)).toBe(0);
  });

  it('has a short form for where it went wrong', () => {
    expect(gold('5')).toEqual({ turns: [], overall: {}, wrongTurn: 5 });
    expect(gold(3)).toMatchObject({ wrongTurn: 3 });
    expect(gold('none')).toMatchObject({ wrongTurn: null });
    expect(parseGold(schema, data, '4').ok).toBe(false);
    expect(parseGold(only({ rewrite: true }), data, '5').ok).toBe(false);
  });

  it('refuses what it could not score, and what nobody asks for', () => {
    const refused = (value: unknown, by = schema) => {
      const parsed = parseGold(by, data, value);
      return parsed.ok ? null : parsed.error;
    };
    expect(refused({ turns: [{ turn: 5, rewrite: 'A month.' }] })).toContain('at least one rating');
    expect(refused({ turns: [{ turn: 5, ratings: { hlep: 1 } }] })).toContain('no rating “hlep”');
    expect(refused({ turns: [] }, only({ rewrite: true }))).toContain('cannot be scored');
  });

  it('comes from a consensus without what the project has stopped asking', () => {
    const now = { ...schema, overall: [] };
    expect(goldFromConsensus(now, data, good)).toEqual({
      ok: true,
      answer: { ...good, overall: {} },
    });
    const wrote = { turns: [{ turn: 3, ratings: {}, rewrite: 'Yes!' }], overall: {} };
    expect(goldFromConsensus(schema, data, wrote)).toBeNull();
  });

  it('is put into words', () => {
    expect(describeGoldAnswer(schema, good)).toBe(
      'Helpfulness 3.5, Accuracy 3 on average; tagged made up; went wrong at turn 5; Overall 4 for the whole',
    );
    expect(describeGoldAnswer(schema, {})).toBe('nothing');
  });
});

describe('suggestions', () => {
  it('can cover a part, a rewrite alone too, but not nothing', () => {
    const rewrite = { turns: [{ turn: 5, rewrite: 'A month.' }] };
    const parsed = parsePrediction(schema, data, rewrite);
    expect(parsed.ok).toBe(true);
    expect(parsed.ok && describeSuggestion(schema, data, parsed.answer)).toBe('1 turn rewritten');
    expect(parsePrediction(schema, data, { turns: [] }).ok).toBe(false);
  });

  it('are kept as they would be handed in when they leave nothing open', () => {
    const full = {
      turns: [3, 5].map((turn) => ({ turn, ratings: { help: 4, fact: 4 } })),
      wrongTurn: null,
      overall: { all: 4 },
    };
    const parsed = parsePrediction(schema, data, full);
    expect(parsed).toEqual(validateAnswer(schema, data, full));
    expect(parsed.ok && parsed.answer).toMatchObject({ turns: [{ tags: [] }, { tags: [] }] });
  });
});

describe('two answers side by side', () => {
  it('lists every part that differs, turn by turn', () => {
    const before = answer(
      [
        [3, 5, 5],
        [5, 2, 1, ['made up'], 'Ten months.'],
      ],
      5,
    );
    const after = answer(
      [
        [3, 5, 5],
        [5, 2, 3, ['rude'], 'Two months.'],
      ],
      null,
    );
    const { entries, same } = diffAnswers(schema, data, before, after);
    expect(entries.map((e) => [e.change, e.what, e.before, e.after])).toEqual([
      ['changed', 'Turn 5, Accuracy', '1', '3'],
      ['added', 'Turn 5, tag “rude”', undefined, undefined],
      ['removed', 'Turn 5, tag “made up”', undefined, undefined],
      ['changed', 'Turn 5, rewrite', undefined, undefined],
      ['changed', 'Went wrong', 'turn 5', 'nowhere'],
    ]);
    expect(entries[3].words?.length).toBeGreaterThan(1);
    expect(same).toEqual([
      'Turn 3: Helpfulness 5, Accuracy 5',
      'Turn 5: Helpfulness 2',
      'The whole conversation, Overall: 4',
    ]);
  });
});

describe('rule checks', () => {
  const run = (rule: CheckRuleName, settings: object, given: ConversationAnswer) =>
    runChecks([{ id: 'c1', rule, severity: 'warning', settings } as Check], {
      schema,
      answer: given,
      seconds: 600,
      timeLimitMinutes: 30,
    }).map((f) => f.message);

  it('sees tags, whether it went wrong, and rewrites', () => {
    const parts = answerParts(schema);
    expect(parts.choices.map((c) => c.name)).toEqual([
      'made up',
      'rude',
      'Went wrong',
      'Did not go wrong',
    ]);
    expect([...parts.read(good).chosen.keys()]).toEqual(['tag=made up', 'wrong']);
    // a tag may be called what the other choice is called
    const odd = { ...schema, tags: ['wrong'] };
    expect(new Set(answerParts(odd).choices.map((c) => c.key)).size).toBe(3);
  });

  it('looks at each rewrite by itself, and not at a missing one', () => {
    const two = answer([
      [3, 5, 5, [], 'A very long and patient answer.'],
      [5, 1, 1, [], 'No.'],
    ]);
    expect(run('text_length', { min: 10 }, two)).toEqual([expect.stringContaining('turn 5')]);
    expect(run('text_length', { min: 10 }, good)).toEqual([]);
  });

  it('can want a rewrite where it went wrong', () => {
    const rule = { when: 'wrong', needs: 'text:rewrite' };
    expect(run('needs', rule, good)).toHaveLength(1);
    expect(run('needs', rule, answer([[5, 1, 1, [], 'A month.']], 5))).toEqual([]);
    expect(run('needs', rule, answer([[5, 5, 5]], null))).toEqual([]);
  });
});

describe('comments', () => {
  it('point at a turn, whoever speaks in it', () => {
    const read = parseAnchor(schema, data, JSON.stringify({ on: 'turn', turn: 2 }));
    expect(read).toMatchObject({
      ok: true,
      anchor: { on: 'turn', turn: 2, role: 'user', quote: 'Can I freeze bread?' },
    });
    expect(read.ok && describeAnchor(read.anchor)).toBe('Turn 2, user: “Can I freeze bread?”');
    for (const turn of [0, 6, 1.5, '2']) {
      expect(parseAnchor(schema, data, JSON.stringify({ on: 'turn', turn })).ok).toBe(false);
    }
    const ner = SCHEMA_TEMPLATES.ner;
    expect(parseAnchor(ner, { text: 'a' }, JSON.stringify({ on: 'turn', turn: 1 })).ok).toBe(false);
  });

  it('offer the turns, and not the list of them as a field', () => {
    const { fields, marks } = anchorChoices(schema, { ...data, source: 'web' }, null);
    expect(fields.map((f) => f.label)).toEqual(['source']);
    expect(marks).toHaveLength(5);
    expect(marksName(schema)).toBe('Turns');
    expect(isOfAnswer(marks[0].value)).toBe(false);
  });
});

describe('export', () => {
  const task = (over: Partial<ExportTask> = {}): ExportTask =>
    ({
      id: 't1',
      externalId: 'a',
      position: 1,
      batch: 'b',
      status: 'COMPLETE',
      data,
      isGold: false,
      goldAnswer: null,
      consensus: good,
      agreement: 1,
      submissions: [],
      annotations: [],
      ...over,
    }) as unknown as ExportTask;

  it('has a column for each part and names the turns in it', () => {
    const header = csvHeader(schema);
    const columns = [
      'turn_help',
      'turn_fact',
      'turn_tags',
      'rewritten_turns',
      'wrong_turn',
      'overall_all',
    ];
    expect(header).toEqual(expect.arrayContaining(columns));
    expect(csvHeader(only({ tags: ['a'] }))).not.toContain('wrong_turn');
    expect(csvRows(schema, task()).every((row) => row.length === header.length)).toBe(true);
  });

  it('comes back in as gold', () => {
    const line = jsonlLine(schema, task());
    const { rows, errors } = parseImport(line, 'JSONL', schema);
    expect(errors).toEqual([]);
    expect(rows[0].data.chat).toEqual(chat);
    expect(rows[0].gold).toEqual(good);
  });
});

describe('everywhere else a task or an answer is shown', () => {
  it('is known by what the user asks first', () => {
    expect(taskPreview(schema, data)).toBe('Can I freeze bread?');
    expect(firstWords([chat[2]])).toBe('Yes.');
    expect(firstWords('no list')).toBeNull();
  });

  it('is sent to the language model with numbers and names', () => {
    const content = checkContent(schema, data, good, '') as {
      task: { chat: unknown[] };
      answer: { turns: unknown[] };
    };
    expect(content.task.chat[4]).toEqual({ turn: 5, role: 'assistant', text: 'Ten years.' });
    expect(content.answer).toMatchObject({
      went_wrong_at: 'turn 5',
      whole_conversation: [{ rated_on: 'Overall', rating: 4 }],
    });
    expect(content.answer.turns[1]).toMatchObject({ turn: 5, tags: ['made up'] });
  });

  it('has keys only for what the project asks', () => {
    const actions = (s: ConversationSchema) => interfaceKeys(s).map((b) => b.action);
    expect(actions(only({ tags: ['a'] }))).toEqual(['nextTurn', 'previousTurn', 'tag']);
    expect(actions(only({ overall: schema.overall }))).toContain('score');
    expect(interfaceKeys(schema).find((b) => b.action === 'tag')?.keys).toEqual(
      TAG_KEYS.slice(0, 2),
    );
    expect(TAG_KEYS).toHaveLength(12);
  });
});

describe('schema edits', () => {
  const counts = (n: number) => ({ submission: n });
  const used: SchemaUsage = {
    ...NO_USAGE,
    tasks: 9,
    answers: counts(4),
    names: new Map([['made up', counts(2)]]),
    inputs: new Map([
      ['turn:help', counts(4)],
      ['turn:fact', counts(4)],
      ['overall:all', counts(4)],
      ['wrongTurn', counts(4)],
      ['rewrite', counts(1)],
    ]),
    options: new Map([
      ['rating:2', counts(4)],
      ['rating:4', counts(3)],
    ]),
  };
  const impact = (change: Partial<ConversationSchema>, usage = used) =>
    diffSchema(schema, { ...schema, ...change }, usage).map((c) => [c.field, c.impact]);
  const extra = { key: 'tone', label: 'Tone' };

  it.each<[string, Partial<ConversationSchema>, string, string]>([
    ['another column', { turnsField: 'log' }, 'turnsField', 'breaking'],
    [
      'a new rating of a turn',
      { dimensions: [...schema.dimensions, extra] },
      'dimensions',
      'breaking',
    ],
    ['a new rating of the whole', { overall: [...schema.overall, extra] }, 'overall', 'breaking'],
    ['a rating less', { overall: [] }, 'overall', 'warning'],
    [
      'ratings in another order',
      { dimensions: [...schema.dimensions].reverse() },
      'dimensions',
      'safe',
    ],
    ['a used tag less', { tags: ['rude'] }, 'tags', 'breaking'],
    ['an unused tag less', { tags: ['made up'] }, 'tags', 'safe'],
    ['a new tag', { tags: [...schema.tags, 'odd'] }, 'tags', 'safe'],
    ['a scale below a rating', { scale: 3 }, 'scale', 'breaking'],
    ['a scale that still holds them', { scale: 4 }, 'scale', 'warning'],
    ['a longer scale', { scale: 10 }, 'scale', 'warning'],
    ['no question where it went wrong', { markWrongTurn: false }, 'markWrongTurn', 'warning'],
    ['no more rewrites', { rewrite: false }, 'rewrite', 'warning'],
  ])('%s', (_, change, field, how) => {
    expect(impact(change)).toEqual([[field, how]]);
  });

  it('says of a renamed rating that only its name changed', () => {
    const renamed = [{ key: 'help', label: 'Use' }, schema.dimensions[1]];
    expect(impact({ dimensions: renamed })).toEqual([['dimensions', 'safe']]);
  });

  it('lets a new question in while nobody has answered', () => {
    const before = { ...schema, markWrongTurn: false };
    const edit = (usage: SchemaUsage) => diffSchema(before, schema, usage).map((c) => c.impact);
    expect(edit({ ...NO_USAGE, tasks: 9 })).toEqual(['safe']);
    expect(edit({ ...used, inputs: new Map() })).toEqual(['breaking']);
  });
});
