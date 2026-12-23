import { useId, useState, type ReactNode } from 'react';
import { Form } from 'react-router';

import { agreementExplained, MAX_EXTRA_ANNOTATORS } from '~/domain/adjudication';
import { MAX_DAILY_TASK_LIMIT } from '~/domain/daily-limit';
import { DEFAULT_DISPUTE_WINDOW_DAYS } from '~/domain/disputes';
import { renderMarkdown } from '~/domain/markdown';
import { MAX_GOLD_EVERY, MIN_GOLD_EVERY, QUEUE_ORDERS } from '~/domain/queue-order';
import { ALWAYS_REVIEW_FIRST } from '~/domain/review-sampling';
import type { SchemaUsage } from '~/domain/schema-diff';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';
import type { WorkLayout } from '~/domain/work-layout';

import { InstructionChangeFields } from './instructions/change-fields';
import type { PreviewTask } from './builder/preview';
import { ProjectFormId } from './builder/fields';
import { TaskBuilder } from './builder/task-builder';
import { useTaskBuilder, type TaskBuilderState } from './builder/use-task-builder';
import { MarkdownBody } from './markdown';
import { ReviewPayFields } from './review-pay-fields';

import { Alert, Button, Field, Input } from './ui';
import { WorkLayoutFields } from './work-layout-fields';

export type ProjectFormDefaults = {
  name: string;
  description: string;
  instructions: string;
  schema: string;
  overlap: number;
  timeLimitMinutes: number;
  reviewRequired: boolean;
  reviewSamplePercent: number;
  disputeWindowDays: number;
  goldFeedback: boolean;
  queueOrder: 'IMPORT' | 'SHUFFLED';
  goldEvery: number | null;
  /** in percent; null is off */
  agreementThreshold: number | null;
  maxExtraAnnotators: number;
  dailyTaskLimit: number | null;
  qualificationRequired: boolean;
  qualificationPassPercent: number;
  payMode: 'PER_TASK' | 'HOURLY';
  rate: string;
  /** empty when reviews are not paid */
  reviewRate: string;
  workLayout: WorkLayout;
  workLayoutLocked: boolean;
};

export const EMPTY_PROJECT: ProjectFormDefaults = {
  name: '',
  description: '',
  instructions: '',
  schema: JSON.stringify(SCHEMA_TEMPLATES.text_classification, null, 2),
  overlap: 1,
  timeLimitMinutes: 30,
  reviewRequired: true,
  reviewSamplePercent: 100,
  disputeWindowDays: DEFAULT_DISPUTE_WINDOW_DAYS,
  goldFeedback: true,
  queueOrder: 'IMPORT',
  goldEvery: null,
  agreementThreshold: null,
  maxExtraAnnotators: 1,
  dailyTaskLimit: null,
  qualificationRequired: false,
  qualificationPassPercent: 80,
  payMode: 'PER_TASK',
  rate: '0.00',
  reviewRate: '',
  workLayout: 'STANDARD',
  workLayoutLocked: false,
};

const textareaClass =
  'block w-full rounded-md border-0 px-3 py-2 font-mono text-sm shadow-sm ring-1 ring-slate-300 focus:ring-2 focus:ring-indigo-600';

type ProjectFormProps = {
  defaults: ProjectFormDefaults;
  /** What stored work uses from the saved schema. Only an existing project has it. */
  usage?: SchemaUsage;
  errors?: Record<string, string>;
  submitLabel: string;
  allowTemplates: boolean;
  /** Tasks of the project that the builder's preview can be tried on. */
  tasks?: PreviewTask[];
  /** more of the form, shown before its button: what a template brings along */
  extras?: ReactNode;
};

/**
 * The project's name, the task builder and the settings. The builder stands
 * outside the `<form>` (see `TaskBuilder`), so the name and the description
 * above it say with `form` which form they belong to.
 */
export function ProjectForm({ allowTemplates, tasks, usage, ...props }: ProjectFormProps) {
  const { defaults, errors } = props;
  const formId = useId();
  const builder = useTaskBuilder(defaults.schema, usage);
  return (
    <div className="space-y-6">
      {errors?._form && <Alert>{errors._form}</Alert>}
      <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
        <Field label="Name" htmlFor="name" error={errors?.name}>
          <Input id="name" name="name" form={formId} defaultValue={defaults.name} required />
        </Field>
        <Field label="Short description" htmlFor="description" error={errors?.description}>
          <Input
            id="description"
            name="description"
            form={formId}
            defaultValue={defaults.description}
          />
        </Field>
      </div>
      <ProjectFormId value={formId}>
        <TaskBuilder builder={builder} errors={errors} pickKind={allowTemplates} tasks={tasks} />
      </ProjectFormId>
      <ProjectSettingsFields
        {...props}
        formId={formId}
        builder={builder}
        // a new project has no earlier text that people could have read
        saved={usage ? defaults.instructions : null}
      />
    </div>
  );
}

function ProjectSettingsFields({
  defaults,
  errors,
  submitLabel,
  extras,
  formId,
  builder,
  saved,
}: Pick<ProjectFormProps, 'defaults' | 'errors' | 'submitLabel' | 'extras'> & {
  formId: string;
  builder: TaskBuilderState;
  /** the instructions as they are saved; null for a new project */
  saved: string | null;
}) {
  const [instructions, setInstructions] = useState(defaults.instructions);
  const { checked, text } = builder;

  return (
    <Form method="post" id={formId} className="max-w-3xl space-y-6">
      <input type="hidden" name="schema" value={text} />
      <Field
        label="Instructions for annotators"
        htmlFor="instructions"
        error={errors?.instructions}
        hint="Markdown is supported: headings, lists, links, emphasis and code."
      >
        <div className="grid gap-3 lg:grid-cols-2">
          <textarea
            id="instructions"
            name="instructions"
            rows={14}
            className={textareaClass}
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
          />
          <div className="max-h-80 overflow-y-auto rounded-md bg-white p-3 ring-1 ring-slate-200">
            <div className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-500">
              Preview
            </div>
            {instructions.trim() ? (
              <MarkdownBody html={renderMarkdown(instructions)} />
            ) : (
              <p className="text-sm text-slate-500">Nothing to preview yet.</p>
            )}
          </div>
        </div>
      </Field>
      <InstructionChangeFields saved={saved} text={instructions} />

      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Annotators per task"
          htmlFor="overlap"
          error={errors?.overlap}
          hint="How many people label each task independently."
        >
          <Input
            id="overlap"
            name="overlap"
            type="number"
            min={1}
            max={10}
            defaultValue={defaults.overlap}
          />
        </Field>
        <Field
          label="Time limit (minutes)"
          htmlFor="timeLimitMinutes"
          error={errors?.timeLimitMinutes}
          hint="Claims older than this go back to the queue."
        >
          <Input
            id="timeLimitMinutes"
            name="timeLimitMinutes"
            type="number"
            min={1}
            max={480}
            defaultValue={defaults.timeLimitMinutes}
          />
        </Field>
      </div>

      <fieldset className="grid gap-4 rounded-md p-4 ring-1 ring-slate-200 sm:grid-cols-2">
        <legend className="px-1 text-sm font-medium text-slate-700">Review</legend>
        <label className="flex items-center gap-2 self-center text-sm text-slate-700">
          <input type="checkbox" name="reviewRequired" defaultChecked={defaults.reviewRequired} />
          Submissions are reviewed before they count
        </label>
        <Field
          label="Share to review (%)"
          htmlFor="reviewSamplePercent"
          error={errors?.reviewSamplePercent}
          hint={`100 reviews everything. Below that the rest is accepted unseen, except each annotator's first ${ALWAYS_REVIEW_FIRST} submissions and all work of annotators flagged for low gold accuracy.`}
        >
          <Input
            id="reviewSamplePercent"
            name="reviewSamplePercent"
            type="number"
            min={0}
            max={100}
            required
            defaultValue={defaults.reviewSamplePercent}
          />
        </Field>
        <Field
          label="Dispute window (days)"
          htmlFor="disputeWindowDays"
          error={errors?.disputeWindowDays}
          hint="How long after a review the annotator can dispute it. 0 turns disputes off."
        >
          <Input
            id="disputeWindowDays"
            name="disputeWindowDays"
            type="number"
            min={0}
            max={90}
            required
            defaultValue={defaults.disputeWindowDays}
          />
        </Field>
        <label className="flex items-center gap-2 self-center text-sm text-slate-700">
          <input type="checkbox" name="goldFeedback" defaultChecked={defaults.goldFeedback} />
          After submitting a gold task, annotators see their score and the expected answer
        </label>
      </fieldset>

      <fieldset className="grid gap-4 rounded-md p-4 ring-1 ring-slate-200 sm:grid-cols-2">
        <legend className="px-1 text-sm font-medium text-slate-700">Queue</legend>
        <Field
          label="Task order inside a batch"
          htmlFor="queueOrder"
          error={errors?.queueOrder}
          hint="Batches are handed out by their priority, then in import order. Shuffled gives every annotator an order of their own, which stays the same for them."
        >
          <select
            id="queueOrder"
            name="queueOrder"
            defaultValue={defaults.queueOrder}
            className="block w-full rounded-md border-0 px-3 py-2 text-sm ring-1 ring-slate-300"
          >
            {(Object.keys(QUEUE_ORDERS) as Array<keyof typeof QUEUE_ORDERS>).map((order) => (
              <option key={order} value={order}>
                {QUEUE_ORDERS[order]}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label="Gold spacing"
          htmlFor="goldEvery"
          error={errors?.goldEvery}
          hint="About one gold task in every this many tasks, at uneven intervals and never first in a session. Empty leaves gold tasks where their position puts them."
        >
          <Input
            id="goldEvery"
            name="goldEvery"
            type="number"
            min={MIN_GOLD_EVERY}
            max={MAX_GOLD_EVERY}
            placeholder="off"
            defaultValue={defaults.goldEvery ?? ''}
          />
        </Field>
        <Field
          label="Daily limit per annotator"
          htmlFor="dailyTaskLimit"
          error={errors?.dailyTaskLimit}
          hint="How many tasks one person may hand in here per day, counted from midnight UTC. A claim they still hold counts too; skips do not. Empty is no limit."
        >
          <Input
            id="dailyTaskLimit"
            name="dailyTaskLimit"
            type="number"
            min={1}
            max={MAX_DAILY_TASK_LIMIT}
            placeholder="no limit"
            defaultValue={defaults.dailyTaskLimit ?? ''}
          />
        </Field>
      </fieldset>

      <fieldset className="grid gap-4 rounded-md p-4 ring-1 ring-slate-200 sm:grid-cols-2">
        <legend className="px-1 text-sm font-medium text-slate-700">Low agreement</legend>
        <Field
          label="Agreement threshold (%)"
          htmlFor="agreementThreshold"
          error={errors?.agreementThreshold}
          hint={`A task whose accepted answers agree less than this gets extra annotators, then goes to adjudication. Empty: every task completes once it has its answers. ${agreementExplained(checked.ok ? checked.schema : null)} Tasks that are complete already stay complete.`}
        >
          <Input
            id="agreementThreshold"
            name="agreementThreshold"
            type="number"
            min={1}
            max={100}
            placeholder="off"
            defaultValue={defaults.agreementThreshold ?? ''}
          />
        </Field>
        <Field
          label="Extra annotators"
          htmlFor="maxExtraAnnotators"
          error={errors?.maxExtraAnnotators}
          hint="How many more annotators a task under the threshold gets, one at a time, before a reviewer settles it. 0 sends it to adjudication straight away."
        >
          <Input
            id="maxExtraAnnotators"
            name="maxExtraAnnotators"
            type="number"
            min={0}
            max={MAX_EXTRA_ANNOTATORS}
            defaultValue={defaults.maxExtraAnnotators}
          />
        </Field>
      </fieldset>

      <fieldset className="grid gap-4 rounded-md p-4 ring-1 ring-slate-200 sm:grid-cols-2">
        <legend className="px-1 text-sm font-medium text-slate-700">Qualification</legend>
        <label className="flex items-center gap-2 self-center text-sm text-slate-700">
          <input
            type="checkbox"
            name="qualificationRequired"
            defaultChecked={defaults.qualificationRequired}
          />
          Annotators must pass a test before they can work
        </label>
        <Field
          label="Pass mark (%)"
          htmlFor="qualificationPassPercent"
          error={errors?.qualificationPassPercent}
          hint="Import test questions as a batch marked as a qualification test."
        >
          <Input
            id="qualificationPassPercent"
            name="qualificationPassPercent"
            type="number"
            min={1}
            max={100}
            defaultValue={defaults.qualificationPassPercent}
          />
        </Field>
      </fieldset>

      <fieldset className="grid gap-4 rounded-md p-4 ring-1 ring-slate-200 sm:grid-cols-2">
        <legend className="px-1 text-sm font-medium text-slate-700">Pay</legend>
        <Field label="Pay by" htmlFor="payMode">
          <select
            id="payMode"
            name="payMode"
            defaultValue={defaults.payMode}
            className="block w-full rounded-md border-0 px-3 py-2 text-sm ring-1 ring-slate-300"
          >
            <option value="PER_TASK">Accepted task</option>
            <option value="HOURLY">Hour of active work</option>
          </select>
        </Field>
        <Field label="Rate (USD)" htmlFor="rate" error={errors?.rate}>
          <Input id="rate" name="rate" inputMode="decimal" defaultValue={defaults.rate} />
        </Field>
      </fieldset>

      <ReviewPayFields rate={defaults.reviewRate} error={errors?.reviewRate} />

      <WorkLayoutFields
        layout={defaults.workLayout}
        locked={defaults.workLayoutLocked}
        error={errors?.workLayout}
      />

      {extras}

      <div className="flex justify-end">
        <Button type="submit">{submitLabel}</Button>
      </div>
    </Form>
  );
}
