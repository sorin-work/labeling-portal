import { describe, expect, it } from 'vitest';

import type { FormAnswer } from '~/domain/answers';
import { checkRulesFor, runChecks, type Check } from '~/domain/checks';
import { formSchema } from '~/domain/form-schema';

const schema = formSchema.parse({
  kind: 'form',
  components: [
    { id: 'ok', type: 'yes_no', label: 'Is it right?' },
    { id: 'why', type: 'long_text', label: 'Why not?', showWhen: { input: 'ok', equals: false } },
    { id: 'note', type: 'short_text', label: 'Note', required: false },
  ],
});

const messages = (rule: string, settings: object, values: FormAnswer['values']) =>
  runChecks([{ id: 'c1', rule, severity: 'block', settings } as Check], {
    schema,
    answer: { values },
    seconds: 600,
    timeLimitMinutes: 30,
  }).map((f) => f.message);

describe('rule checks on custom forms', () => {
  it('offers the text rules only to a form that asks for a text', () => {
    const names = (s: typeof schema) => checkRulesFor(s).map((r) => r.name);
    expect(names(schema)).toContain('text_length');
    const noText = formSchema.parse({ kind: 'form', components: [schema.components[0]] });
    expect(names(noText)).not.toContain('text_length');
  });

  it('measures the texts that were written, not those hidden or left out', () => {
    expect(messages('text_length', { min: 10 }, { ok: true })).toEqual([]);
    expect(messages('text_length', { min: 10 }, { ok: false, why: 'bad' })).toHaveLength(1);
  });

  it('lets one question need a text in another', () => {
    const needs = { when: 'ok=true', needs: 'text:note' };
    expect(messages('needs', needs, { ok: true })).toHaveLength(1);
    expect(messages('needs', needs, { ok: true, note: 'fine' })).toEqual([]);
    expect(messages('needs', needs, { ok: false, why: 'colour' })).toEqual([]);
  });
});
