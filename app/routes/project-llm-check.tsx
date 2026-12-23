import { useEffect } from 'react';
import { data, Form, Link, useNavigation, useRevalidator } from 'react-router';

import { OffInDemo } from '~/components/demo';
import { LlmCheckFields, type CheckFormValues } from '~/components/llm-check-form';
import { LlmTrialResults } from '~/components/llm-trial';
import { Alert, Button, Card } from '~/components/ui';
import {
  parseCheckForm,
  TRIAL_SIZE,
  type CheckFormErrors,
  type CheckSettings,
} from '~/domain/llm-check';
import { imageFields } from '~/domain/task-schema';
import { requireUser } from '~/lib/auth.server';
import { wakeJobs } from '~/lib/jobs.server';
import { llmProvider } from '~/lib/llm.server';
import { projectTitle } from '~/lib/meta';
import {
  checkSettings,
  checkUsage,
  saveCheckSettings,
  startTrial,
  trialView,
  type StartTrialResult,
} from '~/models/llm-check.server';
import { projectSchema, requireProject } from '~/models/projects.server';

import type { Route } from './+types/project-llm-check';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Language model check');
}

function formValues(settings: CheckSettings): CheckFormValues {
  return {
    enabled: settings.enabled,
    rules: settings.rules.join('\n'),
    model: settings.model,
    samplePercent: String(settings.samplePercent),
    onFail: settings.onFail,
    dailyLimit: String(settings.dailyLimit),
  };
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const settings = await checkSettings(project.id);
  return {
    projectId: project.id,
    // whether there is one, never the key
    hasKey: llmProvider() !== null,
    isImage: imageFields(projectSchema(project)).length > 0,
    enabled: settings.enabled,
    dailyLimit: settings.dailyLimit,
    values: formValues(settings),
    usage: await checkUsage(project.id),
    trial: await trialView(project),
  };
}

const TRIAL_REFUSED: Record<Extract<StartTrialResult, { ok: false }>['error'], string> = {
  no_key: 'This server has no key for the service, so nothing can be tried.',
  no_rules: 'Write at least one rule to try.',
  running: 'The last try is still running. Wait until it is done.',
  nothing:
    'No submission has been reviewed in this project yet, so there is nothing to compare with.',
};

type Result = {
  errors: CheckFormErrors;
  /** what was typed, so that nothing is lost when it was not saved */
  values: CheckFormValues | null;
  message: string | null;
  problem: string | null;
};

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const form = await request.formData();
  const saved = await checkSettings(project.id);
  const text = (name: string) => String(form.get(name) ?? '');
  const result: Result = {
    errors: {},
    values: {
      enabled: form.get('enabled') === 'on',
      rules: text('rules'),
      model: text('model'),
      samplePercent: text('samplePercent'),
      onFail: text('onFail'),
      dailyLimit: text('dailyLimit'),
    },
    message: null,
    problem: null,
  };
  const trying = form.get('intent') === 'try';
  // a try sends what it says it sends, whatever the switch in the form says
  if (trying) form.delete('enabled');
  const parsed = parseCheckForm(form, llmProvider() !== null || saved.enabled);
  if (!parsed.ok) return data({ ...result, errors: parsed.errors }, { status: 400 });

  if (trying) {
    const started = await startTrial(project, parsed.value, current.user.id);
    if (!started.ok) {
      return data({ ...result, problem: TRIAL_REFUSED[started.error] }, { status: 409 });
    }
    wakeJobs();
    return {
      ...result,
      message: `Trying the rules on ${started.size} reviewed submission${started.size === 1 ? '' : 's'}. The settings were not saved.`,
    };
  }
  await saveCheckSettings(project, parsed.value, current.user.id);
  return {
    ...result,
    values: null,
    message: parsed.value.enabled
      ? 'Saved. Submissions handed in from now on are checked.'
      : 'Saved. The check is off and nothing is sent.',
  };
}

const numbers = new Intl.NumberFormat('en-GB');
const REFRESH_MS = 3000;

export default function ProjectLlmCheck({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, hasKey, isImage, enabled, dailyLimit, usage, trial } = loaderData;
  const values = actionData?.values ?? loaderData.values;
  const busy = useNavigation().state !== 'idle';
  const running = trial?.running ?? false;

  const { revalidate } = useRevalidator();
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => void revalidate(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [running, revalidate]);

  const periods = [
    { name: 'Today', ...usage.today },
    { name: 'Last 30 days', ...usage.thirtyDays },
    { name: 'Since the start', ...usage.total },
  ];
  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/projects/${projectId}/settings`}
          className="text-sm text-indigo-700 hover:underline"
        >
          Back to the settings
        </Link>
        <h2 className="mt-1 text-lg font-semibold">Language model check</h2>
      </div>
      <OffInDemo what="model">
        {!hasKey && (
          <Alert tone="info">
            This server has no key for the Claude API, so nothing is checked and nothing is sent.
            Who runs the server sets <code>ANTHROPIC_API_KEY</code>. You can write the rules
            already.
          </Alert>
        )}
      </OffInDemo>
      {actionData?.message && <Alert tone="success">{actionData.message}</Alert>}
      {actionData?.problem && <Alert>{actionData.problem}</Alert>}
      {/* min-w-0: a long option of a select must not widen the page */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="min-w-0 lg:col-span-2">
          <Form method="post" className="space-y-4">
            <LlmCheckFields
              values={values}
              errors={actionData?.errors}
              hasKey={hasKey}
              isImage={isImage}
            />
            <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
              <Button name="intent" value="save" disabled={busy}>
                Save
              </Button>
              <Button
                name="intent"
                value="try"
                variant="secondary"
                disabled={busy || running || !hasKey}
                aria-describedby="llm-try-hint"
              >
                Try it on reviewed work
              </Button>
            </div>
            <p id="llm-try-hint" className="text-sm text-slate-600">
              “Try it” sends up to {TRIAL_SIZE} of the last submissions a reviewer decided on to the
              service with the rules as they stand above, saved or not, and shows the verdicts
              beside the reviewers&apos; decisions. It changes nothing on the work.
            </p>
          </Form>
        </Card>
        <Card className="h-fit min-w-0 space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Use</h2>
          <p className="text-sm text-slate-600">
            The check is {enabled ? 'on' : 'off'}. {numbers.format(usage.today.calls)} of{' '}
            {numbers.format(dailyLimit)} calls used today.
          </p>
          <table className="w-full text-sm">
            <caption className="sr-only">Calls and tokens</caption>
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th scope="col" className="py-1 font-medium">
                  Period
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  Calls
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  Tokens in
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  Tokens out
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {periods.map((p) => (
                <tr key={p.name}>
                  <th scope="row" className="py-1 text-left font-normal text-slate-600">
                    {p.name}
                  </th>
                  <td className="py-1 text-right tabular-nums">{numbers.format(p.calls)}</td>
                  <td className="py-1 text-right tabular-nums">{numbers.format(p.inputTokens)}</td>
                  <td className="py-1 text-right tabular-nums">{numbers.format(p.outputTokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-sm text-slate-600">
            Submissions of the last 30 days: {numbers.format(usage.checked)} checked,{' '}
            {numbers.format(usage.waiting)} waiting.
          </p>
          {usage.notChecked.length > 0 && (
            <div className="text-sm text-slate-600">
              <p className="font-medium text-slate-800">Not checked</p>
              <ul className="list-disc pl-5">
                {usage.notChecked.map((n) => (
                  <li key={n.why}>
                    {numbers.format(n.count)}: {n.why}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      </div>
      {trial && <LlmTrialResults projectId={projectId} trial={trial} />}
    </div>
  );
}
