import { Link } from 'react-router';

import { CommentPanel } from '~/components/comment-panel';
import { requireUser } from '~/lib/auth.server';
import { notFound } from '~/lib/http';
import { threadHeader } from '~/models/comments.server';

import type { Route } from './+types/comment-thread';

export function meta() {
  return [{ title: 'Comments · Labeling Portal' }];
}

/**
 * One thread, for anyone who may see it: where notifications lead. It opens
 * after the claim it was asked on is gone, when the work page no longer does.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const header = await threadHeader(current, params.threadId);
  if (!header) throw notFound('Thread not found');
  return header;
}

export default function CommentThread({ loaderData }: Route.ComponentProps) {
  const { threadId, projectId, projectName, schema, preview } = loaderData;
  const link = 'text-indigo-700 hover:underline';
  return (
    <div className="max-w-3xl space-y-4">
      <Link
        to={loaderData.own ? '/comments' : `/projects/${projectId}/comments`}
        className={`text-sm ${link}`}
      >
        ← {loaderData.own ? 'Your questions' : `${projectName} comments`}
      </Link>
      <div>
        <h1 className="text-xl font-semibold">
          {loaderData.own ? (
            <>
              About your work <span className="font-mono text-base">ref {loaderData.ref}</span>
            </>
          ) : (
            `About task #${loaderData.position}`
          )}
        </h1>
        <p className="text-sm text-slate-600">
          {projectName}
          {loaderData.own && loaderData.workLink && (
            <>
              {' · '}
              <Link to={loaderData.workLink} className={link}>
                Go to the task
              </Link>
            </>
          )}
          {!loaderData.own && (
            <>
              {' · '}
              <Link to={loaderData.taskLink} className={link}>
                Open the task
              </Link>
            </>
          )}
        </p>
      </div>
      <blockquote className="break-words border-l-4 border-slate-200 pl-4 text-sm text-slate-700">
        {preview}
      </blockquote>
      <CommentPanel key={threadId} place={{ threadId }} schema={schema} data={{}} />
    </div>
  );
}
