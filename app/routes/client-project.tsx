import { NavLink, Outlet } from 'react-router';

import { Badge, cx } from '~/components/ui';
import { CLIENT_PAGES } from '~/domain/pages';
import { requireUser } from '~/lib/auth.server';
import { KIND_NAMES } from '~/lib/format';
import { requireClientProject } from '~/models/client-access.server';
import { clientProjectFrame } from '~/models/client-view.server';

import type { Route } from './+types/client-project';

/** The frame around the pages of one project, as a client sees it. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request, { clients: true });
  const project = await requireClientProject(current, params.projectId);
  return clientProjectFrame(project);
}

export default function ClientProject({ loaderData }: Route.ComponentProps) {
  const { project, audits, openQuestions } = loaderData;
  const base = `/client/projects/${project.id}`;
  const tabs = CLIENT_PAGES.filter((page) => page.when !== 'sharedAudits' || audits > 0).map(
    ({ key, path, label }) => ({
      to: `${base}${path}`,
      label,
      count: key === 'questions' ? openQuestions : 0,
    }),
  );
  return (
    <div>
      <div className="mb-6">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 text-2xl font-semibold break-words">{project.name}</h1>
          {project.status === 'PAUSED' && <Badge tone="amber">Paused</Badge>}
          <Badge tone="indigo">{KIND_NAMES[project.kind]}</Badge>
        </div>
        <nav
          className="mt-4 flex gap-x-1 overflow-x-auto border-b border-slate-200"
          aria-label="Project"
        >
          {tabs.map((tab) => (
            <NavLink
              key={tab.to}
              to={tab.to}
              end={tab.to === base}
              className={({ isActive }) =>
                cx(
                  '-mb-px shrink-0 border-b-2 px-2 py-2 text-sm font-medium whitespace-nowrap',
                  isActive
                    ? 'border-indigo-600 text-indigo-700'
                    : 'border-transparent text-slate-600 hover:text-slate-800',
                )
              }
            >
              {tab.label}
              {tab.count > 0 && (
                <span className="ml-1.5 rounded-full bg-indigo-100 px-1.5 text-xs text-indigo-700">
                  {tab.count}
                  <span className="sr-only"> open</span>
                </span>
              )}
            </NavLink>
          ))}
        </nav>
      </div>
      <Outlet />
    </div>
  );
}
