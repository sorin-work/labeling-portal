import { randomUUID } from 'node:crypto';

import { useState } from 'react';
import { data, Form, Link, redirect, useNavigation } from 'react-router';

import { Alert, Button, Card, Field, Input } from '~/components/ui';
import {
  DEFAULT_SAMPLE,
  describeInterval,
  expectedInterval,
  MAX_AUDIT_NAME,
  MAX_SAMPLE,
  parseAuditForm,
  parseScope,
} from '~/domain/quality-audit';
import { requireUser } from '~/lib/auth.server';
import { formatDate } from '~/lib/format';
import { projectTitle } from '~/lib/meta';
import { requireProject } from '~/models/projects.server';
import { auditFormOptions, countPool, createQualityAudit } from '~/models/quality-audits.server';

import type { Route } from './+types/quality-audit-new';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'New audit');
}

/** The filters can be in the address, which is how "Count" works: with a script or without. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const query = new URL(request.url).searchParams;
  const scope = parseScope(query);
  const [options, count] = await Promise.all([
    auditFormOptions(project),
    scope.ok ? countPool(project.id, scope.value) : null,
  ]);
  return {
    projectId: project.id,
    ...options,
    count,
    scopeError: scope.ok ? null : scope.error,
    values: {
      name: query.get('name') ?? `Audit of ${formatDate(new Date())}`,
      size: query.get('size') ?? String(DEFAULT_SAMPLE),
      batch: query.get('batch') ?? '',
      annotator: query.get('annotator') ?? '',
      reviewer: query.get('reviewer') ?? '',
      from: query.get('from') ?? '',
      to: query.get('to') ?? '',
      auditors: query.getAll('auditor'),
    },
    // the same form posted twice makes one audit
    requestKey: randomUUID(),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const parsed = parseAuditForm(await request.formData());
  if (!parsed.ok) return data({ error: parsed.error }, { status: 400 });
  const made = await createQualityAudit(project, current.user.id, parsed.value);
  if (!made.ok) return data({ error: made.error }, { status: made.status });
  return redirect(`/projects/${project.id}/audits/${made.auditId}`);
}

const selectClass = 'block w-full rounded-md bg-white px-3 py-2 text-sm ring-1 ring-slate-300';

function Choice({
  name,
  label,
  any,
  options,
  value,
  hint,
}: {
  name: string;
  label: string;
  any: string;
  options: Array<{ id: string; name: string }>;
  value: string;
  hint?: string;
}) {
  return (
    <Field label={label} htmlFor={name} hint={hint}>
      <select id={name} name={name} defaultValue={value} className={selectClass}>
        <option value="">{any}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

export default function QualityAuditNew({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, batches, annotators, reviewers, askable, count, values } = loaderData;
  const busy = useNavigation().state !== 'idle';
  const [size, setSize] = useState(values.size);
  // the count belongs to the filters it was made with
  const [counted, setCounted] = useState(loaderData);
  const [changed, setChanged] = useState(false);
  if (counted !== loaderData) {
    setCounted(loaderData);
    setChanged(false);
  }
  const wanted = Number(size);
  const drawn = count === null ? wanted : Math.min(wanted, count);
  const expected = expectedInterval(drawn);

  return (
    <div className="max-w-3xl space-y-4">
      <Link
        to={`/projects/${projectId}/audits`}
        className="text-sm text-indigo-700 hover:underline"
      >
        ← Quality audits
      </Link>
      <h2 className="text-lg font-semibold">New audit</h2>
      {actionData?.error && <Alert>{actionData.error}</Alert>}
      <Form method="post" className="space-y-4">
        <input type="hidden" name="requestKey" value={loaderData.requestKey} />
        <Card className="space-y-4">
          <Field label="Name" htmlFor="name">
            <Input
              id="name"
              name="name"
              required
              maxLength={MAX_AUDIT_NAME}
              defaultValue={values.name}
            />
          </Field>
        </Card>
        <Card>
          <fieldset onChange={() => setChanged(true)}>
            <legend className="text-sm font-semibold">What to draw from</legend>
            <p className="mt-1 mb-3 text-sm text-slate-600">
              Accepted work, whether a reviewer saw it or not. Gold tasks, the qualification test
              and work with an open dispute are left out. Each filter narrows it down further.
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Choice
                name="batch"
                label="Batch"
                any="Every batch"
                options={batches}
                value={values.batch}
              />
              <Choice
                name="annotator"
                label="Annotator"
                any="Everyone"
                options={annotators}
                value={values.annotator}
              />
              <Choice
                name="reviewer"
                label="Reviewer"
                any="Any, or none"
                options={reviewers}
                value={values.reviewer}
                hint="Whose decision accepted the work"
              />
              <div className="grid grid-cols-2 gap-2">
                <Field label="Accepted from" htmlFor="from">
                  <Input id="from" type="date" name="from" defaultValue={values.from} />
                </Field>
                <Field label="to (UTC)" htmlFor="to">
                  <Input id="to" type="date" name="to" defaultValue={values.to} />
                </Field>
              </div>
            </div>
          </fieldset>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              formMethod="get"
              formNoValidate
              variant="secondary"
              disabled={busy}
            >
              Count
            </Button>
            <p role="status" className="text-sm text-slate-600">
              {loaderData.scopeError ??
                (changed
                  ? 'The filters changed. Count again to see how much matches.'
                  : count === 1
                    ? '1 submission matches.'
                    : `${count} submissions match.`)}
            </p>
          </div>
        </Card>
        <Card className="space-y-2">
          <Field label="How many to draw" htmlFor="size">
            <Input
              id="size"
              name="size"
              type="number"
              min={1}
              max={MAX_SAMPLE}
              required
              value={size}
              onChange={(event) => setSize(event.target.value)}
              className="max-w-32"
            />
          </Field>
          <p className="text-sm text-slate-600">
            {!changed && count !== null && count > 0 && wanted >= count
              ? 'Everything that matches is drawn, so the result is exact.'
              : expected &&
                `If one in ten of ${drawn} turned out wrong, the real error rate would most likely be ${describeInterval(expected)}. A larger sample narrows that down.`}
          </p>
        </Card>
        <Card>
          <fieldset>
            <legend className="text-sm font-semibold">Reviewers to ask</legend>
            <p className="mt-1 mb-3 text-sm text-slate-600">
              Admins and project managers can always audit. Nobody audits work they answered,
              reviewed or settled, so ask someone who did not review it.
            </p>
            {askable.length === 0 ? (
              <p className="text-sm text-slate-500">There are no reviewers on this project.</p>
            ) : (
              <div className="space-y-1 text-sm">
                {askable.map((r) => (
                  <label key={r.id} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      name="auditor"
                      value={r.id}
                      defaultChecked={values.auditors.includes(r.id)}
                    />
                    {r.name}
                  </label>
                ))}
              </div>
            )}
          </fieldset>
        </Card>
        <p className="text-sm text-slate-600">
          The sample is drawn once, when you press the button, and cannot be drawn again or removed.
        </p>
        <Button type="submit" disabled={busy}>
          Draw the sample
        </Button>
      </Form>
    </div>
  );
}
