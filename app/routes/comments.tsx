import type { ThreadStatus } from '@prisma/client';
import { Link } from 'react-router';

import { Pagination } from '~/components/pagination';
import { StatusTabs, ThreadLines } from '~/components/thread-list';
import { Badge, EmptyState, PageHeader } from '~/components/ui';
import { requireUser } from '~/lib/auth.server';
import { readPage } from '~/lib/pagination';
import { listOwnThreads } from '~/models/comments.server';

import type { Route } from './+types/comments';

export function meta() {
  return [{ title: 'Your questions · Labeling Portal' }];
}

/**
 * The threads on the signed-in person's own work, whatever became of the
 * claim: a question that was asked before letting a task go has no other
 * page to come back to.
 */
export async function loader({ request }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const url = new URL(request.url);
  const status: ThreadStatus = url.searchParams.get('status') === 'resolved' ? 'RESOLVED' : 'OPEN';
  return { status, ...(await listOwnThreads(current, status, readPage(url))) };
}

export default function Comments({ loaderData }: Route.ComponentProps) {
  const { status, threads, page } = loaderData;
  return (
    <div>
      <PageHeader
        title="Your questions"
        subtitle="What you asked about a task, and what reviewers wrote about your work."
        actions={<StatusTabs status={status} />}
      />
      {threads.length === 0 ? (
        <EmptyState title={status === 'OPEN' ? 'No open questions' : 'Nothing resolved yet'}>
          Ask with “Ask a question” next to a task. Reviewers and managers answer there.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-lg bg-white text-sm shadow-sm ring-1 ring-slate-200">
          {threads.map((t) => (
            <li key={t.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start">
              <div className="min-w-0 sm:flex-1">
                <div className="text-xs text-slate-500">
                  {t.projectName} <span className="ml-2 font-mono">ref {t.ref}</span>
                </div>
                <Link to={`/comments/${t.id}`} className="block truncate hover:text-indigo-700">
                  {t.preview}
                </Link>
                <ThreadLines thread={t} />
              </div>
              {t.status === 'OPEN' && t.answered && <Badge tone="emerald">Answered</Badge>}
            </li>
          ))}
        </ul>
      )}
      <Pagination info={page} />
    </div>
  );
}
