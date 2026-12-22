import { describe, expect, it } from 'vitest';

import { answerParts } from '~/domain/answer-parts';
import type { Answer } from '~/domain/answers';
import {
  CHECK_RULES,
  checkRulesFor,
  describeCheck,
  fromDraft,
  lastAnswersNeeded,
  MAX_CHECK_WORDS,
  MAX_CHECKED_TEXT,
  MAX_CHECKS,
  maxMinSeconds,
  mayHandIn,
  newDraft,
  parseChecks,
  parseConfirmed,
  readChecks,
  readIgnoredWarnings,
  repetition,
  runChecks,
  toDraft,
  type Check,
  type CheckInput,
  type CheckRuleName,
} from '~/domain/checks';
import { SCHEMA_TEMPLATES, type TaskSchema } from '~/domain/task-schema';

const { pairwise, ner, bbox, text_classification: single } = SCHEMA_TEMPLATES;
const multi: TaskSchema = { ...single, multiple: true };

const compared = (rationale: string, preference: 'A' | 'B' | 'tie' = 'A'): Answer => ({
  preference,
  scores: { a: {}, b: {} },
  rationale,
});
const check = (
  rule: CheckRuleName,
  settings: Record<string, unknown>,
  severity: Check['severity'] = 'warning',
  id = 'c1',
): Check => ({ id, rule, severity, settings });

/** The messages one check gives for an answer. */
function messages(one: Check, input: Partial<CheckInput> & Pick<CheckInput, 'answer'>) {
  return runChecks([one], { schema: pairwise, seconds: 600, timeLimitMinutes: 30, ...input }).map(
    (f) => f.message,
  );
}

describe('too_fast', () => {
  const rule = check('too_fast', { seconds: 20 });
  const at = (seconds: number, timeLimitMinutes = 30) =>
    messages(rule, { schema: single, answer: { labels: ['positive'] }, seconds, timeLimitMinutes });

  it('fires under the number of seconds and not at it', () => {
    expect(at(19.9)).toEqual([
      'The working time is 19 seconds; at least 20 are expected for a task here.',
    ]);
    expect(at(20)).toEqual([]);
  });

  it('counts a time that is no number as none', () => {
    expect(at(NaN)).toHaveLength(1);
    expect(at(-5)[0]).toContain('is 0 seconds');
  });

  it('never asks for more than half the time limit, also after the limit was lowered', () => {
    expect(maxMinSeconds(1)).toBe(30);
    const slow = check('too_fast', { seconds: 600 });
    const input = { schema: single, answer: { labels: ['positive'] }, timeLimitMinutes: 1 };
    expect(messages(slow, { ...input, seconds: 29 })[0]).toContain('at least 30');
    expect(messages(slow, { ...input, seconds: 30 })).toEqual([]);
  });

  it('is the same finding a second later', () => {
    const key = (seconds: number) =>
      runChecks([rule], {
        schema: pairwise,
        answer: compared('x'),
        seconds,
        timeLimitMinutes: 30,
      })[0].key;
    expect(key(3)).toBe(key(4));
  });
});

describe('text_length', () => {
  it('counts without the spaces around the text', () => {
    const rule = check('text_length', { min: 5, max: 8 });
    expect(messages(rule, { answer: compared('  four  ') })).toEqual([
      '“Rationale” has 4 characters; at least 5 are expected.',
    ]);
    expect(messages(rule, { answer: compared('fives') })).toEqual([]);
    expect(messages(rule, { answer: compared('nine char') })).toEqual([
      '“Rationale” has 9 characters; at most 8 are expected.',
    ]);
  });

  it('counts a text that was left empty', () => {
    expect(messages(check('text_length', { min: 1 }), { answer: compared('') })).toHaveLength(1);
    expect(messages(check('text_length', { max: 10 }), { answer: compared('') })).toEqual([]);
  });
});

describe('banned_words', () => {
  const rule = check('banned_words', { words: ['both good', 'N/A', 'café'] });

  it('finds whole words and phrases, capitals not minded', () => {
    expect(messages(rule, { answer: compared('Both good, really. n/a') })).toEqual([
      '“Rationale” uses words that must not be used: “both good”, “n/a”.',
    ]);
    expect(messages(rule, { answer: compared('Both goodness and cafés') })).toEqual([]);
  });

  it('knows an accent typed as a letter of its own', () => {
    expect(messages(rule, { answer: compared('the cafe\u0301 one') })).toHaveLength(1);
  });

  it('takes regular expression signs as they are', () => {
    const odd = check('banned_words', { words: ['.*', '(a+)+$'] });
    expect(messages(odd, { answer: compared('anything aaaaaaaaaaaaaaaaaaaaaaaa!') })).toEqual([]);
  });

  it('is another finding when another word is used', () => {
    const key = (text: string) =>
      runChecks([rule], {
        schema: pairwise,
        answer: compared(text),
        seconds: 1,
        timeLimitMinutes: 30,
      })[0].key;
    expect(key('n/a')).toBe(key('N/A again'));
    expect(key('n/a')).not.toBe(key('both good'));
  });

  it('stays quick on the worst list and text', () => {
    const words = Array.from({ length: MAX_CHECK_WORDS }, (_, i) => `a${'b'.repeat(50)}${i}`);
    const started = performance.now();
    messages(check('banned_words', { words }), { answer: compared('a '.repeat(500_000)) });
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('repeated_text', () => {
  const rule = check('repeated_text', { percent: 50 });
  const fires = (text: string) => messages(rule, { answer: compared(text) }).length > 0;

  it('fires on words said over and over', () => {
    expect(messages(rule, { answer: compared('good good good good') })).toEqual([
      '“Rationale” repeats itself: 3 of its 4 words were there before.',
    ]);
    expect(fires('This is good. This is good. This is good.')).toBe(true);
    expect(fires('hahahahahaha')).toBe(true);
    expect(fires('aaaaaaaaaa')).toBe(true);
  });

  it('leaves ordinary writing and very short texts alone', () => {
    const text =
      'The first response is more accurate because it cites the correct year and the correct ' +
      'city, while the second one mixes the two events and gives the wrong date for the treaty.';
    expect(fires(text)).toBe(false);
    expect(fires('no no')).toBe(false);
    expect(fires('A')).toBe(false);
    expect(fires('')).toBe(false);
  });

  it('does not count a long text as repeating because it is long', () => {
    // a hundred different words, then the same hundred again
    const words = Array.from({ length: 100 }, (_, i) => `word${i}`).join(' ');
    expect(repetition(`${words} ${words}`)).toEqual({ words: 200, repeated: 0 });
  });
});

describe('same_as_last', () => {
  const rule = check('same_as_last', { last: 2 });

  it('compares without capitals, punctuation and spacing, only as far back as it says', () => {
    const lastAnswers = [compared('One.'), compared('Two'), compared('Three')];
    expect(messages(rule, { answer: compared(' one '), lastAnswers })).toEqual([
      '“Rationale” says the same as in one of the last 2 answers from the same person.',
    ]);
    expect(messages(rule, { answer: compared('three'), lastAnswers })).toEqual([]);
  });

  it('finds nothing where the last answers are not known, or the text is empty', () => {
    expect(messages(rule, { answer: compared('One') })).toEqual([]);
    expect(messages(rule, { answer: compared(''), lastAnswers: [compared('')] })).toEqual([]);
  });

  it('says how many answers have to be read', () => {
    expect(lastAnswersNeeded([])).toBe(0);
    expect(lastAnswersNeeded([check('too_fast', { seconds: 1 })])).toBe(0);
    expect(lastAnswersNeeded([rule, check('same_as_last', { last: 7 })])).toBe(7);
  });
});

describe('needs', () => {
  it('asks for a second label', () => {
    const rule = check('needs', { when: 'negative', needs: 'choice:neutral' });
    const at = (...labels: string[]) => messages(rule, { schema: multi, answer: { labels } });
    expect(at('negative')).toEqual(['“negative” needs “neutral” as well.']);
    expect(at('negative', 'neutral')).toEqual([]);
    expect(at('positive')).toEqual([]);
  });

  it('asks for a text of some length', () => {
    const rule = check('needs', { when: 'tie', needs: 'text:rationale', min: 10 });
    expect(messages(rule, { answer: compared('short', 'tie') })).toEqual([
      '“About the same” needs a text in “Rationale” of at least 10 characters.',
    ]);
    expect(messages(rule, { answer: compared('long enough', 'tie') })).toEqual([]);
    expect(messages(rule, { answer: compared('short', 'A') })).toEqual([]);
  });
});

describe('count', () => {
  const span = (label: string, start: number) => ({ start, end: start + 1, label });
  const spans = { spans: [span('PERSON', 0), span('PERSON', 2), span('ORG', 4)] };

  it('counts marks of every type or of one', () => {
    expect(messages(check('count', { max: 2 }), { schema: ner, answer: spans })).toEqual([
      'The answer has 3 entities; at most 2 are expected.',
    ]);
    expect(messages(check('count', { min: 2, of: 'ORG' }), { schema: ner, answer: spans })).toEqual(
      ['The answer has 1 entity of the type “ORG”; at least 2 are expected.'],
    );
    expect(messages(check('count', { min: 3, max: 3 }), { schema: ner, answer: spans })).toEqual(
      [],
    );
  });

  it('counts an image with nothing marked', () => {
    const answer = { boxes: [], imageWidth: 10, imageHeight: 10 };
    expect(messages(check('count', { min: 1 }), { schema: bbox, answer })).toEqual([
      'The answer has 0 boxes; at least 1 are expected.',
    ]);
  });
});

describe('the registry', () => {
  it('names every rule as its key and offers only what a schema can use', () => {
    for (const [key, rule] of Object.entries(CHECK_RULES)) expect(rule.name).toBe(key);
    const names = (schema: TaskSchema) => checkRulesFor(schema).map((r) => r.name);
    expect(names(single)).toEqual(['too_fast']);
    expect(names(multi)).toEqual(['too_fast', 'needs']);
    expect(names(bbox)).toEqual(['too_fast', 'needs', 'count']);
    expect(names(pairwise)).toEqual([
      'too_fast',
      'text_length',
      'banned_words',
      'repeated_text',
      'same_as_last',
      'needs',
    ]);
  });

  it('knows the choices and texts of every template', () => {
    for (const schema of Object.values(SCHEMA_TEMPLATES)) {
      expect(answerParts(schema).choices.length).toBeGreaterThan(0);
    }
  });

  it('a rule that throws finds nothing', () => {
    // an answer of another shape than the schema says
    expect(messages(check('count', { min: 1 }), { schema: ner, answer: compared('x') })).toEqual(
      [],
    );
  });
});

describe('saving', () => {
  const context = { schema: pairwise as TaskSchema, timeLimitMinutes: 10 };
  const save = (checks: unknown, with_: Partial<typeof context> = {}) =>
    parseChecks(JSON.stringify(checks), { ...context, ...with_ });
  const errorOf = (one: unknown, with_: Partial<typeof context> = {}) => {
    const result = save([one], with_);
    return result.ok ? null : (result.errors.checks[0] ?? result.errors.list);
  };

  it('takes a list of right checks and an empty one', () => {
    const checks = [
      check('too_fast', { seconds: 300 }),
      check('banned_words', { words: ['asdf'] }, 'block', 'c2'),
    ];
    expect(save(checks)).toEqual({ ok: true, checks });
    expect(save([])).toEqual({ ok: true, checks: [] });
  });

  it('says which check is wrong, and with what', () => {
    const result = save([
      check('too_fast', { seconds: 5 }),
      check('text_length', {}, 'warning', 'c2'),
      check('text_length', { min: 9, max: 3 }, 'warning', 'c3'),
      check('repeated_text', { percent: null }, 'warning', 'c4'),
    ]);
    expect(result).toEqual({
      ok: false,
      errors: {
        checks: {
          1: 'Set a minimum, a maximum or both',
          2: 'The minimum is above the maximum',
          3: 'Repeated words from (%): Enter a number',
        },
      },
    });
  });

  it('refuses what does not fit the project', () => {
    expect(errorOf(check('too_fast', { seconds: 301 }))).toContain('at most 300');
    expect(errorOf(check('count', { min: 1 }))).toContain('does not work for this kind');
    expect(errorOf(check('needs', { when: 'C', needs: 'text:rationale' }))).toBe(
      'Not in the schema: C',
    );
    expect(errorOf(check('needs', { when: 'A', needs: 'choice:B' }))).toBe('Not in the schema: B');
    expect(
      errorOf(check('needs', { when: 'PERSON', needs: 'choice:PERSON' }), { schema: ner }),
    ).toBe('A label cannot need itself');
    expect(
      errorOf(check('needs', { when: 'positive', needs: 'choice:neutral' }), { schema: single }),
    ).toContain('does not work for this kind');
    expect(errorOf(check('count', { min: 1, of: 'DATE' }), { schema: ner })).toBe(
      'Not in the schema: DATE',
    );
  });

  it('refuses anything that is not a list of checks', () => {
    expect(parseChecks('{', context).ok).toBe(false);
    expect(save({ rule: 'too_fast' }).ok).toBe(false);
    expect(errorOf('too_fast')).toBeTruthy();
    expect(errorOf({ ...check('too_fast', { seconds: 5 }), rule: 'constructor' })).toBe(
      'This rule does not exist',
    );
    expect(errorOf({ ...check('too_fast', { seconds: 5 }), severity: 'maybe' })).toBe(
      'Choose warning or block',
    );
  });

  it('bounds the list', () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => check('too_fast', { seconds: 1 }, 'warning', `c${i}`));
    expect(save(many(MAX_CHECKS)).ok).toBe(true);
    expect(save(many(MAX_CHECKS + 1)).ok).toBe(false);
    const words = Array.from({ length: MAX_CHECK_WORDS - 1 }, (_, i) => `w${i}`);
    expect(errorOf(check('banned_words', { words: [...words, 'a', 'b'] }))).toContain('At most');
    expect(
      save([
        check('banned_words', { words }),
        check('banned_words', { words: ['a', 'b'] }, 'block', 'c2'),
      ]),
    ).toMatchObject({
      ok: false,
      errors: { list: `At most ${MAX_CHECK_WORDS} words and phrases in all` },
    });
    expect(save([check('too_fast', { seconds: 1 }), check('too_fast', { seconds: 2 })]).ok).toBe(
      false,
    );
  });

  it('leaves out a stored check the schema no longer fits, and says why', () => {
    const lost = check('needs', { when: 'EVENT', needs: 'choice:PERSON' }, 'block', 'c2');
    const kept = check('count', { min: 1 }, 'warning', 'c3');
    expect(readChecks([lost, kept, 'junk'], ner)).toEqual({
      active: [kept],
      idle: [{ check: lost, reason: 'Not in the schema: EVENT' }],
      all: [lost, kept],
    });
    expect(readChecks(null, ner).active).toEqual([]);
  });
});

describe('the fields of the settings page', () => {
  it('go back and forth without a change', () => {
    for (const one of [
      check('text_length', { min: 5 }),
      check('banned_words', { words: ['a b', 'c'] }),
      check('needs', { when: 'tie', needs: 'text:rationale', min: 30 }),
    ]) {
      expect(fromDraft(toDraft(one))).toEqual(one);
    }
  });

  it('reads words by line, each once', () => {
    const draft = newDraft('banned_words', 'x');
    draft.fields.words = ' Fine \n\nfine\nall good, really\n';
    expect(fromDraft(draft).settings).toEqual({ words: ['Fine', 'all good, really'] });
  });

  it('describes a check in a few words', () => {
    expect(describeCheck(check('text_length', { min: 5, max: 9 }), pairwise)).toBe(
      '5 to 9 characters',
    );
    expect(
      describeCheck(check('needs', { when: 'tie', needs: 'text:rationale', min: 30 }), pairwise),
    ).toBe('“About the same” needs a text in “Rationale” of 30 characters');
    expect(describeCheck(check('count', { max: 4, of: 'ORG' }), ner)).toBe('at most 4 of “ORG”');
  });
});

describe('handing in over findings', () => {
  const findings = runChecks(
    [check('text_length', { min: 50 }), check('too_fast', { seconds: 20 }, 'block', 'c2')],
    { schema: pairwise, answer: compared('short'), seconds: 1, timeLimitMinutes: 30 },
  );

  it('puts blocks first and never lets one through', () => {
    expect(findings.map((f) => f.severity)).toEqual(['block', 'warning']);
    expect(
      mayHandIn(
        findings,
        findings.map((f) => f.key),
      ),
    ).toBe(false);
  });

  it('lets warnings through only when each was confirmed', () => {
    const [, warning] = findings;
    expect(mayHandIn([], [])).toBe(true);
    expect(mayHandIn([warning], [])).toBe(false);
    expect(mayHandIn([warning], ['something else'])).toBe(false);
    expect(mayHandIn([warning], [warning.key, 'one that is gone'])).toBe(true);
  });

  it('reads the posted keys, and nothing from anything else', () => {
    expect(parseConfirmed('["a",1,"b"]')).toEqual(['a', 'b']);
    for (const raw of [null, '', '{', '{"a":1}', 7]) expect(parseConfirmed(raw)).toEqual([]);
  });

  it('reads stored warnings', () => {
    const stored = [{ id: 'c1', rule: 'too_fast', message: 'm' }];
    expect(readIgnoredWarnings(stored)).toEqual(stored);
    expect(readIgnoredWarnings(null)).toEqual([]);
    expect(readIgnoredWarnings({ a: 1 })).toEqual([]);
  });

  it('looks at no more of a text than the bound', () => {
    const rule = check('banned_words', { words: ['late'] });
    expect(messages(rule, { answer: compared(`${'x'.repeat(MAX_CHECKED_TEXT)} late`) })).toEqual(
      [],
    );
  });
});
