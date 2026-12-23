import { data, Form, Link, useNavigation } from 'react-router';

import { MakingProgress, useRefreshWhile } from '~/components/dataset-versions';
import {
  answersWord,
  CountLink,
  formatCount,
  rangeText,
  tasksWord,
  truthName,
  truthNote,
} from '~/components/model-runs/common';
import { PartSection } from '~/components/model-runs/part-section';
import { Alert, Button, Card, Field, Input, StatCard } from '~/components/ui';
import {
  LINE_REFUSAL_KINDS,
  LINE_REFUSALS,
  readProblems,
  readRefused,
} from '~/domain/model-run-file';
import { aboutRight, MAX_RUN_NAME, MAX_RUN_NOTE, shareText } from '~/domain/model-runs';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { formatDateTime } from '~/lib/format';
import { badRequest } from '~/lib/http';
import { wakeJobs } from '~/lib/jobs.server';
import { projectTitle } from '~/lib/meta';
import { can } from '~/lib/permissions';
import {
  catchUp,
  deleteRun,
  parseRunName,
  renameRun,
  requireRun,
  retryRun,
  RUN_NAME_TAKEN,
  runResults,
  runSchema,
  truthOf,
} from '~/models/model-runs.server';
import { requireProject } from '~/models/projects.server';

import type { Route } from './+types/model-run';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Model run');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'exportLabels');
  const run = await requireRun(project.id, params.modelRunId);
  const ready = run.state === 'READY';
  const schema = runSchema(run, project);
  const { left } = ready ? await catchUp(run, project) : { left: false };
  return {
    projectId: project.id,
    canChange: can(current.membership.role, 'manageProjects'),
    run: {
      id: run.id,
      name: run.name,
      note: run.note,
      state: run.state,
      error: run.error,
      fileName: run.fileName,
      lines: run.lines,
      done: run.done,
      taken: run.taken,
      createdAt: run.createdAt,
      createdBy: run.createdByName,
      refused: readRefused(run.refused),
      problems: readProblems(run.problems),
    },
    truth: truthOf(run),
    about: aboutRight(schema),
    /** more results changed than a page compares again by itself */
    behind: left,
    results: ready ? await runResults(run, schema) : null,
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const run = await requireRun(project.id, params.modelRunId);
  const list = `/projects/${project.id}/quality/runs`;
  const here = `${list}/${run.id}`;
  const form = await request.formData();
  switch (form.get('intent')) {
    case 'rename': {
      const named = parseRunName(form);
      if (!named.ok) return data({ error: named.error }, { status: 400 });
      const result = await renameRun(project, run, current.user.id, named.value);
      if (result === 'taken') return data({ error: RUN_NAME_TAKEN }, { status: 409 });
      if (result === 'gone') {
        return redirectWithFlash(request, list, 'That run was deleted meanwhile.');
      }
      return redirectWithFlash(request, here, result === 'changed' ? 'Saved.' : 'Nothing changed.');
    }
    case 'delete': {
      const deleted = await deleteRun(project, run, current.user.id);
      return redirectWithFlash(
        request,
        list,
        deleted ? `“${run.name}” was deleted.` : `“${run.name}” was deleted before.`,
      );
    }
    case 'retry': {
      if (!(await retryRun(run))) {
        return data({ error: 'This run is not waiting to be read again.' }, { status: 409 });
      }
      wakeJobs();
      return redirectWithFlash(request, here, 'The file is being read again.');
    }
    default:
      throw badRequest('Unknown action');
  }
}

type Loaded = Route.ComponentProps['loaderData'];

/** The lines that gave no answer. A run without them would look better than the model is. */
function Refused({ run }: { run: Loaded['run'] }) {
  const kinds = LINE_REFUSAL_KINDS.filter((kind) => run.refused[kind]);
  const total = kinds.reduce((sum, kind) => sum + (run.refused[kind] ?? 0), 0);
  if (total === 0) return null;
  return (
    <div className="rounded-lg bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-200">
      <h3 className="font-medium">
        {formatCount(total)} of {formatCount(run.lines)} lines were left out
      </h3>
      <ul className="mt-1 list-disc pl-5">
        {kinds.map((kind) => (
          <li key={kind}>
            {formatCount(run.refused[kind] ?? 0)} {LINE_REFUSALS[kind]}
          </li>
        ))}
      </ul>
      {(run.refused.invalid ?? 0) > 0 && (
        <p className="mt-1">
          An answer the project does not allow is not counted as a wrong one. If the model gives
          such answers to real tasks, it is worse than the numbers below say.
        </p>
      )}
      <details className="mt-2">
        <summary className="cursor-pointer font-medium">
          {run.problems.length < total
            ? `The first ${formatCount(run.problems.length)} of them`
            : 'Which ones'}
        </summary>
        <ul className="mt-2 max-h-72 space-y-1 overflow-y-auto">
          {run.problems.map((problem, i) => (
            <li key={i} className="break-words">
              <span className="font-medium">Line {problem.line}</span>,{' '}
              {LINE_REFUSALS[problem.kind]}
              {problem.detail && `: ${problem.detail}`}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function Results({ data: loaderData, base }: { data: Loaded; base: string }) {
  const { results, truth, about, run } = loaderData;
  if (!results) return null;
  const { judged, right, agreed, missing, parts } = results;
  const open = results.answers - judged;
  const gone = run.taken - results.answers;
  const share = judged === 0 ? null : right / judged;
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Tasks right"
          value={shareText(share)}
          hint={
            judged === 0
              ? 'Nothing to compare yet'
              : `${rangeText(right, judged)} at 95% confidence`
          }
        />
        <StatCard
          label="Right"
          value={
            <CountLink n={right} base={base} slice={{ of: 'right' }} label="the model got right" />
          }
          hint={`of ${tasksWord(judged)} compared`}
        />
        <StatCard
          label="Wrong"
          value={
            <CountLink
              n={judged - right}
              base={base}
              slice={{ of: 'wrong' }}
              label="the model got wrong"
            />
          }
          hint={
            results.score === null
              ? undefined
              : `Mean score ${shareText(results.score)}, as for gold`
          }
        />
        <StatCard
          label="Wrong, people agreed"
          value={
            <CountLink
              n={agreed}
              base={base}
              slice={{ of: 'agreed' }}
              label="the model got wrong and several people agreed on"
            />
          }
          hint="Several people gave the same answer and the model another one"
        />
      </div>
      <div className="max-w-3xl space-y-1 text-sm text-slate-600">
        <p>{about}</p>
        {open > 0 && (
          <p>
            <CountLink
              n={open}
              base={base}
              slice={{ of: 'open' }}
              label="answers without a result to compare with"
            />{' '}
            of the model’s {answersWord(results.answers)}{' '}
            {open === 1 ? 'is to a task that has' : 'are to tasks that have'} no result to compare
            with{truth.scope === 'VERSION' ? '' : ' yet'}.
          </p>
        )}
        {missing !== null && missing > 0 && (
          <p>
            <CountLink
              n={missing}
              base={base}
              slice={{ of: 'missing' }}
              label="tasks with a result and no answer of the model"
            />{' '}
            {missing === 1 ? 'task has' : 'tasks have'} a result and no answer of the model. No
            number here counts {missing === 1 ? 'it' : 'them'}.
          </p>
        )}
        {gone > 0 && (
          <p>
            {answersWord(gone)} went away with {gone === 1 ? 'its task' : 'their tasks'}, which{' '}
            {gone === 1 ? 'was' : 'were'} deleted since.
          </p>
        )}
      </div>
      {judged > 0 &&
        parts.map((part) => <PartSection key={part.part.key} base={base} result={part} />)}
    </>
  );
}

export default function ModelRun({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, run, truth, canChange, behind } = loaderData;
  const reading = run.state === 'READING';
  useRefreshWhile(reading || behind);
  const busy = useNavigation().state !== 'idle';
  const list = `/projects/${projectId}/quality/runs`;
  return (
    <div className="space-y-6">
      <Link to={list} className="text-sm text-indigo-700 hover:underline">
        ← Model runs
      </Link>
      <div className="max-w-3xl space-y-1">
        <h2 className="text-lg font-semibold break-words">{run.name}</h2>
        <p className="text-sm break-words text-slate-600">
          Compared with {truthName(truth)}. {truthNote(truth)}
        </p>
        <p className="text-xs break-words text-slate-500">
          {run.fileName}, uploaded by {run.createdBy} on {formatDateTime(run.createdAt)}
        </p>
        {run.note && <p className="text-sm break-words whitespace-pre-wrap">{run.note}</p>}
      </div>
      {actionData?.error && <Alert>{actionData.error}</Alert>}
      {reading && (
        <Card className="max-w-xl space-y-2">
          <p role="status" className="text-sm">
            The file is being read and compared. This page shows the result when it is done.
          </p>
          <MakingProgress done={run.done} total={run.lines} unit="line" />
        </Card>
      )}
      {run.state === 'FAILED' && (
        <div className="space-y-3">
          <Alert>{run.error ?? 'The file could not be read.'}</Alert>
          {canChange && (
            <Form method="post">
              <Button name="intent" value="retry" variant="secondary" disabled={busy}>
                Try again
              </Button>
            </Form>
          )}
        </div>
      )}
      {behind && (
        <Alert tone="info">
          Many results changed since this run was looked at last. They are being compared again, and
          the numbers follow.
        </Alert>
      )}
      {run.state === 'READY' && <Refused run={run} />}
      <Results data={loaderData} base={`${list}/${run.id}`} />
      {canChange && (
        <Card className="max-w-2xl">
          <details>
            <summary className="cursor-pointer text-sm font-medium">Rename or delete</summary>
            <Form method="post" className="mt-4 space-y-3">
              <Field label="Name" htmlFor="name">
                <Input
                  id="name"
                  name="name"
                  required
                  maxLength={MAX_RUN_NAME}
                  defaultValue={run.name}
                />
              </Field>
              <Field label="Note (optional)" htmlFor="note">
                <textarea
                  id="note"
                  name="note"
                  rows={2}
                  maxLength={MAX_RUN_NOTE}
                  defaultValue={run.note}
                  className="block w-full rounded-md px-3 py-2 text-sm shadow-sm ring-1 ring-slate-300"
                />
              </Field>
              <Button name="intent" value="rename" variant="secondary" disabled={busy}>
                Save
              </Button>
            </Form>
            <Form
              method="post"
              className="mt-4 border-t border-slate-100 pt-4"
              onSubmit={(event) => {
                if (!confirm('Delete this run with all answers of the model?')) {
                  event.preventDefault();
                }
              }}
            >
              <Button name="intent" value="delete" variant="danger" disabled={busy}>
                Delete this run
              </Button>
              <p className="mt-2 text-xs text-slate-600">
                The answers of the model are deleted for good. The tasks and their labels stay as
                they are.
              </p>
            </Form>
          </details>
        </Card>
      )}
    </div>
  );
}
