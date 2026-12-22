import { useEffect } from 'react';
import { data, Link, useNavigation, useRevalidator } from 'react-router';

import { EarlierRuns, RunCard, StartRunForm } from '~/components/suggestion-run';
import { Alert, Card } from '~/components/ui';
import { llmModelName } from '~/domain/llm-check';
import { parseTokenLimit, suggesterFor } from '~/domain/llm-suggest';
import { requireUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { badRequest, notFound } from '~/lib/http';
import { wakeJobs } from '~/lib/jobs.server';
import {
  batchRuns,
  continueRun,
  planRun,
  RUN_REFUSED,
  runRefusal,
  runSettings,
  startRun,
  stopRun,
  suggestSettings,
} from '~/models/llm-suggest.server';
import { projectSchema, requireProject } from '~/models/projects.server';

import type { Route } from './+types/batch-suggestions';

export function meta({ data }: Route.MetaArgs) {
  return [{ title: `Model suggestions · ${data?.batch.name ?? 'Batch'} · Labeling Portal` }];
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const batch = await prisma.batch.findFirst({
    where: { id: params.batchId, projectId: project.id },
    select: { id: true, name: true, pausedAt: true },
  });
  if (!batch) throw notFound('Batch not found');
  const schema = projectSchema(project);
  const settings = await suggestSettings(project.id);
  const refused = await runRefusal(project, batch.id);
  const again = new URL(request.url).searchParams.get('again') === 'yes';
  const { runs, reasons } = await batchRuns(batch.id);
  const last = runs.at(0) ?? null;
  const lastSettings = last ? await runSettings(last.id) : null;
  const how = suggesterFor(schema);
  // for the running one as well: what it has still to do
  const rest =
    last && lastSettings && last.state !== 'DONE'
      ? await planRun(project, schema, batch.id, lastSettings, { runId: last.id })
      : null;
  const [fresh, redo] = refused
    ? [null, null]
    : await Promise.all([
        planRun(project, schema, batch.id, settings),
        planRun(project, schema, batch.id, settings, { again: true }),
      ]);
  return {
    projectId: project.id,
    batch: { id: batch.id, name: batch.name, paused: batch.pausedAt !== null },
    model: settings.model,
    again,
    refused: refused && {
      code: refused,
      text: refused === 'kind' && !how.ok ? how.why : RUN_REFUSED[refused],
    },
    plan: again ? redo : fresh,
    /** tasks an earlier run dealt with that could be asked about again */
    canRedo: fresh && redo ? redo.tasks - fresh.tasks : 0,
    last,
    rest,
    earlier: runs.slice(1),
    reasons,
  };
}

type Result = { error: string | null; limitError: string | null; typed: string | null };

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const batch = await prisma.batch.findFirst({
    where: { id: params.batchId, projectId: project.id },
    select: { id: true },
  });
  if (!batch) throw notFound('Batch not found');
  const form = await request.formData();
  const here = `/projects/${project.id}/batches/${batch.id}/suggestions`;
  const intent = form.get('intent');
  const runId = String(form.get('runId') ?? '');
  const typed = String(form.get('tokenLimit') ?? '');
  const failed = (part: Partial<Result>, status: number) =>
    data<Result>({ error: null, limitError: null, typed, ...part }, { status });

  if (intent === 'stop') {
    if (!(await stopRun(project, batch.id, runId, current.user.id))) {
      return failed({ error: 'That run is not going any more.', typed: null }, 409);
    }
    return redirectWithFlash(
      request,
      here,
      'Stopped. The batch stays paused until the run goes on to its end or you resume the batch.',
    );
  }
  if (intent === 'start') {
    const limit = parseTokenLimit(typed);
    if (!limit.ok) return failed({ limitError: limit.error }, 400);
    const agreed = Number(form.get('tasks'));
    if (!Number.isInteger(agreed) || agreed < 1) throw badRequest('Unknown number of tasks');
    const started = await startRun(
      project,
      projectSchema(project),
      batch.id,
      { tokenLimit: limit.value, tasks: agreed, again: form.get('again') === 'yes' },
      current.user.id,
    );
    if (!started.ok) return failed({ error: RUN_REFUSED[started.error] }, 409);
    wakeJobs();
    return redirectWithFlash(request, here, 'Started. You can leave this page; the run goes on.');
  }
  if (intent === 'continue') {
    const run = await prisma.llmSuggestionRun.findFirst({
      where: { id: runId, batchId: batch.id },
      select: { inputTokens: true, outputTokens: true },
    });
    if (!run) throw notFound('Run not found');
    const limit = parseTokenLimit(typed, run.inputTokens + run.outputTokens);
    if (!limit.ok) return failed({ limitError: limit.error }, 400);
    const goes = await continueRun(project, batch.id, runId, limit.value, current.user.id);
    if (!goes.ok) return failed({ error: RUN_REFUSED[goes.error] }, 409);
    wakeJobs();
    return redirectWithFlash(request, here, 'The run goes on where it stopped.');
  }
  throw badRequest('Unknown action');
}

const REFRESH_MS = 3000;

export default function BatchSuggestions({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, batch, model, again, refused, plan, canRedo, last, rest, earlier, reasons } =
    loaderData;
  const busy = useNavigation().state !== 'idle';
  const going = last !== null && (last.state === 'RUNNING' || last.working);

  const { revalidate } = useRevalidator();
  useEffect(() => {
    if (!going) return;
    const timer = window.setInterval(() => void revalidate(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [going, revalidate]);

  const goesOn = last !== null && (last.state === 'STOPPED' || last.state === 'FAILED');
  const limitError = actionData?.limitError ?? undefined;
  const typed = actionData?.typed ?? null;
  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/projects/${projectId}/batches/${batch.id}`}
          className="text-sm text-indigo-700 hover:underline"
        >
          Back to the batch
        </Link>
        <h2 className="mt-1 break-words text-lg font-semibold">
          Suggestions from a language model for “{batch.name}”
        </h2>
        <p className="text-sm text-slate-600">
          <Link to={`/projects/${projectId}/llm-suggestions`} className="text-indigo-700 underline">
            What is sent, and the settings
          </Link>
        </p>
      </div>
      {actionData?.error && <Alert>{actionData.error}</Alert>}
      {last && (
        <RunCard
          run={last}
          left={rest?.tasks ?? 0}
          plan={refused ? null : rest}
          blocked={refused?.text ?? null}
          paused={batch.paused}
          reasons={reasons}
          projectId={projectId}
          error={goesOn ? limitError : undefined}
          typed={goesOn ? typed : null}
          busy={busy}
        />
      )}
      {refused
        ? // the card above says it already for a run that could go on
          last?.state !== 'RUNNING' && !goesOn && <Alert tone="info">{refused.text}</Alert>
        : (!goesOn || again) && (
            <Card className="min-w-0 space-y-4">
              <h3 className="font-semibold">
                {again ? 'A new run, asking again' : last ? 'A new run' : 'Before the run'}
              </h3>
              {again && (
                <p className="text-sm text-slate-600">
                  What the model suggested on tasks nobody was handed is taken back when you start,
                  and it is asked again with the settings as they are now. The draw of the tasks
                  without a suggestion stays the same.
                </p>
              )}
              {plan && plan.tasks > 0 ? (
                <StartRunForm
                  // the number that was agreed to must be the one on the page
                  key={`${plan.tasks}-${again}`}
                  plan={plan}
                  model={model}
                  again={again}
                  error={limitError}
                  typed={typed}
                  busy={busy}
                />
              ) : (
                <p className="text-sm text-slate-600">
                  No task of this batch is waiting for a suggestion. A run leaves out tasks that
                  have one and tasks somebody has been handed.
                </p>
              )}
            </Card>
          )}
      {!refused && !again && canRedo > 0 && (
        <p className="text-sm text-slate-600">
          Changed the settings?{' '}
          <Link to="?again=yes" className="text-indigo-700 underline">
            Ask {llmModelName(model)} again
          </Link>{' '}
          about what earlier runs dealt with and nobody was handed yet.
        </p>
      )}
      {!refused && again && (
        <p className="text-sm">
          <Link to="?" className="text-indigo-700 underline">
            Keep what is there
          </Link>
        </p>
      )}
      <EarlierRuns runs={earlier} />
    </div>
  );
}
