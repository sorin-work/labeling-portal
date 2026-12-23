import { randomUUID } from 'node:crypto';

import { data, Form, Link, useNavigation } from 'react-router';

import { selectClass } from '~/components/dataset-versions';
import { Alert, Button, Card, EmptyState, Field, Input } from '~/components/ui';
import {
  exampleLine,
  MAX_RUN_BYTES,
  MAX_RUN_ROWS,
  MAX_RUN_UPLOAD_BYTES,
} from '~/domain/model-run-file';
import { aboutRight, MAX_RUN_NAME, MAX_RUN_NOTE, nothingToCompare } from '~/domain/model-runs';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { badRequest } from '~/lib/http';
import { wakeJobs } from '~/lib/jobs.server';
import { projectTitle } from '~/lib/meta';
import { readBoundedForm } from '~/lib/upload.server';
import { createRun, parseRunName, readTarget, runTargets } from '~/models/model-runs.server';
import { projectSchema, requireProject } from '~/models/projects.server';

import type { Route } from './+types/model-run-new';

const MAX_MB = MAX_RUN_BYTES / 1024 / 1024;

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'New model run');
}

/** `?batch=` and `?version=` choose what to compare with, for links from their pages. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const schema = projectSchema(project);
  const query = new URL(request.url).searchParams;
  const targets = await runTargets(project.id);
  const batch = targets.batches.find((b) => b.id === query.get('batch'));
  const version = targets.versions.find((v) => v.id === query.get('version'));
  return {
    projectId: project.id,
    impossible: nothingToCompare(schema),
    right: aboutRight(schema),
    example: exampleLine(schema),
    targets,
    target: version ? `version:${version.id}` : batch ? `batch:${batch.id}` : 'project',
    // the same form posted twice makes one run
    requestKey: randomUUID(),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const refuse = (error: string, status = 400) => data({ error }, { status });
  const form = await readBoundedForm(request, MAX_RUN_UPLOAD_BYTES);
  if (form === 'too_large') return refuse(`Files can be at most ${MAX_MB} MB.`, 413);
  const requestKey = String(form.get('requestKey') ?? '').trim();
  if (!requestKey || requestKey.length > 64) throw badRequest('Unknown form');
  const impossible = nothingToCompare(projectSchema(project));
  if (impossible) return refuse(impossible, 409);
  const named = parseRunName(form);
  if (!named.ok) return refuse(named.error);
  const target = readTarget(form.get('target'));
  if (!target) return refuse('Choose what to compare the answers with.');
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) {
    return refuse('Choose a CSV, TSV, JSON or JSON Lines file to upload.');
  }
  const made = await createRun(project, current.user, {
    ...named.value,
    target,
    bytes: new Uint8Array(await file.arrayBuffer()),
    fileName: file.name,
    requestKey,
  });
  if (!made.ok) return refuse(made.error, made.status);
  wakeJobs();
  return redirectWithFlash(
    request,
    `/projects/${project.id}/quality/runs/${made.id}`,
    'The answers are being compared. You can leave this page.',
  );
}

export default function ModelRunNew({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, impossible, targets, target, example, right } = loaderData;
  const busy = useNavigation().state !== 'idle';
  const back = (
    <Link
      to={`/projects/${projectId}/quality/runs`}
      className="text-sm text-indigo-700 hover:underline"
    >
      ← Model runs
    </Link>
  );
  if (impossible) {
    return (
      <div className="space-y-4">
        {back}
        <EmptyState title="There is nothing to compare here">{impossible}</EmptyState>
      </div>
    );
  }
  return (
    <div className="max-w-2xl space-y-4">
      {back}
      <h2 className="text-lg font-semibold">New model run</h2>
      {actionData?.error && <Alert>{actionData.error}</Alert>}
      <Form method="post" encType="multipart/form-data" className="space-y-4">
        <input type="hidden" name="requestKey" value={loaderData.requestKey} />
        <Card className="space-y-4">
          <Field
            label="Name"
            htmlFor="name"
            hint="The model and what is special about this run. Each run of a project has another name."
          >
            <Input id="name" name="name" required maxLength={MAX_RUN_NAME} />
          </Field>
          <Field label="Note (optional)" htmlFor="note">
            <textarea
              id="note"
              name="note"
              rows={2}
              maxLength={MAX_RUN_NOTE}
              className="block w-full rounded-md px-3 py-2 text-sm shadow-sm ring-1 ring-slate-300"
            />
          </Field>
          <Field
            label="Compare with"
            htmlFor="target"
            hint="A version of the dataset never changes, so the numbers of two models stay comparable. The other results are the ones of the day you look."
          >
            <select id="target" name="target" defaultValue={target} className={selectClass}>
              <option value="project">The finished tasks of the project</option>
              {targets.versions.length > 0 && (
                <optgroup label="A version of the dataset">
                  {targets.versions.map((v) => (
                    <option key={v.id} value={`version:${v.id}`}>
                      Version {v.number}: {v.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {targets.batches.length > 0 && (
                <optgroup label="The finished tasks of a batch">
                  {targets.batches.map((b) => (
                    <option key={b.id} value={`batch:${b.id}`}>
                      {b.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </Field>
        </Card>
        <Card className="space-y-3">
          <Field
            label="File with the answers"
            htmlFor="file"
            hint={`CSV, TSV, JSON or JSON Lines, at most ${MAX_MB} MB and ${MAX_RUN_ROWS.toLocaleString('en-US')} answers.`}
          >
            <input
              id="file"
              name="file"
              type="file"
              required
              accept=".csv,.tsv,.tab,.json,.jsonl,.ndjson,.txt"
              className="block w-full text-sm"
            />
          </Field>
          <div className="space-y-2 text-sm text-slate-600">
            <p>
              A line per task: its id and the answer. The id is what the file you imported called
              it, as <code>external_id</code> or <code>id</code>, or else the <code>task_id</code>{' '}
              of an export. The answer goes under <code>prediction</code>, in the same form as a{' '}
              <code>_prediction</code> in an import. For this project a line looks like this:
            </p>
            <pre className="overflow-x-auto rounded-md bg-slate-50 p-3 text-xs">{example}</pre>
            <p>
              Lines that match no task, or hold an answer the project does not allow, are left out
              and listed with the reason. {right}
            </p>
          </div>
        </Card>
        <Button disabled={busy}>{busy ? 'Uploading…' : 'Upload and compare'}</Button>
      </Form>
    </div>
  );
}
