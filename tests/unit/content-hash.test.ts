import { describe, expect, it } from 'vitest';

import { contentHasher, evenText } from '~/domain/content-hash';
import { SCHEMA_TEMPLATES, type FormSchema, type TaskSchema } from '~/domain/task-schema';

const hashOf = (schema: TaskSchema, data: Record<string, unknown>) =>
  contentHasher(schema)!.hash(data);
const same = (schema: TaskSchema, a: Record<string, unknown>, b: Record<string, unknown>) =>
  hashOf(schema, a) === hashOf(schema, b);

const text = SCHEMA_TEMPLATES.text_classification;

const form = (...fields: Array<[string, 'text' | 'markdown' | 'code' | 'image']>): FormSchema => ({
  kind: 'form',
  components: [
    ...fields.map(([field, format], i) => ({
      id: `c${i}`,
      type: 'field' as const,
      field,
      format,
    })),
    { id: 'ok', type: 'yes_no', label: 'OK?', required: true },
  ],
});

describe('evenText', () => {
  it('evens out case, white space and the way Unicode writes a letter', () => {
    expect(evenText('  The\tQUICK\r\n fox ')).toBe('the quick fox');
    expect(evenText('Cafe\u0301')).toBe(evenText('CAFÉ'));
    // a space that does not break, one without width, and a soft hyphen
    expect(evenText('a\u00a0b')).toBe('a b');
    expect(evenText('data\u200bbase')).toBe('database');
    expect(evenText('co\u00adoperate')).toBe('cooperate');
  });

  it('keeps what tells two texts apart', () => {
    expect(evenText('5 m²')).not.toBe(evenText('5 m2'));
    expect(evenText('Great.')).not.toBe(evenText('Great!'));
    expect(evenText('the rapist')).not.toBe(evenText('therapist'));
    expect(evenText('resume')).not.toBe(evenText('résumé'));
  });
});

describe('the hash of what a task shows', () => {
  it('reads only the fields the schema shows', () => {
    expect(
      same(text, { text: 'Fine', id: '1', source: 'web' }, { source: 'app', text: ' fine' }),
    ).toBe(true);
    expect(same(text, { text: 'Fine' }, { text: 'Not fine' })).toBe(false);
  });

  it('starts with how it was made, which is another one for other fields', () => {
    const one = contentHasher(text)!;
    expect(one.prefix).toMatch(/^[0-9a-f]{8}:$/);
    expect(one.hash({ text: 'a' })).toMatch(/^[0-9a-f]{8}:[0-9a-f]{32}$/);
    expect(one.hash({ text: 'a' }).startsWith(one.prefix)).toBe(true);
    expect(contentHasher({ ...text, textField: 'body' })!.prefix).not.toBe(one.prefix);
    // new labels show the same text
    expect(contentHasher({ ...text, labels: ['a', 'b'], multiple: true })!.prefix).toBe(one.prefix);
  });

  it('stays what it is from one version of the app to the next', () => {
    // change VERSION in content-hash.ts when this changes on purpose
    expect(hashOf(text, { text: ' The Same  text' })).toMatchInlineSnapshot(
      `"e404200f:1ea7024c060aea875b997aa7d35b2486"`,
    );
  });

  it('reads a number like its text, and a missing field like an empty one', () => {
    const schema = form(['a', 'text'], ['b', 'text']);
    expect(same(schema, { a: 5, b: true }, { a: '5', b: 'True' })).toBe(true);
    expect(same(schema, { a: 'x' }, { a: 'x', b: '' })).toBe(true);
    expect(same(schema, { a: 'x' }, { b: 'x' })).toBe(false);
    // two fields do not run into each other
    expect(same(schema, { a: 'x y', b: 'z' }, { a: 'x', b: 'y z' })).toBe(false);
  });

  it('tells the answers of a comparison apart by their side', () => {
    const { pairwise } = SCHEMA_TEMPLATES;
    const row = { prompt: 'Hi', response_a: 'One', response_b: 'Two' };
    expect(same(pairwise, row, { ...row, response_a: 'ONE', model_a: 'm' })).toBe(true);
    expect(same(pairwise, row, { ...row, response_a: 'Two', response_b: 'One' })).toBe(false);
  });

  it('keeps the case of the path of a picture, and not that of its host', () => {
    for (const schema of [SCHEMA_TEMPLATES.bbox, SCHEMA_TEMPLATES.image_classification]) {
      const at = (image_url: string) => ({ image_url });
      expect(
        same(schema, at('https://CDN.example.test/a.png'), at('https://cdn.example.test/a.png')),
      ).toBe(true);
      expect(
        same(schema, at('https://cdn.example.test/a.png'), at('https://cdn.example.test/A.png')),
      ).toBe(false);
      expect(same(schema, at('/img/a.png'), at('/img/b.png'))).toBe(false);
    }
    // the size of the picture is not what is shown
    expect(
      same(SCHEMA_TEMPLATES.bbox, { image_url: '/a.png', width: 5 }, { image_url: '/a.png' }),
    ).toBe(true);
  });

  it('reads every field of a form, wherever it is on the page', () => {
    const schema = form(['question', 'text'], ['answer', 'markdown'], ['photo', 'image']);
    const row = { question: 'Why?', answer: '**Because**', photo: '/A.png' };
    expect(same(schema, row, { ...row, answer: ' **because** ', note: 'n' })).toBe(true);
    for (const field of ['question', 'answer', 'photo'] as const) {
      expect(same(schema, row, { ...row, [field]: '/a.png' })).toBe(false);
    }
    const moved = form(['photo', 'image'], ['answer', 'text'], ['question', 'text']);
    expect(hashOf(moved, row)).toBe(hashOf(schema, row));
    expect(contentHasher(form(['question', 'text']))!.prefix).not.toBe(
      contentHasher(schema)!.prefix,
    );
  });

  it('keeps case and indents of code, but not blanks at the end of a line', () => {
    const schema = form(['snippet', 'code']);
    const code = (snippet: string) => ({ snippet });
    expect(same(schema, code('if a:\n  b()\n'), code('if a:  \r\n  b()'))).toBe(true);
    expect(same(schema, code('if a:\n  b()'), code('if a:\nb()'))).toBe(false);
    expect(same(schema, code('x = A'), code('x = a'))).toBe(false);
    // shown as text too: the strict reading holds
    const both = form(['snippet', 'text'], ['snippet', 'code']);
    expect(hashOf(both, code('x = A'))).toBe(hashOf(schema, code('x = A')));
  });

  it('has none for a form that shows nothing of the row', () => {
    expect(contentHasher(form())).toBeNull();
  });

  it('reads a value that is not a text whatever the order of its keys', () => {
    const schema = form(['meta', 'text']);
    expect(same(schema, { meta: { b: 'X', a: [1, 2] } }, { meta: { a: [1, 2], b: 'x' } })).toBe(
      true,
    );
    expect(same(schema, { meta: { a: [1, 2] } }, { meta: { a: [2, 1] } })).toBe(false);
    expect(same(schema, { meta: ['a'] }, { meta: { 0: 'a' } })).toBe(false);
  });

  it('reads a conversation turn by turn', () => {
    const { conversation } = SCHEMA_TEMPLATES;
    const of = (...turns: object[]) => ({ conversation: turns });
    const ask = { role: 'user', text: 'What is 2 + 2?' };
    const reply = { role: 'assistant', text: 'It is 4.' };
    const base = of(ask, reply);
    // other names for the roles and the text, and JSON in a CSV cell
    const renamed = of(
      { role: 'human', content: 'what is 2 + 2? ' },
      { role: 'ai', content: 'It is 4.' },
    );
    expect(same(conversation, base, renamed)).toBe(true);
    expect(same(conversation, base, { conversation: JSON.stringify(base.conversation) })).toBe(
      true,
    );
    expect(same(conversation, base, of(ask, { ...reply, text: 'It is 5.' }))).toBe(false);
    expect(same(conversation, base, of(ask, reply, ask))).toBe(false);
    expect(same(conversation, base, of(reply, ask))).toBe(false);
    // who said it counts, and so does what a tool was asked, in any order of its keys
    expect(same(conversation, base, of({ ...ask, role: 'system' }, reply))).toBe(false);
    const call = (more: object) => of(ask, { ...reply, ...more });
    expect(same(conversation, base, call({ tool: 'calc' }))).toBe(false);
    expect(
      same(
        conversation,
        call({ tool: { name: 'calc', args: [2] }, at: 1 }),
        call({ at: 1, tool: { args: [2], name: 'calc' } }),
      ),
    ).toBe(true);
  });
});
