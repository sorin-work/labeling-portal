import { data, Form, Link, useNavigation } from 'react-router';

import { TextField } from '~/components/client/text-field';
import { Pagination } from '~/components/pagination';
import { ProgressLine } from '~/components/client/progress-line';
import { Alert, Badge, Button, Card, cx, EmptyState } from '~/components/ui';
import {
  acceptRefusal,
  CLIENT_STATE_BADGES,
  clientBatchState,
  DECISION_REFUSALS,
  MAX_CLIENT_COMMENT,
  parseClientText,
  sendBackRefusal,
} from '~/domain/client-access';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { formatDateTime } from '~/lib/format';
import { badRequest, notFound } from '~/lib/http';
import { clientTitle } from '~/lib/meta';
import { readPage } from '~/lib/pagination';
import { requireClientProject } from '~/models/client-access.server';
import { decideOnBatch, unmarkTask } from '~/models/client-batches.server';
import { clientBatch } from '~/models/client-events.server';
import {
  clientTasks,
  clientVerdicts,
  readTaskView,
  type ClientTaskView,
  type MarkState,
} from '~/models/client-view.server';

import type { Route } from './+types/client-batch';

export function meta({ matches, data: loaded }: Route.MetaArgs) {
  return clientTitle(matches, loaded?.batch.name ?? 'Batch');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request, { clients: true });
  const project = await requireClientProject(current, params.projectId);
  const batch = await clientBatch(project.id, params.batchId);
  if (!batch) throw notFound('Batch not found');
  const url = new URL(request.url);
  const view = readTaskView(url.searchParams.get('show'));
  const [list, verdicts] = await Promise.all([
    clientTasks(project, batch, view, readPage(url)),
    clientVerdicts(batch.id),
  ]);
  return { projectId: project.id, batch, view, ...list, verdicts };
}

/** POST: a client accepts the batch, sends it back, or takes a mark off a task. */
export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request, { clients: true });
  const project = await requireClientProject(current, params.projectId, 'decideOnBatches');
  const batch = await clientBatch(project.id, params.batchId);
  if (!batch) throw notFound('Batch not found');
  const form = await request.formData();
  const intent = form.get('intent');
  const here = `/client/projects/${project.id}/batches/${batch.id}`;

  if (intent === 'unmark') {
    await unmarkTask(project.id, String(form.get('taskId') ?? ''));
    return redirectWithFlash(request, here, 'The mark is off.');
  }
  if (intent !== 'accept' && intent !== 'send-back') throw badRequest('Unknown action');

  const back = intent === 'send-back';
  const comment = parseClientText(form.get('comment'), {
    max: MAX_CLIENT_COMMENT,
    ...(back
      ? { required: 'Say what is wrong, so that the reviewers know what to look for.' }
      : {}),
  });
  if (!comment.ok) return data({ error: comment.error, intent }, { status: 400 });
  const round = Number(form.get('round'));
  if (!Number.isInteger(round)) throw badRequest('Unknown round');
  const decided = await decideOnBatch(project, batch.id, current.user, {
    round,
    comment: comment.value,
    ...(back
      ? { decision: 'SENT_BACK', which: form.get('which') === 'all' ? 'all' : 'marked' }
      : { decision: 'ACCEPTED' }),
  });
  if (!decided.ok) {
    if (decided.error === 'not_found') throw notFound('Batch not found');
    return data({ error: DECISION_REFUSALS[decided.error], intent }, { status: 409 });
  }
  return redirectWithFlash(
    request,
    here,
    back
      ? `Sent back ${decided.tasks === 1 ? '1 task' : `${decided.tasks} tasks`}. You are told when the reviewers have looked at ${decided.tasks === 1 ? 'it' : 'all of them'}.`
      : 'Accepted. Thank you.',
  );
}

/** Also after a refusal: the page then shows how the batch stands now. */
export function shouldRevalidate() {
  return true;
}

const MARKS: Record<MarkState, { label: string; tone: 'amber' | 'sky' | 'slate' | 'emerald' }> = {
  marked: { label: 'Marked as wrong', tone: 'amber' },
  with_reviewers: { label: 'With the reviewers', tone: 'sky' },
  kept: { label: 'Looked at again, kept', tone: 'slate' },
  corrected: { label: 'Corrected', tone: 'emerald' },
};

const VIEWS: Record<ClientTaskView, string> = {
  all: 'All finished',
  marked: 'Marked',
  returned: 'Sent back',
  changed: 'Changed since accepted',
};

type LoaderData = Route.ComponentProps['loaderData'];

export default function ClientBatch({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, batch, verdicts } = loaderData;
  const state = clientBatchState(batch);
  const badge = CLIENT_STATE_BADGES[state];
  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/client/projects/${projectId}`}
          className="text-sm text-indigo-700 hover:underline"
        >
          ← All batches
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <h2 className="min-w-0 text-lg font-semibold break-words">{batch.name}</h2>
          <Badge tone={badge.tone}>{state === 'ready' ? 'Waiting for you' : badge.label}</Badge>
        </div>
      </div>
      {actionData?.error && (
        <div role="alert">
          <Alert>{actionData.error}</Alert>
        </div>
      )}
      <Card>
        <ProgressLine label="Tasks" finished={batch.finished} total={batch.total} />
        <p className="mt-3 text-sm text-slate-600">{standing(batch)}</p>
      </Card>
      <Decide key={batch.round} batch={batch} />
      <Tasks loaderData={loaderData} />
      {verdicts.length > 0 && (
        <section>
          <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">
            Your decisions
          </h3>
          <ul className="divide-y divide-slate-100 rounded-lg bg-white text-sm shadow-sm ring-1 ring-slate-200">
            {verdicts.map((v) => (
              <li key={v.id} className="px-4 py-3">
                <div>
                  <span className="font-medium">{v.by}</span>{' '}
                  {v.decision === 'ACCEPTED'
                    ? 'accepted the batch'
                    : `sent back ${v.tasks === 1 ? '1 task' : `${v.tasks} tasks`}`}{' '}
                  <span className="text-slate-600">· {formatDateTime(v.createdAt)}</span>
                </div>
                {v.comment && (
                  <p className="mt-1 break-words whitespace-pre-wrap text-slate-700">{v.comment}</p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** What the state of the batch means for the person reading. */
function standing(batch: LoaderData['batch']): string {
  switch (clientBatchState(batch)) {
    case 'empty':
    case 'working':
      return 'You can look at the finished tasks and mark what is wrong. You accept the batch or send it back once all of it is finished.';
    case 'ready':
      return 'All tasks are finished. Look through them, mark what is wrong, and then accept the batch or send it back.';
    case 'sent_back':
      return `The reviewers are looking at what you sent back: ${batch.open === 1 ? '1 task is' : `${batch.open} tasks are`} left. You can decide again after that.`;
    case 'accepted':
      return 'You accepted this batch. If a result in it changes after all, you are told and see which one.';
    case 'accepted_changed':
      return batch.changed > 0
        ? `You accepted this batch, and ${batch.changed === 1 ? 'the result of 1 task' : `the results of ${batch.changed} tasks`} changed after that. Look at what changed, then accept the batch again or send it back.`
        : 'You accepted this batch, and some of its tasks are being worked on again.';
  }
}

function Decide({ batch }: { batch: LoaderData['batch'] }) {
  const busy = useNavigation().state !== 'idle';
  // sending back works in every state that accepting does, and in one more
  const refusal = sendBackRefusal(batch, batch.marks, 'all');
  if (refusal) return null;
  const cannotAccept = acceptRefusal(batch, batch.marks);
  const marked = batch.marks === 1 ? '1 marked task' : `${batch.marks} marked tasks`;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {cannotAccept !== 'already_accepted' && (
        <Card>
          <h3 className="text-sm font-semibold">Accept the batch</h3>
          {cannotAccept ? (
            <p className="mt-2 text-sm text-slate-600">{DECISION_REFUSALS[cannotAccept]}</p>
          ) : (
            <Form method="post" className="mt-3 space-y-3">
              <input type="hidden" name="round" value={batch.round} />
              <TextField
                label="Comment (optional)"
                name="comment"
                max={MAX_CLIENT_COMMENT}
                rows={2}
              />
              <Button name="intent" value="accept" disabled={busy}>
                {batch.changed > 0 ? 'Accept it as it is now' : 'Accept the batch'}
              </Button>
            </Form>
          )}
        </Card>
      )}
      <Card>
        <h3 className="text-sm font-semibold">Send it back</h3>
        <Form method="post" className="mt-3 space-y-3">
          <input type="hidden" name="round" value={batch.round} />
          <fieldset className="space-y-1 text-sm">
            <legend className="sr-only">What to send back</legend>
            <label className="flex items-start gap-2">
              <input
                type="radio"
                name="which"
                value="marked"
                required
                disabled={batch.marks === 0}
                defaultChecked={batch.marks > 0}
                className="mt-1"
              />
              {batch.marks > 0
                ? `The ${marked}`
                : 'The marked tasks (none yet: open a task to mark it)'}
            </label>
            <label className="flex items-start gap-2">
              <input type="radio" name="which" value="all" required className="mt-1" />
              All {batch.total === 1 ? 'of it' : `${batch.total} tasks`}
            </label>
          </fieldset>
          <TextField
            label="What is wrong"
            hint="The reviewers read this. They look at the results again and answer for each task."
            name="comment"
            max={MAX_CLIENT_COMMENT}
            required
          />
          <Button name="intent" value="send-back" variant="secondary" disabled={busy}>
            Send back
          </Button>
        </Form>
      </Card>
    </div>
  );
}

function Tasks({ loaderData }: { loaderData: LoaderData }) {
  const { projectId, batch, tasks, page, view } = loaderData;
  const base = `/client/projects/${projectId}`;
  const views = (Object.keys(VIEWS) as ClientTaskView[]).filter(
    (v) => v !== 'changed' || batch.decision === 'ACCEPTED' || v === view,
  );
  return (
    <section>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Tasks</h3>
        <nav aria-label="Which tasks" className="flex flex-wrap gap-1 text-sm">
          {views.map((v) => (
            <Link
              key={v}
              to={v === 'all' ? '?' : `?show=${v}`}
              preventScrollReset
              aria-current={v === view ? 'true' : undefined}
              className={cx(
                'rounded-md px-2 py-1',
                v === view
                  ? 'bg-indigo-50 font-medium text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100',
              )}
            >
              {VIEWS[v]}
            </Link>
          ))}
        </nav>
      </div>
      {tasks.length === 0 ? (
        <EmptyState title={view === 'all' ? 'No finished tasks yet' : 'No task matches'}>
          {view === 'all'
            ? 'A task shows up here once its result is final.'
            : 'Choose another list above.'}
        </EmptyState>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-lg bg-white text-sm shadow-sm ring-1 ring-slate-200">
          {tasks.map((task) => (
            <li key={task.id} className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:gap-3">
              <div className="min-w-0 flex-1">
                <Link
                  to={`${base}/tasks/${task.id}`}
                  className="block truncate hover:text-indigo-700"
                >
                  {task.externalId && (
                    <span className="mr-2 font-mono text-xs text-slate-600">{task.externalId}</span>
                  )}
                  {task.preview}
                </Link>
                <div className="truncate text-slate-600">
                  {task.result ?? 'The answers have nothing in common'}
                </div>
                {task.mark?.note && (
                  <div className="truncate text-xs text-slate-600">“{task.mark.note}”</div>
                )}
              </div>
              {task.mark && (
                <div className="flex shrink-0 items-center gap-2 self-start">
                  <Badge tone={MARKS[task.mark.state].tone}>{MARKS[task.mark.state].label}</Badge>
                  {task.mark.state === 'marked' && (
                    <Form method="post" preventScrollReset>
                      <input type="hidden" name="taskId" value={task.id} />
                      <button
                        name="intent"
                        value="unmark"
                        className="rounded px-1.5 py-0.5 text-xs text-slate-700 hover:bg-slate-100"
                      >
                        Take off
                        <span className="sr-only">
                          {' '}
                          the mark from {task.externalId ?? 'this task'}
                        </span>
                      </button>
                    </Form>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <Pagination info={page} />
    </section>
  );
}
