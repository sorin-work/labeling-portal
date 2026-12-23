import { z } from 'zod';

import { answerParts, sameText, writtenParts, type AnswerParts, type Part } from './answer-parts';
import type { Answer } from './answers';
import { findTerms } from './prelabel';
import type { SchemaKind, TaskSchema } from './task-schema';

/**
 * Rule checks: simple rules a manager sets for a project that run before an
 * answer is handed in. Validation (`domain/answers.ts`) says whether an answer
 * is well formed; a check says whether it looks careless. Each check is a
 * **block**, which refuses the submission, or a **warning**, which the
 * annotator can hand the work in over; what they left standing is stored with
 * the submission.
 *
 * A rule is one entry of `CHECK_RULES`: a name, the kinds it works for, the
 * zod schema of its settings, how the settings page asks for them, and a pure
 * function from an answer to what is wrong with it. The server decides with
 * this code and the page runs the same code first, so an annotator sees most
 * answers at once. Rules look at the answer, the working time and, for one
 * rule, the annotator's last answers. They are never told whether a task is
 * gold, so they cannot treat one differently.
 *
 * Managers write lists of words and numbers, never regular expressions, for
 * the reason given in `domain/prelabel.ts`. The cost of a submission is
 * bounded: at most `MAX_CHECKS` checks, `MAX_CHECK_WORDS` words over all of
 * them, `MAX_LAST_ANSWERS` earlier answers, and only the first
 * `MAX_CHECKED_TEXT` characters of a text are searched or compared.
 */

export const MAX_CHECKS = 20;
export const MAX_CHECK_WORDS = 300;
export const MAX_WORD_LENGTH = 60;
export const MAX_CHECKED_TEXT = 10_000;
export const MAX_LAST_ANSWERS = 20;

export type Severity = 'warning' | 'block';

/** What a rule looks at. */
export type CheckInput = {
  schema: TaskSchema;
  answer: Answer;
  /**
   * Working time in seconds. The browser counts it and the server cuts it
   * down to the time that has passed, so it can be less than what it says,
   * and it shows nothing about what someone did in that time.
   */
  seconds: number;
  timeLimitMinutes: number;
  /** the annotator's last answers in the project, newest first; left out in the browser */
  lastAnswers?: readonly Answer[];
};

/** The project settings a rule's own settings are checked against. */
export type CheckContext = { schema: TaskSchema; timeLimitMinutes: number };

/** One thing a rule found. `detail` tells two findings of one check apart. */
type Found = { detail: string; message: string };

/** One setting of a rule, as the settings page asks for it. */
export type CheckSetting = { name: string; label: string; hint?: string } & (
  | { type: 'number'; min: number; max: number; optional?: boolean }
  | { type: 'words' }
  | {
      type: 'choice';
      options: (parts: AnswerParts) => Part[];
      /** what an empty choice means; without it one has to be picked */
      empty?: string;
    }
);

type CheckRule<C> = {
  name: string;
  /** what the settings page and the quality page call it */
  title: string;
  about: string;
  kinds: readonly SchemaKind[];
  /** false for a schema of a right kind where the rule has nothing to look at */
  fits?: (parts: AnswerParts) => boolean;
  settings: readonly CheckSetting[];
  config: z.ZodType<C>;
  /** what a new check of this rule starts from */
  start: Partial<C>;
  /** what is wrong with valid settings in this project, if anything */
  problem?: (config: C, context: CheckContext, parts: AnswerParts) => string | null;
  /** the settings in a few words */
  describe: (config: C, parts: AnswerParts) => string;
  /** how many of the annotator's last answers it reads */
  lastAnswers?: (config: C) => number;
  run: (input: CheckInput, config: C, parts: AnswerParts) => Found[];
};

const ALL_KINDS: readonly SchemaKind[] = [
  'text_classification',
  'image_classification',
  'ner',
  'pairwise',
  'bbox',
  'form',
  'conversation',
  'ranking',
];
/** The kinds in which the annotator writes a text of their own. */
const TEXT_KINDS: readonly SchemaKind[] = ['pairwise', 'form', 'conversation', 'ranking'];
/** A form or a conversation need not ask for a text. */
const hasTexts = (parts: AnswerParts) => parts.texts.length > 0;

const whole = (min: number, max: number) =>
  z
    .number({ message: 'Enter a number' })
    .int('Enter a whole number')
    .min(min, `Enter at least ${min}`)
    .max(max, `Enter at most ${max}`);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const quoted = (name: string) => `“${name}”`;
const nameOf = (parts: readonly Part[], key: string) =>
  parts.find((part) => part.key === key)?.name ?? key;

/** "at least 2", "at most 5", "2 to 5" */
function range(min: number | undefined, max: number | undefined): string {
  if (min === undefined) return `at most ${max}`;
  return max === undefined ? `at least ${min}` : `${min} to ${max}`;
}

const limits = <T extends { min?: number; max?: number }>(shape: z.ZodType<T>) =>
  shape
    .refine((c) => c.min !== undefined || c.max !== undefined, 'Set a minimum, a maximum or both')
    .refine(
      (c) => c.min === undefined || c.max === undefined || c.min <= c.max,
      'The minimum is above the maximum',
    );

/** The texts of an answer with something in them. */
function writtenTexts(input: CheckInput, parts: AnswerParts): Array<Part & { text: string }> {
  return writtenParts(parts, input.answer)
    .map((part) => ({ ...part, text: part.text.trim() }))
    .filter((part) => part.text !== '');
}

// ---------- working time ----------

/**
 * The most seconds the working-time rule can ask for: half the time limit.
 * Nearer to the limit a claim could run out before a block lets go.
 */
export function maxMinSeconds(timeLimitMinutes: number): number {
  return Math.max(1, Math.floor(timeLimitMinutes * 30));
}

type TooFast = { seconds: number };
const tooFast: CheckRule<TooFast> = {
  name: 'too_fast',
  title: 'Working time too short',
  about:
    'The browser counts the time someone is active on the page. This catches answers given without reading; it is no proof of work.',
  kinds: ALL_KINDS,
  settings: [{ name: 'seconds', label: 'At least (seconds)', type: 'number', min: 1, max: 14_400 }],
  config: z.object({ seconds: whole(1, 14_400) }),
  start: { seconds: 10 },
  problem(config, { timeLimitMinutes }) {
    const most = maxMinSeconds(timeLimitMinutes);
    return config.seconds > most
      ? `Enter at most ${most}, half of the project's time limit, so that a claim cannot run out first`
      : null;
  },
  describe: (config) => `at least ${plural(config.seconds, 'second')}`,
  run(input, config) {
    // the time limit may have been lowered since the rule was saved
    const least = Math.min(config.seconds, maxMinSeconds(input.timeLimitMinutes));
    const seconds = Number.isFinite(input.seconds) ? Math.max(0, Math.floor(input.seconds)) : 0;
    if (seconds >= least) return [];
    return [
      {
        detail: String(least),
        message: `The working time is ${plural(seconds, 'second')}; at least ${least} are expected for a task here.`,
      },
    ];
  },
};

// ---------- texts ----------

type TextLength = { min?: number; max?: number };
const textLength: CheckRule<TextLength> = {
  name: 'text_length',
  title: 'Text too short or too long',
  about: 'Counts the characters of the text the annotator writes.',
  kinds: TEXT_KINDS,
  fits: hasTexts,
  settings: [
    {
      name: 'min',
      label: 'At least (characters)',
      type: 'number',
      min: 1,
      max: 20_000,
      optional: true,
    },
    {
      name: 'max',
      label: 'At most (characters)',
      type: 'number',
      min: 1,
      max: 20_000,
      optional: true,
    },
  ],
  config: limits(z.object({ min: whole(1, 20_000).optional(), max: whole(1, 20_000).optional() })),
  start: { min: 50 },
  describe: (config) => `${range(config.min, config.max)} characters`,
  run: (input, config, parts) =>
    // without an optional question of a form, or one its conditions hide
    writtenParts(parts, input.answer).flatMap(({ key, name, text }) => {
      const length = text.trim().length;
      const low = config.min !== undefined && length < config.min;
      const high = config.max !== undefined && length > config.max;
      if (!low && !high) return [];
      return [
        {
          detail: `${key}:${low ? `min${config.min}` : `max${config.max}`}`,
          message: `${quoted(name)} has ${plural(length, 'character')}; ${
            low ? `at least ${config.min}` : `at most ${config.max}`
          } are expected.`,
        },
      ];
    }),
};

const checkWord = z
  .string()
  .trim()
  .min(1, 'A word or phrase cannot be empty')
  .max(MAX_WORD_LENGTH, `Words and phrases are at most ${MAX_WORD_LENGTH} characters`);

type BannedWords = { words: string[] };
const bannedWords: CheckRule<BannedWords> = {
  name: 'banned_words',
  title: 'Words that must not be used',
  about:
    'Whole words and phrases, capitals not minded. Annotators can read this list in their browser.',
  kinds: TEXT_KINDS,
  fits: hasTexts,
  settings: [
    { name: 'words', label: 'Words or phrases', type: 'words', hint: 'One on each line.' },
  ],
  config: z.object({
    words: z
      .array(checkWord)
      .min(1, 'Add at least one word or phrase')
      .max(MAX_CHECK_WORDS, `At most ${MAX_CHECK_WORDS} words and phrases`),
  }),
  start: { words: [] },
  describe: (config) => plural(config.words.length, 'word or phrase', 'words and phrases'),
  run: (input, config, parts) =>
    writtenTexts(input, parts).flatMap(({ key, name, text }) => {
      // an accent typed as a letter of its own is the same word
      const scanned = text.slice(0, MAX_CHECKED_TEXT).normalize('NFC');
      const terms = config.words.map((word) => word.normalize('NFC'));
      const matches = findTerms(scanned, [{ label: '', terms }]);
      const used = [
        ...new Set(matches.map((m) => scanned.slice(m.start, m.end).toLowerCase())),
      ].sort();
      if (used.length === 0) return [];
      const shown = used.slice(0, 5).map(quoted).join(', ');
      return [
        {
          detail: `${key}:${used.join('|')}`,
          message: `${quoted(name)} uses ${used.length === 1 ? 'a word' : 'words'} that must not be used: ${shown}${
            used.length > 5 ? ` and ${used.length - 5} more` : ''
          }.`,
        },
      ];
    }),
};

const WORD = /[\p{L}\p{N}\p{M}]+/gu;
/** Repeats are counted inside pieces of this many words, so a long text is not worse off. */
const REPEAT_BLOCK = 50;
const MIN_REPEAT_WORDS = 4;

/**
 * How much of a text says again what it said before: of each block of fifty
 * words, the words that came up earlier in the block. A text without spaces
 * made of one or two characters ("aaaaaaaa", "hahahaha") is all repetition.
 */
export function repetition(text: string): { words: number; repeated: number } {
  const words = text.slice(0, MAX_CHECKED_TEXT).toLowerCase().match(WORD) ?? [];
  let repeated = 0;
  for (let start = 0; start < words.length; start += REPEAT_BLOCK) {
    const block = words.slice(start, start + REPEAT_BLOCK);
    repeated += block.length - new Set(block).size;
  }
  if (words.length > 0 && words.length < MIN_REPEAT_WORDS) {
    const letters = words.join('');
    if (letters.length >= 8 && new Set(letters).size <= 2) {
      return { words: words.length, repeated: words.length };
    }
  }
  return { words: words.length, repeated };
}

type RepeatedText = { percent: number };
const repeatedText: CheckRule<RepeatedText> = {
  name: 'repeated_text',
  title: 'Repeated text',
  about:
    'Counts words that came up before within fifty words. Ordinary writing repeats up to about a third; “good good good good” repeats 75%.',
  kinds: TEXT_KINDS,
  fits: hasTexts,
  settings: [
    {
      name: 'percent',
      label: 'Repeated words from (%)',
      type: 'number',
      min: 40,
      max: 100,
    },
  ],
  config: z.object({ percent: whole(40, 100) }),
  start: { percent: 50 },
  describe: (config) => `${config.percent}% of the words or more`,
  run: (input, config, parts) =>
    writtenTexts(input, parts).flatMap(({ key, name, text }) => {
      const { words, repeated } = repetition(text);
      if (words === 0) return [];
      // two or three words are too few to call it repeating, unless all of it is
      if (words < MIN_REPEAT_WORDS && repeated < words) return [];
      if ((repeated / words) * 100 < config.percent) return [];
      return [
        {
          detail: `${key}:${config.percent}`,
          message:
            words < MIN_REPEAT_WORDS
              ? `${quoted(name)} is the same characters over and over.`
              : `${quoted(name)} repeats itself: ${repeated} of its ${words} words were there before.`,
        },
      ];
    }),
};

/** A text for comparing: capitals, punctuation and spacing make no difference. */
function comparable(text: string): string {
  const cut = text.slice(0, MAX_CHECKED_TEXT).normalize('NFKC').toLowerCase();
  return (cut.match(WORD) ?? []).join(' ') || cut.trim();
}

type SameAsLast = { last: number };
const sameAsLast: CheckRule<SameAsLast> = {
  name: 'same_as_last',
  title: 'Same text as their last answers',
  about:
    "Compares the text with the annotator's own last answers in this project. Capitals, punctuation and spacing are not minded.",
  kinds: TEXT_KINDS,
  fits: hasTexts,
  settings: [
    {
      name: 'last',
      label: 'Last answers to compare with',
      type: 'number',
      min: 1,
      max: MAX_LAST_ANSWERS,
    },
  ],
  config: z.object({ last: whole(1, MAX_LAST_ANSWERS) }),
  start: { last: 5 },
  describe: (config) => `the last ${plural(config.last, 'answer')}`,
  lastAnswers: (config) => config.last,
  run(input, config, parts) {
    const earlier = (input.lastAnswers ?? []).slice(0, config.last);
    if (earlier.length === 0) return [];
    return writtenTexts(input, parts).flatMap(({ key, name, text }) => {
      const mine = comparable(text);
      const same = earlier.some((answer) =>
        writtenParts(parts, answer).some(
          (other) => sameText(other, { key, name }) && comparable(other.text) === mine,
        ),
      );
      if (!same) return [];
      return [
        {
          detail: key,
          message: `${quoted(name)} says the same as in one of the last ${plural(config.last, 'answer')} from the same person.`,
        },
      ];
    });
  },
};

// ---------- choices ----------

/** What a choice can ask for: another choice, where an answer holds several, or a text. */
function needOptions(parts: AnswerParts): Part[] {
  return [
    ...(parts.severalChoices
      ? parts.choices.map(({ key, name }) => ({ key: `choice:${key}`, name }))
      : []),
    ...parts.texts.map(({ key, name }) => ({
      key: `text:${key}`,
      name: `a text in ${quoted(name)}`,
    })),
  ];
}

type Needs = { when: string; needs: string; min?: number };
const needs: CheckRule<Needs> = {
  name: 'needs',
  title: 'A label that needs something else',
  about: 'When one label is used, another label or a text has to be there too.',
  kinds: ALL_KINDS,
  fits: (parts) => needOptions(parts).length > 0,
  settings: [
    { name: 'when', label: 'When the answer has', type: 'choice', options: (p) => p.choices },
    { name: 'needs', label: 'It also needs', type: 'choice', options: needOptions },
    {
      name: 'min',
      label: 'Text of at least (characters)',
      type: 'number',
      min: 1,
      max: 20_000,
      optional: true,
      hint: 'Only for a text. Empty: any text.',
    },
  ],
  config: z.object({
    when: z.string({ message: 'Pick a label' }).min(1, 'Pick a label').max(200),
    needs: z
      .string({ message: 'Pick what it needs' })
      .min(1, 'Pick what it needs')
      .max(200)
      .regex(/^(?:choice|text):/, 'Pick what it needs'),
    min: whole(1, 20_000).optional(),
  }),
  start: {},
  problem(config, _context, parts) {
    if (!parts.choices.some((c) => c.key === config.when)) {
      return `Not in the schema: ${config.when}`;
    }
    if (!needOptions(parts).some((o) => o.key === config.needs)) {
      return `Not in the schema: ${config.needs.slice(config.needs.indexOf(':') + 1)}`;
    }
    if (config.needs === `choice:${config.when}`) return 'A label cannot need itself';
    return null;
  },
  describe(config, parts) {
    const needed = nameOf(needOptions(parts), config.needs);
    return `${quoted(nameOf(parts.choices, config.when))} needs ${
      config.needs.startsWith('choice:') ? quoted(needed) : needed
    }${config.min && config.needs.startsWith('text:') ? ` of ${config.min} characters` : ''}`;
  },
  run(input, config, parts) {
    const { chosen, written } = parts.read(input.answer);
    if (!chosen.get(config.when)) return [];
    const when = quoted(nameOf(parts.choices, config.when));
    const key = config.needs.slice(config.needs.indexOf(':') + 1);
    if (config.needs.startsWith('choice:')) {
      if (chosen.get(key)) return [];
      return [
        {
          detail: `${config.when}>${config.needs}`,
          message: `${when} needs ${quoted(nameOf(parts.choices, key))} as well.`,
        },
      ];
    }
    const least = config.min ?? 1;
    if ((written.get(key) ?? '').trim().length >= least) return [];
    return [
      {
        detail: `${config.when}>${config.needs}:${least}`,
        message: `${when} needs a text in ${quoted(nameOf(parts.texts, key))}${
          least > 1 ? ` of at least ${least} characters` : ''
        }.`,
      },
    ];
  },
};

type MarkCount = { min?: number; max?: number; of?: string };
const markCount: CheckRule<MarkCount> = {
  name: 'count',
  title: 'Too many or too few marks',
  about:
    'Counts the entities or boxes, of every type or of one. A minimum also stops “nothing to mark”, so use a warning where that can be right.',
  kinds: ['ner', 'bbox'],
  settings: [
    { name: 'min', label: 'At least', type: 'number', min: 1, max: 1000, optional: true },
    { name: 'max', label: 'At most', type: 'number', min: 0, max: 1000, optional: true },
    {
      name: 'of',
      label: 'Counted',
      type: 'choice',
      options: (parts) => parts.choices,
      empty: 'All types together',
    },
  ],
  config: limits(
    z.object({
      min: whole(1, 1000).optional(),
      max: whole(0, 1000).optional(),
      of: z.string().min(1).max(200).optional(),
    }),
  ),
  start: { min: 1 },
  problem: (config, _context, parts) =>
    config.of !== undefined && !parts.choices.some((c) => c.key === config.of)
      ? `Not in the schema: ${config.of}`
      : null,
  describe: (config, parts) =>
    `${range(config.min, config.max)} ${config.of ? `of ${quoted(config.of)}` : (parts.marks?.many ?? 'marks')}`,
  run(input, config, parts) {
    const { chosen } = parts.read(input.answer);
    const n = config.of
      ? (chosen.get(config.of) ?? 0)
      : [...chosen.values()].reduce((sum, c) => sum + c, 0);
    const low = config.min !== undefined && n < config.min;
    const high = config.max !== undefined && n > config.max;
    if (!low && !high) return [];
    const marks = parts.marks ?? { one: 'mark', many: 'marks' };
    return [
      {
        detail: `${config.of ?? ''}:${low ? `min${config.min}` : `max${config.max}`}`,
        message: `The answer has ${plural(n, marks.one, marks.many)}${
          config.of ? ` of the type ${quoted(config.of)}` : ''
        }; ${low ? `at least ${config.min}` : `at most ${config.max}`} are expected.`,
      },
    ];
  },
};

// ---------- the registry ----------

export const CHECK_RULES = {
  too_fast: tooFast,
  text_length: textLength,
  banned_words: bannedWords,
  repeated_text: repeatedText,
  same_as_last: sameAsLast,
  needs,
  count: markCount,
} as const;

export type CheckRuleName = keyof typeof CHECK_RULES;
type AnyRule = CheckRule<Record<string, unknown>>;

const isRuleName = (name: unknown): name is CheckRuleName =>
  typeof name === 'string' && Object.hasOwn(CHECK_RULES, name);
const ruleOf = (name: CheckRuleName) => CHECK_RULES[name] as unknown as AnyRule;

/** A rule with its settings, as `Project.checks` stores it. The id names it on the quality page. */
export type Check = {
  id: string;
  rule: CheckRuleName;
  severity: Severity;
  settings: Record<string, unknown>;
};

/** The rules a project with this schema can use. */
export function checkRulesFor(schema: TaskSchema): AnyRule[] {
  const parts = answerParts(schema);
  return (Object.values(CHECK_RULES) as unknown as AnyRule[]).filter(
    (rule) => rule.kinds.includes(schema.kind) && (rule.fits?.(parts) ?? true),
  );
}

export function checkTitle(rule: string): string {
  return isRuleName(rule) ? CHECK_RULES[rule].title : rule;
}

const checkShape = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, 'This check has no valid id'),
  rule: z.string(),
  severity: z.enum(['warning', 'block'], { message: 'Choose warning or block' }),
  settings: z.record(z.string(), z.unknown()),
});

type OneCheck = { ok: true; check: Check } | { ok: false; error: string };

function readCheck(value: unknown, context: CheckContext, parts: AnswerParts): OneCheck {
  const shape = checkShape.safeParse(value);
  if (!shape.success) return { ok: false, error: shape.error.issues[0].message };
  const { id, rule: name, severity, settings } = shape.data;
  if (!isRuleName(name)) return { ok: false, error: 'This rule does not exist' };
  const rule = ruleOf(name);
  if (!rule.kinds.includes(context.schema.kind) || !(rule.fits?.(parts) ?? true)) {
    return { ok: false, error: 'This rule does not work for this kind of project' };
  }
  const config = rule.config.safeParse(settings);
  if (!config.success) {
    const { path, message } = config.error.issues[0];
    const label = rule.settings.find((s) => s.name === path[0])?.label;
    return { ok: false, error: label ? `${label}: ${message}` : message };
  }
  const problem = rule.problem?.(config.data, context, parts);
  if (problem) return { ok: false, error: problem };
  return { ok: true, check: { id, rule: name, severity, settings: config.data } };
}

export type CheckErrors = {
  /** what is wrong with the list as a whole */
  list?: string;
  /** what is wrong with one check, by its place in the list */
  checks: Record<number, string>;
};

const wordsOf = (check: Check) =>
  check.rule === 'banned_words' ? (check.settings as BannedWords).words.length : 0;

/** Reads the list the settings page posts (JSON text). Every check has to be right to save it. */
export function parseChecks(
  input: string,
  context: CheckContext,
): { ok: true; checks: Check[] } | { ok: false; errors: CheckErrors } {
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch {
    value = null;
  }
  if (!Array.isArray(value)) {
    return { ok: false, errors: { list: 'The checks could not be read', checks: {} } };
  }
  if (value.length > MAX_CHECKS) {
    return {
      ok: false,
      errors: { list: `A project has at most ${MAX_CHECKS} checks`, checks: {} },
    };
  }
  const parts = answerParts(context.schema);
  const checks: Check[] = [];
  const errors: Record<number, string> = {};
  const ids = new Set<string>();
  value.forEach((item, i) => {
    const read = readCheck(item, context, parts);
    if (!read.ok) errors[i] = read.error;
    else if (ids.has(read.check.id)) errors[i] = 'Two checks have the same id';
    else {
      ids.add(read.check.id);
      checks.push(read.check);
    }
  });
  if (Object.keys(errors).length > 0) return { ok: false, errors: { checks: errors } };
  if (checks.reduce((sum, check) => sum + wordsOf(check), 0) > MAX_CHECK_WORDS) {
    return {
      ok: false,
      errors: { list: `At most ${MAX_CHECK_WORDS} words and phrases in all`, checks: {} },
    };
  }
  return { ok: true, checks };
}

/**
 * The stored checks that can run in the project as it is now. One that names
 * a label the schema has lost, say, does not run, and the settings page says
 * why. Only the time limit is let off: `too_fast` holds itself to it. `all`
 * is both kinds in the order they were saved.
 */
export function readChecks(
  stored: unknown,
  schema: TaskSchema,
): { active: Check[]; idle: Array<{ check: Check; reason: string }>; all: Check[] } {
  const all: Check[] = [];
  const active: Check[] = [];
  const idle: Array<{ check: Check; reason: string }> = [];
  if (!Array.isArray(stored)) return { active, idle, all };
  const parts = answerParts(schema);
  const context = { schema, timeLimitMinutes: Infinity };
  for (const item of stored.slice(0, MAX_CHECKS)) {
    const read = readCheck(item, context, parts);
    if (read.ok) {
      active.push(read.check);
      all.push(read.check);
    } else {
      const shape = checkShape.safeParse(item);
      if (shape.success && isRuleName(shape.data.rule)) {
        const check = { ...shape.data, rule: shape.data.rule };
        idle.push({ check, reason: read.error });
        all.push(check);
      }
    }
  }
  return { active, idle, all };
}

/** A check's settings in a few words, for lists. */
export function describeCheck(check: Check, schema: TaskSchema): string {
  return ruleOf(check.rule).describe(check.settings, answerParts(schema));
}

// ---------- running ----------

export type Finding = {
  /**
   * Which finding this is: the check, and what of it. The words of a message
   * can change while the finding stays the same (the working time goes on),
   * so a confirmation names keys. A changed setting makes a new key.
   */
  key: string;
  id: string;
  rule: CheckRuleName;
  severity: Severity;
  message: string;
};

/** How many of the annotator's last answers the checks want to see. */
export function lastAnswersNeeded(checks: readonly Check[]): number {
  return Math.max(0, ...checks.map((c) => ruleOf(c.rule).lastAnswers?.(c.settings) ?? 0));
}

/**
 * Runs the checks over a validated answer, blocks first. A rule that throws
 * finds nothing: a mistake in a rule must not keep work from being handed in.
 */
export function runChecks(checks: readonly Check[], input: CheckInput): Finding[] {
  const parts = answerParts(input.schema);
  const findings = checks.flatMap((check): Finding[] => {
    let found: Found[];
    try {
      found = ruleOf(check.rule).run(input, check.settings, parts);
    } catch {
      return [];
    }
    return found.map(({ detail, message }) => ({
      key: `${check.id}:${check.rule}:${detail}`,
      id: check.id,
      rule: check.rule,
      severity: check.severity,
      message,
    }));
  });
  return [
    ...findings.filter((f) => f.severity === 'block'),
    ...findings.filter((f) => f.severity === 'warning'),
  ];
}

/**
 * Whether an answer with these findings may be handed in. A block refuses it.
 * Warnings let it through when the annotator has confirmed every one of them,
 * by key, so a warning they have not seen always comes back to them.
 */
export function mayHandIn(findings: readonly Finding[], confirmed: readonly string[]): boolean {
  const seen = new Set(confirmed);
  return findings.every((f) => f.severity === 'warning' && seen.has(f.key));
}

/** The keys a page posts with "Hand in anyway". Anything else is no confirmation. */
export function parseConfirmed(raw: unknown): string[] {
  if (typeof raw !== 'string' || raw.length > 200_000) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((key) => typeof key === 'string') : [];
  } catch {
    return [];
  }
}

/** A warning the annotator handed the work in over, as `Assignment.checkWarnings` keeps it. */
export type IgnoredWarning = { id: string; rule: string; message: string };

const ignoredShape = z.array(z.object({ id: z.string(), rule: z.string(), message: z.string() }));

export function readIgnoredWarnings(stored: unknown): IgnoredWarning[] {
  const parsed = ignoredShape.safeParse(stored);
  return parsed.success ? parsed.data : [];
}

// ---------- the settings page ----------

/** A check while it is edited: every setting is the text of its field. */
export type CheckDraft = {
  id: string;
  rule: CheckRuleName;
  severity: Severity;
  fields: Record<string, string>;
};

export function toDraft(check: Pick<Check, 'id' | 'rule' | 'severity' | 'settings'>): CheckDraft {
  const fields: Record<string, string> = {};
  for (const setting of ruleOf(check.rule).settings) {
    const value = check.settings[setting.name];
    fields[setting.name] = Array.isArray(value)
      ? value.map(String).join('\n')
      : value === undefined || value === null
        ? ''
        : String(value);
  }
  return { id: check.id, rule: check.rule, severity: check.severity, fields };
}

export function newDraft(rule: CheckRuleName, id: string): CheckDraft {
  return toDraft({ id, rule, severity: 'warning', settings: ruleOf(rule).start });
}

export function fromDraft(draft: CheckDraft): Check {
  const settings: Record<string, unknown> = {};
  for (const setting of ruleOf(draft.rule).settings) {
    const text = (draft.fields[setting.name] ?? '').trim();
    if (setting.type === 'words') {
      // the same word twice, or with other capitals, is one word
      const words = new Map<string, string>();
      for (const line of text.split('\n')) {
        const word = line.trim();
        if (word && !words.has(word.toLowerCase())) words.set(word.toLowerCase(), word);
      }
      settings[setting.name] = [...words.values()];
    } else if (text !== '') {
      settings[setting.name] = setting.type === 'number' ? Number(text) : text;
    }
  }
  return { id: draft.id, rule: draft.rule, severity: draft.severity, settings };
}
