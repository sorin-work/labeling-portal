import { Link } from 'react-router';

import {
  LLM_MODELS,
  MAX_LLM_DAILY_LIMIT,
  MAX_RULE_LENGTH,
  MAX_RULES,
  type CheckFormErrors,
} from '~/domain/llm-check';

import { Field, Input } from './ui';

/** What the form shows: the saved settings, or what was typed and not saved. */
export type CheckFormValues = {
  enabled: boolean;
  rules: string;
  model: string;
  samplePercent: string;
  onFail: string;
  dailyLimit: string;
};

/** The way in from the project settings. */
export function LlmCheckLink({ projectId }: { projectId: string }) {
  return (
    <div className="space-y-2 border-t border-slate-100 pt-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
        Language model check
      </h2>
      <p className="text-sm text-slate-600">
        Rules in plain words that a language model holds every submission against, as a hint for
        reviewers.
      </p>
      <Link
        to={`/projects/${projectId}/llm-check`}
        className="text-sm font-medium text-indigo-700 hover:underline"
      >
        Open the rule check
      </Link>
    </div>
  );
}

const selectStyle =
  'block w-full rounded-md border-0 px-3 py-2 text-sm shadow-sm ring-1 ring-slate-300';

/** The fields of the check: the switch with what it sends, the rules, and how they are used. */
export function LlmCheckFields({
  values,
  errors = {},
  hasKey,
  isImage,
}: {
  values: CheckFormValues;
  errors?: CheckFormErrors;
  hasKey: boolean;
  isImage: boolean;
}) {
  return (
    <fieldset className="space-y-4">
      <legend className="sr-only">Language model check</legend>
      <div className="space-y-2 rounded-md bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-200">
        <p id="llm-sends">
          While this is on, <strong>the task and the answer are sent to an outside service</strong>,
          the Claude API of Anthropic, together with the instructions, the labels and your rules. So
          is everything a “Try it” runs over. Names and email addresses of annotators are not sent
          {isImage ? ', nor is the picture or its address' : ''}. Text inside a task is sent as it
          is, whatever it contains.
        </p>
        <label className="flex items-start gap-2 font-medium">
          <input
            type="checkbox"
            name="enabled"
            defaultChecked={values.enabled}
            disabled={!hasKey && !values.enabled}
            aria-describedby="llm-sends"
            className="mt-1"
          />
          Check submissions of this project
        </label>
        {errors.enabled && (
          <p className="text-xs text-rose-700" role="alert">
            {errors.enabled}
          </p>
        )}
      </div>
      <Field
        label="Rules"
        htmlFor="llm-rules"
        error={errors.rules}
        hint={`One per line, at most ${MAX_RULES}, each under ${MAX_RULE_LENGTH} characters. Say what must hold, for example “Every person named in the text is marked”.`}
      >
        <textarea
          id="llm-rules"
          name="rules"
          rows={6}
          defaultValue={values.rules}
          className="block w-full rounded-md px-3 py-2 text-sm ring-1 ring-slate-300"
        />
      </Field>
      {isImage && (
        <p className="text-sm text-slate-600">
          The model does not see the picture. Only rules about the labels, the boxes and the other
          columns can be decided; for the rest it answers “could not tell”.
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Model" htmlFor="llm-model" error={errors.model}>
          <select id="llm-model" name="model" defaultValue={values.model} className={selectStyle}>
            {LLM_MODELS.map((model) => (
              <option key={model.id} value={model.id}>
                {model.label}: {model.hint}
              </option>
            ))}
          </select>
        </Field>
        <Field label="When a rule fails" htmlFor="llm-on-fail">
          <select
            id="llm-on-fail"
            name="onFail"
            defaultValue={values.onFail}
            className={selectStyle}
          >
            <option value="SHOW">Only show it to reviewers</option>
            <option value="SPOT_CHECK">Also list work accepted unseen for a spot check</option>
          </select>
        </Field>
        <Field
          label="Share of submissions to check (%)"
          htmlFor="llm-share"
          error={errors.samplePercent}
          hint="Drawn when work is handed in. Gold and test questions are never checked."
        >
          <Input
            id="llm-share"
            name="samplePercent"
            type="number"
            min={1}
            max={100}
            defaultValue={values.samplePercent}
          />
        </Field>
        <Field
          label="Calls per day at most"
          htmlFor="llm-limit"
          error={errors.dailyLimit}
          hint="Tries and repeats count too. The day ends at midnight UTC; what is over the limit is not checked later."
        >
          <Input
            id="llm-limit"
            name="dailyLimit"
            type="number"
            min={1}
            max={MAX_LLM_DAILY_LIMIT}
            defaultValue={values.dailyLimit}
          />
        </Field>
      </div>
      <p className="text-sm text-slate-600">
        A verdict never approves work, sends it back or changes pay. Reviewers and managers see it
        with its reason, annotators do not.
      </p>
    </fieldset>
  );
}
