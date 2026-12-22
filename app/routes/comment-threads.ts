import { requireUser } from '~/lib/auth.server';
import { flashHeaders } from '~/lib/flash.server';
import { jsonError, requireSameOrigin } from '~/lib/http';
import {
  editComment,
  openThread,
  panelView,
  removeComment,
  replyToThread,
  setThreadForClients,
  setThreadResolved,
  type CommentError,
  type CommentResult,
  type PanelPlace,
} from '~/models/comments.server';
import { releaseAssignment } from '~/models/queue.server';

import type { Route } from './+types/comment-threads';

const NO_STORE = { 'Cache-Control': 'no-store' };

function readPlace(params: URLSearchParams): PanelPlace | null {
  const assignmentId = params.get('assignmentId');
  const taskId = params.get('taskId');
  const threadId = params.get('threadId');
  if (threadId) return { threadId };
  if (assignmentId) return { assignmentId };
  return taskId ? { taskId } : null;
}

/**
 * GET: the threads of one place, for the comment panel. The panel lives on
 * the labeling and review pages and talks to this route with `fetch`, so
 * nothing it does submits or reloads the page around it. What someone may
 * not see answers 404, the same as what does not exist.
 */
export async function loader({ request }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const place = readPlace(new URL(request.url).searchParams);
  const view = place && (await panelView(current, place));
  if (!view) return jsonError('not_found', 404);
  return Response.json({ ok: true, ...view }, { headers: NO_STORE });
}

const REFUSALS: Record<CommentError, { status: number; message: string }> = {
  not_found: { status: 404, message: 'This thread or task is not there any more.' },
  forbidden: { status: 403, message: 'You cannot do that.' },
  invalid: { status: 400, message: 'That comment cannot be posted.' },
  limited: { status: 429, message: 'Too many comments in a short time.' },
  full: { status: 409, message: 'This thread is full.' },
  not_submitted: { status: 409, message: 'This work is not handed in, so nobody can comment yet.' },
  not_author: { status: 403, message: 'Only its author can change a comment.' },
  removed: { status: 409, message: 'This comment was removed.' },
  too_late: { status: 409, message: 'The time to change this comment is over.' },
};

function answer(result: CommentResult, more: object = {}, headers: HeadersInit = {}): Response {
  if (result.ok) {
    return Response.json(
      { ok: true, thread: result.thread, unknown: result.unknown, ...more },
      { headers: { ...NO_STORE, ...headers } },
    );
  }
  const { status, message } = REFUSALS[result.error];
  return Response.json(
    { ok: false, error: result.error, message: result.message ?? message },
    {
      status,
      headers: result.retryAfterSeconds ? { 'Retry-After': String(result.retryAfterSeconds) } : {},
    },
  );
}

/**
 * POST: `intent` is open, reply, edit, resolve, reopen, open-to-clients,
 * close-to-clients or remove.
 */
export async function action({ request }: Route.ActionArgs) {
  requireSameOrigin(request);
  const current = await requireUser(request);
  const form = await request.formData();
  const text = (name: string) => String(form.get(name) ?? '');
  const threadId = text('threadId');
  const commentId = text('commentId');
  const input = { body: form.get('body'), key: form.get('key') };

  switch (form.get('intent')) {
    case 'open': {
      const assignmentId = text('assignmentId');
      const opened = await openThread(current, {
        ...input,
        anchor: form.get('anchor'),
        about: assignmentId ? { assignmentId } : { taskId: text('taskId') },
      });
      if (!opened.ok || form.get('letGo') !== '1' || !assignmentId) return answer(opened);
      // "Ask and let it go": the annotator's own release, once the question is
      // stored. It only ends an active claim of theirs, so a repeat does nothing.
      const released = await releaseAssignment(assignmentId, current.user.id);
      return answer(
        opened,
        { released: released.ok },
        released.ok
          ? await flashHeaders(
              request,
              'Your question was posted and the task went back to the queue. The answer will show up under Notifications.',
            )
          : {},
      );
    }
    case 'reply':
      return answer(await replyToThread(current, threadId, input));
    case 'edit':
      return answer(await editComment(current, commentId, input));
    case 'resolve':
      return answer(await setThreadResolved(current, threadId, true));
    case 'reopen':
      return answer(await setThreadResolved(current, threadId, false));
    case 'open-to-clients':
      return answer(await setThreadForClients(current, threadId, true));
    case 'close-to-clients':
      return answer(await setThreadForClients(current, threadId, false));
    case 'remove':
      return answer(await removeComment(current, commentId));
    default:
      return jsonError('unknown_intent', 400);
  }
}
