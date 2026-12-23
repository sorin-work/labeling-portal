import { data, Form, Link, useNavigation } from 'react-router';

import {
  CompareForm,
  formatCount,
  MakingProgress,
  selectClass,
  StateBadge,
  tasksWord,
  useRefreshWhile,
} from '~/components/dataset-versions';
import { Alert, Button, Card, Field, Input } from '~/components/ui';
import {
  MAX_VERSION_NAME,
  MAX_VERSION_NOTE,
  parseVersionName,
  PART_LABELS,
} from '~/domain/dataset-versions';
import { exportFormatsFor } from '~/domain/export';
import { describeSchemaChange } from '~/domain/schema-diff';
import { numberRanges } from '~/domain/task-filters';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { formatDateTime } from '~/lib/format';
import { badRequest, forbidden } from '~/lib/http';
import { wakeJobs } from '~/lib/jobs.server';
import { projectTitle } from '~/lib/meta';
import { can } from '~/lib/permissions';
import {
  comparableVersions,
  deleteVersion,
  mayDeleteVersion,
  renameVersion,
  requireVersion,
  retryVersion,
  versionFacts,
} from '~/models/dataset-versions.server';
import { projectSchema, requireProject } from '~/models/projects.server';

import type { Route } from './+types/dataset-version';

export function meta({ matches, params }: Route.MetaArgs) {
  return projectTitle(matches, `Version ${params.number}`);
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'exportLabels');
  const version = await requireVersion(project.id, params.number);
  const ready = version.state === 'READY';
  const [facts, comparable] = await Promise.all([
    ready ? versionFacts(version) : null,
    comparableVersions(project.id),
  ]);
  const schema = projectSchema(version);
  return {
    projectId: project.id,
    can: {
      change: can(current.membership.role, 'manageProjects'),
      delete: mayDeleteVersion(current, version),
    },
    version: {
      id: version.id,
      number: version.number,
      name: version.name,
      note: version.note,
      state: version.state,
      filter: version.filter,
      total: version.total,
      done: version.done,
      error: version.error,
      takenAt: version.takenAt,
      createdAt: version.createdAt,
      createdBy: version.createdByName,
    },
    parts: facts?.parts ?? [],
    gaps: facts && {
      count: facts.gaps.length,
      numbers: numberRanges(facts.gaps.map((gap) => gap.position)),
    },
    schema: JSON.stringify(schema, null, 2),
    /** what is different about the project's schema by now */
    schemaChanges: ready ? describeSchemaChange([version.schema, project.schema]) : [],
    formats: exportFormatsFor(schema.kind).map(({ name, label, hint, needs }) => ({
      name,
      label,
      hint,
      detailed: needs === 'annotations',
    })),
    comparable,
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const version = await requireVersion(project.id, params.number);
  const here = `/projects/${project.id}/export/versions/${version.number}`;
  const list = `/projects/${project.id}/export`;
  const form = await request.formData();
  switch (form.get('intent')) {
    case 'rename': {
      const named = parseVersionName(form);
      if (!named.ok) return data({ error: named.error }, { status: 400 });
      const result = await renameVersion(project, version, current.user.id, named.value);
      if (result === 'gone') {
        return redirectWithFlash(request, list, 'That version was deleted meanwhile.');
      }
      return redirectWithFlash(request, here, result === 'changed' ? 'Saved.' : 'Nothing changed.');
    }
    case 'delete': {
      if (!mayDeleteVersion(current, version)) {
        throw forbidden('Only an admin or whoever made a version can delete it.');
      }
      const deleted = await deleteVersion(project, version, current.user.id);
      wakeJobs();
      return redirectWithFlash(
        request,
        list,
        deleted
          ? `Version ${version.number} was deleted.`
          : `Version ${version.number} was deleted before.`,
      );
    }
    case 'retry': {
      if (!(await retryVersion(version))) {
        return data({ error: 'This version is not waiting to be made again.' }, { status: 409 });
      }
      wakeJobs();
      return redirectWithFlash(request, here, `Version ${version.number} is being made again.`);
    }
    default:
      throw badRequest('Unknown action');
  }
}

function DownloadForm({
  action,
  formats,
  parts,
}: {
  action: string;
  formats: Array<{ name: string; label: string; hint: string; detailed: boolean }>;
  parts: Array<{ part: keyof typeof PART_LABELS; present: number }>;
}) {
  const present = parts.reduce((sum, p) => sum + p.present, 0);
  return (
    <form method="get" action={action} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Format" htmlFor="format">
          <select id="format" name="format" className={selectClass}>
            {formats.map((f) => (
              <option key={f.name} value={f.name}>
                {f.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Part" htmlFor="part">
          <select id="part" name="part" className={selectClass}>
            <option value="">All of it ({formatCount(present)})</option>
            {parts.map((p) => (
              <option key={p.part} value={p.part}>
                {PART_LABELS[p.part]} ({formatCount(p.present)})
              </option>
            ))}
          </select>
        </Field>
        <Field
          label="Annotators"
          htmlFor="annotators"
          hint="Email addresses only for files that stay with people who may see who did the work."
        >
          <select id="annotators" name="annotators" className={selectClass}>
            <option value="pseudonym">Pseudonyms</option>
            <option value="email">Email addresses</option>
          </select>
        </Field>
        <fieldset className="space-y-1 text-sm">
          <legend className="mb-1 font-medium text-slate-700">In JSON Lines and CSV also</legend>
          <label className="flex items-center gap-2">
            <input type="checkbox" name="split" value="yes" />
            The part of each task
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" name="versions" value="yes" />
            The version of the instructions
          </label>
        </fieldset>
      </div>
      <details className="text-sm text-slate-600">
        <summary className="cursor-pointer">What the formats hold</summary>
        <ul className="mt-1 list-disc space-y-1 pl-5">
          {formats.map((f) => (
            <li key={f.name}>
              {f.label}: {f.hint}
            </li>
          ))}
        </ul>
      </details>
      <Button>Download</Button>
    </form>
  );
}

export default function DatasetVersionPage({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, version, parts, gaps, schemaChanges, formats, comparable } = loaderData;
  const busy = useNavigation().state !== 'idle';
  const here = `/projects/${projectId}/export/versions/${version.number}`;
  useRefreshWhile(version.state === 'MAKING');
  const others = comparable.filter((v) => v.number !== version.number);
  const older = others.find((v) => v.number < version.number);
  return (
    <div className="space-y-4">
      <div>
        <Link
          to={`/projects/${projectId}/export`}
          className="text-sm text-indigo-700 hover:underline"
        >
          ← Export
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h2 className="min-w-0 text-lg font-semibold break-words">
            Version {version.number}: {version.name}
          </h2>
          <span role="status">
            <StateBadge state={version.state} />
          </span>
        </div>
        {version.note && (
          <p className="mt-1 max-w-3xl text-sm whitespace-pre-wrap break-words text-slate-700">
            {version.note}
          </p>
        )}
      </div>
      {actionData?.error && <Alert>{actionData.error}</Alert>}
      {version.state === 'MAKING' && (
        <Card className="max-w-2xl space-y-3">
          <p className="text-sm text-slate-600">
            The version is being made from one moment of the project; what people hand in meanwhile
            is not in it. You can leave this page.
          </p>
          <MakingProgress done={version.done} total={version.total} />
        </Card>
      )}
      {version.state === 'FAILED' && (
        <Card className="max-w-2xl space-y-3">
          <p className="text-sm break-words">
            The version could not be made: {version.error ?? 'the reason is not known'}
          </p>
          {loaderData.can.change && (
            <Form method="post">
              <Button name="intent" value="retry" variant="secondary" disabled={busy}>
                Make it again, from the tasks as they are now
              </Button>
            </Form>
          )}
        </Card>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-[3fr_2fr]">
        <div className="min-w-0 space-y-4">
          {version.state === 'READY' && (
            <Card>
              <h3 className="mb-3 font-semibold">Download</h3>
              <DownloadForm action={`${here}/download`} formats={formats} parts={parts} />
              {loaderData.can.change && (
                <p className="mt-4 text-sm text-slate-600">
                  Trained a model?{' '}
                  <Link
                    to={`/projects/${projectId}/quality/runs/new?version=${version.id}`}
                    className="text-indigo-700 hover:underline"
                  >
                    Compare its answers with this version
                  </Link>
                </p>
              )}
            </Card>
          )}
          {version.state === 'READY' && (
            <Card className="space-y-3">
              <h3 className="font-semibold">Compare</h3>
              {others.length > 0 ? (
                <CompareForm
                  projectId={projectId}
                  versions={comparable}
                  from={older?.number ?? version.number}
                  to={older ? version.number : others[0].number}
                />
              ) : (
                <p className="text-sm text-slate-600">
                  With a second version you can see here what changed between the two.
                </p>
              )}
            </Card>
          )}
          {loaderData.can.change && (
            <Card>
              <h3 className="mb-3 font-semibold">Name and note</h3>
              <Form method="post" className="space-y-3" key={`${version.name}\n${version.note}`}>
                <Field label="Name" htmlFor="name">
                  <Input
                    id="name"
                    name="name"
                    required
                    maxLength={MAX_VERSION_NAME}
                    defaultValue={version.name}
                  />
                </Field>
                <Field label="Note" htmlFor="note">
                  <textarea
                    id="note"
                    name="note"
                    rows={3}
                    maxLength={MAX_VERSION_NOTE}
                    defaultValue={version.note}
                    className="block w-full rounded-md px-3 py-2 text-sm shadow-sm ring-1 ring-slate-300"
                  />
                </Field>
                <Button name="intent" value="rename" variant="secondary" disabled={busy}>
                  Save
                </Button>
              </Form>
            </Card>
          )}
        </div>
        <div className="min-w-0 space-y-4">
          <Card>
            <h3 className="mb-3 font-semibold">What is in it</h3>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              {version.state === 'READY' && (
                <>
                  <dt className="text-slate-600">Tasks</dt>
                  <dd>{formatCount(version.total)}</dd>
                </>
              )}
              <dt className="text-slate-600">Taken from</dt>
              <dd className="min-w-0 break-words">{version.filter || 'Every finished task'}</dd>
              {version.takenAt && (
                <>
                  <dt className="text-slate-600">As of</dt>
                  <dd>{formatDateTime(version.takenAt)}</dd>
                </>
              )}
              <dt className="text-slate-600">Made by</dt>
              <dd className="min-w-0 break-words">
                {version.createdBy}, {formatDateTime(version.createdAt)}
              </dd>
            </dl>
            {parts.length > 0 && (
              <table className="mt-4 w-full text-sm">
                <caption className="sr-only">Tasks in each part</caption>
                <thead className="text-left text-xs text-slate-500">
                  <tr>
                    <th scope="col" className="py-1 font-medium">
                      Part
                    </th>
                    <th scope="col" className="py-1 text-right font-medium">
                      Share
                    </th>
                    <th scope="col" className="py-1 text-right font-medium">
                      Tasks
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {parts.map((p) => (
                    <tr key={p.part}>
                      <th scope="row" className="py-1 text-left font-normal">
                        {PART_LABELS[p.part]}
                      </th>
                      <td className="py-1 text-right tabular-nums">{p.percent}%</td>
                      <td className="py-1 text-right tabular-nums">{formatCount(p.tasks)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {gaps && gaps.count > 0 && (
              <p className="mt-4 rounded-md bg-amber-50 px-3 py-2 text-sm break-words text-amber-900 ring-1 ring-amber-200">
                {tasksWord(gaps.count)} of this version {gaps.count === 1 ? 'was' : 'were'} deleted
                since, with what was said about {gaps.count === 1 ? 'it' : 'them'}, and{' '}
                {gaps.count === 1 ? 'is' : 'are'} missing from the files: {gaps.numbers}.
              </p>
            )}
          </Card>
          <Card className="space-y-2 text-sm">
            <h3 className="font-semibold">The schema of that day</h3>
            {schemaChanges.length > 0 ? (
              <>
                <p className="text-slate-600">The project has changed it since:</p>
                <ul className="list-disc space-y-1 pl-5 break-words">
                  {schemaChanges.map((change) => (
                    <li key={change}>{change}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-slate-600">
                {version.state === 'READY' ? 'The project still has the same one.' : ''}
              </p>
            )}
            <details>
              <summary className="cursor-pointer text-indigo-700">Show it</summary>
              <pre
                tabIndex={0}
                aria-label="The schema as JSON"
                className="mt-2 max-h-80 overflow-auto rounded-md bg-slate-50 p-3 text-xs ring-1 ring-slate-200"
              >
                {loaderData.schema}
              </pre>
            </details>
          </Card>
          {loaderData.can.delete ? (
            <Card className="space-y-3 text-sm">
              <h3 className="font-semibold">Delete</h3>
              <p className="text-slate-600">
                The contents go for good and nobody can download them again. The number stays taken,
                and the list keeps saying who deleted the version.
              </p>
              <Form
                method="post"
                onSubmit={(event) => {
                  if (!confirm(`Delete version ${version.number}, “${version.name}”, for good?`)) {
                    event.preventDefault();
                  }
                }}
              >
                <Button name="intent" value="delete" variant="danger" disabled={busy}>
                  Delete version {version.number}
                </Button>
              </Form>
            </Card>
          ) : (
            loaderData.can.change && (
              <p className="text-sm text-slate-600">
                Only an admin or {version.createdBy} can delete this version.
              </p>
            )
          )}
        </div>
      </div>
    </div>
  );
}
