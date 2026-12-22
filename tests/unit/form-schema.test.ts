import { describe, expect, it } from 'vitest';

import { formSchema } from '~/domain/form-schema';

const choices = [
  { value: 'good', label: 'Good' },
  { value: 'bad', label: 'Bad' },
];
const verdict = { id: 'verdict', type: 'single_choice', label: 'Verdict', choices };
const why = { id: 'why', type: 'long_text', label: 'Why' };
const messages = (components: unknown[], extra = {}) => {
  const result = formSchema.safeParse({ kind: 'form', components, ...extra });
  return result.success ? [] : result.error.issues.map((i) => i.message);
};

describe('formSchema', () => {
  it('fills in the defaults', () => {
    const schema = formSchema.parse({ kind: 'form', components: [verdict, why] });
    expect(schema.components[0]).toMatchObject({ required: true });
    expect(schema.components[1]).toMatchObject({ required: true, minLength: 0 });
  });

  it('wants an input, and ids that differ', () => {
    expect(messages([{ id: 'h', type: 'heading', text: 'Hi' }])).toEqual([
      'Add at least one input',
    ]);
    expect(messages([verdict, { ...why, id: 'Verdict' }])).toEqual(['Duplicate id: Verdict']);
    expect(messages([{ ...why, id: '__proto__' }])).toContain('This id cannot be used');
  });

  it('lets a condition name only an earlier input and a value it can have', () => {
    const when = (input: string, equals: unknown) => ({ ...why, showWhen: { input, equals } });
    expect(messages([verdict, when('verdict', 'bad')])).toEqual([]);
    expect(messages([when('verdict', 'bad'), verdict])).toHaveLength(1);
    expect(messages([when('why', 'x')])).toHaveLength(1);
    expect(messages([verdict, when('verdict', 'unknown')])).toHaveLength(1);
  });

  it('takes only a choice or yes/no input as the main question', () => {
    expect(messages([verdict, why], { mainInput: 'verdict' })).toEqual([]);
    expect(messages([verdict, why], { mainInput: 'why' })).toHaveLength(1);
  });

  it('refuses limits that are the wrong way round', () => {
    expect(messages([{ ...why, minLength: 10, maxLength: 5 }])).toHaveLength(1);
    expect(messages([{ id: 'n', type: 'number', label: 'N', min: 3, max: 1 }])).toHaveLength(1);
  });
});
