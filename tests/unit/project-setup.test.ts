import { Prisma, type Project } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import {
  carriedLines,
  carriedValues,
  copiedColumns,
  PROJECT_PARTS,
  readCarried,
  readSetup,
  SETUP_PARTS,
  setupOfProject,
  USUAL_SETUP,
  type ProjectSetup,
} from '~/domain/project-setup';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';

const schema = SCHEMA_TEMPLATES.text_classification;

/** A setup in which nothing has its usual value that this kind of task can have. */
const changed: ProjectSetup = {
  schema,
  instructions: '# Read first',
  prelabel: { rule: 'keywords', labels: { positive: ['great'] } },
  checks: [{ id: 'fast', rule: 'too_fast', severity: 'warning', settings: { seconds: 5 } }],
  errorCategories: [{ key: 'tone', label: 'Wrong tone', needsNote: true }],
  errorCategoryRequired: true,
  // only a comparison has them: see `compared`
  modelColumns: null,
  overlap: 3,
  timeLimitMinutes: 12,
  reviewRequired: false,
  reviewSamplePercent: 40,
  reviewStages: [
    { key: 'a1', name: 'First', who: { kind: 'reviewers' }, share: 100, sendBack: 'annotator' },
    { key: 'b2', name: 'Expert', who: { kind: 'managers' }, share: 25, sendBack: 'previous' },
  ],
  disputeWindowDays: 3,
  goldFeedback: false,
  queueOrder: 'SHUFFLED',
  goldEvery: 20,
  dailyTaskLimit: 50,
  agreementThreshold: 0.7,
  maxExtraAnnotators: 2,
  qualificationRequired: true,
  qualificationPassPercent: 90,
  workLayout: 'WIDE',
  workLayoutLocked: true,
  llmCheck: {
    rules: ['The label fits the text'],
    model: 'claude-haiku-5-5',
    samplePercent: 25,
    onFail: 'SPOT_CHECK',
    dailyLimit: 30,
  },
  llmSuggester: {
    guidance: 'Sarcasm is negative',
    model: 'claude-haiku-5-5',
    holdoutPercent: 20,
    dailyLimit: 40,
  },
};

/** The same for a comparison: no rule suggests answers for it, and it can name its models. */
const compared: ProjectSetup = {
  ...changed,
  schema: SCHEMA_TEMPLATES.pairwise,
  prelabel: null,
  modelColumns: { a: 'model_a', b: 'model_b' },
};

describe('the list of what a copy of a project gets', () => {
  it('has a decision for every column and relation of Project, and for nothing else', () => {
    // Fails when somebody adds a setting without saying whether a duplicate
    // and a template take it. Add it to PROJECT_PARTS; `npm run typecheck`
    // then says what else a `setup` part needs.
    const model = Prisma.dmmf.datamodel.models.find((m) => m.name === 'Project')!;
    expect(Object.keys(PROJECT_PARTS).sort()).toEqual(model.fields.map((f) => f.name).sort());
  });

  it('keeps pay, people, dates and budget out of the setup', () => {
    for (const part of ['payMode', 'rateCents', 'members', 'dueDate', 'budgetCents', 'id']) {
      expect(SETUP_PARTS).not.toContain(part);
    }
  });

  it('takes the setup and the pay to a duplicate, and nothing that is the project itself', () => {
    const everyColumn = Object.fromEntries(
      Prisma.dmmf.datamodel.models
        .find((m) => m.name === 'Project')!
        .fields.filter((f) => f.kind !== 'object')
        .map((f) => [f.name, f.name]),
    ) as unknown as Project;
    const copied = Object.keys(copiedColumns(everyColumn));
    expect(copied).toEqual(expect.arrayContaining(['schema', 'kind', 'rateCents', 'checks']));
    for (const own of ['id', 'orgId', 'name', 'status', 'dueDate', 'budgetCents', 'createdAt']) {
      expect(copied).not.toContain(own);
    }
    // more work for the same client; a template is for any
    for (const part of ['clientName', 'ownLabels']) {
      expect(copied).toContain(part);
      expect(SETUP_PARTS).not.toContain(part);
    }
  });
});

const stage = changed.reviewStages![0];

describe('readSetup', () => {
  it('reads back every setting as it was', () => {
    expect(Object.keys(changed).sort()).toEqual([...SETUP_PARTS].sort());
    for (const [name, usual] of Object.entries(USUAL_SETUP)) {
      const part = name as keyof ProjectSetup;
      const setup = part === 'modelColumns' ? compared : changed;
      expect(setup[part], part).not.toEqual(usual);
    }
    for (const setup of [changed, compared]) {
      expect(readSetup(JSON.parse(JSON.stringify(setup)))).toEqual({ setup, problems: [] });
    }
  });

  it('gives what is missing its usual value', () => {
    expect(readSetup({ schema })).toEqual({ setup: { schema, ...USUAL_SETUP }, problems: [] });
  });

  it('holds every setting against the rules of its form, and against its type', () => {
    const wrong: Array<[object, string]> = [
      [{ overlap: 0 }, 'overlap: Annotators per task must be at least 1'],
      [{ overlap: '2' }, 'overlap: must be a number'],
      [{ overlap: null }, 'overlap: must be a number'],
      [{ timeLimitMinutes: 1.5 }, 'timeLimitMinutes: Time limit must be a whole number'],
      [{ reviewRequired: 'no' }, 'reviewRequired: must be true or false'],
      [{ instructions: 5 }, 'instructions: must be a text'],
      [{ instructions: 'x'.repeat(50_001) }, 'instructions: Instructions are too long'],
      [{ queueOrder: '' }, 'queueOrder: must be IMPORT or SHUFFLED'],
      [{ goldEvery: 1 }, 'goldEvery: Gold spacing must be a whole number from 2 to 500, or empty'],
      [{ dailyTaskLimit: '5' }, 'dailyTaskLimit: must be a number or null'],
      [{ agreementThreshold: 70 }, 'agreementThreshold: must be a share from 0.01 to 1, or null'],
      [{ maxExtraAnnotators: 9 }, 'maxExtraAnnotators: Extra annotators must be a whole number'],
      [{ workLayout: 'SIDEWAYS' }, 'workLayout: must be one of STANDARD, FOCUS, SPLIT, WIDE'],
      [{ workLayoutLocked: 1 }, 'workLayoutLocked: must be true or false'],
      [{ prelabel: 'keywords' }, 'prelabel: must be an object or null'],
      [
        { prelabel: { rule: 'keywords', labels: { angry: ['x'] } } },
        'prelabel: Not in the schema: angry',
      ],
      [{ checks: {} }, 'checks: The checks could not be read'],
      [
        { checks: [{ id: 'a', rule: 'nope', severity: 'block', settings: {} }] },
        'checks: check 1: This rule does not exist',
      ],
      [{ errorCategories: [{ label: 'x' }] }, 'errorCategories: every category needs a key'],
      [
        {
          errorCategories: [
            { key: 'a', label: 'x' },
            { key: 'a', label: 'y' },
          ],
        },
        'errorCategories: two categories have the same key',
      ],
      [{ errorCategories: [{ key: 'a', label: '' }] }, 'errorCategories: category 1: Give'],
      [{ errorCategoryRequired: 'yes' }, 'errorCategoryRequired: must be true or false'],
      [{ llmSuggester: { holdoutPercent: 80 } }, 'llmSuggester: holdoutPercent: This must be'],
      [{ llmSuggester: { guidance: 5 } }, 'llmSuggester: guidance must be a string'],
      [{ reviewStages: [] }, 'reviewStages: '],
      [{ reviewStages: [{ ...stage, share: 50 }] }, 'reviewStages: 1.share: the first stage'],
      [{ reviewStages: [stage, stage] }, 'reviewStages: 2.key: is used twice'],
      [
        { reviewStages: [{ ...stage, who: { kind: 'people', userIds: ['u1'] } }] },
        'reviewStages: 1.who: a template cannot name people',
      ],
      [{ llmCheck: { rules: 'x' } }, 'llmCheck: rules must be a list of texts'],
      [{ llmCheck: { rules: [], dailyLimit: 0 } }, 'llmCheck: dailyLimit must be a whole number'],
    ];
    for (const [settings, problem] of wrong) {
      const { setup, problems } = readSetup({ schema, ...settings });
      expect(problems, problem).toHaveLength(1);
      expect(problems[0]).toContain(problem);
      // a stored template still opens, with the usual value in that place
      const [part] = Object.keys(settings) as Array<keyof typeof USUAL_SETUP>;
      expect(setup![part]).toEqual(USUAL_SETUP[part]);
    }
  });

  it('names keys it does not know, however deep, and says why some never belong', () => {
    const { problems } = readSetup({
      schema: { ...schema, colour: 'red' },
      checks: [{ ...changed.checks[0], settings: { seconds: 5, minutes: 1 } }],
      llmCheck: { ...changed.llmCheck, enabled: true },
      rateCents: 8,
      members: ['u1'],
      dueDate: '2027-01-01',
      kind: 'NER',
      name: 'x',
      shoeSize: 4,
      __proto__: null,
    });
    expect(problems).toEqual([
      'rateCents: is never part of a template file. Pay, people, dates and budgets are set in each project',
      'members: is never part of a template file. Pay, people, dates and budgets are set in each project',
      'dueDate: is never part of a template file. Pay, people, dates and budgets are set in each project',
      'kind: is not needed, it follows from the schema',
      'name: belongs at the top of the file, not in the settings',
      'shoeSize: is not known here',
      'schema.colour: is not known here',
      'checks.1.settings.minutes: is not known here',
      'llmCheck.enabled: is not known here',
    ]);
  });

  it('refuses a text the database cannot store', () => {
    expect(readSetup({ schema, instructions: 'a\u0000b' }).problems).toEqual([
      'instructions: has a character that cannot be stored',
    ]);
    const labels = ['good', 'bad \ud800'];
    expect(readSetup({ schema: { ...schema, labels } })).toEqual({
      setup: null,
      problems: ['schema: has a character that cannot be stored'],
    });
    // a pair of surrogates is an ordinary character
    expect(readSetup({ schema, instructions: 'fine 🙂' }).problems).toEqual([]);
  });

  it('has no setup without a schema', () => {
    expect(readSetup({}).setup).toBeNull();
    expect(readSetup({ schema: { kind: 'dance' } }).setup).toBeNull();
    expect(readSetup({ schema: '{"kind":"ner"}' }).problems).toEqual(['schema: must be an object']);
    expect(readSetup([]).setup).toBeNull();
  });

  it('keeps the rules of a language model check whose model is no longer offered', () => {
    const { setup, problems } = readSetup({
      schema,
      llmCheck: { ...changed.llmCheck, model: 'claude-of-old' },
    });
    expect(problems).toEqual([]);
    expect(setup!.llmCheck).toMatchObject({ rules: changed.llmCheck!.rules });
    expect(setup!.llmCheck!.model).not.toBe('claude-of-old');
  });
});

describe('setupOfProject', () => {
  it('leaves out the rules that do not run in the project, and says so', () => {
    const { setup, left } = setupOfProject({
      ...changed,
      prelabel: { rule: 'keywords', labels: { gone: ['x'] } },
      checks: [
        ...changed.checks,
        { id: 'n', rule: 'needs', severity: 'block', settings: { when: 'gone', needs: 'text:x' } },
      ],
    });
    expect(setup).toEqual({ ...changed, prelabel: null });
    expect(left).toEqual(['the rule that suggests answers', '1 rule check']);
  });

  it('names nobody: a review stage of named people becomes one for managers', () => {
    const [first, expert] = changed.reviewStages!;
    const named = { ...expert, who: { kind: 'people', userIds: ['u1'] } };
    const { setup, left } = setupOfProject({ ...changed, reviewStages: [first, named] });
    expect(setup.reviewStages).toEqual([first, expert]);
    expect(left).toEqual(['the people named in review stages, where managers review instead']);
    expect(JSON.stringify(setup)).not.toContain('u1');
  });
});

describe('what goes along with the form of a new project', () => {
  const context = { schema, timeLimitMinutes: 12 };
  const text = JSON.stringify(carriedValues(changed));
  const all = [
    'prelabel',
    'checks',
    'errorCategories',
    'errorCategoryRequired',
    'reviewStages',
    'llmCheck',
    'llmSuggester',
  ];

  it('is described in words, and only when there is something', () => {
    expect(carriedLines(changed).map((line) => line.part)).toEqual(all);
    expect(carriedLines(changed)[1].text).toBe('1 rule check: working time too short');
    expect(carriedLines({ ...USUAL_SETUP })).toEqual([]);
  });

  it('is read back, but only what was left ticked', () => {
    expect(readCarried(text, all, context)).toEqual({ carried: carriedValues(changed), left: [] });
    expect(readCarried(text, ['checks'], context).carried).toEqual({
      ...carriedValues(USUAL_SETUP),
      checks: changed.checks,
    });
  });

  it('takes the columns that name the models along, to a comparison only', () => {
    expect(carriedLines(compared).find((line) => line.part === 'modelColumns')?.text).toBe(
      'The columns that say which model wrote each side, hidden from whoever judges the work: model_a and model_b',
    );
    const posted = JSON.stringify(carriedValues(compared));
    const pairs = SCHEMA_TEMPLATES.pairwise;
    const read = (schema: ProjectSetup['schema']) =>
      readCarried(posted, ['modelColumns'], { schema, timeLimitMinutes: 12 });
    expect(read(pairs).carried.modelColumns).toEqual(compared.modelColumns);
    expect(read(schema)).toMatchObject({
      carried: { modelColumns: null },
      left: ['the columns that name the models'],
    });
    // the task page would show one of them
    expect(read({ ...pairs, promptField: 'Model_A' }).carried.modelColumns).toBeNull();
  });

  it('drops what no longer fits the schema or the time limit in the form', () => {
    const other = { schema: SCHEMA_TEMPLATES.ner, timeLimitMinutes: 12 };
    expect(readCarried(text, all, other).left).toEqual(['the rule that suggests answers']);
    // pictures are not sent, so there is nothing to set up
    const pictures = { schema: SCHEMA_TEMPLATES.bbox, timeLimitMinutes: 12 };
    expect(readCarried(text, all, pictures)).toMatchObject({
      carried: { llmSuggester: null },
      left: expect.arrayContaining(['the settings for suggestions from a language model']),
    });
    const slow = { ...changed.checks[0], settings: { seconds: 60 } };
    const posted = JSON.stringify({ checks: [slow] });
    expect(readCarried(posted, all, { schema, timeLimitMinutes: 1 })).toEqual({
      carried: carriedValues(USUAL_SETUP),
      left: ['1 rule check'],
    });
  });

  it('is nothing when nothing sensible was posted', () => {
    const none = carriedValues(USUAL_SETUP);
    for (const bad of ['', 'nonsense', '[]', '{"checks":"x"}', '{"llmCheck":5}']) {
      expect(readCarried(bad, all, context)).toEqual({ carried: none, left: [] });
    }
  });
});
