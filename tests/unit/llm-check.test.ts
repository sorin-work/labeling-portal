import { describe, expect, it } from 'vitest';

import { formSchema } from '~/domain/form-schema';
import {
  checkChanges,
  checkContent,
  checkPrompt,
  compareWithReviewers,
  describeCheckChanges,
  drawnForCheck,
  LLM_ERRORS,
  llmErrorText,
  MAX_CONTENT_CHARS,
  NO_CHECK,
  parseCheckForm,
  readRules,
  readVerdicts,
  tooLargeToSend,
  verdictSchema,
  verdictSummary,
  wasNotRun,
  worthRetrying,
  type LlmErrorCode,
} from '~/domain/llm-check';
import type { TaskSchema } from '~/domain/task-schema';

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};

describe('the settings form', () => {
  it('reads one rule per line and drops list marks and blank lines', () => {
    expect(readRules('- Every person is marked\n\n  * No titles \r\n10 words at most')).toEqual({
      ok: true,
      rules: ['Every person is marked', 'No titles', '10 words at most'],
    });
    expect(readRules(null)).toEqual({ ok: true, rules: [] });
  });

  it('refuses too many, too long and repeated rules', () => {
    const many = Array.from({ length: 11 }, (_, i) => `Rule ${i}`).join('\n');
    expect(readRules(many)).toMatchObject({ ok: false });
    expect(readRules(`fine\n${'x'.repeat(301)}`)).toMatchObject({
      ok: false,
      error: expect.stringContaining('Rule 2') as string,
    });
    expect(readRules('Same\nsame')).toMatchObject({ ok: false });
  });

  it('is off with the defaults when nothing is sent', () => {
    expect(parseCheckForm(form({}), true)).toEqual({ ok: true, value: NO_CHECK });
  });

  it('switches on only with a rule and a key', () => {
    expect(parseCheckForm(form({ enabled: 'on' }), true)).toMatchObject({
      ok: false,
      errors: { rules: expect.any(String) as string },
    });
    expect(parseCheckForm(form({ enabled: 'on', rules: 'A rule' }), false)).toMatchObject({
      ok: false,
      errors: { enabled: expect.any(String) as string },
    });
    expect(parseCheckForm(form({ enabled: 'on', rules: 'A rule' }), true)).toMatchObject({
      ok: true,
      value: { enabled: true, rules: ['A rule'] },
    });
  });

  it('refuses a model that is not on the list and numbers out of range', () => {
    const bad = parseCheckForm(
      form({ model: 'some-model', samplePercent: '0', dailyLimit: '1.5' }),
      true,
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok)
      expect(Object.keys(bad.errors).sort()).toEqual(['dailyLimit', 'model', 'samplePercent']);
    expect(parseCheckForm(form({ samplePercent: '', dailyLimit: '' }), true).ok).toBe(false);
  });

  it('says in the trail what changed, the switch first', () => {
    const on = { ...NO_CHECK, enabled: true, rules: ['A'], dailyLimit: 50 };
    expect(checkChanges(NO_CHECK, NO_CHECK)).toEqual({});
    const changes = checkChanges(NO_CHECK, on);
    expect(changes).toEqual({ enabled: [false, true], dailyLimit: [200, 50], rules: [[], ['A']] });
    expect(describeCheckChanges(changes)).toBe(
      'switched the language model check on, which sends submissions to an outside service, and changed its rules (0 before, 1 now); its daily limit from 200 to 50 calls',
    );
    expect(describeCheckChanges({ enabled: [true, false] })).toBe(
      'switched the language model check off',
    );
  });
});

describe('what is sent', () => {
  const ner: TaskSchema = { kind: 'ner', textField: 'text', entities: [{ name: 'PERSON' }] };

  it('gives a span its text', () => {
    const content = checkContent(
      ner,
      { text: 'Ada wrote it' },
      { spans: [{ start: 0, end: 3, label: 'PERSON' }] },
      'Mark people.',
    );
    expect(content).toEqual({
      task: { text: 'Ada wrote it' },
      answer: { entities: [{ text: 'Ada', type: 'PERSON', start: 0, end: 3 }] },
      labeling_setup: ner,
      instructions_for_the_annotator: 'Mark people.',
    });
  });

  it('leaves the address of an image out and says so in the prompt', () => {
    const image: TaskSchema = {
      kind: 'image_classification',
      imageField: 'image_url',
      labels: ['cat', 'dog'],
      multiple: false,
    };
    const content = checkContent(
      image,
      { image_url: 'https://files.example.test/a.jpg?signature=abc', title: 'A pet' },
      { labels: ['cat'] },
      '',
    );
    expect(content.task).toEqual({ title: 'A pet' });
    expect(JSON.stringify(content)).not.toContain('files.example.test');
    expect(checkPrompt(image, ['Is it a cat'])).toContain('not part of the submission');
    expect(checkPrompt(ner, ['Is it a cat'])).not.toContain('picture');
  });

  it('sends the questions of a form with their answers, and no address of a picture', () => {
    const form = formSchema.parse({
      kind: 'form',
      components: [
        { id: 'photo', type: 'field', field: 'photo', format: 'image' },
        { id: 'title', type: 'field', field: 'title' },
        { id: 'ok', type: 'yes_no', label: 'Is it right?' },
        { id: 'why', type: 'long_text', label: 'Why?', required: false },
        { id: 'other', type: 'short_text', label: 'Other', required: false },
      ],
    });
    const why = 'because '.repeat(30);
    const content = checkContent(
      form,
      { photo: 'https://files.example.test/a.jpg?signature=abc', title: 'A lamp' },
      { values: { ok: false, why } },
      '',
    );
    expect(content.task).toEqual({ title: 'A lamp' });
    expect(content.answer).toEqual({
      questions: [
        { id: 'ok', question: 'Is it right?', answer: 'no' },
        { id: 'why', question: 'Why?', answer: why },
      ],
    });
    expect(checkPrompt(form, ['Is it a lamp'])).toContain('not part of the submission');
  });

  it('puts no task text in the prompt, only the rules', () => {
    expect(checkPrompt(ner, ['First', 'Second'])).toContain('rule_1: First\nrule_2: Second');
  });

  it('does not send what is too long', () => {
    expect(tooLargeToSend({ a: 'x'.repeat(100) })).toBe(false);
    expect(tooLargeToSend({ a: 'x'.repeat(MAX_CONTENT_CHARS) })).toBe(true);
  });
});

describe('the reply', () => {
  const rules = ['First', 'Second'];
  const good = {
    rule_1: { reason: 'It holds.', verdict: 'pass' },
    rule_2: { reason: 'It does not.', verdict: 'fail' },
  };

  it('is described by a closed schema with every rule required', () => {
    const schema = verdictSchema(2);
    expect(schema).toMatchObject({
      required: ['rule_1', 'rule_2'],
      additionalProperties: false,
      properties: { rule_1: { additionalProperties: false, required: ['reason', 'verdict'] } },
    });
    // the same for every project with two rules: the service compiles each new schema
    expect(verdictSchema(2)).toEqual(schema);
  });

  it('becomes the verdicts under the text of each rule', () => {
    expect(readVerdicts(good, rules)).toEqual([
      { rule: 'First', verdict: 'pass', reason: 'It holds.' },
      { rule: 'Second', verdict: 'fail', reason: 'It does not.' },
    ]);
  });

  it('is nothing at all when it does not fit', () => {
    const bad: unknown[] = [
      null,
      'pass',
      [],
      {},
      { rule_1: good.rule_1 },
      { ...good, rule_3: good.rule_1 },
      { ...good, approve: true },
      { ...good, rule_2: { reason: 'x', verdict: 'PASS' } },
      { ...good, rule_2: { reason: '  ', verdict: 'pass' } },
      { ...good, rule_2: { verdict: 'pass' } },
      { ...good, rule_2: { reason: 'x', verdict: 'pass', score: 1 } },
    ];
    for (const reply of bad) expect(readVerdicts(reply, rules), JSON.stringify(reply)).toBeNull();
    expect(readVerdicts({}, [])).toBeNull();
  });

  it('cuts a reason that runs on', () => {
    const [verdict] =
      readVerdicts({ rule_1: { reason: 'y'.repeat(5000), verdict: 'fail' } }, ['First']) ?? [];
    expect(verdict.reason).toHaveLength(600);
  });

  it('sums up without calling an open question a pass', () => {
    const v = (verdict: 'pass' | 'fail' | 'unclear') => ({ rule: verdict, verdict, reason: 'r' });
    expect(verdictSummary([v('pass'), v('pass')])).toBe('All 2 rules hold');
    expect(verdictSummary([v('pass')])).toBe('The rule holds');
    expect(verdictSummary([v('pass'), v('unclear')])).toBe(
      'No rule fails, 1 of 2 rules could not be decided',
    );
    expect(verdictSummary([v('fail'), v('unclear')])).toBe('1 of 2 rules fails');
  });
});

describe('errors', () => {
  it('has words for every code and for one it does not know', () => {
    for (const code of Object.keys(LLM_ERRORS)) expect(llmErrorText(code)).toMatch(/\.$/);
    expect(llmErrorText('toString')).toBe(LLM_ERRORS.failed);
    expect(llmErrorText(null)).toBe(LLM_ERRORS.failed);
  });

  it('asks a busy service again, a late or broken reply once, and the rest never', () => {
    const tries = (code: LlmErrorCode) => [1, 2, 3, 4, 5].filter((n) => worthRetrying(code, n, 5));
    expect(tries('rate_limited')).toEqual([1, 2, 3, 4]);
    expect(tries('unavailable')).toEqual([1, 2, 3, 4]);
    expect(tries('timeout')).toEqual([1]);
    expect(tries('malformed')).toEqual([1]);
    for (const code of [
      'refused',
      'cut_off',
      'not_authorised',
      'billing',
      'bad_request',
    ] as const) {
      expect(tries(code), code).toEqual([]);
    }
  });

  it('gives back only calls the service did not run', () => {
    expect(wasNotRun('rate_limited')).toBe(true);
    for (const code of ['timeout', 'refused', 'cut_off', 'malformed'] as const) {
      expect(wasNotRun(code), code).toBe(false);
    }
  });
});

it('draws the share', () => {
  expect(drawnForCheck(100, () => 0.999)).toBe(true);
  expect(drawnForCheck(25, () => 0.2)).toBe(true);
  expect(drawnForCheck(25, () => 0.25)).toBe(false);
});

it('compares a try with the reviewers over what was checked', () => {
  const fail = [{ rule: 'r', verdict: 'fail' as const, reason: 'x' }];
  const pass = [{ rule: 'r', verdict: 'pass' as const, reason: 'x' }];
  expect(
    compareWithReviewers([
      { reviewer: 'SEND_BACK', verdicts: fail },
      { reviewer: 'FIX', verdicts: pass },
      { reviewer: 'APPROVE', verdicts: fail },
      { reviewer: 'APPROVE', verdicts: pass },
      { reviewer: 'APPROVE', verdicts: null },
    ]),
  ).toEqual({ checked: 4, caught: 1, missed: 1, falseAlarms: 1, quiet: 1 });
});
