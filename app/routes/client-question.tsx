import { randomUUID } from 'node:crypto';

import { data, Form, Link, useNavigation } from 'react-router';

import { TextField } from '~/components/client/text-field';
import { Alert, Badge, Button, Card } from '~/components/ui';
import { MAX_COMMENT_LENGTH } from '~/domain/comments';
import { requireUser } from '~/lib/auth.server';
import { formatDateTime } from '~/lib/format';
import { notFound } from '~/lib/http';
import { clientTitle } from '~/lib/meta';
import { requireClientProject } from '~/models/client-access.server';
import { clientThread } from '~/models/client-threads.server';
import { replyToThread } from '~/models/comments.server';

import type { Route } from './+types/client-question';

export function meta({ matches }: Route.MetaArgs) {
  return clientTitle(matches, 'Question');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request, { clients: true });
  const project = await requireClientProject(current, params.projectId);
  const thread = await clientThread(current, project, params.threadId);
  if (!thread) throw notFound('Question not found');
  // a new one with every page, so a form that is posted twice is one comment
  return { projectId: project.id, thread, replyKey: randomUUID() };
}

/** POST: a reply. `key` is the one the page came with. */
export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request, { clients: true });
  const project = await requireClientProject(current, params.projectId);
  if (!(await clientThread(current, project, params.threadId))) {
    throw notFound('Question not found');
  }
  const form = await request.formData();
  const result = await replyToThread(current, params.threadId, {
    body: form.get('body'),
    key: form.get('key'),
  });
  // only that it worked: the thread in the answer is as colleagues see it
  if (result.ok) return { ok: true as const, error: null };
  if (result.error === 'not_found') throw notFound('Question not found');
  return data(
    { ok: false as const, error: result.message ?? 'That reply cannot be posted.' },
    { status: result.error === 'limited' ? 429 : result.error === 'full' ? 409 : 400 },
  );
}

export function shouldRevalidate() {
  return true;
}

export default function ClientQuestion({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, thread, replyKey } = loaderData;
  const base = `/client/projects/${projectId}`;
  return (
    <div className="max-w-3xl space-y-4">
      <Link to={`${base}/questions`} className="text-sm text-indigo-700 hover:underline">
        ← All questions
      </Link>
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="min-w-0 text-lg font-semibold break-all">
            {thread.externalId ? `About ${thread.externalId}` : 'About a task'}
          </h2>
          {thread.status === 'RESOLVED' && <Badge>Resolved</Badge>}
        </div>
        <p className="text-sm text-slate-600">
          {thread.about}
          {thread.taskId ? (
            <>
              {thread.about && ' · '}
              <Link
                to={`${base}/tasks/${thread.taskId}`}
                className="text-indigo-700 hover:underline"
              >
                See the task and its result
              </Link>
            </>
          ) : (
            <>{thread.about && ' · '}This task has no result yet.</>
          )}
        </p>
      </div>
      <blockquote className="border-l-4 border-slate-200 pl-4 text-sm break-words text-slate-700">
        {thread.preview}
      </blockquote>
      <ul className="space-y-3">
        {thread.comments.map((c) => (
          <li key={c.id}>
            <Card className="p-4 text-sm">
              <div className="mb-1 text-xs text-slate-600">
                <span className="font-medium text-slate-800">{c.mine ? 'You' : c.author}</span> ·{' '}
                {formatDateTime(c.createdAt)}
              </div>
              {c.body === null ? (
                <p className="text-slate-600 italic">This comment was removed.</p>
              ) : (
                <p className="break-words whitespace-pre-wrap">{c.body}</p>
              )}
            </Card>
          </li>
        ))}
      </ul>
      {actionData?.error && (
        <div role="alert">
          <Alert>{actionData.error}</Alert>
        </div>
      )}
      <Reply
        key={thread.comments.length}
        replyKey={replyKey}
        resolved={thread.status === 'RESOLVED'}
      />
    </div>
  );
}

function Reply({ replyKey, resolved }: { replyKey: string; resolved: boolean }) {
  const busy = useNavigation().state !== 'idle';
  return (
    <Form method="post" className="space-y-3">
      <input type="hidden" name="key" value={replyKey} />
      <TextField
        label="Your reply"
        hint="The people who work on this task read it."
        name="body"
        max={MAX_COMMENT_LENGTH}
        required
      />
      <Button disabled={busy}>{resolved ? 'Reply and reopen' : 'Reply'}</Button>
    </Form>
  );
}
