import type { Prisma, Project, QueueOrder } from '@prisma/client';

import { parseAgreementThreshold, parseMaxExtraAnnotators } from './adjudication';
import { checkTitle, parseChecks, type Check } from './checks';
import { parseDailyTaskLimit } from './daily-limit';
import { DEFAULT_DISPUTE_WINDOW_DAYS } from './disputes';
import { activeCategories, readCategoryList, type ErrorCategory } from './error-categories';
import {
  DEFAULT_LLM_DAILY_LIMIT,
  DEFAULT_LLM_MODEL,
  isLlmModel,
  MAX_LLM_DAILY_LIMIT,
  readRules,
  type CheckSettings,
} from './llm-check';
import { NO_SUGGESTER, parseSuggestForm, suggesterFor, type SuggestSettings } from './llm-suggest';
import { columnsProblem, readColumns, type ModelColumns } from './model-columns';
import { parsePrelabel, PRELABEL_RULES, type PrelabelConfig } from './prelabel';
import { projectFormSchema } from './project-form';
import { parseGoldEvery, parseQueueOrder } from './queue-order';
import { describeStages, readStageList, type ReviewStage } from './review-stages';
import { parseTaskSchema, type TaskSchema } from './task-schema';
import { isWorkLayout, WORK_LAYOUTS, type WorkLayout } from './work-layout';

/**
 * What of a project another project can start from. "Duplicate project", the
 * templates and the template files all read this one list, so they cannot
 * drift apart.
 */

/**
 * What happens to a part of a project when another one is made from it:
 *
 * - `setup`: how the work is done. A duplicate and a template take it, and it
 *   is written to template files. Needs an entry in `SETTINGS` below.
 * - `pay`: what the work costs. A duplicate and a template of the
 *   organisation take it. It is never written to a file.
 * - `people`: who does the work. Only a duplicate takes it.
 * - `schema`: follows from the schema, and is worked out from it again.
 * - `sorting`: under what the project is listed. Only a duplicate takes it: it
 *   is most likely more work for the same client, and a template is for any.
 * - `label`: a duplicate and a template have one of their own.
 * - `own`: the project itself, its dates, its budget and the work in it. It
 *   stays where it is.
 */
export type Fate = 'setup' | 'pay' | 'people' | 'schema' | 'sorting' | 'label' | 'own';

/** Every column of `Project` and every table that points at it. */
export type ProjectPart = keyof Project | Exclude<keyof Prisma.ProjectInclude, '_count'>;

/**
 * The decision for every part. A column or a relation that is added to
 * `Project` does not compile until it is listed here (and
 * tests/unit/project-setup.test.ts fails), so nobody can add a setting
 * without saying whether a copy gets it.
 */
export const PROJECT_PARTS = {
  id: 'own',
  orgId: 'own',
  name: 'label',
  description: 'label',
  instructions: 'setup',
  instructionsUpdatedAt: 'own',
  kind: 'schema',
  schema: 'setup',
  prelabel: 'setup',
  checks: 'setup',
  errorCategories: 'setup',
  errorCategoryRequired: 'setup',
  // names of columns, not of models: the next file most likely has the same ones,
  // and a copy that forgot them would show annotators what the original hides
  modelColumns: 'setup',
  status: 'own',
  overlap: 'setup',
  timeLimitMinutes: 'setup',
  reviewRequired: 'setup',
  reviewSamplePercent: 'setup',
  reviewStages: 'setup',
  disputeWindowDays: 'setup',
  goldFeedback: 'setup',
  queueOrder: 'setup',
  goldEvery: 'setup',
  dailyTaskLimit: 'setup',
  agreementThreshold: 'setup',
  maxExtraAnnotators: 'setup',
  qualificationRequired: 'setup',
  qualificationPassPercent: 'setup',
  payMode: 'pay',
  rateCents: 'pay',
  reviewRateCents: 'pay',
  dueDate: 'own',
  budgetCents: 'own',
  dueNoticeAt: 'own',
  budgetNoticeAt: 'own',
  workLayout: 'setup',
  workLayoutLocked: 'setup',
  createdAt: 'own',
  updatedAt: 'own',
  // tables that point at the project
  org: 'own',
  members: 'people',
  batches: 'own',
  tasks: 'own',
  assignments: 'own',
  qualificationAttempts: 'own',
  activity: 'own',
  notifications: 'own',
  queueSecret: 'own',
  checkFirings: 'own',
  llmCheck: 'setup',
  llmSuggester: 'setup',
  llmSuggestionRuns: 'own',
  llmResults: 'own',
  llmTrials: 'own',
  llmUsage: 'own',
  qualityAudits: 'own',
  taskViews: 'own',
  // a copy starts with version 1 of the text it takes over
  instructionVersions: 'own',
  commentThreads: 'own',
  // they name people and batches of this project
  automations: 'own',
  automationProposals: 'own',
  annotatorHolds: 'own',
  workSigns: 'own',
  // an address outside, with a secret: decided per project
  webhooks: 'own',
  // who the labels are for, and what they may take along, is decided per project
  clients: 'own',
  clientsMayExport: 'own',
  clientName: 'sorting',
  ownLabels: 'sorting',
  clientAliases: 'own',
  clientVerdicts: 'own',
  clientReturns: 'own',
  reviewPay: 'own',
  // the examples stay with the project, and so does whether they are paid: a copy
  // has none, and should not start to pay with the first one it gets
  practiceTasks: 'own',
  practicePaid: 'own',
  practicePay: 'own',
  // the labels of this project
  datasetVersions: 'own',
  datasetAnswers: 'own',
  // a model's answers to the tasks of this project
  modelRuns: 'own',
  // they belong to its tasks
  storedFiles: 'own',
  fileUploads: 'own',
  // where data goes by itself is decided per project, and their filters name its batches
  exportSchedules: 'own',
  exportRuns: 'own',
} as const satisfies Record<ProjectPart, Fate>;

type PartsWith<F extends Fate> = {
  [K in ProjectPart]: (typeof PROJECT_PARTS)[K] extends F ? K : never;
}[ProjectPart];

export type SetupPart = PartsWith<'setup'>;

/** The columns a duplicate takes over as they are. */
export type CopiedColumn = Extract<
  PartsWith<'setup' | 'pay' | 'schema' | 'sorting'>,
  keyof Project
>;
/** The tables a duplicate gets rows of its own in; the model has a function for each. */
export type CopiedTable = Exclude<PartsWith<'setup' | 'people'>, keyof Project>;

const COPIED: readonly Fate[] = ['setup', 'pay', 'schema', 'sorting'];

/** The columns of a project that a duplicate takes over. */
export function copiedColumns(project: Project): Pick<Project, CopiedColumn> {
  const copied = Object.entries(project).filter(([column]) =>
    COPIED.includes(PROJECT_PARTS[column as keyof Project]),
  );
  return Object.fromEntries(copied) as Pick<Project, CopiedColumn>;
}

type Read<T> = { ok: true; value: T } | { ok: false; error: string };
type Context = { schema: TaskSchema; timeLimitMinutes: number };

/**
 * How a template hands a setting to a new project. `form`: the project form
 * has a field for it. `carried`: it has a form of its own in the settings, so
 * it goes along with the project form and is shown there as a line to untick.
 */
type Via = 'form' | 'carried';

type Setting<T, V extends Via = Via> = {
  via: V;
  /** what a project gets when nothing is said about it: what an empty form gives */
  usual: T;
  /** as strict as the form it is set with; other types are refused, not guessed at */
  read(value: unknown, context: Context): Read<T>;
  /** a carried setting in a few words; null when there is nothing to carry */
  about?(value: T): string | null;
  /**
   * Takes out what does not work with the schema: a project keeps such a rule
   * and says that it does not run, but a new one should not start with it.
   */
  fit?(value: unknown, context: Context): { value: unknown; left: string | null };
};

const carried = <T>(definition: Omit<Setting<T>, 'via'>): Setting<T, 'carried'> => ({
  via: 'carried',
  ...definition,
});
const inForm = <T>(usual: T, read: (value: unknown) => Read<T>): Setting<T, 'form'> => ({
  via: 'form',
  usual,
  read,
});
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type FormPart = keyof typeof projectFormSchema.shape;

const TYPE_NAMES = { string: 'a text', number: 'a number', boolean: 'true or false' };

/** Holds a value against the rule of its form field, but only a value of the right type. */
const likeForm = <T extends string | number | boolean>(part: FormPart, usual: T) =>
  inForm<T>(usual, (value) => {
    if (typeof value !== typeof usual) {
      return { ok: false, error: `must be ${TYPE_NAMES[typeof usual as keyof typeof TYPE_NAMES]}` };
    }
    const parsed = projectFormSchema.shape[part].safeParse(value);
    return parsed.success
      ? { ok: true, value: parsed.data as T }
      : { ok: false, error: parsed.error.issues[0].message };
  });

/** A number that can be left empty, checked by the function that reads its form field. */
const optionalNumber = (parse: (raw: unknown) => Read<number | null>) =>
  inForm<number | null>(null, (value) =>
    value === null || typeof value === 'number'
      ? parse(value)
      : { ok: false, error: 'must be a number or null' },
  );

/** The language model check without its switch: sending work out is decided per project. */
export type LlmSetup = Omit<CheckSettings, 'enabled'>;

function readLlmSetup(value: unknown): Read<LlmSetup | null> {
  if (value === null) return { ok: true, value: null };
  if (!isObject(value)) return { ok: false, error: 'must be an object or null' };
  const { rules, model, samplePercent = 100, onFail = 'SHOW' } = value;
  const { dailyLimit = DEFAULT_LLM_DAILY_LIMIT } = value;
  if (!Array.isArray(rules) || rules.some((rule) => typeof rule !== 'string')) {
    return { ok: false, error: 'rules must be a list of texts' };
  }
  // the form has one rule on each line
  const read = readRules(rules.map((rule: string) => rule.replace(/\s+/g, ' ')).join('\n'));
  if (!read.ok) return read;
  const share = samplePercent;
  if (typeof share !== 'number' || !Number.isInteger(share) || share < 1 || share > 100) {
    return { ok: false, error: 'samplePercent must be a whole number from 1 to 100' };
  }
  const limit = dailyLimit;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1) {
    return { ok: false, error: 'dailyLimit must be a whole number above 0' };
  }
  if (limit > MAX_LLM_DAILY_LIMIT) {
    return { ok: false, error: `dailyLimit must be at most ${MAX_LLM_DAILY_LIMIT}` };
  }
  if (onFail !== 'SHOW' && onFail !== 'SPOT_CHECK') {
    return { ok: false, error: 'onFail must be SHOW or SPOT_CHECK' };
  }
  return {
    ok: true,
    value: {
      rules: read.rules,
      // the check arrives switched off, and whoever switches it on sees the
      // model; a model that is no longer offered should not cost the rules
      model: isLlmModel(model) ? model : DEFAULT_LLM_MODEL,
      samplePercent: share,
      onFail,
      dailyLimit: limit,
    },
  };
}

function readCheckList(value: unknown, context: Context): Read<Check[]> {
  const parsed = parseChecks(JSON.stringify(value) ?? '', context);
  if (parsed.ok) return { ok: true, value: parsed.checks };
  const { list, checks } = parsed.errors;
  const [first] = Object.entries(checks);
  return {
    ok: false,
    error: list ?? `check ${Number(first[0]) + 1}: ${first[1]}`,
  };
}

/** The suggestions of a language model without their switch, as for the check. */
export type SuggesterSetup = Omit<SuggestSettings, 'enabled'>;

/** Held against the settings form, which is where these are set. */
function readSuggesterSetup(value: unknown): Read<SuggesterSetup | null> {
  if (value === null) return { ok: true, value: null };
  if (!isObject(value)) return { ok: false, error: 'must be an object or null' };
  const form = new FormData();
  for (const name of ['guidance', 'model', 'holdoutPercent', 'dailyLimit'] as const) {
    const given = value[name] === undefined ? NO_SUGGESTER[name] : value[name];
    if (typeof given !== typeof NO_SUGGESTER[name]) {
      return { ok: false, error: `${name} must be a ${typeof NO_SUGGESTER[name]}` };
    }
    // a model that is no longer offered should not cost the rest
    form.set(name, name === 'model' && !isLlmModel(given) ? DEFAULT_LLM_MODEL : String(given));
  }
  const parsed = parseSuggestForm(form, false);
  if (!parsed.ok) {
    const [[name, error]] = Object.entries(parsed.errors);
    return { ok: false, error: `${name}: ${error}` };
  }
  const { enabled: _, ...settings } = parsed.value;
  return { ok: true, value: settings };
}

/** One entry for every `setup` part, or it does not compile. */
const SETTINGS = {
  instructions: likeForm<string>('instructions', ''),
  prelabel: carried<PrelabelConfig | null>({
    usual: null,
    read: (value, { schema }) => {
      if (value !== null && !isObject(value)) {
        return { ok: false, error: 'must be an object or null' };
      }
      const parsed = parsePrelabel(value, schema);
      return parsed.ok
        ? { ok: true, value: parsed.config }
        : { ok: false, error: parsed.errors.join('; ') };
    },
    about: (config) =>
      config &&
      `The rule that suggests answers: ${PRELABEL_RULES[config.rule].title.toLowerCase()}`,
    fit: (value, { schema }) =>
      parsePrelabel(value, schema).ok
        ? { value, left: null }
        : { value: null, left: 'the rule that suggests answers' },
  }),
  checks: carried<Check[]>({
    usual: [],
    read: readCheckList,
    about: (checks) =>
      checks.length > 0
        ? `${plural(checks.length, 'rule check')}: ${checks.map((c) => checkTitle(c.rule).toLowerCase()).join(', ')}`
        : null,
    fit: (value, context) => {
      if (!Array.isArray(value)) return { value: [], left: null };
      const fits = value.filter((check) => readCheckList([check], context).ok);
      const left = value.length - fits.length;
      return { value: fits, left: left > 0 ? plural(left, 'rule check') : null };
    },
  }),
  // null is the standard list of the kind
  errorCategories: carried<ErrorCategory[] | null>({
    usual: null,
    read: (value) => (value === null ? { ok: true, value: null } : readCategoryList(value)),
    about: (list) =>
      list &&
      `A list of its own of what can be wrong: ${plural(list.length, 'category', 'categories')}`,
    // the removed ones are kept for old records, which a new project does not have
    fit: (value) => ({
      value: Array.isArray(value) ? activeCategories(value as ErrorCategory[]) : value,
      left: null,
    }),
  }),
  errorCategoryRequired: carried<boolean>({
    usual: false,
    read: (value) =>
      typeof value === 'boolean'
        ? { ok: true, value }
        : { ok: false, error: 'must be true or false' },
    about: (required) =>
      required ? 'Reviewers have to say what was wrong when they send work back or fix it' : null,
  }),
  modelColumns: carried<ModelColumns | null>({
    usual: null,
    read: (value) => (value === null ? { ok: true, value: null } : readColumns(value)),
    about: (columns) =>
      columns &&
      `The columns that say which model wrote each side, hidden from whoever judges the work: ${columns.a} and ${columns.b}`,
    fit: (value, { schema }) => {
      const read = value === null ? null : readColumns(value);
      return read?.ok && columnsProblem(read.value, schema)
        ? { value: null, left: 'the columns that name the models' }
        : { value, left: null };
    },
  }),
  overlap: likeForm<number>('overlap', 1),
  timeLimitMinutes: likeForm<number>('timeLimitMinutes', 30),
  reviewRequired: likeForm<boolean>('reviewRequired', true),
  reviewSamplePercent: likeForm<number>('reviewSamplePercent', 100),
  disputeWindowDays: likeForm<number>('disputeWindowDays', DEFAULT_DISPUTE_WINDOW_DAYS),
  goldFeedback: likeForm<boolean>('goldFeedback', true),
  queueOrder: inForm<QueueOrder>('IMPORT', (value) =>
    typeof value === 'string' && value !== ''
      ? parseQueueOrder(value)
      : { ok: false, error: 'must be IMPORT or SHUFFLED' },
  ),
  goldEvery: optionalNumber(parseGoldEvery),
  dailyTaskLimit: optionalNumber(parseDailyTaskLimit),
  // stored as a share, set as a percentage
  agreementThreshold: optionalNumber((value) =>
    typeof value === 'number' && !(value > 0 && value <= 1)
      ? { ok: false, error: 'must be a share from 0.01 to 1, or null' }
      : parseAgreementThreshold(value === null ? '' : Math.round(Number(value) * 100)),
  ),
  maxExtraAnnotators: inForm<number>(1, (value) =>
    typeof value === 'number'
      ? parseMaxExtraAnnotators(value)
      : { ok: false, error: 'must be a number' },
  ),
  qualificationRequired: likeForm<boolean>('qualificationRequired', false),
  qualificationPassPercent: likeForm<number>('qualificationPassPercent', 80),
  workLayout: inForm<WorkLayout>('STANDARD', (value) =>
    isWorkLayout(value)
      ? { ok: true, value }
      : { ok: false, error: `must be one of ${WORK_LAYOUTS.join(', ')}` },
  ),
  workLayoutLocked: inForm<boolean>(false, (value) =>
    typeof value === 'boolean'
      ? { ok: true, value }
      : { ok: false, error: 'must be true or false' },
  ),
  // null: the one review every project has
  reviewStages: carried<ReviewStage[] | null>({
    usual: null,
    read: (value) => (value === null ? { ok: true, value: null } : readStageList(value)),
    about: (stages) => stages && `Review stages: ${describeStages(stages)}`,
    // people are never part of a template; managers keep the stage narrower than everyone
    fit: (value) => {
      const names = (s: unknown) => isObject(s) && isObject(s.who) && s.who.kind === 'people';
      if (!Array.isArray(value) || !value.some(names)) return { value, left: null };
      return {
        value: value.map((s) => (names(s) ? { ...s, who: { kind: 'managers' } } : s)),
        left: 'the people named in review stages, where managers review instead',
      };
    },
  }),
  llmCheck: carried<LlmSetup | null>({
    usual: null,
    read: readLlmSetup,
    about: (check) =>
      check && check.rules.length > 0
        ? `${plural(check.rules.length, 'rule')} for the language model check, which stays switched off until you turn it on`
        : null,
  }),
  llmSuggester: carried<SuggesterSetup | null>({
    usual: null,
    read: readSuggesterSetup,
    about: (suggester) =>
      suggester &&
      'The settings for suggestions from a language model, which stay switched off until you turn them on',
    fit: (value, { schema }) =>
      value === null || suggesterFor(schema).ok
        ? { value, left: null }
        : { value: null, left: 'the settings for suggestions from a language model' },
  }),
} satisfies Record<Exclude<SetupPart, 'schema'>, Setting<unknown>>;

type SettingName = keyof typeof SETTINGS;
type ValueOf<S> = S extends Setting<infer T> ? T : never;

/** The setup of a project: what a template holds. */
export type ProjectSetup = { schema: TaskSchema } & {
  [K in SettingName]: ValueOf<(typeof SETTINGS)[K]>;
};

const entries = Object.entries(SETTINGS) as Array<[SettingName, Setting<unknown>]>;

export const SETUP_PARTS = Object.keys(PROJECT_PARTS).filter(
  (part) => PROJECT_PARTS[part as ProjectPart] === 'setup',
) as SetupPart[];

/** What an empty project form gives, apart from the schema. */
export const USUAL_SETUP = Object.fromEntries(
  entries.map(([name, { usual }]) => [name, usual]),
) as Omit<ProjectSetup, 'schema'>;

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The keys of a value that its reader did not keep, because it does not know them. */
function lostKeys(given: unknown, kept: unknown, path: string): string[] {
  if (Array.isArray(given) && Array.isArray(kept)) {
    return given.flatMap((item, i) => lostKeys(item, kept[i], `${path}.${i + 1}`));
  }
  if (!isObject(given) || !isObject(kept)) return [];
  return Object.entries(given).flatMap(([key, value]) =>
    Object.hasOwn(kept, key)
      ? lostKeys(value, kept[key], `${path}.${key}`)
      : [`${path}.${key.slice(0, 60)}`],
  );
}

/** Whether a text in it has a character that the database cannot store. */
export function hasUnstorableText(value: unknown): boolean {
  if (typeof value === 'string') return value.includes('\u0000') || /\p{Surrogate}/u.test(value);
  if (Array.isArray(value)) return value.some(hasUnstorableText);
  return isObject(value) && Object.values(value).some(hasUnstorableText);
}

/** The value of one setting, and what is wrong with it. */
function readPart<T>(
  name: string,
  value: unknown,
  read: Read<T>,
): { value?: T; problems: string[] } {
  if (!read.ok) return { problems: [`${name}: ${read.error}`] };
  if (hasUnstorableText(read.value)) {
    return { problems: [`${name}: has a character that cannot be stored`] };
  }
  const unknown = lostKeys(value, read.value, name);
  return { value: read.value, problems: unknown.map((key) => `${key}: is not known here`) };
}

/**
 * Reads a setup from anywhere: a template file, a stored template or the row
 * of a project. Every setting is held against the rules of its form. What is
 * missing or wrong gets its usual value and, when it is wrong, a line in
 * `problems`; a file with a problem is refused, while a stored template that
 * an older version wrote still opens. Without a schema there is no setup.
 */
export function readSetup(input: unknown): { setup: ProjectSetup | null; problems: string[] } {
  if (!isObject(input)) return { setup: null, problems: ['The settings are not an object'] };
  const problems = Object.keys(input)
    .filter((key) => !(SETUP_PARTS as string[]).includes(key))
    .map(refusedKey);

  const parsed = parseTaskSchema(isObject(input.schema) ? input.schema : null);
  if (!parsed.ok) {
    const errors = isObject(input.schema) ? parsed.errors : ['must be an object'];
    return { setup: null, problems: [...problems, ...errors.map((error) => `schema: ${error}`)] };
  }
  const schema = readPart('schema', input.schema, { ok: true, value: parsed.schema });
  problems.push(...schema.problems);
  if (!schema.value) return { setup: null, problems };

  const context: Context = { schema: schema.value, timeLimitMinutes: 0 };
  const limit = SETTINGS.timeLimitMinutes;
  const minutes = limit.read(input.timeLimitMinutes, context);
  context.timeLimitMinutes = minutes.ok ? minutes.value : limit.usual;

  const values = entries.map(([name, { usual, read }]) => {
    const given = input[name];
    if (given === undefined) return [name, usual];
    const result = readPart(name, given, read(given, context));
    problems.push(...result.problems);
    return [name, result.value === undefined ? usual : result.value];
  });
  return {
    setup: { schema: schema.value, ...Object.fromEntries(values) } as ProjectSetup,
    problems,
  };
}

/** Why a key is no part of a setup, in words that help whoever wrote the file. */
export function refusedKey(key: string): string {
  const shown = key.slice(0, 60);
  const fate = Object.hasOwn(PROJECT_PARTS, key) ? PROJECT_PARTS[key as ProjectPart] : null;
  switch (fate) {
    case 'pay':
    case 'people':
    case 'own':
      return `${shown}: is never part of a template file. Pay, people, dates and budgets are set in each project`;
    case 'sorting':
      return `${shown}: is never part of a template file. Its client and labels are set in each project`;
    case 'schema':
      return `${shown}: is not needed, it follows from the schema`;
    case 'label':
      return `${shown}: belongs at the top of the file, not in the settings`;
    case 'setup':
      return `${shown}: belongs in the settings`;
    case null:
      return `${shown}: is not known here`;
  }
}

/**
 * The setup of a project as it is saved. `parts` are its columns with the
 * settings from its other tables. Rules that do not run in the project are
 * left out, and `left` says which.
 */
export function setupOfProject(parts: Record<SetupPart, unknown>): {
  setup: ProjectSetup;
  left: string[];
} {
  const schema = parseTaskSchema(parts.schema);
  if (!schema.ok) throw new Error(`Stored project schema is invalid: ${schema.errors.join(', ')}`);
  const context = { schema: schema.schema, timeLimitMinutes: Number(parts.timeLimitMinutes) };
  const left: string[] = [];
  const input = Object.fromEntries(
    SETUP_PARTS.map((part) => {
      const fit = part === 'schema' ? undefined : (SETTINGS[part] as Setting<unknown>).fit;
      if (!fit) return [part, parts[part]];
      const fitted = fit(parts[part], context);
      if (fitted.left) left.push(fitted.left);
      return [part, fitted.value];
    }),
  );
  const { setup } = readSetup({ ...input, schema: schema.schema });
  return { setup: setup!, left };
}

// ---------- settings that go along with the project form ----------

export type CarriedPart = {
  [K in SettingName]: (typeof SETTINGS)[K] extends Setting<infer _, 'carried'> ? K : never;
}[SettingName];
export type CarriedSetup = Pick<ProjectSetup, CarriedPart>;

const carriedEntries = entries.filter(([, { via }]) => via === 'carried') as Array<
  [CarriedPart, Setting<unknown>]
>;

/** What goes along with the form of a new project, with a line about each thing. */
export function carriedLines(setup: CarriedSetup): Array<{ part: CarriedPart; text: string }> {
  return carriedEntries.flatMap(([part, { about }]) => {
    const text = about?.(setup[part]);
    return text ? [{ part, text }] : [];
  });
}

export function carriedValues(setup: CarriedSetup): CarriedSetup {
  return Object.fromEntries(carriedEntries.map(([part]) => [part, setup[part]])) as CarriedSetup;
}

/**
 * Reads back what the new project form carries, as untrusted as anything that
 * is posted. Only the parts in `wanted` are taken. The schema and the time
 * limit are the ones in the form, which may have been changed since the
 * template filled it: a rule that no longer fits is left out and named in
 * `left`, because the page has no field to put it right.
 */
export function readCarried(
  text: string,
  wanted: readonly string[],
  context: Context,
): { carried: CarriedSetup; left: string[] } {
  let posted: unknown = null;
  try {
    posted = JSON.parse(text);
  } catch {
    // no template, or not what the page sends: nothing is carried
  }
  const left: string[] = [];
  const values = carriedEntries.map(([part, { usual, read, fit }]) => {
    const given = isObject(posted) && wanted.includes(part) ? posted[part] : undefined;
    if (given === undefined) return [part, usual];
    const fitted = fit ? fit(given, context) : { value: given, left: null };
    if (fitted.left) left.push(fitted.left);
    const result = readPart(part, fitted.value, read(fitted.value, context));
    return [part, result.value === undefined ? usual : result.value];
  });
  return { carried: Object.fromEntries(values) as CarriedSetup, left };
}
