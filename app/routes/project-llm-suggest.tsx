import { data, Form, Link, useNavigation } from 'react-router';

import {
  LlmSuggestFields,
  RUN_STATE_WORDS,
  type SuggestFormValues,
} from '~/components/llm-suggest-form';
import { OffInDemo } from '~/components/demo';
import { Alert, Button, Card } from '~/components/ui';
import {
  parseSuggestForm,
  suggesterFor,
  type SuggestFormErrors,
  type SuggestSettings,
} from '~/domain/llm-suggest';
import { requireUser } from '~/lib/auth.server';
import { llmProvider } from '~/lib/llm.server';
import { projectTitle } from '~/lib/meta';
import {
  saveSuggestSettings,
  suggestBatches,
  suggestSettings,
  suggestUsage,
} from '~/models/llm-suggest.server';
import { projectSchema, requireProject } from '~/models/projects.server';

import type { Route } from './+types/project-llm-suggest';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Suggestions from a language model');
}

function formValues(settings: SuggestSettings): SuggestFormValues {
  return {
    ...settings,
    holdoutPercent: String(settings.holdoutPercent),
    dailyLimit: String(settings.dailyLimit),
  };
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const settings = await suggestSettings(project.id);
  const how = suggesterFor(projectSchema(project));
  return {
    projectId: project.id,
    // whether there is one, never the key
    hasKey: llmProvider() !== null,
    notPossible: how.ok ? null : how.why,
    enabled: settings.enabled,
    dailyLimit: settings.dailyLimit,
    values: formValues(settings),
    usage: await suggestUsage(project.id),
    batches: how.ok ? await suggestBatches(project.id) : [],
  };
}

type Result = {
  errors: SuggestFormErrors;
  /** what was typed, so that nothing is lost when it was not saved */
  values: SuggestFormValues | null;
  message: string | null;
};

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const form = await request.formData();
  const saved = await suggestSettings(project.id);
  const possible = llmProvider() !== null && suggesterFor(projectSchema(project)).ok;
  const parsed = parseSuggestForm(form, possible || saved.enabled);
  if (!parsed.ok) {
    const text = (name: string) => String(form.get(name) ?? '');
    const typed: Result = {
      errors: parsed.errors,
      values: {
        enabled: form.get('enabled') === 'on',
        guidance: text('guidance'),
        model: text('model'),
        holdoutPercent: text('holdoutPercent'),
        dailyLimit: text('dailyLimit'),
      },
      message: null,
    };
    return data(typed, { status: 400 });
  }
  await saveSuggestSettings(project, parsed.value, current.user.id);
  const result: Result = {
    errors: {},
    values: null,
    message: parsed.value.enabled
      ? 'Saved. Nothing is sent until you start a run over a batch.'
      : 'Saved. Runs are off and nothing is sent.',
  };
  return result;
}

const numbers = new Intl.NumberFormat('en-GB');

export default function ProjectLlmSuggest({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, hasKey, notPossible, enabled, dailyLimit, usage, batches } = loaderData;
  const values = actionData?.values ?? loaderData.values;
  const busy = useNavigation().state !== 'idle';
  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/projects/${projectId}/settings`}
          className="text-sm text-indigo-700 hover:underline"
        >
          Back to the settings
        </Link>
        <h2 className="mt-1 text-lg font-semibold">Suggestions from a language model</h2>
      </div>
      {notPossible ? (
        <Alert tone="info">
          A language model cannot suggest answers in this project. {notPossible}
        </Alert>
      ) : (
        !hasKey && (
          <OffInDemo what="model">
            <Alert tone="info">
              This server has no key for the Claude API, so no run can start and nothing is sent.
              Who runs the server sets <code>ANTHROPIC_API_KEY</code>. You can write the settings
              already.
            </Alert>
          </OffInDemo>
        )
      )}
      {actionData?.message && <Alert tone="success">{actionData.message}</Alert>}
      {(!notPossible || enabled) && (
        // min-w-0: a long option of a select must not widen the page
        <div className="grid gap-6 lg:grid-cols-3">
          <Card className="min-w-0 lg:col-span-2">
            <Form method="post" className="space-y-4">
              <LlmSuggestFields
                values={values}
                errors={actionData?.errors}
                mayEnable={hasKey && !notPossible}
              />
              <div className="border-t border-slate-100 pt-4">
                <Button disabled={busy}>Save</Button>
              </div>
            </Form>
          </Card>
          <div className="min-w-0 space-y-6">
            <Card className="space-y-2">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Use</h2>
              <p className="text-sm text-slate-600">
                Runs are {enabled ? 'on' : 'off'}. {numbers.format(usage.today.calls)} of{' '}
                {numbers.format(dailyLimit)} requests used today.
              </p>
              <p className="text-sm text-slate-600">
                Since the start: {numbers.format(usage.total.calls)} requests,{' '}
                {numbers.format(usage.total.inputTokens)} tokens in,{' '}
                {numbers.format(usage.total.outputTokens)} out.
              </p>
            </Card>
            <Card className="space-y-2">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
                Batches
              </h2>
              {batches.length === 0 ? (
                <p className="text-sm text-slate-600">
                  There is no batch with tasks yet. A run is started over a batch after its import.
                </p>
              ) : (
                <>
                  <p className="text-sm text-slate-600">
                    A run covers one batch. You see the estimate first.
                  </p>
                  <ul className="divide-y divide-slate-100 text-sm">
                    {batches.map((b) => (
                      <li key={b.id} className="flex items-baseline justify-between gap-3 py-1.5">
                        <Link
                          to={`/projects/${projectId}/batches/${b.id}/suggestions`}
                          className="min-w-0 break-words text-indigo-700 hover:underline"
                        >
                          {b.name}
                        </Link>
                        <span className="shrink-0 text-slate-600">
                          {b.lastRun ? RUN_STATE_WORDS[b.lastRun] : 'no run yet'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
