import { Link } from 'react-router';

import { Pagination } from '~/components/pagination';
import { Badge, cx, EmptyState } from '~/components/ui';
import { requireUser } from '~/lib/auth.server';
import { formatDateTime } from '~/lib/format';
import { clientTitle } from '~/lib/meta';
import { readPage } from '~/lib/pagination';
import { requireClientProject } from '~/models/client-access.server';
import { listClientThreads } from '~/models/client-threads.server';

import type { Route } from './+types/client-questions';

export function meta({ matches }: Route.MetaArgs) {
  return clientTitle(matches, 'Questions');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request, { clients: true });
  const project = await requireClientProject(current, params.projectId);
  const url = new URL(request.url);
  const status = url.searchParams.get('show') === 'resolved' ? 'RESOLVED' : 'OPEN';
  return {
    projectId: project.id,
    status,
    ...(await listClientThreads(project, status, readPage(url))),
  };
}

export default function ClientQuestions({ loaderData }: Route.ComponentProps) {
  const { projectId, status, threads, page } = loaderData;
  const tab = (to: string, label: string, on: boolean) => (
    <Link
      to={to}
      aria-current={on ? 'true' : undefined}
      className={cx(
        'rounded-md px-2 py-1',
        on ? 'bg-indigo-50 font-medium text-indigo-700' : 'text-slate-600 hover:bg-slate-100',
      )}
    >
      {label}
    </Link>
  );
  return (
    <section className="space-y-4">
      <nav aria-label="Which questions" className="flex gap-1 text-sm">
        {tab('?', 'Open', status === 'OPEN')}
        {tab('?show=resolved', 'Resolved', status === 'RESOLVED')}
      </nav>
      {threads.length === 0 ? (
        <EmptyState title={status === 'OPEN' ? 'No open questions' : 'Nothing resolved yet'}>
          When something about a task is for you to say, the question shows up here.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-lg bg-white text-sm shadow-sm ring-1 ring-slate-200">
          {threads.map((t) => (
            <li key={t.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start">
              <div className="min-w-0 sm:flex-1">
                <Link
                  to={`/client/projects/${projectId}/questions/${t.id}`}
                  className="block truncate hover:text-indigo-700"
                >
                  {t.externalId && (
                    <span className="mr-2 font-mono text-xs text-slate-600">{t.externalId}</span>
                  )}
                  {t.preview}
                </Link>
                {t.last && <p className="mt-1 break-words text-slate-600">{t.last}</p>}
                <p className="mt-1 text-xs text-slate-600">
                  {t.comments} comment{t.comments === 1 ? '' : 's'} · {formatDateTime(t.lastAt)}
                </p>
              </div>
              {t.waiting && <Badge tone="indigo">Waits for you</Badge>}
            </li>
          ))}
        </ul>
      )}
      <Pagination info={page} />
    </section>
  );
}
