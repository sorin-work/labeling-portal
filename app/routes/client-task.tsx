import { data, Form, Link, useNavigation } from 'react-router';

import { TextField } from '~/components/client/text-field';
import { LabelingInterface } from '~/components/labeling';
import { Alert, Badge, Button, Card } from '~/components/ui';
import type { Answer } from '~/domain/answers';
import { MAX_CLIENT_NOTE, parseClientText } from '~/domain/client-access';
import type { TaskSchema } from '~/domain/task-schema';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { badRequest, notFound } from '~/lib/http';
import { clientTitle } from '~/lib/meta';
import { requireClientProject } from '~/models/client-access.server';
import { markTask, unmarkTask } from '~/models/client-batches.server';
import { clientTask } from '~/models/client-view.server';
import { projectSchema } from '~/models/projects.server';

import type { Route } from './+types/client-task';

export function meta({ matches }: Route.MetaArgs) {
  return clientTitle(matches, 'Task');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request, { clients: true });
  const project = await requireClientProject(current, params.projectId);
  const task = await clientTask(current, project, params.taskId);
  if (!task) throw notFound('Task not found');
  return { projectId: project.id, schema: projectSchema(project), task };
}

/** POST: marks the task as wrong, changes the note of the mark, or takes it off. */
export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request, { clients: true });
  const project = await requireClientProject(current, params.projectId, 'decideOnBatches');
  const form = await request.formData();
  const intent = form.get('intent');
  const here = `/client/projects/${project.id}/tasks/${params.taskId}`;
  if (intent === 'unmark') {
    await unmarkTask(project.id, params.taskId);
    return redirectWithFlash(request, here, 'The mark is off.');
  }
  if (intent !== 'mark') throw badRequest('Unknown action');
  const note = parseClientText(form.get('note'), { max: MAX_CLIENT_NOTE });
  if (!note.ok) return data({ error: note.error }, { status: 400 });
  const marked = await markTask(project.id, params.taskId, current.user.id, note.value);
  if (!marked.ok) {
    if (marked.error === 'not_found') throw notFound('Task not found');
    return data(
      { error: 'This batch is with the reviewers. You can mark tasks again when it is back.' },
      { status: 409 },
    );
  }
  return redirectWithFlash(
    request,
    here,
    'Marked. The reviewers get it when you send the batch back.',
  );
}

export function shouldRevalidate() {
  return true;
}

const OUTCOMES = {
  marked: '',
  with_reviewers: 'You sent this task back. The reviewers have not looked at it yet.',
  kept: 'You sent this task back. The reviewers looked again and kept the result.',
  corrected: 'You sent this task back, and its result was corrected.',
} as const;

export default function ClientTask({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, schema, task } = loaderData;
  const busy = useNavigation().state !== 'idle';
  const base = `/client/projects/${projectId}`;
  const marked = task.mark !== null;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to={`${base}/batches/${task.batch.id}`}
          className="min-w-0 text-sm break-words text-indigo-700 hover:underline"
        >
          ← {task.batch.name}
        </Link>
        <nav aria-label="Finished tasks of this batch" className="flex gap-4 text-sm">
          <Step to={task.before && `${base}/tasks/${task.before}`}>Previous task</Step>
          <Step to={task.after && `${base}/tasks/${task.after}`}>Next task</Step>
        </nav>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 text-lg font-semibold break-all">{task.externalId ?? 'Task'}</h2>
        {marked && <Badge tone="amber">Marked as wrong</Badge>}
      </div>
      {actionData?.error && (
        <div role="alert">
          <Alert>{actionData.error}</Alert>
        </div>
      )}
      {task.acceptedAs && (
        <Alert tone="info">
          This result changed after you accepted the batch. What you accepted is shown below it.
        </Alert>
      )}
      <Card>
        <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">
          Result
        </h3>
        {!task.result && (
          <p className="mb-3 text-sm text-slate-600">
            The answers have nothing in common that could stand for the task. They are shown below.
          </p>
        )}
        <ReadOnly schema={schema} data={task.data} answer={task.result} />
      </Card>
      {task.acceptedAs && (
        <Card>
          <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">
            What you accepted
          </h3>
          <ReadOnly schema={schema} data={task.data} answer={task.acceptedAs.answer} />
        </Card>
      )}
      <Card>
        <h3 className="text-sm font-semibold">Is this wrong?</h3>
        {task.canMark ? (
          <>
            <p className="mt-1 text-sm text-slate-600">
              Mark the task, and it goes to the reviewers when you send the batch back.
            </p>
            <Form method="post" className="mt-3 space-y-3" key={task.id}>
              <TextField
                label="What is wrong (optional)"
                name="note"
                max={MAX_CLIENT_NOTE}
                rows={2}
                defaultValue={task.mark ?? ''}
              />
              <div className="flex flex-wrap gap-2">
                <Button name="intent" value="mark" variant="secondary" disabled={busy}>
                  {marked ? 'Save the note' : 'Mark as wrong'}
                </Button>
                {marked && (
                  <Button name="intent" value="unmark" variant="ghost" disabled={busy}>
                    Take the mark off
                  </Button>
                )}
              </div>
            </Form>
          </>
        ) : (
          <p className="mt-1 text-sm text-slate-600">
            This batch is with the reviewers. You can mark tasks again when it is back.
          </p>
        )}
      </Card>
      {task.history.length > 0 && (
        <Card>
          <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">
            What came of it
          </h3>
          <ul className="space-y-4 text-sm">
            {task.history.map((h) => (
              <li key={h.id} className="space-y-1">
                <p>{OUTCOMES[h.state]}</p>
                {h.note && (
                  <p className="break-words whitespace-pre-wrap text-slate-600">
                    Your note: {h.note}
                  </p>
                )}
                {h.reply && (
                  <p className="border-l-4 border-slate-200 pl-3 break-words whitespace-pre-wrap">
                    {h.reply}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {task.answers.length > 0 && (
        <section className="space-y-3">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
            The answers it was made from
          </h3>
          {task.answers.map((a) => (
            <Card key={a.by}>
              <h4 className="mb-3 text-sm font-medium">{a.by}</h4>
              <ReadOnly schema={schema} data={task.data} answer={a.answer} />
            </Card>
          ))}
        </section>
      )}
    </div>
  );
}

function ReadOnly({
  schema,
  data: row,
  answer,
}: {
  schema: TaskSchema;
  data: Record<string, unknown>;
  answer: Answer | null;
}) {
  return (
    <LabelingInterface schema={schema} data={row} value={answer} onChange={() => {}} readOnly />
  );
}

function Step({ to, children }: { to: string | null; children: string }) {
  if (!to) return <span className="text-slate-500">{children}</span>;
  return (
    <Link to={to} className="text-indigo-700 hover:underline">
      {children}
    </Link>
  );
}
