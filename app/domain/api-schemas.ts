import { z } from 'zod';

import { MAX_EXTRA_ANNOTATORS } from './adjudication';
import { MAX_DAILY_TASK_LIMIT } from './daily-limit';
import { DATASET_PARTS } from './dataset-versions';
import { DEFAULT_DISPUTE_WINDOW_DAYS } from './disputes';
import { MAX_GOLD_REASON } from './gold';
import { MAX_CHANGE_NOTE } from './instructions';
import { MAX_REVIEW_RATE_CENTS } from './pay-lines';
import { projectFormSchema, type ProjectInput } from './project-form';
import { MAX_BATCH_PRIORITY, MAX_GOLD_EVERY, MIN_GOLD_EVERY } from './queue-order';
import { KIND_TO_ENUM, taskSchema } from './task-schema';
import { WORK_LAYOUTS } from './work-layout';

/**
 * The bodies of the JSON API: what a request may hold and what an answer
 * holds. The routes check requests with these, their answers are typed by
 * them, and the OpenAPI description is made from them (`domain/openapi.ts`),
 * so there is one place to change.
 *
 * Requests are strict: a key that is not known is an error and not ignored,
 * so that a typing mistake does not look like a change that was made.
 */

const id = z.string();
const when = z.iso.datetime();
const count = z.number().int().min(0);
/** a share from 0 to 1, or null when there is nothing to work it out from */
const share = z.number().min(0).max(1).nullable();

export const PROJECT_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED', 'ARCHIVED'] as const;
const kind = z.enum(Object.values(KIND_TO_ENUM));

const storedSchema = taskSchema.meta({
  id: 'TaskSchema',
  description: 'What annotators are asked, as on the settings page under “JSON”.',
});

// ---------- the settings of a project ----------

type Limits = { minValue: number | null; maxValue: number | null };

/** A number of the project form with the limits it has there. The form takes text; JSON has numbers. */
const like = (field: Limits) =>
  z
    .number()
    .int()
    .min(field.minValue ?? 0)
    .max(field.maxValue ?? 2 ** 31 - 1);

const form = projectFormSchema.shape;

const settings = {
  name: form.name,
  description: form.description,
  instructions: form.instructions.describe('Markdown, shown to annotators.'),
  schema: storedSchema,
  overlap: like(form.overlap).describe('Annotators per task.'),
  timeLimitMinutes: like(form.timeLimitMinutes),
  reviewRequired: form.reviewRequired,
  reviewSamplePercent: like(form.reviewSamplePercent).describe('Share of the work to review.'),
  disputeWindowDays: like(form.disputeWindowDays).describe('0 turns disputes off.'),
  goldFeedback: form.goldFeedback.describe(
    'Annotators see the expected answer of a gold task after they hand it in.',
  ),
  queueOrder: z.enum(['IMPORT', 'SHUFFLED']),
  goldEvery: z
    .number()
    .int()
    .min(MIN_GOLD_EVERY)
    .max(MAX_GOLD_EVERY)
    .nullable()
    .describe('About one gold task in this many; null leaves gold where its position puts it.'),
  agreementThreshold: z
    .number()
    .min(0.01)
    .max(1)
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-9, 'Use steps of 0.01')
    .nullable()
    .describe('In steps of 0.01. Tasks whose answers agree less get extra annotators; null: off.'),
  maxExtraAnnotators: z.number().int().min(0).max(MAX_EXTRA_ANNOTATORS),
  dailyTaskLimit: z
    .number()
    .int()
    .min(1)
    .max(MAX_DAILY_TASK_LIMIT)
    .nullable()
    .describe('Tasks one person may hand in per UTC day; null is no limit.'),
  qualificationRequired: form.qualificationRequired,
  qualificationPassPercent: like(form.qualificationPassPercent),
  payMode: form.payMode,
  rateCents: z
    .number()
    .int()
    .min(0)
    .max(2 ** 31 - 1)
    .describe('Cents per accepted task, or per hour of active time.'),
  reviewRateCents: z
    .number()
    .int()
    .min(1)
    .max(MAX_REVIEW_RATE_CENTS)
    .nullable()
    .describe('Cents a reviewer gets per decision; null: reviews are not paid.'),
  workLayout: z.enum(WORK_LAYOUTS),
  workLayoutLocked: z.boolean().describe('Annotators cannot choose another layout.'),
  // a setting that is added to the project form does not compile until it is here
} satisfies Record<keyof ProjectInput, z.ZodType>;

export const projectSettings = z.strictObject(settings).meta({ id: 'ProjectSettings' });

/** The settings of a new project. What is left out is as on an empty “New project” form. */
export const newProject = z
  .strictObject({
    ...settings,
    description: settings.description.default(''),
    instructions: settings.instructions.default(''),
    overlap: settings.overlap.default(1),
    timeLimitMinutes: settings.timeLimitMinutes.default(30),
    reviewRequired: settings.reviewRequired.default(true),
    reviewSamplePercent: settings.reviewSamplePercent.default(100),
    disputeWindowDays: settings.disputeWindowDays.default(DEFAULT_DISPUTE_WINDOW_DAYS),
    goldFeedback: settings.goldFeedback.default(true),
    queueOrder: settings.queueOrder.default('IMPORT'),
    goldEvery: settings.goldEvery.default(null),
    agreementThreshold: settings.agreementThreshold.default(null),
    maxExtraAnnotators: settings.maxExtraAnnotators.default(1),
    dailyTaskLimit: settings.dailyTaskLimit.default(null),
    qualificationRequired: settings.qualificationRequired.default(false),
    qualificationPassPercent: settings.qualificationPassPercent.default(80),
    payMode: settings.payMode.default('PER_TASK'),
    rateCents: settings.rateCents.default(0),
    reviewRateCents: settings.reviewRateCents.default(null),
    workLayout: settings.workLayout.default('STANDARD'),
    workLayoutLocked: settings.workLayoutLocked.default(false),
  })
  .meta({ id: 'NewProject' });

export const settingsPatch = projectSettings
  .partial()
  .extend({
    instructionsNote: z
      .string()
      .trim()
      .max(MAX_CHANGE_NOTE)
      .optional()
      .describe('What changed in the instructions, for the people who read them.'),
    instructionsConfirm: z
      .boolean()
      .optional()
      .describe('Annotators have to confirm the new instructions before their next task.'),
  })
  .meta({ id: 'SettingsChange', description: 'Only what should change; the rest stays.' });

// ---------- answers ----------

const repeated = z
  .boolean()
  .describe('This is the answer to an earlier request with the same Idempotency-Key.');

const project = {
  id,
  name: z.string(),
  description: z.string(),
  kind,
  status: z.enum(PROJECT_STATUSES),
  overlap: z.number().int(),
  createdAt: when,
};
export const projectInList = z.object(project).meta({ id: 'Project' });

export const projectList = z.object({ projects: z.array(projectInList) });

export const projectWithProgress = z.object({
  project: z.object({ ...project, schema: storedSchema }),
  progress: z.object({
    tasks: count,
    complete: count,
    adjudication: count,
    gold: count,
    pendingReview: count,
    activeClaims: count,
    skipped: count,
  }),
});

export const projectMade = z.object({
  project: projectInList,
  settings: projectSettings,
  repeated,
});

export const settingsRead = z.object({ settings: projectSettings });

export const settingsChanged = z.object({
  settings: projectSettings,
  changed: z.array(z.string()).describe('The settings this request changed.'),
  warnings: z
    .array(z.string())
    .describe('What to keep in mind after a change of the schema, as on the settings page.'),
  repeated,
});

export const statusChange = z.strictObject({
  status: z.enum(['ACTIVE', 'PAUSED', 'ARCHIVED']),
});
export const statusChanged = z.object({
  status: z.enum(PROJECT_STATUSES),
  changed: z.boolean().describe('False when the project had that status already.'),
  repeated,
});

const batch = {
  id,
  name: z.string(),
  priority: z.number().int().describe('Higher is handed out first; 0 is normal.'),
  pausedAt: when.nullable().describe('Null while tasks of it are handed out.'),
};

export const batchList = z.object({
  batches: z.array(
    z.object({
      ...batch,
      format: z.string(),
      createdAt: when,
      tasks: count.describe('Regular tasks, without gold tasks and qualification questions.'),
      complete: count,
      adjudication: count,
      gold: count,
      qualification: count,
    }),
  ),
});

// For the scope `read`, so it says no more than an export of the batch does:
// how many gold tasks there are is for `manage`.
export const batchProgress = z.object({
  batch: z.object({
    id,
    name: z.string(),
    tasks: count.describe('Regular tasks, without gold tasks and qualification questions.'),
    complete: count.describe('The batch is done when this is as many as `tasks`.'),
    adjudication: count,
  }),
});

export const batchChange = z
  .strictObject({
    priority: z.number().int().min(-MAX_BATCH_PRIORITY).max(MAX_BATCH_PRIORITY).optional(),
    paused: z.boolean().optional(),
  })
  .refine((change) => Object.keys(change).length > 0, 'Say what to change: priority or paused');

export const batchChanged = z.object({
  batch: z.object(batch),
  changed: z.boolean().describe('False when the batch was like that already.'),
  repeated,
});

const duplicateReport = z
  .object({
    rows: count.describe('Rows in the file.'),
    inProject: count.describe('Rows that are in the project already.'),
    inFile: count.describe('Rows that repeat an earlier row of the file.'),
    leftOut: count,
    complete: z
      .boolean()
      .describe('False while tasks from before are still being prepared: there can be more.'),
    unit: z.enum(['line', 'item']),
    examples: z.array(
      z.object({
        line: count,
        preview: z.string(),
        task: z
          .object({ id, position: z.number().int(), batch: z.string() })
          .optional()
          .describe('The task of the project that shows the same.'),
        sameAsLine: count.optional().describe('Or the earlier row of the file.'),
      }),
    ),
  })
  .meta({ id: 'Duplicates' });

export const batchImported = z.object({
  batch: z
    .object({
      id,
      name: z.string(),
      format: z.string(),
      tasks: count,
      createdAt: when,
    })
    .nullable()
    .describe('Null when every row was there already and `duplicates` is skip.'),
  repeated,
  duplicates: duplicateReport.nullable().describe('Null for qualification questions.'),
});

export const taskList = z.object({
  tasks: z.array(
    z.object({
      id,
      externalId: z.string().nullable(),
      position: z.number().int(),
      status: z.enum(['OPEN', 'ADJUDICATION', 'COMPLETE']),
      consensus: z
        .record(z.string(), z.unknown())
        .nullable()
        .describe('An answer in the form of docs/import-export.md.'),
      agreement: share,
      completedAt: when.nullable(),
      batchId: id,
    }),
  ),
});

// ---------- versions of the dataset ----------

const percent = z.number().int().min(0).max(100);
const part = z.enum(DATASET_PARTS);

const version = {
  number: z.number().int().min(1).describe('From 1 in each project, and never given twice.'),
  name: z.string(),
  note: z.string(),
  state: z.enum(['MAKING', 'READY', 'FAILED']),
  filter: z.string().nullable().describe('In words; null for every finished task.'),
  tasks: count.nullable().describe('Null until it is ready.'),
  takenAt: when.nullable().describe('The moment it shows; null until it is ready.'),
  createdAt: when,
  createdBy: z.string(),
};

export const versionList = z.object({
  versions: z.array(
    z.object({
      ...version,
      missing: count.describe('Tasks that were deleted since and are not in the files.'),
      shares: z
        .object({ train: percent, validation: percent, test: percent })
        .describe('The split in percent, the same in every version of a project.'),
    }),
  ),
});

export const versionRead = z.object({
  version: z.object({
    ...version,
    schema: storedSchema,
    parts: z
      .array(z.object({ part, percent, tasks: count }))
      .nullable()
      .describe('Null until it is ready.'),
    missing: z
      .array(z.object({ id, position: z.number().int(), part }))
      .nullable()
      .describe('The tasks that were deleted since.'),
  }),
});

// ---------- answers for tasks: gold and suggestions ----------

const answer = z
  .union([z.string(), z.record(z.string(), z.unknown())])
  .describe('A full answer, or a short form of it such as "label", "a|b", "A" or "tie".');

const forTask = z
  .strictObject({
    id: z.string().min(1).optional().describe('The task, by its id.'),
    externalId: z.string().min(1).optional().describe('Or by the id it was imported with.'),
    answer,
  })
  .refine(
    (item) => (item.id === undefined) !== (item.externalId === undefined),
    'Name the task by id or by externalId, one of them',
  );

export const MAX_GOLD_ANSWERS = 200;
export const goldAnswers = z.strictObject({
  reason: z
    .string()
    .trim()
    .min(1, 'Say why you are changing these gold tasks')
    .max(MAX_GOLD_REASON)
    .describe('Kept in the history of every task it changes.'),
  answers: z.array(forTask).min(1).max(MAX_GOLD_ANSWERS),
});

export const GOLD_OUTCOMES = ['edited', 'made', 'unchanged'] as const;
export const goldSet = z.object({
  tasks: z.array(
    z.object({
      id,
      externalId: z.string().nullable(),
      outcome: z
        .enum(GOLD_OUTCOMES)
        .describe(
          'edited: a gold task or qualification question has another expected answer. made: a regular task became a gold task. unchanged: that was the expected answer already.',
        ),
      answersToRescore: count.describe(
        'Answers handed in for it before. Their scores stay until somebody presses “Rescore” on the task page.',
      ),
    }),
  ),
  repeated,
});

export const MAX_SUGGESTIONS = 1000;
export const suggestions = z.strictObject({
  suggestions: z.array(forTask).min(1).max(MAX_SUGGESTIONS),
});

export const suggestionsTaken = z.object({
  written: count,
  skipped: z
    .array(z.object({ id, externalId: z.string().nullable(), why: z.string() }))
    .describe('Tasks that somebody was given already. They stay as they were seen.'),
  goldWithout: count.describe(
    'Gold tasks of the batch that have no suggestion yet. Next to tasks with one, annotators could tell them apart.',
  ),
  repeated,
});

export const MAX_UNSUGGESTED = 500;
export const unsuggested = z.object({
  tasks: z.array(
    z.object({
      id,
      externalId: z.string().nullable(),
      data: z.record(z.string(), z.unknown()),
    }),
  ),
  next: z.string().nullable().describe('Give it as `after` for the next tasks; null at the end.'),
});

export const peopleList = z.object({
  people: z.array(
    z.object({
      userId: id,
      name: z.string(),
      role: z.string().nullable().describe('Null for somebody who has left the organisation.'),
      member: z.boolean().describe('On the project now. Others worked on it before.'),
      tags: z.array(z.string()),
      qualifiedAt: when.nullable(),
      numbers: z
        .object({
          submitted: count,
          skipped: count,
          reviewed: count,
          reviewedShare: share,
          approved: count,
          sentBack: count,
          approvalRate: share,
          avgQaScore: z.number().nullable(),
          avgSeconds: count.nullable(),
          tasksPerHour: z.number().min(0).nullable(),
          goldAttempts: count,
          goldAccuracy: share,
          flagged: z.boolean(),
          spotChecks: count,
          spotCheckSendBacks: count,
        })
        .nullable()
        .describe('The columns of the quality page; null for somebody without work here.'),
    }),
  ),
});

const day = z.iso.date();
const limitState = z.enum(['within', 'part', 'past', 'unknown']).nullable();

export const projectNumbers = z.object({
  projects: z.array(
    z.object({
      id,
      name: z.string(),
      status: z.enum(PROJECT_STATUSES),
      client: z.string().nullable(),
      labels: z.array(z.string()),
      tasks: count,
      complete: count,
      answersLast7Days: count.describe('Handed in on the last seven full days.'),
      answersByWeek: z
        .array(count)
        .describe('The same for each of the last eight times seven days, the oldest first.'),
      forecast: z.object({
        kind: z
          .enum(['range', 'done', 'none'])
          .describe('none: there is too little to go by, or nobody can work on it.'),
        earliest: day.nullable(),
        latest: day.nullable().describe('Null with an earliest day: that day or later.'),
      }),
      dueDate: day.nullable(),
      due: limitState.describe(
        'The forecast against the due date: within it, in part, past it, or unknown.',
      ),
      agreement: z.object({
        measure: z.enum(['kappa', 'mean']),
        value: z.number().nullable(),
      }),
      gold: z.object({ accuracy: share, answers: count }),
      waitingForReview: count,
      money: z
        .object({
          soFarCents: z.number().int(),
          budgetCents: count.nullable(),
          budget: limitState,
        })
        .nullable()
        .describe('Null when you may not see payouts.'),
      attention: z.array(z.object({ kind: z.string(), count })),
    }),
  ),
});

// ---------- errors ----------

export const errorBody = z
  .object({
    error: z.string(),
    errors: z
      .array(z.object({ path: z.string(), message: z.string() }))
      .optional()
      .describe('What is wrong with the request, by where it is, such as "answers.3.answer".'),
  })
  .meta({ id: 'Error' });

export const importErrorBody = z
  .object({
    error: z.string(),
    errors: z.array(z.object({ line: count, message: z.string() })).optional(),
    more: count.optional().describe('Problems beyond the listed ones.'),
    unit: z.enum(['line', 'item']).optional(),
    validRows: count.optional(),
    duplicates: duplicateReport.optional().describe('The rows that stopped it.'),
  })
  .meta({ id: 'ImportError' });
