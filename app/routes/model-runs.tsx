import { useState } from 'react';
import { Form, Link } from 'react-router';

import {
  formatCount,
  linkButtonClass,
  MakingProgress,
  useRefreshWhile,
} from '~/components/dataset-versions';
import { rangeText, RunStateBadge, truthName } from '~/components/model-runs/common';
import { Button, EmptyState } from '~/components/ui';
import { MAX_COMPARED, nothingToCompare, shareText } from '~/domain/model-runs';
import { requireUser } from '~/lib/auth.server';
import { formatDateTime } from '~/lib/format';
import { projectTitle } from '~/lib/meta';
import { can } from '~/lib/permissions';
import { listRuns, openRuns, runNumbers, truthOf } from '~/models/model-runs.server';
import { projectSchema, requireProject } from '~/models/projects.server';

import type { Route } from './+types/model-runs';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Model runs');
}

/**
 * Answers whose results the list looks up again, the newest runs first. Past
 * that a line shows what was compared last; the page of a run is always new.
 */
const LOOKED_UP = 100_000;

/**
 * For whoever may take the labels out of the app: managers. Reviewers are not
 * among them, on purpose: what a model said about a task they are about to
 * judge would weigh on their verdict.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'exportLabels');
  const runs = await listRuns(project.id);
  const ready = runs.filter((run) => run.state === 'READY');
  let answers = 0;
  const fresh = new Set(ready.filter((run) => (answers += run.taken) <= LOOKED_UP));
  const behind = await openRuns(project, [...fresh]);
  const numbers = await runNumbers(ready.map((run) => run.id));
  return {
    projectId: project.id,
    canUpload: can(current.membership.role, 'manageProjects'),
    impossible: nothingToCompare(projectSchema(project)),
    behind,
    runs: runs.map((run) => ({
      id: run.id,
      name: run.name,
      state: run.state,
      lines: run.lines,
      done: run.done,
      truth: truthOf(run),
      createdAt: run.createdAt,
      createdBy: run.createdByName,
      numbers: numbers.get(run.id) ?? null,
      /** the numbers are from when somebody last opened the run */
      old: run.state === 'READY' && !fresh.has(run) && run.scope !== 'VERSION',
    })),
  };
}

export default function ModelRuns({ loaderData }: Route.ComponentProps) {
  const { projectId, canUpload, impossible, runs } = loaderData;
  useRefreshWhile(loaderData.behind || runs.some((run) => run.state === 'READING'));
  const [picked, setPicked] = useState<string[]>([]);
  const base = `/projects/${projectId}/quality/runs`;
  const upload = canUpload && !impossible && (
    <Link to={`${base}/new`} className={linkButtonClass}>
      Upload answers
    </Link>
  );
  const ready = runs.filter((run) => run.state === 'READY').length;
  const toggle = (id: string, on: boolean) =>
    setPicked(on ? [...picked, id] : picked.filter((other) => other !== id));
  return (
    <section aria-labelledby="model-runs" className="space-y-4">
      <Link
        to={`/projects/${projectId}/quality`}
        className="text-sm text-indigo-700 hover:underline"
      >
        ← Quality
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl min-w-0">
          <h2 id="model-runs" className="text-lg font-semibold">
            Model runs
          </h2>
          <p className="text-sm text-slate-600">
            Upload what a model answered to tasks that people have labeled, and see how often it is
            right, label by label. Only managers see these answers: they are never shown to people
            who label or review, and are never used as suggestions.
          </p>
        </div>
        {runs.length > 0 && upload}
      </div>
      {impossible && <EmptyState title="There is nothing to compare here">{impossible}</EmptyState>}
      {runs.length === 0 && !impossible && (
        <EmptyState title="No runs yet" action={upload}>
          A file with the id of each task and the answer of the model is all it takes.
        </EmptyState>
      )}
      {runs.length > 0 && (
        <Form method="get" action={`${base}/compare`} className="space-y-3">
          <ul className="divide-y divide-slate-100 rounded-lg bg-white text-sm shadow-sm ring-1 ring-slate-200">
            {runs.map((run) => {
              const { numbers } = run;
              const chosen = picked.includes(run.id);
              return (
                <li key={run.id} className="flex flex-wrap items-start gap-x-3 gap-y-2 px-4 py-3">
                  {ready > 1 && (
                    <input
                      type="checkbox"
                      name="run"
                      value={run.id}
                      checked={chosen}
                      disabled={run.state !== 'READY' || (!chosen && picked.length >= MAX_COMPARED)}
                      onChange={(event) => toggle(run.id, event.target.checked)}
                      aria-label={`Compare ${run.name}`}
                      className="mt-1"
                    />
                  )}
                  <div className="min-w-0 flex-1 basis-48 space-y-1">
                    <Link
                      to={`${base}/${run.id}`}
                      className="font-medium break-words hover:text-indigo-700"
                    >
                      {run.name}
                    </Link>
                    <p className="break-words text-slate-600">
                      Compared with {truthName(run.truth)}
                    </p>
                    <p className="text-xs text-slate-500">
                      {run.createdBy}, {formatDateTime(run.createdAt)}
                    </p>
                    {run.state === 'READING' && (
                      <MakingProgress done={run.done} total={run.lines} unit="line" />
                    )}
                  </div>
                  {numbers && numbers.judged > 0 ? (
                    <p className="text-right">
                      <span className="text-base font-semibold">
                        {shareText(numbers.right / numbers.judged)}
                      </span>{' '}
                      right
                      <span className="block text-xs text-slate-500">
                        {rangeText(numbers.right, numbers.judged)}, of {formatCount(numbers.judged)}{' '}
                        compared{run.old && ' when it was last opened'}
                      </span>
                    </p>
                  ) : run.state === 'READY' ? (
                    <p className="text-slate-600">Nothing compared yet</p>
                  ) : (
                    <RunStateBadge state={run.state} />
                  )}
                </li>
              );
            })}
          </ul>
          {ready > 1 && (
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="secondary" disabled={picked.length < 2}>
                Compare the ticked runs
              </Button>
              <p className="text-sm text-slate-600" role="status">
                {picked.length === 0
                  ? `Tick two to ${MAX_COMPARED} runs to see them side by side.`
                  : `${picked.length} ticked`}
              </p>
            </div>
          )}
        </Form>
      )}
    </section>
  );
}
