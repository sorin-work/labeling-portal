import { Link } from 'react-router';

import { Badge, EmptyState } from '~/components/ui';
import { describeScope, percent } from '~/domain/quality-audit';
import { requireUser } from '~/lib/auth.server';
import { formatDate } from '~/lib/format';
import { projectTitle } from '~/lib/meta';
import { can } from '~/lib/permissions';
import { requireProject } from '~/models/projects.server';
import { listQualityAudits } from '~/models/quality-audits.server';

import type { Route } from './+types/quality-audits';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Quality audits');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'review');
  const canManage = can(current.membership.role, 'manageProjects');
  const audits = await listQualityAudits(current, project.id);
  return {
    projectId: project.id,
    canManage,
    audits: audits.map(({ scope, wrong, ...audit }) => ({
      ...audit,
      scope: describeScope(scope),
      // results rate the reviewers too, so they are for managers
      wrong: canManage ? wrong : null,
    })),
  };
}

export default function QualityAudits({ loaderData }: Route.ComponentProps) {
  const { projectId, canManage, audits } = loaderData;
  const make = (
    <Link
      to={`/projects/${projectId}/audits/new`}
      className="inline-flex rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white shadow-sm hover:bg-indigo-500"
    >
      New audit
    </Link>
  );
  if (audits.length === 0) {
    return (
      <section>
        <h2 className="sr-only">Quality audits</h2>
        {canManage ? (
          <EmptyState title="No audits yet" action={make}>
            An audit draws a random sample of accepted work and has people who had no hand in it say
            how much of it is right. It changes nothing about the work, its pay or the result.
          </EmptyState>
        ) : (
          <EmptyState title="No audits for you">
            When a manager asks you to work on an audit, it shows up here.
          </EmptyState>
        )}
      </section>
    );
  }
  return (
    <section>
      <h2 className="sr-only">Quality audits</h2>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-slate-600">
          Random samples of accepted work, checked by people who had no hand in it. An audit changes
          nothing about the work.
        </p>
        {canManage && make}
      </div>
      <ul className="divide-y divide-slate-100 rounded-lg bg-white text-sm shadow-sm ring-1 ring-slate-200">
        {audits.map((audit) => (
          <li key={audit.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <Link
                to={`/projects/${projectId}/audits/${audit.id}`}
                className="font-medium break-words hover:text-indigo-700"
              >
                {audit.name}
              </Link>
              <div className="break-words text-slate-600">{audit.scope}</div>
              <div className="text-xs text-slate-500">
                Made by {audit.createdBy} on {formatDate(audit.createdAt)}
                {audit.closedAt && ` · closed on ${formatDate(audit.closedAt)}`}
              </div>
            </div>
            <div className="flex flex-col items-end gap-1 text-slate-600">
              <Badge tone={audit.closedAt ? 'slate' : 'emerald'}>
                {audit.closedAt ? 'Closed' : 'Open'}
              </Badge>
              <span>
                {audit.audited} of {audit.items} audited
              </span>
              {audit.wrong !== null && audit.audited > 0 && (
                <span>
                  {audit.wrong} wrong ({percent(audit.wrong / audit.audited)})
                </span>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
