import { randomUUID } from 'node:crypto';

import { data, Link, useNavigation } from 'react-router';

import { NoStorage, ScheduledExportForm } from '~/components/scheduled-exports';
import { Alert, Card } from '~/components/ui';
import { parseExportForm } from '~/domain/scheduled-exports';
import { exportFormatsFor } from '~/domain/export';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { badRequest } from '~/lib/http';
import { projectTitle } from '~/lib/meta';
import { projectSchema, requireProject } from '~/models/projects.server';
import { canStoreExports, createExport, exportForm } from '~/models/scheduled-exports.server';

import type { Route } from './+types/scheduled-export-new';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'New scheduled export');
}

/** The filter is in the address, in the words of the task table, which links here with its own. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'exportLabels');
  return {
    projectId: project.id,
    storage: canStoreExports(),
    form: await exportForm(project, new URL(request.url).searchParams.toString()),
    // the same form posted twice makes one export
    requestKey: randomUUID(),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'exportLabels');
  const form = await request.formData();
  const requestKey = String(form.get('requestKey') ?? '').trim();
  if (!requestKey || requestKey.length > 64) throw badRequest('Unknown form');
  if (!canStoreExports()) {
    return data({ errors: null, error: 'This server has no storage for files.' }, { status: 409 });
  }
  const parsed = parseExportForm(form, exportFormatsFor(projectSchema(project).kind));
  if (!parsed.ok) return data({ errors: parsed.errors, error: null }, { status: 400 });
  const made = await createExport(project, current.user.id, { ...parsed.value, requestKey });
  if (!made.ok) return data({ errors: null, error: made.error }, { status: 409 });
  return redirectWithFlash(
    request,
    `/projects/${project.id}/export/schedules/${made.id}`,
    'The export is scheduled.',
  );
}

export default function ScheduledExportNew({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, storage, form, requestKey } = loaderData;
  const busy = useNavigation().state !== 'idle';
  return (
    <div className="max-w-2xl space-y-4">
      <Link
        to={`/projects/${projectId}/export`}
        className="text-sm text-indigo-700 hover:underline"
      >
        ← Export
      </Link>
      <h2 className="text-lg font-semibold">New export on a schedule</h2>
      {actionData?.error && <Alert>{actionData.error}</Alert>}
      {storage ? (
        <Card>
          <ScheduledExportForm
            projectId={projectId}
            initial={null}
            hidden={{ requestKey }}
            form={form}
            errors={actionData?.errors ?? null}
            busy={busy}
          />
        </Card>
      ) : (
        <NoStorage />
      )}
    </div>
  );
}
