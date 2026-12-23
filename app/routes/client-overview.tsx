import { Link } from 'react-router';

import { ClientDownload } from '~/components/client/download';
import { ProgressLine } from '~/components/client/progress-line';
import { Badge, Card, EmptyState } from '~/components/ui';
import { CLIENT_STATE_BADGES, clientBatchState } from '~/domain/client-access';
import { clientFormatsFor } from '~/domain/client-export';
import { requireUser } from '~/lib/auth.server';
import { clientTitle } from '~/lib/meta';
import { requireClientProject } from '~/models/client-access.server';
import { clientProgress } from '~/models/client-view.server';
import { projectSchema } from '~/models/projects.server';

import type { Route } from './+types/client-overview';

export function meta({ matches }: Route.MetaArgs) {
  return clientTitle(matches, 'Overview');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request, { clients: true });
  const project = await requireClientProject(current, params.projectId);
  const progress = await clientProgress(project.id);
  return {
    projectId: project.id,
    ...progress,
    // the writers stay on the server
    formats: project.clientsMayExport
      ? clientFormatsFor(projectSchema(project).kind).map(({ name, label, hint }) => ({
          name,
          label,
          hint,
        }))
      : null,
  };
}

export default function ClientOverview({ loaderData }: Route.ComponentProps) {
  const { projectId, total, finished, batches, formats } = loaderData;
  if (batches.length === 0) {
    return (
      <EmptyState title="Nothing here yet">
        The tasks of this project show up here once they are imported.
      </EmptyState>
    );
  }
  return (
    <div className="space-y-6">
      <Card>
        <ProgressLine label="Whole project" finished={finished} total={total} />
      </Card>
      <section>
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">
          Batches
        </h2>
        <p className="mb-3 text-sm text-slate-600">
          You can look at every task as soon as it is finished. When the whole batch is, you accept
          it or send it back.
        </p>
        <ul className="divide-y divide-slate-200 rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
          {batches.map((batch) => {
            const badge = CLIENT_STATE_BADGES[clientBatchState(batch)];
            return (
              <li key={batch.id} className="space-y-3 px-5 py-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to={`/client/projects/${projectId}/batches/${batch.id}`}
                    className="min-w-0 font-medium break-words hover:text-indigo-700"
                  >
                    {batch.name}
                  </Link>
                  <Badge tone={badge.tone}>
                    {clientBatchState(batch) === 'ready' ? 'Waiting for you' : badge.label}
                  </Badge>
                </div>
                <ProgressLine label="Tasks" finished={batch.finished} total={batch.total} />
              </li>
            );
          })}
        </ul>
      </section>
      {formats && (
        <ClientDownload
          projectId={projectId}
          formats={formats}
          finished={finished}
          batches={batches}
        />
      )}
    </div>
  );
}
