import { describe, expect, it } from 'vitest';

import { categoricalValue, isCategorical } from '~/domain/agreement';
import { emptyAnswer, validateAnswer } from '~/domain/answers';
import { consensus } from '~/domain/consensus';
import { droppedNote, fitDraft } from '~/domain/drafts';
import { csvHeader, csvRows, exportFormatsFor, jsonlLine } from '~/domain/export';
import { readNumber, shownIds } from '~/domain/form-answer';
import { formSchema, type FormSchema } from '~/domain/form-schema';
import { describeGoldAnswer, parseGold, scoreAgainstGold } from '~/domain/gold';
import { interfaceAction, interfaceShortcut } from '~/domain/hotkeys';
import { parseImport } from '~/domain/import';
import { parsePrediction } from '~/domain/prelabel';
import { taskPreview } from '~/domain/preview';
import {
  imageFields,
  mainField,
  parseTaskSchema,
  requiredFields,
  SCHEMA_TEMPLATES,
} from '~/domain/task-schema';
import { sampleFile } from '~/domain/template';

const choices = (...values: string[]) => values.map((value) => ({ value, label: `The ${value}` }));

function form(components: object[], extra: object = {}): FormSchema {
  return formSchema.parse({ kind: 'form', components, ...extra });
}

/** A form with every input type; `brand` and `kinds` are only asked when there is a logo. */
const product = form(
  [
    { id: 'title', type: 'field', field: 'title' },
    { id: 'photo', type: 'field', field: 'photo', format: 'image' },
    { id: 'logo', type: 'yes_no', label: 'Is there a logo?' },
    { id: 'branding', type: 'section', title: 'Logo', showWhen: { input: 'logo', equals: true } },
    { id: 'brand', type: 'short_text', label: 'Brand', maxLength: 20 },
    { id: 'kinds', type: 'multi_choice', label: 'Kinds', choices: choices('text', 'icon', 'seal') },
    { id: 'rest', type: 'section' },
    { id: 'state', type: 'single_choice', label: 'State', choices: choices('new', 'used', 'torn') },
    { id: 'clear', type: 'rating', label: 'How clear?', max: 5 },
    { id: 'count', type: 'number', label: 'Items', min: 0, max: 100, integer: true },
    { id: 'note', type: 'long_text', label: 'Note', required: false, minLength: 5 },
  ],
  { mainInput: 'state' },
);

const plain = { logo: false, state: 'new', clear: 4, count: 2 };
const branded = { ...plain, logo: true, brand: 'Acme', kinds: ['icon'] };
const check = (values: unknown, schema = product) => validateAnswer(schema, {}, { values });
const error = (values: unknown, schema = product) => {
  const result = check(values, schema);
  return result.ok ? null : result.error;
};

describe('a form answer', () => {
  it('is kept with the values of the questions that were asked', () => {
    expect(check(plain)).toEqual({ ok: true, answer: { values: plain } });
    expect(check({ ...branded, brand: '  Acme ', kinds: ['seal', 'text', 'seal'] })).toEqual({
      ok: true,
      answer: { values: { ...branded, brand: 'Acme', kinds: ['text', 'seal'] } },
    });
  });

  it('does not want hidden questions, and drops their values and unknown ones', () => {
    expect(check({ ...plain, brand: 'Acme', kinds: ['nonsense'], gone: 1 })).toEqual({
      ok: true,
      answer: { values: plain },
    });
    expect(error({ ...plain, logo: true })).toBe('Still to answer: “Brand”, “Kinds”');
  });

  it('tells "nothing entered yet" from No, from 0 and from an empty box', () => {
    const { logo: _, ...open } = plain;
    expect(error(open)).toBe('Still to answer: “Is there a logo?”');
    expect(error({ ...plain, logo: null })).toBe('Still to answer: “Is there a logo?”');
    expect(error({ ...plain, logo: 'no' })).toBe('“Is there a logo?”: answer yes or no');
    expect(check({ ...plain, count: 0 }).ok).toBe(true);
    // an optional question nobody answered has no key at all
    expect(check({ ...plain, note: '   ' })).toEqual({ ok: true, answer: { values: plain } });
  });

  it('names what is wrong with a value', () => {
    expect(error({ ...plain, state: 'broken' })).toBe('“State”: pick one of the choices');
    expect(error({ ...plain, clear: 6 })).toBe('“How clear?”: rate it from 1 to 5');
    expect(error({ ...plain, clear: 2.5 })).toBe('“How clear?”: rate it from 1 to 5');
    expect(error({ ...plain, count: '3,5' })).toContain('has to be a number');
    expect(error({ ...plain, count: 1.5 })).toContain('whole number');
    expect(error({ ...plain, count: -1 })).toContain('the smallest is 0');
    expect(error({ ...plain, count: 101 })).toContain('the largest is 100');
    expect(error({ ...plain, note: 'abc' })).toContain('at least 5 characters');
    expect(error({ ...branded, brand: 'x'.repeat(21) })).toContain('at most 20 characters');
    expect(validateAnswer(product, {}, { labels: ['x'] }).ok).toBe(false);
    expect(validateAnswer(product, {}, null).ok).toBe(false);
  });

  it('reads ids that are also names of object methods', () => {
    const odd = form([
      { id: 'toString', type: 'yes_no', label: 'Odd' },
      {
        id: 'valueOf',
        type: 'short_text',
        label: 'Why',
        showWhen: { input: 'toString', equals: true },
      },
    ]);
    expect(error({}, odd)).toBe('Still to answer: “Odd”');
    expect(check({ toString: false }, odd)).toEqual({
      ok: true,
      answer: { values: { toString: false } },
    });
  });

  it('closes a chain of conditions from the top', () => {
    const chain = form([
      { id: 'a', type: 'yes_no', label: 'A' },
      { id: 'b', type: 'yes_no', label: 'B', showWhen: { input: 'a', equals: true } },
      { id: 'c', type: 'yes_no', label: 'C', showWhen: { input: 'b', equals: true } },
      { id: 'd', type: 'yes_no', label: 'D', showWhen: { input: 'b', equals: false } },
    ]);
    expect([...shownIds(chain, { a: true, b: true })]).toEqual(['a', 'b', 'c']);
    // b is hidden, so what it held opens nothing; and "hidden" is not No
    expect([...shownIds(chain, { a: false, b: true })]).toEqual(['a']);
    expect([...shownIds(chain, { a: false, b: false })]).toEqual(['a']);
    expect([...shownIds(chain, {})]).toEqual(['a']);
    const picks = form([
      { id: 'm', type: 'multi_choice', label: 'M', choices: choices('x', 'y') },
      { id: 'n', type: 'yes_no', label: 'N', showWhen: { input: 'm', equals: 'y' } },
    ]);
    expect(shownIds(picks, { m: ['x', 'y'] }).has('n')).toBe(true);
    expect(shownIds(picks, { m: ['x'] }).has('n')).toBe(false);
  });

  it('may be empty only when nothing is required', () => {
    expect(emptyAnswer(product)).toBeNull();
    const optional = form([{ id: 'x', type: 'short_text', label: 'X', required: false }]);
    expect(emptyAnswer(optional)).toEqual({ values: {} });
  });

  it('keeps the text of a number box that is not a number', () => {
    expect(readNumber(' 12 ')).toBe(12);
    expect(readNumber('-0.50')).toBe(-0.5);
    expect(readNumber('')).toBeUndefined();
    for (const text of ['-', '3,5', '0x10', '12a', 'Infinity']) expect(readNumber(text)).toBe(text);
  });
});

describe('drafts of a form', () => {
  it('keeps unfinished values and drops what the schema no longer takes', () => {
    const draft = { logo: true, brand: 'A', count: '1,', note: 'abc', kinds: ['icon', 'gone'] };
    const fitted = fitDraft(product, {}, { values: { ...draft, state: 'gone', other: 1 } });
    expect(fitted).toEqual({
      answer: { values: { ...draft, kinds: ['icon'] } },
      dropped: 3,
    });
    expect(droppedNote(product, 3)).toContain('3 entries from your draft');
    expect(fitDraft(product, {}, { labels: [] })).toEqual({ answer: null, dropped: 0 });
    // hidden by a condition that was added since
    expect(fitDraft(product, {}, { values: { logo: false, brand: 'Acme' } })).toEqual({
      answer: { values: { logo: false } },
      dropped: 1,
    });
  });
});

describe('consensus of forms', () => {
  const merge = (...all: object[]) =>
    consensus(product, all.map((values) => ({ values })) as never);

  it('is the answer itself when there is only one, texts included', () => {
    expect(merge(branded)).toEqual({ answer: { values: branded }, agreement: 1, annotators: 1 });
  });

  it('takes the majority, the median and no free text', () => {
    const result = merge(
      { ...branded, state: 'new', clear: 1, count: 3, note: 'First note' },
      { ...branded, state: 'new', clear: 4, count: 10, kinds: ['icon', 'seal'] },
      { ...branded, state: 'used', clear: 5, count: 4, note: 'First note' },
    );
    expect(result.answer).toEqual({
      values: { logo: true, kinds: ['icon'], state: 'new', clear: 4, count: 4 },
    });
  });

  it('leaves out a question that splits evenly and keeps the rest', () => {
    const { answer } = merge({ ...plain, state: 'new' }, { ...plain, state: 'used' });
    expect(answer).toEqual({ values: { logo: false, clear: 4, count: 2 } });
  });

  it('gives a median a person could have entered', () => {
    const { answer } = merge({ ...plain, clear: 4, count: 3 }, { ...plain, clear: 5, count: 6 });
    expect(answer).toMatchObject({ values: { clear: 4, count: 4 } });
    expect(parseGold(product, {}, answer).ok).toBe(true);
    const free = form([{ id: 'n', type: 'number', label: 'N' }]);
    const halves = [{ values: { n: 0.1 } }, { values: { n: 0.2 } }];
    expect(consensus(free, halves).answer).toEqual({ values: { n: 0.15 } });
  });

  it('asks only those who saw a conditional question', () => {
    const { answer, agreement } = merge(
      { ...branded, kinds: ['text'] },
      { ...branded, kinds: ['text'] },
      plain,
    );
    // two of two who were asked, although only two of three annotators
    expect(answer).toEqual({ values: { ...plain, logo: true, kinds: ['text'] } });
    // logo 2/3; kinds, state, clear and count agree in full
    expect(agreement).toBe(0.9333);
  });

  it('holds no value its own answers would hide', () => {
    const { answer } = merge(branded, plain, plain);
    expect(answer).toEqual({ values: plain });
    // an even split on the condition: neither it nor what hangs on it is settled
    const split = merge(branded, plain);
    expect(split.answer).toEqual({ values: { state: 'new', clear: 4, count: 2 } });
    expect(split.agreement).toBe(0.875);
  });

  it('counts how far ratings are apart, and equal numbers', () => {
    const rating = form([{ id: 'r', type: 'rating', label: 'R', max: 5 }]);
    const rate = (...rs: number[]) =>
      consensus(
        rating,
        rs.map((r) => ({ values: { r } })),
      );
    expect(rate(4, 5).agreement).toBe(0.75);
    expect(rate(1, 5).agreement).toBe(0);
    const number = form([{ id: 'n', type: 'number', label: 'N' }]);
    expect(consensus(number, [{ values: { n: 1 } }, { values: { n: 2 } }]).agreement).toBe(0.5);
  });

  it('counts an optional question left open as an answer', () => {
    const optional = form([
      { id: 's', type: 'single_choice', label: 'S', required: false, choices: choices('a', 'b') },
    ]);
    const say = (...all: Array<string | null>) =>
      consensus(optional, all.map((s) => ({ values: s === null ? {} : { s } })) as never);
    expect(say('a', null, null)).toMatchObject({ answer: null, agreement: 0.6667 });
    expect(say(null, null)).toMatchObject({ answer: { values: {} }, agreement: 1 });
  });

  it('has nothing to compare when all is free text', () => {
    const text = form([{ id: 't', type: 'long_text', label: 'T' }]);
    const both = [{ values: { t: 'one' } }, { values: { t: 'two' } }];
    expect(consensus(text, both)).toEqual({ answer: null, agreement: null, annotators: 2 });
  });
});

describe('gold answers of a form', () => {
  const score = (values: object, gold: object) =>
    scoreAgainstGold(product, { values } as never, { values: gold } as never);

  it('gives the share of scored questions that match', () => {
    expect(score(branded, branded)).toBe(1);
    // free text is never scored
    expect(score({ ...branded, brand: 'Other' }, branded)).toBe(1);
    // logo, state, clear, count: one of four is wrong, and next to it is wrong too
    expect(score({ ...plain, clear: 5 }, plain)).toBe(0.75);
    // half of the choices of one of five questions
    expect(score({ ...branded, kinds: ['icon', 'seal'] }, branded)).toBe(0.9);
    // what the gold answer leaves open is not scored
    expect(score({ ...plain, clear: 1 }, { state: 'new' })).toBe(1);
  });

  it('counts a question that was not asked as wrong, and an extra one not at all', () => {
    // logo and kinds are wrong, state, clear and count are right
    expect(score(plain, branded)).toBe(0.6);
    expect(score(branded, plain)).toBe(0.75);
  });

  it('may cover some questions, but only ones that can be scored', () => {
    expect(parseGold(product, {}, { values: { state: 'new' } })).toEqual({
      ok: true,
      answer: { values: { state: 'new' } },
    });
    const refused = (values: object) => {
      const result = parseGold(product, {}, { values });
      return result.ok ? null : result.error;
    };
    expect(refused({ note: 'Only a text' })).toContain('at least one of');
    expect(refused({})).toContain('at least one of');
    expect(refused({ sate: 'new' })).toBe('The form has no input “sate”');
    expect(refused({ logo: false, kinds: ['icon'] })).toContain('is not asked with these answers');
    expect(refused({ state: 'gone' })).toContain('pick one of the choices');
    const text = form([{ id: 't', type: 'long_text', label: 'T' }]);
    expect(parseGold(text, {}, { values: { t: 'x' } })).toMatchObject({ ok: false });
  });

  it('takes the main answer on its own', () => {
    expect(parseGold(product, {}, 'used')).toEqual({
      ok: true,
      answer: { values: { state: 'used' } },
    });
    const yes = form([{ id: 'ok', type: 'yes_no', label: 'OK?' }], { mainInput: 'ok' });
    expect(parseGold(yes, {}, 'No')).toEqual({ ok: true, answer: { values: { ok: false } } });
    expect(parseGold(yes, {}, true)).toEqual({ ok: true, answer: { values: { ok: true } } });
    expect(parseGold(yes, {}, 'maybe').ok).toBe(false);
    expect(parseGold({ ...yes, mainInput: undefined }, {}, 'yes').ok).toBe(false);
  });

  it('is said in words', () => {
    expect(describeGoldAnswer(product, { values: branded })).toBe(
      'Is there a logo?: yes; Brand: Acme; Kinds: The icon; State: The new and 2 more',
    );
    expect(describeGoldAnswer(product, { values: {} })).toBe('nothing');
  });

  it('a suggestion may be a text alone', () => {
    expect(parsePrediction(product, {}, { values: { note: 'From a model' } }).ok).toBe(true);
    expect(parsePrediction(product, {}, { values: {} }).ok).toBe(false);
    expect(parsePrediction(product, {}, 'used').ok).toBe(true);
  });
});

describe('agreement of a form', () => {
  it('reads the main question and nothing else', () => {
    expect(categoricalValue(product, { values: branded } as never)).toBe('new');
    expect(categoricalValue(product, { values: {} })).toBeNull();
    const none = { ...product, mainInput: undefined };
    expect(isCategorical(product)).toBe(true);
    expect(isCategorical(none)).toBe(false);
    expect(categoricalValue(none, { values: branded } as never)).toBeNull();
  });
});

describe('import and export of a form', () => {
  it('has a column for every input, apart from the fixed ones', () => {
    const schema = form([
      { id: 'answer', type: 'yes_no', label: 'Answer' },
      { id: 'tags', type: 'multi_choice', label: 'Tags', choices: choices('a', 'b') },
      { id: 'score', type: 'number', label: 'Score' },
    ]);
    const header = csvHeader(schema);
    expect(header.slice(7, 10)).toEqual(['input_answer', 'input_tags', 'input_score']);
    expect(new Set(header).size).toBe(header.length);
    const task = {
      id: 't1',
      externalId: null,
      batch: 'b',
      data: {},
      status: 'COMPLETE',
      consensus: { values: { tags: ['a', 'b'] } },
      agreement: 1,
      annotations: [
        {
          annotator: 'a1',
          answer: { values: { answer: false, score: 0 } },
          reviewStatus: null,
          qaScore: null,
          activeSeconds: 1,
          submittedAt: null,
        },
      ],
    };
    const [one, merged] = csvRows(schema, task);
    // No and 0 are there, what was left open is empty
    expect(one.slice(7, 10)).toEqual(['no', '', 0]);
    expect(merged.slice(7, 10)).toEqual(['', 'a|b', '']);
    expect(JSON.parse(jsonlLine(schema, task)).consensus).toEqual({ values: { tags: ['a', 'b'] } });
    expect(exportFormatsFor('form').map((f) => f.name)).toEqual(['jsonl', 'csv']);
  });

  it('checks every picture of a row', () => {
    expect(requiredFields(product)).toEqual(['title', 'photo']);
    expect(imageFields(product)).toEqual(['photo']);
    expect(mainField(product)).toBe('title');
    const row = (photo: string) => JSON.stringify({ title: 'Kettle', photo });
    const errors = (text: string) => parseImport(text, 'JSONL', product).errors;
    expect(errors(row('https://cdn.example.test/1.jpg'))).toEqual([]);
    expect(errors(row('http://169.254.169.254/x'))[0].message).toContain('photo must be a public');
    expect(errors(JSON.stringify({ title: 'Kettle' }))[0].message).toBe('Missing photo');
  });

  it('gives example rows that import, also for a form nothing can be scored in', () => {
    const text = form([{ id: 't', type: 'long_text', label: 'T' }]);
    for (const schema of [product, SCHEMA_TEMPLATES.form]) {
      for (const format of ['csv', 'jsonl'] as const) {
        const parsed = parseImport(
          sampleFile(schema, format),
          format === 'csv' ? 'CSV' : 'JSONL',
          schema,
        );
        expect(parsed.errors).toEqual([]);
        expect(parsed.rows.map((r) => Boolean(r.gold))).toEqual([false, true]);
      }
    }
    expect(sampleFile(text, 'jsonl')).not.toContain('_gold');
  });

  it('takes its own export back, without gold where only texts were given', () => {
    const line = (consensus: object, id: string) =>
      JSON.stringify({
        task_id: id,
        external_id: id,
        data: { title: 'Kettle', photo: '/k.png' },
        consensus,
        annotations: [],
      });
    const file = [
      line({ values: { note: 'Only a text' } }, 'a'),
      line({ values: {} }, 'b'),
      line({ values: { state: 'new', note: 'Some text' } }, 'c'),
    ].join('\n');
    const parsed = parseImport(file, 'JSONL', product);
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows.map((r) => r.gold ?? null)).toEqual([
      null,
      null,
      { values: { state: 'new', note: 'Some text' } },
    ]);
    // written by hand it is a mistake, and so is another form's answer
    const own = JSON.stringify({ title: 'K', photo: '/k.png', _gold: { values: {} } });
    expect(parseImport(own, 'JSONL', product).errors).toHaveLength(1);
    expect(parseImport(line({ values: { x: 1 } }, 'd'), 'JSONL', product).errors).toHaveLength(1);
  });

  it('previews a task of a form that shows no field', () => {
    const blind = form([{ id: 'x', type: 'yes_no', label: 'X' }]);
    expect(mainField(blind)).toBe('');
    expect(taskPreview(blind, { id: '7', place: 'Lisbon' })).toBe('Lisbon');
    expect(taskPreview(product, { id: '7', title: 'Kettle' })).toBe('Kettle');
  });
});

describe('the template and the keys', () => {
  it('the template is a valid schema', () => {
    expect(parseTaskSchema(SCHEMA_TEMPLATES.form)).toEqual({
      ok: true,
      schema: SCHEMA_TEMPLATES.form,
    });
  });

  it('has as many keys as the question with the most options', () => {
    const context = { page: null, dialog: false, typing: false, readOnly: false };
    expect(interfaceShortcut(product, ['label'])).toBe('1 - 5');
    expect(interfaceAction(product, '5', context)).toEqual({ action: 'label', index: 4 });
    expect(interfaceAction(product, '6', context)).toBeNull();
    expect(interfaceAction(product, '1', { ...context, typing: true })).toBeNull();
  });
});
