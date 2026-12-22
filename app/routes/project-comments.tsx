import type { ThreadStatus } from '@prisma/client';
import { Link } from 'react-router';

import { Pagination } from '~/components/pagination';
import { StatusTabs, ThreadLines } from '~/components/thread-list';
import { Badge, EmptyState } from '~/components/ui';
import { requireUser } from '~/lib/auth.server';
import { projectTitle } from '~/lib/meta';
import { readPage } from '~/lib/pagination';
import { listProjectThreads } from '~/models/comments.server';
import { requireProject } from '~/models/projects.server';

import type { Route } from './+types/project-comments';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Comments');
}

/** The project's comment threads, for reviewers and managers. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'review');
  const url = new URL(request.url);
  const status: ThreadStatus = url.searchParams.get('status') === 'resolved' ? 'RESOLVED' : 'OPEN';
  return { status, ...(await listProjectThreads(current, project, status, readPage(url))) };
}

export default function ProjectComments({ loaderData }: Route.ComponentProps) {
  const { status, threads, page } = loaderData;
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-600">
          {status === 'OPEN'
            ? 'Questions and remarks that are still open, the longest waiting first.'
            : 'Settled threads, the latest first. A reply opens one again.'}
        </p>
        <StatusTabs status={status} />
      </div>
      {threads.length === 0 ? (
        <EmptyState title={status === 'OPEN' ? 'No open threads' : 'Nothing resolved yet'}>
          When an annotator asks about a task, or someone comments on work, it shows up here.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-lg bg-white text-sm shadow-sm ring-1 ring-slate-200">
          {threads.map((t) => (
            <li key={t.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start">
              <div className="min-w-0 sm:flex-1">
                <Link to={`/comments/${t.id}`} className="block truncate hover:text-indigo-700">
                  <span className="mr-2 text-slate-500">
                    {t.task ? `#${t.task.position}` : `ref ${t.ref}`}
                  </span>
                  {t.task?.externalId && (
                    <span className="mr-2 font-mono text-xs text-slate-500">
                      {t.task.externalId}
                    </span>
                  )}
                  {t.preview}
                </Link>
                <div className="text-xs text-slate-500">
                  {t.task
                    ? `${t.task.batch} · ${t.annotator ? `on the work of ${t.annotator}` : 'reviewers and managers only'}`
                    : 'on your own work'}
                </div>
                <ThreadLines thread={t} />
              </div>
              <div className="flex flex-wrap gap-1">
                {t.gold && <Badge tone="amber">Gold</Badge>}
                {t.status === 'OPEN' && t.waiting && (
                  <Badge tone="indigo">Waits for an answer</Badge>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Pagination info={page} />
    </section>
  );
}
