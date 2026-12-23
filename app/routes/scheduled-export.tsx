import { randomUUID } from 'node:crypto';

import { data, Link, useNavigation } from 'react-router';

import { useRefreshWhile } from '~/components/dataset-versions';
import { Pagination } from '~/components/pagination';
import {
  ExportActions,
  ExportRuns,
  NextTimes,
  NoStorage,
  ScheduledExportForm,
} from '~/components/scheduled-exports';
import { Alert, Badge, Card, EmptyState } from '~/components/ui';
import { exportFormatsFor } from '~/domain/export';
import { parseExportForm } from '~/domain/scheduled-exports';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { formatDateTime } from '~/lib/format';
import { badRequest, notFound } from '~/lib/http';
import { projectTitle } from '~/lib/meta';
import { projectSchema, requireProject } from '~/models/projects.server';
import {
  canStoreExports,
  changeExport,
  exportForm,
  exportPage,
  removeExport,
  requireExport,
  startByHand,
  startOver,
  switchExport,
} from '~/models/scheduled-exports.server';

import type { Route } from './+types/scheduled-export';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Scheduled export');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'exportLabels');
  const schedule = await requireExport(project, params.scheduleId);
  const shown = await exportPage(project, schedule, new URL(request.url));
  return {
    projectId: project.id,
    storage: canStoreExports(),
    schedule: shown,
    form: await exportForm(project, shown.input?.settings.query ?? ''),
    // the button pressed twice writes one file
    requestKey: randomUUID(),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'exportLabels');
  const { id } = await requireExport(project, params.scheduleId);
  const actorId = current.user.id;
  const form = await request.formData();
  const page = `/projects/${project.id}/export/schedules/${id}`;
  const back = (message: string) => redirectWithFlash(request, page, message);
  const noStorage = () =>
    data({ errors: null, error: 'This server has no storage for files.' }, { status: 409 });

  switch (form.get('intent')) {
    case 'write': {
      const requestKey = String(form.get('requestKey') ?? '').trim();
      if (!requestKey || requestKey.length > 64) throw badRequest('Unknown form');
      if (!canStoreExports()) return noStorage();
      const started = await startByHand(project, actorId, id, requestKey);
      if (started === 'gone') throw notFound('Scheduled export not found');
      return back(
        started === 'waiting'
          ? 'A file is about to be written already.'
          : 'The file is being written. You can leave this page.',
      );
    }
    case 'switch': {
      const on = form.get('on') === 'yes';
      if (on && !canStoreExports()) return noStorage();
      const changed = await switchExport(project, actorId, id, on);
      return back(!changed ? 'Nothing was changed.' : on ? 'Turned on.' : 'Turned off.');
    }
    case 'start-over': {
      const changed = await startOver(project, actorId, id);
      return back(changed ? 'The next file holds everything again.' : 'Nothing was changed.');
    }
    case 'remove': {
      if (!(await removeExport(project, actorId, id))) {
        throw notFound('Scheduled export not found');
      }
      return redirectWithFlash(
        request,
        `/projects/${project.id}/export`,
        'The export was removed. Its files go within a moment.',
      );
    }
    case 'save': {
      const parsed = parseExportForm(form, exportFormatsFor(projectSchema(project).kind));
      if (!parsed.ok) return data({ errors: parsed.errors, error: null }, { status: 400 });
      const version = String(form.get('version') ?? '');
      const result = await changeExport(project, actorId, id, version, parsed.value);
      switch (result) {
        case 'gone':
          throw notFound('Scheduled export not found');
        case 'stale':
          return data(
            {
              errors: null,
              error:
                'Somebody changed this export since you opened the page. Load it again to see it as it is now.',
            },
            { status: 409 },
          );
        case 'unchanged':
          return back('Nothing was changed.');
        case 'changed':
          return back('Saved.');
      }
    }
  }
  throw badRequest('Unknown action');
}

export default function ScheduledExport({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, storage, schedule, form, requestKey } = loaderData;
  const { input } = schedule;
  const busy = useNavigation().state !== 'idle';
  useRefreshWhile(storage && schedule.underway);
  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/projects/${projectId}/export`}
          className="text-sm text-indigo-700 hover:underline"
        >
          ← Export
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <h2 className="min-w-0 text-lg font-semibold break-words">{schedule.name}</h2>
          <Badge tone={schedule.enabled ? 'emerald' : 'slate'}>
            {schedule.enabled ? 'On' : 'Off'}
          </Badge>
        </div>
        <p className="text-sm text-slate-600">
          Made by {schedule.madeBy} on {formatDateTime(schedule.madeAt)}. It belongs to the project
          and goes on when they leave.
        </p>
      </div>
      {actionData?.error && <Alert>{actionData.error}</Alert>}
      {!storage && <NoStorage />}
      {schedule.failures > 1 && (
        <Alert>
          The last {schedule.failures} files could not be written. The list says why, and it is
          tried again the next time.
        </Alert>
      )}
      <Card className="space-y-4">
        <p className="text-sm break-words">
          {schedule.sentence ?? 'The settings can no longer be read. Set them again below.'}
        </p>
        {schedule.next.length > 0 && (
          <div>
            <h3 className="text-sm font-medium">The next three times</h3>
            <NextTimes times={schedule.next} />
          </div>
        )}
        <p className="text-sm text-slate-600">
          Folder in the storage: <code className="text-xs break-all">{schedule.folder}</code>
        </p>
        <ExportActions
          enabled={schedule.enabled}
          content={input?.settings.content ?? null}
          storage={storage}
          timed={input?.times.days !== 'never'}
          requestKey={requestKey}
          busy={busy}
        />
      </Card>
      <div className="grid items-start gap-6 xl:grid-cols-2">
        <section aria-labelledby="export-files" className="min-w-0 space-y-3">
          <h3 id="export-files" className="font-semibold">
            What was written
          </h3>
          {schedule.runs.length === 0 ? (
            <EmptyState title="No file yet">
              Each file is listed here with its size, its tasks and what went wrong.
            </EmptyState>
          ) : (
            <ExportRuns projectId={projectId} runs={schedule.runs} />
          )}
          <Pagination info={schedule.page} />
        </section>
        <section aria-labelledby="export-settings" className="min-w-0 space-y-3">
          <h3 id="export-settings" className="font-semibold">
            Settings
          </h3>
          <Card>
            <ScheduledExportForm
              // saved, the form starts from what was saved
              key={schedule.version}
              projectId={projectId}
              initial={input ?? null}
              hidden={{ version: schedule.version }}
              form={form}
              errors={actionData?.errors ?? null}
              busy={busy}
            />
          </Card>
        </section>
      </div>
    </div>
  );
}
