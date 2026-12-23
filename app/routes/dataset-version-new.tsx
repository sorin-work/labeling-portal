import { randomUUID } from 'node:crypto';

import { useState } from 'react';
import { data, Form, Link, useNavigation } from 'react-router';

import { selectClass, tasksWord } from '~/components/dataset-versions';
import { Alert, Button, Card, Field, Input } from '~/components/ui';
import {
  DATASET_PARTS,
  DEFAULT_SHARES,
  describeShares,
  MAX_VERSION_NAME,
  MAX_VERSION_NOTE,
  parseShares,
  parseVersionName,
  PART_LABELS,
} from '~/domain/dataset-versions';
import { filterParams, isFiltered, readTaskView } from '~/domain/task-filters';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { formatDate } from '~/lib/format';
import { badRequest } from '~/lib/http';
import { wakeJobs } from '~/lib/jobs.server';
import { projectTitle } from '~/lib/meta';
import { createVersion, fixedShares, versionPlan } from '~/models/dataset-versions.server';
import { requireProject } from '~/models/projects.server';
import { listTaskBatches } from '~/models/task-query.server';

import type { Route } from './+types/dataset-version-new';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'New version');
}

/**
 * The filter is in the address, in the words of the task table, which links
 * here with the filter it shows. The batch is the part that can be picked here.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const query = new URL(request.url).searchParams;
  const { filter } = readTaskView(query);
  const rest = { ...filter, batches: filter.batches.length > 1 ? filter.batches : [] };
  const [plan, fixed, batches] = await Promise.all([
    versionPlan(project, filter),
    fixedShares(project.id),
    listTaskBatches(project.id),
  ]);
  return {
    projectId: project.id,
    tasks: plan.tasks,
    filter: plan.filter,
    filtered: isFiltered(filter),
    /** what the form sends along unseen */
    rest: [...filterParams(rest)],
    batches: filter.batches.length > 1 || batches.length < 2 ? null : batches,
    batch: filter.batches.length === 1 ? filter.batches[0] : '',
    fixed: fixed && { since: fixed.since, text: describeShares(fixed.shares) },
    name: query.get('name') ?? `Labels of ${formatDate(new Date())}`,
    note: query.get('note') ?? '',
    // as typed, when the form was sent to count
    shares: DATASET_PARTS.map((part) => ({
      part,
      value: query.get(part) ?? String(DEFAULT_SHARES[part]),
    })),
    // the same form posted twice makes one version
    requestKey: randomUUID(),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const form = await request.formData();
  const requestKey = String(form.get('requestKey') ?? '').trim();
  if (!requestKey || requestKey.length > 64) throw badRequest('Unknown form');
  const named = parseVersionName(form);
  if (!named.ok) return data({ error: named.error }, { status: 400 });
  const shares = parseShares(form);
  if (!shares.ok) return data({ error: shares.error }, { status: 400 });
  const query = new URLSearchParams();
  for (const [key, value] of form) if (typeof value === 'string') query.append(key, value);
  const made = await createVersion(project, current.user, {
    ...named.value,
    filter: readTaskView(query).filter,
    shares: shares.value,
    requestKey,
  });
  if (!made.ok) return data({ error: made.error }, { status: made.status });
  wakeJobs();
  return redirectWithFlash(
    request,
    `/projects/${project.id}/export/versions/${made.number}`,
    `Version ${made.number} is being made. You can leave this page.`,
  );
}

export default function DatasetVersionNew({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, tasks, filter, filtered, rest, batches, batch, fixed } = loaderData;
  const busy = useNavigation().state !== 'idle';
  // the count belongs to the batch it was made with
  const [picked, setPicked] = useState(batch);
  const counted = picked === batch;
  return (
    <div className="max-w-2xl space-y-4">
      <Link
        to={`/projects/${projectId}/export`}
        className="text-sm text-indigo-700 hover:underline"
      >
        ← Export
      </Link>
      <h2 className="text-lg font-semibold">New version of the dataset</h2>
      {actionData?.error && <Alert>{actionData.error}</Alert>}
      <Form method="post" className="space-y-4">
        <input type="hidden" name="requestKey" value={loaderData.requestKey} />
        {rest.map(([name, value], i) => (
          <input key={i} type="hidden" name={name} value={value} />
        ))}
        <Card className="space-y-4">
          <Field label="Name" htmlFor="name">
            <Input
              id="name"
              name="name"
              required
              maxLength={MAX_VERSION_NAME}
              defaultValue={loaderData.name}
            />
          </Field>
          <Field
            label="Note (optional)"
            htmlFor="note"
            hint="What it is for, or what is different about it. Name and note can be changed later."
          >
            <textarea
              id="note"
              name="note"
              rows={3}
              maxLength={MAX_VERSION_NOTE}
              defaultValue={loaderData.note}
              className="block w-full rounded-md px-3 py-2 text-sm shadow-sm ring-1 ring-slate-300"
            />
          </Field>
        </Card>
        <Card className="space-y-3">
          <h3 className="text-sm font-semibold">Which tasks</h3>
          <p className="text-sm text-slate-600">
            Finished tasks with the accepted answers they have when the version is made. Gold tasks
            and the qualification test are left out, as in every export. To pick by review, dates,
            agreement or a field, filter the{' '}
            <Link to={`/projects/${projectId}/tasks`} className="text-indigo-700 underline">
              task table
            </Link>
            , select everything it finds and press Export.
          </p>
          {batches && (
            <div className="flex flex-wrap items-end gap-3">
              <label className="min-w-0 flex-1 basis-48 text-sm">
                <span className="mb-1 block font-medium">Batch</span>
                <select
                  name="batch"
                  key={batch}
                  defaultValue={batch}
                  onChange={(event) => setPicked(event.target.value)}
                  className={selectClass}
                >
                  <option value="">Every batch</option>
                  {batches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
              <Button formMethod="get" formNoValidate variant="secondary" disabled={busy}>
                Count
              </Button>
            </div>
          )}
          {filter && (
            <p className="text-sm break-words">
              <span className="font-medium">Filter:</span> {filter}{' '}
              <Link to="?" className="text-indigo-700 underline">
                Take every finished task
              </Link>
            </p>
          )}
          <p role="status" className="text-sm font-medium">
            {!counted
              ? 'The batch changed. Count again to see how much matches.'
              : tasks === 0
                ? filtered
                  ? 'No finished task matches.'
                  : 'No task is finished yet.'
                : `${tasksWord(tasks)} now.`}
          </p>
        </Card>
        <Card className="space-y-3">
          <fieldset>
            <legend className="text-sm font-semibold">Train, validation and test</legend>
            <p className="mt-1 mb-3 text-sm text-slate-600">
              Which part a task is in follows from its id, so it is in the same part in every
              version, and no task a model was trained on turns up in its test.
            </p>
            {fixed ? (
              <p className="text-sm">
                <span className="font-medium">{fixed.text}</span>, as in version {fixed.since}. The
                shares are the same for every version of a project. They can only be chosen anew
                when all of its versions are deleted.
              </p>
            ) : (
              <>
                <div className="grid max-w-md grid-cols-3 gap-3">
                  {loaderData.shares.map(({ part, value }) => (
                    <Field key={part} label={`${PART_LABELS[part]} (%)`} htmlFor={`share-${part}`}>
                      <Input
                        id={`share-${part}`}
                        name={part}
                        inputMode="numeric"
                        required
                        defaultValue={value}
                      />
                    </Field>
                  ))}
                </div>
                <p className="mt-2 text-sm text-slate-600">
                  Choose with care: this is the first version, and the later ones get the same
                  shares. A share can be 0.
                </p>
              </>
            )}
          </fieldset>
        </Card>
        <Button disabled={busy || (counted && tasks === 0)}>Make the version</Button>
      </Form>
    </div>
  );
}
