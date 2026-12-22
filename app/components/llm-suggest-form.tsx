import { Link } from 'react-router';

import { LLM_MODELS, MAX_LLM_DAILY_LIMIT } from '~/domain/llm-check';
import { MAX_GUIDANCE, MAX_HOLDOUT, type SuggestFormErrors } from '~/domain/llm-suggest';

import { Field, Input } from './ui';

/** What the form shows: the saved settings, or what was typed and not saved. */
export type SuggestFormValues = {
  enabled: boolean;
  guidance: string;
  model: string;
  holdoutPercent: string;
  dailyLimit: string;
};

/** The way in from the project settings. */
export function LlmSuggestLink({ projectId }: { projectId: string }) {
  return (
    <div className="space-y-2 border-t border-slate-100 pt-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
        Suggestions from a language model
      </h2>
      <p className="text-sm text-slate-600">
        A language model reads the tasks of a batch and suggests an answer for each, after you have
        seen what it will use.
      </p>
      <Link
        to={`/projects/${projectId}/llm-suggestions`}
        className="text-sm font-medium text-indigo-700 hover:underline"
      >
        Open the model&apos;s suggestions
      </Link>
    </div>
  );
}

export const RUN_STATE_WORDS = {
  RUNNING: 'running',
  STOPPED: 'stopped',
  DONE: 'done',
  FAILED: 'failed',
} as const;

/** The batch page's line about the model, with the way to its runs. */
export function LlmBatchLine({
  projectId,
  batchId,
  model,
}: {
  projectId: string;
  batchId: string;
  model: {
    state: keyof typeof RUN_STATE_WORDS | null;
    note: string | null;
    goldStandsOut: number;
  } | null;
}) {
  if (!model) return null;
  const n = model.goldStandsOut;
  return (
    <div className="mb-4 space-y-2 rounded-lg bg-white px-4 py-3 text-sm shadow-sm ring-1 ring-slate-200">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium">Language model:</span>
        <span className="text-slate-600">
          {model.state === null
            ? 'it has not run over this batch.'
            : `its last run is ${RUN_STATE_WORDS[model.state]}.${model.note ? ` ${model.note}` : ''}`}
        </span>
        <Link
          to={`/projects/${projectId}/batches/${batchId}/suggestions`}
          className="font-medium text-indigo-700 hover:underline sm:ml-auto"
        >
          {model.state === null ? 'Prepare a run' : 'Open the run'}
        </Link>
      </p>
      {n > 0 && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-900 ring-1 ring-amber-200">
          {n === 1 ? 'One gold task has' : `${n} gold tasks have`} no suggestion here, while the
          model was asked about the other tasks. Annotators could tell {n === 1 ? 'it' : 'them'}{' '}
          apart. Run the model over the batch again if nobody was handed {n === 1 ? 'it' : 'them'}{' '}
          yet, or retire {n === 1 ? 'it' : 'them'}.
        </p>
      )}
    </div>
  );
}

/** The fields of the suggestions: the switch with what it sends, what the model is told, the limits. */
export function LlmSuggestFields({
  values,
  errors = {},
  mayEnable,
}: {
  values: SuggestFormValues;
  errors?: SuggestFormErrors;
  mayEnable: boolean;
}) {
  return (
    <fieldset className="space-y-4">
      <legend className="sr-only">Suggestions from a language model</legend>
      <div className="space-y-2 rounded-md bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-200">
        <p id="suggest-sends">
          When you start a run,{' '}
          <strong>the tasks of that batch are sent to an outside service</strong>, the Claude API of
          Anthropic, together with the instructions, the labels and what you write below. Not sent
          are names and email addresses of annotators, answers, which tasks are gold and what their
          answer is, and pictures or their addresses. Text inside a task is sent as it is, whatever
          it contains. Nothing is sent until you start a run.
        </p>
        <label className="flex items-start gap-2 font-medium">
          <input
            type="checkbox"
            name="enabled"
            defaultChecked={values.enabled}
            disabled={!mayEnable && !values.enabled}
            aria-describedby="suggest-sends"
            className="mt-1"
          />
          Allow runs in this project
        </label>
        {errors.enabled && (
          <p className="text-xs text-rose-700" role="alert">
            {errors.enabled}
          </p>
        )}
      </div>
      <Field
        label="What the model should know"
        htmlFor="suggest-guidance"
        error={errors.guidance}
        hint={`Optional, under ${MAX_GUIDANCE.toLocaleString('en-US')} characters. It reads the annotators' instructions already. Add what a newcomer gets wrong, for example “Irony counts as negative”.`}
      >
        <textarea
          id="suggest-guidance"
          name="guidance"
          rows={6}
          defaultValue={values.guidance}
          className="block w-full rounded-md px-3 py-2 text-sm ring-1 ring-slate-300"
        />
      </Field>
      <Field label="Model" htmlFor="suggest-model" error={errors.model}>
        <select
          id="suggest-model"
          name="model"
          defaultValue={values.model}
          className="block w-full rounded-md border-0 px-3 py-2 text-sm shadow-sm ring-1 ring-slate-300"
        >
          {LLM_MODELS.map((model) => (
            <option key={model.id} value={model.id}>
              {model.label}: {model.hint}
            </option>
          ))}
        </select>
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Tasks without a suggestion (%)"
          htmlFor="suggest-holdout"
          error={errors.holdoutPercent}
          hint="People agree with a suggestion too easily. This share gets none on purpose, and the quality page compares the two groups. Annotators are not told. With 0 there is nothing to compare."
        >
          <Input
            id="suggest-holdout"
            name="holdoutPercent"
            type="number"
            min={0}
            max={MAX_HOLDOUT}
            defaultValue={values.holdoutPercent}
          />
        </Field>
        <Field
          label="Requests per day at most"
          htmlFor="suggest-limit"
          error={errors.dailyLimit}
          hint="For all runs of the project together, apart from the language model check. A run that reaches it stops, and you can let it go on the next day. The day ends at midnight UTC."
        >
          <Input
            id="suggest-limit"
            name="dailyLimit"
            type="number"
            min={1}
            max={MAX_LLM_DAILY_LIMIT}
            defaultValue={values.dailyLimit}
          />
        </Field>
      </div>
      <p className="text-sm text-slate-600">
        A suggestion is never an answer: a person takes it or not, and hands in their own. The
        guidance, the model and the share count from the next run on; the switch and the daily limit
        count at once.
      </p>
    </fieldset>
  );
}
