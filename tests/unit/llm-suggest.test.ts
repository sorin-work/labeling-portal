import { describe, expect, it } from 'vitest';

import { LLM_ERRORS, LLM_MODELS, type LlmErrorCode } from '~/domain/llm-check';
import { describeCost, LLM_PRICES, PRICES_AS_OF, tokenCost } from '~/domain/llm-prices';
import {
  afterError,
  describeRunEvent,
  describeSuggestChanges,
  estimateRun,
  leansOnSuggestion,
  NO_SUGGESTER,
  parseSuggestForm,
  parseTokenLimit,
  placeQuotes,
  proposedLimit,
  readSuggestion,
  RUN_STOPS,
  runStopText,
  stopState,
  suggestChanges,
  suggestContent,
  suggesterFor,
  suggestPrompt,
  taskErrorText,
  taskTooLarge,
  thinFigures,
  type RunStop,
  type SuggestionGroup,
} from '~/domain/llm-suggest';
import { parseTaskSchema, type TaskSchema } from '~/domain/task-schema';

function schemaOf(json: object): TaskSchema {
  const parsed = parseTaskSchema(json);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  return parsed.schema;
}

const single = schemaOf({
  kind: 'text_classification',
  textField: 'text',
  labels: ['positive', 'negative'],
  multiple: false,
});
const ner = schemaOf({
  kind: 'ner',
  textField: 'text',
  entities: [
    { name: 'PERSON', color: '#ff0000' },
    { name: 'CITY', color: '#00ff00' },
  ],
});
const pairwise = schemaOf({
  kind: 'pairwise',
  promptField: 'prompt',
  responseAField: 'a',
  responseBField: 'b',
  dimensions: [{ key: 'accuracy', label: 'Accuracy' }],
  allowTie: false,
  minRationaleLength: 10,
});
const form = schemaOf({
  kind: 'form',
  components: [
    { type: 'field', id: 'shown', field: 'text' },
    { type: 'yes_no', id: 'spam', label: 'Is it spam?', required: true },
    {
      type: 'single_choice',
      id: 'why',
      label: 'What kind?',
      required: true,
      choices: [
        { value: 'ad', label: 'Advert' },
        { value: 'scam', label: 'Scam' },
      ],
      showWhen: { input: 'spam', equals: true },
    },
    { type: 'rating', id: 'tone', label: 'Tone', required: false, max: 5 },
    { type: 'number', id: 'links', label: 'Links', required: false, min: 0, integer: true },
  ],
});
const bbox = schemaOf({
  kind: 'bbox',
  imageField: 'url',
  labels: ['car'],
});

describe('text classification', () => {
  it('takes labels in any capitals and refuses unknown, too many and none', () => {
    const read = (labels: unknown) => readSuggestion(single, { text: 'x' }, { labels });
    expect(read(['Positive'])).toEqual({ ok: true, answer: { labels: ['positive'] } });
    expect(read(['happy']).ok).toBe(false);
    expect(read(['positive', 'negative']).ok).toBe(false);
    expect(read([])).toEqual({ ok: false, reason: 'The model could not decide' });
    expect(readSuggestion(single, { text: 'x' }, null).ok).toBe(false);
    expect(readSuggestion(single, { text: 'x' }, 'positive').ok).toBe(false);
  });
});

describe('entities', () => {
  const source = 'Paris met Ann in Paris. Ann left, and Annabel stayed.';
  const q = (before: string, text: string, type = 'PERSON') => ({ before, text, type });

  it('finds the offsets in the text itself', () => {
    const read = readSuggestion(ner, { text: source }, { entities: [q('in ', 'Paris', 'city')] });
    expect(read).toEqual({ ok: true, answer: { spans: [{ start: 17, end: 22, label: 'CITY' }] } });
    expect(source.slice(17, 22)).toBe('Paris');
  });

  it('takes the place by what comes before, and prefers whole words', () => {
    expect(placeQuotes(source, [q('Paris. ', 'Ann')])).toEqual({
      ok: true,
      spans: [{ start: 24, end: 27, label: 'PERSON' }],
    });
    // the start of the text has nothing before it
    expect(placeQuotes(source, [q('', 'Paris')])).toMatchObject({ spans: [{ start: 0 }] });
  });

  it('takes places in order when each one was named', () => {
    const both = placeQuotes(source, [q('??', 'Ann'), q('??', 'Ann')]);
    expect(both).toMatchObject({ ok: true, spans: [{ start: 10 }, { start: 24 }] });
  });

  it('gives up when it would have to guess', () => {
    expect(placeQuotes(source, [q('??', 'Ann')])).toMatchObject({ ok: false });
    expect(placeQuotes(source, [q('', 'Bob')])).toMatchObject({
      ok: false,
      reason: 'It names a passage that is not in the text',
    });
    expect(placeQuotes(source, [q('', '  ')])).toMatchObject({ ok: false });
    expect(placeQuotes(source, [q('and ', 'Annabel'), q('and ', 'Annabel')])).toMatchObject({
      ok: false,
      reason: 'It names the same passage twice',
    });
  });

  it('stays quick and gives up on a reply that names a letter everywhere', () => {
    const long = 'a b '.repeat(25_000);
    expect(placeQuotes(long, [q('b ', 'a')])).toMatchObject({ ok: false });
    expect(placeQuotes('a', Array(5000).fill(q('', 'a')))).toEqual({
      ok: false,
      reason: 'It names too many passages',
    });
  });

  it('refuses overlapping entities and takes an empty list as "none"', () => {
    const overlapping = { entities: [q('and ', 'Annabel stayed'), q('Annabel ', 'stayed')] };
    expect(readSuggestion(ner, { text: source }, overlapping).ok).toBe(false);
    expect(readSuggestion(ner, { text: source }, { entities: [] })).toEqual({
      ok: true,
      answer: { spans: [] },
    });
  });

  it('counts characters like the page does, after an emoji too', () => {
    const text = '\u{1F600} Ann';
    const read = placeQuotes(text, [q('\u{1F600} ', 'Ann')]);
    expect(read).toMatchObject({ spans: [{ start: 3, end: 6 }] });
    expect(text.slice(3, 6)).toBe('Ann');
  });
});

describe('two responses', () => {
  const data = { prompt: 'p', a: 'x', b: 'y' };
  const reply = (over: object = {}) => ({
    scores_a: { accuracy: 4 },
    scores_b: { accuracy: 2 },
    rationale: 'A answers the question, B does not.',
    preference: 'a',
    ...over,
  });

  it('becomes a full answer', () => {
    expect(readSuggestion(pairwise, data, reply())).toEqual({
      ok: true,
      answer: {
        preference: 'A',
        scores: { a: { accuracy: 4 }, b: { accuracy: 2 } },
        rationale: 'A answers the question, B does not.',
      },
    });
  });

  it('is refused undecided, tied where that is not allowed, and with too short a reason', () => {
    expect(readSuggestion(pairwise, data, reply({ preference: 'undecided' })).ok).toBe(false);
    expect(readSuggestion(pairwise, data, reply({ preference: 'tie' })).ok).toBe(false);
    expect(readSuggestion(pairwise, data, reply({ rationale: 'short' })).ok).toBe(false);
    expect(readSuggestion(pairwise, data, reply({ scores_a: {} })).ok).toBe(false);
    expect(readSuggestion(pairwise, data, reply({ scores_a: { accuracy: 9 } })).ok).toBe(false);
  });
});

describe('forms', () => {
  const read = (reply: object) => readSuggestion(form, { text: 'x' }, reply);

  it('turns the strings of the reply into values', () => {
    expect(read({ spam: 'Yes', why: 'scam', tone: '4', links: '2' })).toEqual({
      ok: true,
      answer: { values: { spam: true, why: 'scam', tone: 4, links: 2 } },
    });
  });

  it('leaves out what is empty or not asked, and refuses a missing required answer', () => {
    expect(read({ spam: 'no', why: 'ad', tone: '', links: '' })).toEqual({
      ok: true,
      answer: { values: { spam: false } },
    });
    expect(read({ spam: 'yes', why: '', tone: '', links: '' }).ok).toBe(false);
    expect(read({ spam: '', why: '', tone: '', links: '' }).ok).toBe(false);
    expect(read({ spam: 'no', links: 'many' }).ok).toBe(false);
  });

  it('describes every question with its condition', () => {
    const how = suggesterFor(form);
    if (!how.ok) throw new Error(how.why);
    expect(how.suggester.guide).toContain('"why": What kind?');
    expect(how.suggester.guide).toContain('Asked only when "spam" (Is it spam?) is "yes"');
    expect(how.suggester.guide).toContain('"ad" (Advert)');
  });
});

describe('what the service gets', () => {
  /** Every object closed and complete, no unions: what structured outputs take from any model. */
  function assertStrict(node: unknown): void {
    if (Array.isArray(node)) return node.forEach(assertStrict);
    if (typeof node !== 'object' || node === null) return;
    const it = node as Record<string, unknown>;
    expect(it).not.toHaveProperty('anyOf');
    expect(Array.isArray(it.type)).toBe(false);
    if (it.type === 'object') {
      expect(it.additionalProperties).toBe(false);
      expect(it.required).toEqual(Object.keys(it.properties as object));
    }
    Object.values(it).forEach(assertStrict);
  }

  it('is a strict schema for each kind it can answer', () => {
    for (const schema of [single, ner, pairwise, form]) {
      const how = suggesterFor(schema);
      expect(how.ok).toBe(true);
      if (how.ok) assertStrict(how.suggester.reply);
    }
  });

  it('refuses pictures with a sentence, also inside a form', () => {
    const pictureForm = schemaOf({
      kind: 'form',
      components: [
        { type: 'field', id: 'pic', field: 'url', format: 'image' },
        { type: 'yes_no', id: 'ok', label: 'Fine?', required: true },
      ],
    });
    for (const schema of [bbox, pictureForm]) {
      const how = suggesterFor(schema);
      expect(how.ok).toBe(false);
      expect(!how.ok && how.why).toMatch(/pictures are not sent/);
    }
    expect(readSuggestion(bbox, { url: 'x' }, { boxes: [] }).ok).toBe(false);
  });

  it('is the columns without the id, and the instructions only when there are some', () => {
    expect(suggestContent({ id: 'row-7', text: 'x', source: 'mail' })).toEqual({
      task: { text: 'x', source: 'mail' },
    });
    const how = suggesterFor(single);
    if (!how.ok) throw new Error();
    expect(suggestPrompt(how.suggester, ' ', '')).not.toContain('<instructions>');
    const full = suggestPrompt(how.suggester, 'Be kind.', 'Irony is negative.');
    expect(full).toContain('<instructions>\nBe kind.\n</instructions>');
    expect(full).toContain('<guidance>\nIrony is negative.\n</guidance>');
    expect(taskTooLarge('', { text: 'x'.repeat(200_000) })).toBe(true);
    expect(taskTooLarge('', { text: 'x' })).toBe(false);
  });
});

describe('the settings form', () => {
  const read = (fields: Record<string, string>, mayEnable = true) => {
    const data = new FormData();
    for (const [name, value] of Object.entries({
      model: 'claude-opus-5-6',
      holdoutPercent: '10',
      dailyLimit: '1000',
      ...fields,
    })) {
      data.set(name, value);
    }
    return parseSuggestForm(data, mayEnable);
  };

  it('is off by default and with a tenth kept without', () => {
    expect(NO_SUGGESTER).toMatchObject({ enabled: false, holdoutPercent: 10 });
    expect(read({})).toEqual({ ok: true, value: NO_SUGGESTER });
  });

  it('names what is wrong', () => {
    const bad = read({
      enabled: 'on',
      model: 'gpt',
      holdoutPercent: '51',
      dailyLimit: '0',
      guidance: 'x'.repeat(5000),
    });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && Object.keys(bad.errors).sort()).toEqual([
      'dailyLimit',
      'guidance',
      'holdoutPercent',
      'model',
    ]);
    expect(read({ enabled: 'on' }, false).ok).toBe(false);
    expect(read({ holdoutPercent: '0' }).ok).toBe(true);
  });

  it('is written to the audit trail without the text of the guidance', () => {
    const changes = suggestChanges(NO_SUGGESTER, {
      ...NO_SUGGESTER,
      enabled: true,
      guidance: 'secret plan',
      holdoutPercent: 20,
    });
    expect(changes).toEqual({
      enabled: [false, true],
      holdoutPercent: [10, 20],
      guidance: [0, 11],
    });
    expect(describeSuggestChanges(changes)).toBe(
      'switched suggestions from a language model on, which lets a run send tasks to an outside service, and changed what the model is told (0 characters before, 11 now); the share without a suggestion from 10% to 20%',
    );
    expect(
      describeRunEvent({
        what: 'started',
        name: 'March',
        model: 'claude-opus-5-6',
        tasks: 90,
        tokenLimit: 250_000,
        reset: 0,
      }),
    ).toContain('up to 90 tasks to an outside service, with a limit of 250,000 tokens');
  });
});

describe('the estimate and the limit', () => {
  it('counts what every request repeats', () => {
    const one = estimateRun({
      requests: 1,
      taskBytes: 300,
      promptBytes: 3000,
      outputPerRequest: 50,
    });
    expect(one).toEqual({ requests: 1, inputTokens: 1700, outputTokens: 50, perRequest: 1750 });
    const none = estimateRun({ requests: 0, taskBytes: 0, promptBytes: 9, outputPerRequest: 9 });
    expect(none).toEqual({ requests: 0, inputTokens: 0, outputTokens: 0, perRequest: 0 });
    expect(proposedLimit(one)).toBe(3000);
    expect(proposedLimit(one, 500)).toBe(3500);
  });

  it('reads a typed limit and wants more than was used', () => {
    expect(parseTokenLimit('250,000')).toEqual({ ok: true, value: 250_000 });
    expect(parseTokenLimit(' 250 000 ')).toEqual({ ok: true, value: 250_000 });
    for (const raw of ['', '12.5', '-5', 'lots', '999', '9999999999', null]) {
      expect(parseTokenLimit(raw).ok).toBe(false);
    }
    expect(parseTokenLimit('5000', 5000).ok).toBe(false);
    expect(parseTokenLimit('5001', 5000).ok).toBe(true);
  });

  it('has a dated price for every model on offer', () => {
    expect(Object.keys(LLM_PRICES).sort()).toEqual(LLM_MODELS.map((m) => m.id).sort());
    expect(PRICES_AS_OF).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(tokenCost('claude-opus-5-6', 1_000_000, 100_000)).toBe(6);
    expect(tokenCost('unknown', 1, 1)).toBeNull();
    expect(tokenCost('toString', 1, 1)).toBeNull();
    expect(describeCost(1234.5)).toBe('$1,234.50');
    expect(describeCost(0.001)).toBe('less than $0.01');
    expect(describeCost(0)).toBe('$0.00');
  });
});

describe('errors and stops', () => {
  it('has a place and a sentence for each', () => {
    for (const code of Object.keys(LLM_ERRORS) as LlmErrorCode[]) {
      expect(['task', 'run', 'wait']).toContain(afterError(code));
      expect(taskErrorText(code)).not.toMatch(/submission|check/i);
    }
    for (const code of Object.keys(RUN_STOPS) as RunStop[]) {
      expect(['STOPPED', 'FAILED']).toContain(stopState(code));
      expect(runStopText(code)).toMatch(/\.$/);
      expect(runStopText(code)).not.toMatch(/submission/i);
    }
    expect(runStopText('toString')).toBe(RUN_STOPS.failed);
    expect(runStopText(null)).toBe(RUN_STOPS.failed);
  });
});

describe('the two groups', () => {
  const group = (agreement: number, gold: number, of: number): SuggestionGroup => ({
    tasks: of,
    submissions: of,
    agreement: { value: agreement, of },
    gold: { value: gold, of },
    seconds: { value: 30, of },
    corrected: { value: 0.1, of },
  });

  it('asks for care with few cases, by figure', () => {
    expect(thinFigures(group(1, 1, 400), group(1, 1, 49))).toHaveLength(4);
    const some = { ...group(1, 1, 100), gold: { value: null, of: 0 } };
    expect(thinFigures(some, group(1, 1, 100))).toEqual(['Gold accuracy']);
    expect(thinFigures(group(1, 1, 100), group(1, 1, 100))).toEqual([]);
  });

  it('warns when people agree more and are not more often right', () => {
    expect(leansOnSuggestion(group(0.95, 0.8, 100), group(0.8, 0.8, 100))).toBe(true);
    expect(leansOnSuggestion(group(0.95, 0.9, 100), group(0.8, 0.8, 100))).toBe(false);
    expect(leansOnSuggestion(group(0.95, 0.8, 100), group(0.8, 0.8, 20))).toBe(false);
    expect(leansOnSuggestion(group(0.81, 0.8, 100), group(0.8, 0.8, 100))).toBe(false);
  });
});
