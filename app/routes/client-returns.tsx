import { data, Form, Link, useNavigation } from 'react-router';

import { TextField } from '~/components/client/text-field';
import { Pagination } from '~/components/pagination';
import { Alert, Button, Card, EmptyState } from '~/components/ui';
import { MAX_CLIENT_NOTE, parseClientText } from '~/domain/client-access';
import { taskPreview } from '~/domain/preview';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { formatDateTime } from '~/lib/format';
import { badRequest } from '~/lib/http';
import { projectTitle } from '~/lib/meta';
import { paginate, readPage } from '~/lib/pagination';
import { can } from '~/lib/permissions';
import {
  countOpenReturns,
  keepRest,
  listOpenReturns,
  openReturnBatches,
} from '~/models/client-batches.server';
import { projectSchema, requireProject } from '~/models/projects.server';

import type { Route } from './+types/client-returns';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'From the client');
}

/** What clients sent back, for the reviewers. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'review');
  const page = paginate(await countOpenReturns(project.id), readPage(new URL(request.url)));
  const schema = projectSchema(project);
  return {
    projectId: project.id,
    canManage: can(current.membership.role, 'manageProjects'),
    page,
    batches: await openReturnBatches(project.id),
    tasks: (await listOpenReturns(project.id, page)).map((r) => ({
      id: r.id,
      position: r.task.position,
      externalId: r.task.externalId,
      preview: taskPreview(schema, r.task.data, 80),
      batch: r.batch.name,
      note: r.note,
      sentBackAt: r.verdict?.createdAt ?? null,
    })),
  };
}

/** POST: a manager keeps the results of all that is left of a batch, with one answer. */
export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const form = await request.formData();
  if (form.get('intent') !== 'keep-rest') throw badRequest('Unknown action');
  const batchId = String(form.get('batchId') ?? '');
  const reply = parseClientText(form.get('reply'), {
    max: MAX_CLIENT_NOTE,
    required: 'Tell the client why the results stand.',
  });
  if (!reply.ok) return data({ error: reply.error, batchId }, { status: 400 });
  const person = { userId: current.user.id, role: current.membership.role };
  const { kept, left } = await keepRest(project, batchId, person, reply.value);
  if (kept === 0) {
    return data(
      {
        error:
          left > 0
            ? 'You had a hand in the work of every task that is left, so someone else has to look at them.'
            : 'Nothing of that batch is waiting any more.',
        batchId,
      },
      { status: 409 },
    );
  }
  return redirectWithFlash(
    request,
    `/projects/${project.id}/client-returns`,
    `Kept the results of ${kept === 1 ? '1 task' : `${kept} tasks`}.${
      left > 0
        ? ` ${left} more ${left === 1 ? 'needs' : 'need'} someone else, because you had a hand in the work.`
        : ' The batch is with the client again.'
    }`,
  );
}

export function shouldRevalidate() {
  return true;
}

export default function ClientReturns({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, tasks, batches, page, canManage } = loaderData;
  const busy = useNavigation().state !== 'idle';
  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/projects/${projectId}/review`}
          className="text-sm text-indigo-700 hover:underline"
        >
          ← Review queue
        </Link>
        <h2 className="mt-2 text-lg font-semibold">Sent back by the client</h2>
        <p className="mt-1 max-w-3xl text-sm text-slate-600">
          The client looked at the results of these tasks and sent them back. Keep a result or
          correct it, and answer the client. The submissions, their reviews and their pay stay as
          they are, and the annotators are not asked to do anything.
        </p>
      </div>
      {tasks.length === 0 ? (
        <EmptyState title="Nothing from the client">
          Tasks a client sends back wait here for a second look.
        </EmptyState>
      ) : (
        <>
          <div className="space-y-3">
            {batches.map((b) => (
              <Card key={b.id} className="space-y-2 text-sm">
                <h3 className="font-semibold break-words">
                  {b.name}{' '}
                  <span className="font-normal text-slate-600">
                    · {b.open === 1 ? '1 task' : `${b.open} tasks`} left
                  </span>
                </h3>
                {b.comment && (
                  <p className="border-l-4 border-slate-200 pl-3 break-words whitespace-pre-wrap">
                    {b.by}: {b.comment}
                  </p>
                )}
                {canManage && (
                  <details open={actionData?.batchId === b.id || undefined}>
                    <summary className="cursor-pointer text-indigo-700">
                      Keep all that is left
                    </summary>
                    <Form method="post" className="mt-2 max-w-xl space-y-3">
                      {actionData?.batchId === b.id && <Alert>{actionData.error}</Alert>}
                      <input type="hidden" name="batchId" value={b.id} />
                      <TextField
                        label="Why the results stand"
                        hint="The client reads this at each of the tasks."
                        name="reply"
                        max={MAX_CLIENT_NOTE}
                        required
                        rows={2}
                      />
                      <Button name="intent" value="keep-rest" variant="secondary" disabled={busy}>
                        Keep {b.open === 1 ? 'it' : `these ${b.open} results`}
                      </Button>
                    </Form>
                  </details>
                )}
              </Card>
            ))}
          </div>
          <ul className="divide-y divide-slate-100 rounded-lg bg-white text-sm shadow-sm ring-1 ring-slate-200">
            {tasks.map((t) => (
              <li key={t.id} className="px-4 py-3">
                <Link
                  to={`/projects/${projectId}/client-returns/${t.id}`}
                  className="block truncate hover:text-indigo-700"
                >
                  <span className="mr-2 text-slate-600">#{t.position}</span>
                  {t.externalId && (
                    <span className="mr-2 font-mono text-xs text-slate-600">{t.externalId}</span>
                  )}
                  {t.preview}
                </Link>
                {t.note && <p className="break-words text-slate-700">“{t.note}”</p>}
                <p className="text-xs text-slate-600">
                  {t.batch}
                  {t.sentBackAt && ` · sent back ${formatDateTime(t.sentBackAt)}`}
                </p>
              </li>
            ))}
          </ul>
          <Pagination info={page} />
        </>
      )}
    </div>
  );
}
