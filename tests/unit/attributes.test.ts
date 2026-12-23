import { describe, expect, it } from 'vitest';

import { diffAnswers } from '~/domain/answer-diff';
import { validateAnswer, type Answer, type BboxAnswer, type Box } from '~/domain/answers';
import {
  addTallies,
  attributesOf,
  attributeValue,
  compareAttributes,
  describeAttributes,
  fitAttributes,
  hasAttributes,
  mergeAttributes,
  mostChoices,
  openAttributes,
  readAttributes,
  relabelled,
  sameValue,
  setAttribute,
  tallyTotal,
} from '~/domain/attributes';
import { bboxConsensus, consensus, matchBoxes } from '~/domain/consensus';
import { droppedNote, fitDraft } from '~/domain/drafts';
import {
  exportFormatsFor,
  answerCells,
  jsonlLine,
  toCoco,
  vocXml,
  yoloLabels,
  type ExportTask,
} from '~/domain/export';
import {
  goldFromConsensus,
  parseGold,
  sameAnswer,
  scoreAgainstGold,
  scoreAttributes,
} from '~/domain/gold';
import { checkContent } from '~/domain/llm-check';
import { readSuggestion, suggesterFor } from '~/domain/llm-suggest';
import { suggest } from '~/domain/prelabel';
import { parseTaskSchema, type TaskSchema } from '~/domain/task-schema';

function schemaOf(value: unknown): TaskSchema {
  const parsed = parseTaskSchema(value);
  if (!parsed.ok) throw new Error(parsed.errors.join('; '));
  return parsed.schema;
}

const HIDDEN = { key: 'hidden', label: 'Half hidden', type: 'yes_no', required: false };
const VIEW = {
  key: 'view',
  label: 'View',
  type: 'single_choice',
  choices: ['front', 'side', 'back'],
  required: true,
};
const PLATE = { key: 'plate', label: 'Plate', type: 'short_text', required: false };

const plainStreet = { kind: 'bbox', imageField: 'image', labels: ['car', 'van', 'person'] };
const street = schemaOf({
  ...plainStreet,
  attributes: {
    car: [HIDDEN, VIEW, PLATE],
    van: [HIDDEN, { ...VIEW, choices: ['front', 'side'] }],
  },
});
const plainNews = {
  kind: 'ner',
  textField: 'text',
  entities: [{ name: 'PERSON', color: '#112233' }, { name: 'ORG' }],
};
const news = schemaOf({
  ...plainNews,
  entities: [
    {
      name: 'PERSON',
      color: '#112233',
      attributes: [
        { key: 'role', label: 'Role', type: 'single_choice', choices: ['author', 'subject'] },
        { key: 'known', label: 'Well known', type: 'yes_no', required: true },
      ],
    },
    { name: 'ORG' },
  ],
});
const text = { text: 'Ada wrote to Grace.' };

const box = (over: Partial<Box> = {}): Box => ({
  x: 0,
  y: 0,
  w: 50,
  h: 50,
  label: 'car',
  ...over,
});
const picture = (...boxes: Box[]): BboxAnswer => ({ boxes, imageWidth: 200, imageHeight: 100 });
const front = { view: 'front' };

describe('attributes in a schema', () => {
  it('leaves a schema without them exactly as it was', () => {
    expect(schemaOf(plainStreet)).toStrictEqual({ ...plainStreet, minBoxSize: 4 });
    expect(schemaOf(plainNews)).toStrictEqual({
      ...plainNews,
      entities: [{ name: 'PERSON', color: '#112233' }, { name: 'ORG' }],
    });
    expect(Object.keys(schemaOf(plainStreet))).not.toContain('attributes');
    expect(hasAttributes(schemaOf(plainStreet))).toBe(false);
    expect(hasAttributes(street)).toBe(true);
  });

  it('gives each label its own list, and says how many keys an answer takes', () => {
    expect(attributesOf(street, 'car').map((a) => a.key)).toEqual(['hidden', 'view', 'plate']);
    expect(attributesOf(street, 'person')).toEqual([]);
    expect(attributesOf(news, 'PERSON').map((a) => a.required)).toEqual([false, true]);
    expect(mostChoices(street)).toBe(3);
    // a label is no key of an object by accident
    const odd = schemaOf({ ...plainStreet, labels: ['constructor'], attributes: {} });
    expect(attributesOf(odd, 'constructor')).toEqual([]);
  });

  it.each([
    ['a label the project does not have', { bus: [HIDDEN] }, /attributes\.bus: There is no box/],
    ['two with one key', { car: [HIDDEN, { ...PLATE, key: 'Hidden' }] }, /Duplicate attribute key/],
    ['two with one name', { car: [HIDDEN, { ...PLATE, label: 'half hidden' }] }, /Duplicate attr/],
    ['one choice', { car: [{ ...VIEW, choices: ['front'] }] }, /at least two choices/],
    ['a choice twice', { car: [{ ...VIEW, choices: ['front', 'Front'] }] }, /Duplicate choice/],
    ['a key with a space', { car: [{ ...HIDDEN, key: 'half hidden' }] }, /Attribute keys start/],
    ['another type', { car: [{ ...HIDDEN, type: 'number' }] }, /attributes\.car\.0\.type/],
  ])('refuses %s', (_, attributes, message) => {
    const parsed = parseTaskSchema({ ...plainStreet, attributes });
    expect(parsed.ok ? '' : parsed.errors.join('; ')).toMatch(message);
  });
});

describe('attributes in an answer', () => {
  it('leaves an answer without them exactly as it was', () => {
    const plain = picture(box(), box({ x: 80, label: 'person' }));
    expect(validateAnswer(schemaOf(plainStreet), {}, plain)).toStrictEqual({
      ok: true,
      answer: plain,
    });
    const spans = { spans: [{ start: 0, end: 3, label: 'PERSON' }] };
    expect(validateAnswer(schemaOf(plainNews), text, spans)).toStrictEqual({
      ok: true,
      answer: spans,
    });
    // also in a project with attributes, on a label without any
    const person = picture(box({ label: 'person' }));
    expect(validateAnswer(street, {}, person)).toStrictEqual({ ok: true, answer: person });
  });

  it('keeps values in the order of the schema, trimmed, and leaves out what is empty', () => {
    const given = picture(box({ attributes: { plate: ' B 42 ', view: 'side', hidden: false } }));
    const read = validateAnswer(street, {}, given);
    expect(read.ok && JSON.stringify((read.answer as BboxAnswer).boxes[0].attributes)).toBe(
      '{"hidden":false,"view":"side","plate":"B 42"}',
    );
    expect(
      validateAnswer(street, {}, picture(box({ attributes: { ...front, plate: '  ' } }))),
    ).toStrictEqual({ ok: true, answer: picture(box({ attributes: front })) });
  });

  it('asks for a required one by the object it is missing on', () => {
    expect(validateAnswer(street, {}, picture(box({ label: 'person' }), box()))).toEqual({
      ok: false,
      error: 'Box 2, car: answer “View”',
    });
    expect(validateAnswer(news, text, { spans: [{ start: 0, end: 3, label: 'PERSON' }] })).toEqual({
      ok: false,
      error: 'PERSON “Ada”: answer “Well known”',
    });
    // "no" is an answer
    const no = { spans: [{ start: 0, end: 3, label: 'PERSON', attributes: { known: false } }] };
    expect(validateAnswer(news, text, no)).toStrictEqual({ ok: true, answer: no });
  });

  it.each([
    [{ ...front, colour: 'red' }, /no attribute “colour”/],
    [{ view: 'top' }, /“View” has to be one of its choices/],
    [{ ...front, hidden: 'yes' }, /“Half hidden” has to be yes or no/],
    [{ ...front, plate: 'x'.repeat(201) }, /at most 200 characters/],
    [['front'], /malformed/],
  ])('refuses %j', (attributes, message) => {
    const read = readAttributes(street, 'car', attributes, 'Box 1, car');
    expect(read.ok ? '' : read.error).toMatch(message);
  });

  it('may leave a required one open in a suggestion and in an expected answer', () => {
    const open = picture(box());
    expect(parseGold(street, {}, open)).toStrictEqual({ ok: true, answer: open });
    expect(goldFromConsensus(street, {}, open)).toStrictEqual({ ok: true, answer: open });
    const rule = { rule: 'phrases', entities: { PERSON: ['Ada'] } } as const;
    expect(suggest(news, text, rule as never)).not.toBeNull();
    // but not a value that does not exist
    expect(parseGold(street, {}, picture(box({ attributes: { view: 'top' } }))).ok).toBe(false);
  });

  it('counts what is still open', () => {
    expect(openAttributes(street, box()).map((a) => a.key)).toEqual(['view']);
    expect(openAttributes(street, box({ attributes: { ...front } }))).toEqual([]);
    expect(openAttributes(street, box({ label: 'person' }))).toEqual([]);
  });

  it('sets a value and takes it off without leaving an empty list behind', () => {
    const one = setAttribute(street, box(), 'plate', 'B');
    const two = setAttribute(street, one, 'hidden', false);
    expect(Object.keys(two.attributes!)).toEqual(['hidden', 'plate']);
    expect(setAttribute(street, one, 'plate', '')).toStrictEqual(box());
    expect(setAttribute(street, one, 'plate', undefined)).toStrictEqual(box());
  });
});

describe('another label', () => {
  const full = box({ attributes: { hidden: true, view: 'back', plate: 'B 42' } });

  it('keeps what the new label also asks for, and drops the rest', () => {
    // a van has no "back" and no plate
    expect(relabelled(street, full, 'van').attributes).toEqual({ hidden: true });
    const side = box({ attributes: { hidden: false, view: 'side' } });
    expect(relabelled(street, side, 'van').attributes).toEqual({ hidden: false, view: 'side' });
    expect(relabelled(street, full, 'person')).toStrictEqual(box({ label: 'person' }));
  });

  it('drops a value when the key means something else there', () => {
    const other = schemaOf({
      ...plainStreet,
      attributes: { car: [HIDDEN], van: [{ ...PLATE, key: 'hidden' }] },
    });
    const moved = relabelled(other, box({ attributes: { hidden: true } }), 'van');
    expect(moved).toStrictEqual(box({ label: 'van' }));
  });
});

describe('a draft', () => {
  it('keeps the values that still fit, as they were typed, and counts the others', () => {
    const stored = picture(
      box({ attributes: { view: 'top', plate: ' B ', hidden: true } }),
      box({ label: 'bus' }),
    );
    const fitted = fitDraft(street, {}, stored);
    expect(fitted).toEqual({
      answer: picture(box({ attributes: { hidden: true, plate: ' B ' } })),
      dropped: 1,
      droppedValues: 1,
    });
    expect(droppedNote(street, fitted.dropped, fitted.droppedValues)).toMatch(
      /^One box and 1 attribute of the boxes from your draft no longer fit .* were left out/,
    );
    expect(droppedNote(street, 0, 1)).toMatch(/^1 attribute of the boxes .* was left out/);
  });

  it('does not count a text that was emptied again', () => {
    expect(fitAttributes(street, 'car', { plate: '' })).toEqual({ values: {}, dropped: 0 });
    expect(fitAttributes(street, 'car', 'x')).toEqual({ values: {}, dropped: 0 });
  });

  it('is what it was without attributes', () => {
    const plain = picture(box());
    expect(fitDraft(schemaOf(plainStreet), {}, plain)).toStrictEqual({ answer: plain, dropped: 0 });
  });
});

describe('merging', () => {
  const said = (...all: Array<Record<string, string | boolean> | undefined>) =>
    all.map((attributes) => box({ attributes }));

  it('takes the value most people gave', () => {
    expect(mergeAttributes('car', said(front, front, { view: 'side' }), street)).toEqual(front);
  });

  it('leaves a tie open', () => {
    expect(mergeAttributes('car', said(front, { view: 'side' }), street)).toEqual({});
    expect(
      mergeAttributes('car', said({ hidden: true }, { hidden: false }, undefined), street),
    ).toEqual({});
  });

  it('counts somebody who left it open', () => {
    expect(mergeAttributes('car', said(front, undefined, undefined), street)).toEqual({});
    expect(mergeAttributes('car', said(front, undefined), street)).toEqual({});
    expect(mergeAttributes('car', said(front, front, undefined), street)).toEqual(front);
  });

  it('merges a text whatever its capitals and spaces, in the spelling most people used', () => {
    const plates = ['b  42', 'B 42', 'B 42 ', 'B 42', 'C 1'].map((plate) => ({ plate }));
    expect(mergeAttributes('car', said(...plates), street)).toEqual({ plate: 'B 42' });
    expect(sameValue('Cafe\u0301', 'caf\u00e9')).toBe(true);
    expect(sameValue('true', true)).toBe(false);
  });

  it('merges what is said about the boxes that were merged, and only those', () => {
    const a = picture(box({ attributes: front }), box({ x: 120, attributes: { view: 'back' } }));
    const b = picture(box({ x: 2, attributes: front }));
    const c = picture(box({ x: 1, attributes: { view: 'side' } }));
    expect(consensus(street, [a, b, c]).answer).toEqual(picture(box({ x: 1, attributes: front })));
  });

  it('keeps the words of one person alone', () => {
    const alone = picture(box({ attributes: { view: 'back', plate: 'B 42' } }));
    expect(consensus(street, [alone]).answer).toEqual(alone);
    const span = { start: 0, end: 3, label: 'PERSON', attributes: { known: true } };
    expect(consensus(news, [{ spans: [span] }]).answer).toEqual({ spans: [span] });
  });

  it('merges entities the same way', () => {
    const span = (known: boolean) => ({
      spans: [{ start: 0, end: 3, label: 'PERSON', attributes: { known } }],
    });
    expect(consensus(news, [span(true), span(false), span(true)]).answer).toEqual(span(true));
    expect(consensus(news, [span(true), span(false)])).toEqual({
      answer: { spans: [{ start: 0, end: 3, label: 'PERSON' }] },
      agreement: 1,
      annotators: 2,
    });
  });
});

describe('scores', () => {
  const gold = picture(box({ attributes: { view: 'front', hidden: false } }), box({ x: 100 }));
  const answer = picture(
    box({ x: 4, attributes: { view: 'side', hidden: false, plate: 'X' } }),
    box({ x: 150, label: 'person' }),
  );

  it('do not touch the score for the place', () => {
    const bare = (a: BboxAnswer) => picture(...a.boxes.map(({ attributes: _, ...rest }) => rest));
    expect(scoreAgainstGold(street, answer, gold)).toBe(0.5);
    expect(scoreAgainstGold(street, bare(answer), bare(gold))).toBe(0.5);
    expect(bboxConsensus([answer, gold]).agreement).toBe(
      bboxConsensus([bare(answer), bare(gold)]).agreement,
    );
  });

  it('count what the gold answer says, on the boxes both have', () => {
    expect(scoreAttributes(street, answer, gold)).toEqual([
      { label: 'car', key: 'hidden', name: 'Half hidden', same: 1, total: 1 },
      { label: 'car', key: 'view', name: 'View', same: 0, total: 1 },
    ]);
    // a box that was missed is wrong once, for its place
    expect(scoreAttributes(street, picture(), gold)).toEqual([]);
    expect(tallyTotal([])).toBeNull();
    expect(tallyTotal(scoreAttributes(street, answer, gold))).toEqual({ same: 1, total: 2 });
  });

  it('count between two people what at least one of them said', () => {
    const pairs = matchBoxes(gold.boxes, answer.boxes);
    const compared = compareAttributes(street, pairs);
    expect(compared.map((t) => [t.key, t.same, t.total])).toEqual([
      ['hidden', 1, 1],
      ['view', 0, 1],
      ['plate', 0, 1],
    ]);
    expect(addTallies(street, [...compared, ...compared]).map((t) => [t.same, t.total])).toEqual([
      [2, 2],
      [0, 2],
      [0, 2],
    ]);
  });
});

describe('showing', () => {
  const full = box({ attributes: { hidden: true, view: 'front', plate: 'B 42' } });

  it('says the values in words', () => {
    expect(describeAttributes(street, full)).toBe('Half hidden: yes, View: front, Plate: B 42');
    expect(describeAttributes(street, box())).toBe('');
    expect(attributeValue({ attributes: null }, 'view')).toBeUndefined();
    expect(attributeValue({ attributes: {} }, 'constructor')).toBeUndefined();
  });

  it('is one difference when only an attribute differs, and says which', () => {
    const before = picture(box({ attributes: { view: 'front', hidden: true } }));
    const after = picture(box({ attributes: { view: 'side', hidden: true, plate: 'B 42' } }));
    expect(diffAnswers(street, {}, before, after)).toEqual({
      entries: [
        {
          change: 'changed',
          what: 'car, at 0, 0, 50 by 50 pixels',
          before: 'View: front, Plate: left open',
          after: 'View: side, Plate: B 42',
          boxes: { before: before.boxes[0], after: after.boxes[0] },
        },
      ],
      same: [],
    });
    expect(diffAnswers(street, {}, after, after).same).toEqual([
      'car, at 0, 0, 50 by 50 pixels, Half hidden: yes, View: side, Plate: B 42',
    ]);
  });

  it('gives a move and an attribute a line each, and marks the box once', () => {
    const before = picture(box({ attributes: front }));
    const after = picture(box({ x: 5, attributes: { view: 'back' } }));
    const { entries } = diffAnswers(street, {}, before, after);
    expect(entries.map((e) => [e.after, Boolean(e.boxes)])).toEqual([
      ['at 5, 0, 50 by 50 pixels', true],
      ['View: back', false],
    ]);
  });

  it('does not say that a question was left open which the new label does not have', () => {
    const before = picture(box({ attributes: front }));
    const after = picture(box({ label: 'person' }));
    const { entries } = diffAnswers(street, {}, before, after);
    expect(entries[1]).toMatchObject({ before: 'View: front', after: 'View: not asked' });
  });

  it('compares entities the same way', () => {
    const span = (known?: boolean): Answer => ({
      spans: [
        {
          start: 0,
          end: 3,
          label: 'PERSON',
          ...(known === undefined ? {} : { attributes: { known } }),
        },
      ],
    });
    const { entries } = diffAnswers(news, text, span(true), span(false));
    expect(entries).toMatchObject([
      { what: 'PERSON “Ada”', before: 'Well known: yes', after: 'Well known: no' },
    ]);
    expect(diffAnswers(news, text, { spans: [] }, span(true)).entries[0].what).toBe(
      'PERSON “Ada”, Well known: yes',
    );
  });

  it('gives a language model the names people read', () => {
    const sent = checkContent(street, {}, picture(full, box({ x: 90 })), '');
    expect(JSON.stringify(sent)).toContain(
      '"attributes":{"Half hidden":"yes","View":"front","Plate":"B 42"}',
    );
  });
});

describe('suggestions of a language model', () => {
  const reply = (attributes: unknown) => ({
    entities: [{ before: '', text: 'Ada', type: 'PERSON', attributes }],
  });

  it('may say something about an entity', () => {
    const how = suggesterFor(news);
    expect(how.ok && how.suggester.guide).toContain(
      '- for "PERSON": "role" (Role), "author" or "subject"',
    );
    const read = readSuggestion(
      news,
      text,
      reply([
        { name: 'role', value: 'Author' },
        { name: 'known', value: 'yes' },
      ]),
    );
    expect(read).toEqual({
      ok: true,
      answer: {
        spans: [{ start: 0, end: 3, label: 'PERSON', attributes: { role: 'author', known: true } }],
      },
    });
  });

  it('leave open what does not fit, and keep the entity', () => {
    const read = readSuggestion(news, text, reply([{ name: 'role', value: 'editor' }]));
    expect(read).toEqual({
      ok: true,
      answer: { spans: [{ start: 0, end: 3, label: 'PERSON' }] },
    });
    expect(readSuggestion(news, text, reply(undefined)).ok).toBe(true);
  });

  it('are asked for as before in a project without attributes', () => {
    const how = suggesterFor(schemaOf(plainNews));
    expect(how.ok && how.suggester.guide).not.toContain('attributes');
    expect(how.ok && JSON.stringify(how.suggester.reply)).not.toContain('attributes');
  });
});

describe('exports', () => {
  const answer = picture(
    box({ attributes: { hidden: true, view: 'front', plate: 'B <42>' } }),
    box({ x: 100, label: 'person' }),
  );
  const task: ExportTask = {
    id: 't1',
    externalId: null,
    batch: null,
    status: 'COMPLETED',
    data: { image: '/a.png' },
    consensus: answer,
    agreement: 1,
    annotations: [],
  } as unknown as ExportTask;

  it('COCO has them on the annotation, and only there', () => {
    const { annotations } = toCoco(street, [task], 'x', new Date(0));
    expect(annotations[0].attributes).toEqual({ hidden: true, view: 'front', plate: 'B <42>' });
    expect(annotations[1]).not.toHaveProperty('attributes');
  });

  it('Pascal VOC has them in the object', () => {
    const xml = vocXml('a.png', '/a.png', answer);
    expect(xml).toContain('<name>plate</name>\n        <value>B &lt;42&gt;</value>');
    expect(xml.match(/<attributes>/g)).toHaveLength(1);
  });

  it('YOLO and CoNLL leave them out and say so', () => {
    expect(yoloLabels(['car', 'van', 'person'], answer)).toBe(
      '0 0.125 0.25 0.25 0.5\n2 0.625 0.25 0.25 0.5\n',
    );
    const hint = (schema: TaskSchema, name: string) =>
      exportFormatsFor(schema).find((f) => f.name === name)!.hint;
    expect(hint(street, 'yolo')).toMatch(/no place for attributes: they are left out/);
    expect(hint(news, 'conll')).toMatch(/no place for attributes: they are left out/);
    expect(hint(street, 'coco')).toMatch(/“attributes”/);
    expect(hint(schemaOf(plainStreet), 'yolo')).not.toMatch(/attributes/);
  });

  it('JSON Lines comes back in as it went out', () => {
    const line = JSON.parse(jsonlLine(street, task)) as { consensus: unknown };
    const again = goldFromConsensus(street, task.data, line.consensus);
    expect(again?.ok && sameAnswer(again.answer, answer)).toBe(true);
    const spans = {
      spans: [{ start: 0, end: 3, label: 'PERSON', attributes: { known: true } }],
    };
    const words = JSON.parse(jsonlLine(news, { ...task, data: text, consensus: spans })) as {
      consensus: unknown;
    };
    expect(goldFromConsensus(news, text, words.consensus)).toEqual({ ok: true, answer: spans });
    expect(answerCells(news, text, spans)).toEqual(['PERSON:Ada (Well known: yes)']);
  });
});
