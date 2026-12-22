import { Link } from 'react-router';

import { ProgressLine } from '~/components/client/progress-line';
import { Badge, EmptyState, PageHeader } from '~/components/ui';
import { requireUser } from '~/lib/auth.server';
import { KIND_NAMES } from '~/lib/format';
import { forbidden } from '~/lib/http';
import { can } from '~/lib/permissions';
import { listClientProjects } from '~/models/client-view.server';

import type { Route } from './+types/client-projects';

export function meta() {
  return [{ title: 'Projects · Labeling Portal' }];
}

/** Where a client starts: the projects they were added to. */
export async function loader({ request }: Route.LoaderArgs) {
  const current = await requireUser(request, { clients: true });
  if (!can(current.membership.role, 'followProjects')) throw forbidden();
  return { projects: await listClientProjects(current) };
}

export default function ClientProjects({ loaderData }: Route.ComponentProps) {
  const { projects } = loaderData;
  return (
    <div>
      <PageHeader title="Projects" />
      {projects.length === 0 ? (
        <EmptyState title="No projects yet">
          Nobody has added you to a project yet. Ask the person you work with here.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-slate-200 rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
          {projects.map((project) => (
            <li key={project.id} className="space-y-3 px-5 py-4">
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  to={`/client/projects/${project.id}`}
                  className="min-w-0 font-medium break-words hover:text-indigo-700"
                >
                  {project.name}
                </Link>
                {project.status === 'PAUSED' && <Badge tone="amber">Paused</Badge>}
                {project.ready > 0 && (
                  <Badge tone="indigo">
                    {project.ready === 1
                      ? '1 batch waits for you'
                      : `${project.ready} batches wait for you`}
                  </Badge>
                )}
              </div>
              <ProgressLine
                label={KIND_NAMES[project.kind]}
                finished={project.finished}
                total={project.total}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
