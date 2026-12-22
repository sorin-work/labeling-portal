import { useEffect, useRef } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';

import { Badge, cx } from '~/components/ui';
import { requireUser } from '~/lib/auth.server';
import { KIND_NAMES, STATUS_TONES, titleCase } from '~/lib/format';
import { can } from '~/lib/permissions';
import { countAdjudication } from '~/models/adjudication.server';
import { countOpenReturns } from '~/models/client-batches.server';
import { countOpenThreads } from '~/models/comments.server';
import { countOpenDisputes } from '~/models/disputes.server';
import { requireProject } from '~/models/projects.server';
import { qualityAuditTab } from '~/models/quality-audits.server';
import { stageAccess, stageCounts } from '~/models/review-stages.server';
import { countPendingReviews } from '~/models/reviews.server';

import type { Route } from './+types/project-layout';

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId);
  const role = current.membership.role;
  // with review stages: what waits for this reviewer, and where everything is
  const stages = can(role, 'review') ? await stageCounts(project, current.user.id) : null;
  const pendingReviews = !can(role, 'review')
    ? 0
    : stages
      ? await countPendingReviews(
          project.id,
          {},
          current.user.id,
          await stageAccess(project.id, current.user.id),
        )
      : await countPendingReviews(project.id);
  const fromClient = can(role, 'review') ? await countOpenReturns(project.id) : 0;
  const openDisputes = can(role, 'review') ? await countOpenDisputes(project.id) : 0;
  const adjudication = can(role, 'review') ? await countAdjudication(project.id) : 0;
  const openThreads = can(role, 'review') ? await countOpenThreads(current, project) : 0;
  return {
    pendingReviews,
    ...(fromClient > 0 ? { fromClient } : {}),
    ...(stages ? { reviewStages: stages.map(({ name, waiting }) => ({ name, waiting })) } : {}),
    openDisputes,
    openThreads,
    adjudication,
    audits: await qualityAuditTab(current, project.id),
    // the tab is there while the rule is on, or while tasks still wait for it
    lowAgreement: project.agreementThreshold !== null || adjudication > 0,
    project: {
      id: project.id,
      name: project.name,
      status: project.status,
      kind: project.kind,
    },
    can: {
      manage: can(role, 'manageProjects'),
      review: can(role, 'review'),
      quality: can(role, 'viewQuality'),
      export: can(role, 'exportLabels'),
    },
  };
}

export default function ProjectLayout({ loaderData }: Route.ComponentProps) {
  const { project, can } = loaderData;
  const base = `/projects/${project.id}`;
  const tabs = [
    { to: base, label: 'Overview', show: true },
    { to: `${base}/progress`, label: 'Progress', show: can.quality },
    {
      to: `${base}/review`,
      label: 'Review',
      show: can.review,
      count: loaderData.pendingReviews + (loaderData.fromClient ?? 0),
      // where the work is, stage by stage
      title:
        [
          ...(loaderData.reviewStages ?? []).map((s) => `${s.name}: ${s.waiting} waiting`),
          ...(loaderData.fromClient ? [`From the client: ${loaderData.fromClient}`] : []),
        ].join(', ') || undefined,
    },
    {
      to: `${base}/disputes`,
      label: 'Disputes',
      show: can.review,
      count: loaderData.openDisputes,
    },
    {
      to: `${base}/adjudication`,
      label: 'Adjudication',
      show: can.review && loaderData.lowAgreement,
      count: loaderData.adjudication,
    },
    {
      to: `${base}/comments`,
      label: 'Comments',
      show: can.review,
      count: loaderData.openThreads,
    },
    { to: `${base}/quality`, label: 'Quality', show: can.quality },
    {
      to: `${base}/audits`,
      label: 'Audits',
      show: loaderData.audits?.show,
      count: loaderData.audits?.open,
    },
    { to: `${base}/tasks`, label: 'Tasks', show: can.manage || can.review },
    { to: `${base}/batches`, label: 'Batches', show: can.manage },
    { to: `${base}/export`, label: 'Export', show: can.export },
    { to: `${base}/members`, label: 'Members', show: can.manage },
    { to: `${base}/activity`, label: 'Activity', show: can.manage },
    { to: `${base}/settings`, label: 'Settings', show: can.manage },
  ].filter((tab) => tab.show);

  // on a narrow screen the row scrolls: bring the open tab into it, and leave
  // the page itself where it is
  const nav = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  useEffect(() => {
    const row = nav.current;
    const open = row?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!row || !open) return;
    const [outer, inner] = [row.getBoundingClientRect(), open.getBoundingClientRect()];
    if (inner.left < outer.left) row.scrollLeft -= outer.left - inner.left;
    else if (inner.right > outer.right) row.scrollLeft += inner.right - outer.right;
  }, [pathname]);

  return (
    <div>
      <div className="mb-6">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">{project.name}</h1>
          <Badge tone={STATUS_TONES[project.status]}>{titleCase(project.status)}</Badge>
          <Badge tone="indigo">{KIND_NAMES[project.kind]}</Badge>
        </div>
        <nav
          ref={nav}
          className="mt-4 flex gap-x-1 overflow-x-auto border-b lg:flex-wrap border-slate-200"
          aria-label="Project"
        >
          {tabs.map((tab) => (
            <NavLink
              key={tab.to}
              to={tab.to}
              end={tab.to === base}
              title={'title' in tab ? tab.title : undefined}
              className={({ isActive }) =>
                cx(
                  '-mb-px shrink-0 border-b-2 px-2 py-2 text-sm font-medium whitespace-nowrap',
                  isActive
                    ? 'border-indigo-600 text-indigo-700'
                    : 'border-transparent text-slate-500 hover:text-slate-800',
                )
              }
            >
              {tab.label}
              {'count' in tab && tab.count ? (
                <span className="ml-1.5 rounded-full bg-indigo-100 px-1.5 text-xs text-indigo-700">
                  {tab.count}
                </span>
              ) : null}
            </NavLink>
          ))}
        </nav>
      </div>
      <Outlet />
    </div>
  );
}
