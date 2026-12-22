import { data, Link } from 'react-router';

import { Pagination } from '~/components/pagination';
import { Badge, EmptyState, PageHeader } from '~/components/ui';
import { formatDuration } from '~/components/use-active-time';
import { SignFilter, WorkSigns } from '~/components/work-signs';
import { shownReview } from '~/domain/disputes';
import { decidingReview } from '~/domain/outcome';
import { spotCheckRefusal } from '~/domain/spot-check';
import { taskPreview } from '~/domain/preview';
import { parseSignReason } from '~/domain/work-signs';
import { requireUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { DISPUTE_BADGES, formatDateTime, REVIEW_BADGES } from '~/lib/format';
import { badRequest, notFound } from '~/lib/http';
import { can } from '~/lib/permissions';
import { paginate, readPage } from '~/lib/pagination';
import { projectSchema, requireProject } from '~/models/projects.server';
import { decideSign, signEvidence, signsAbout } from '~/models/work-signs.server';

import type { Route } from './+types/project-annotator';

export function meta({ data }: Route.MetaArgs) {
  return [{ title: `${data?.annotator.name ?? 'Annotator'} · Labeling Portal` }];
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'viewQuality');
  const annotator = await prisma.user.findFirst({
    where: { id: params.userId, memberships: { some: { orgId: project.orgId } } },
    select: { id: true, name: true, email: true },
  });
  if (!annotator) throw notFound('Annotator not found');

  // signs are for managers: a reviewer who saw one would review by it
  const manages = can(current.membership.role, 'manageProjects');
  const signId = manages ? new URL(request.url).searchParams.get('sign') : null;
  const [signs, behind] = await Promise.all([
    manages ? signsAbout(project.id, annotator.id, current.user.id) : null,
    signId ? signEvidence(project.id, annotator.id, current.user.id, signId) : null,
  ]);

  const where = {
    projectId: project.id,
    userId: annotator.id,
    status: { in: ['SUBMITTED' as const, 'SKIPPED' as const] },
    ...(behind ? { taskId: { in: behind.taskIds } } : {}),
  };
  // the latest first, 50 to a page
  const page = paginate(
    await prisma.assignment.count({ where }),
    readPage(new URL(request.url)),
    50,
  );
  const work = await prisma.assignment.findMany({
    where,
    orderBy: [{ claimedAt: 'desc' }, { id: 'desc' }],
    skip: page.skip,
    take: page.take,
    include: {
      task: {
        select: {
          id: true,
          externalId: true,
          data: true,
          isGold: true,
          isQualification: true,
          goldRetiredAt: true,
        },
      },
      _count: { select: { reviews: true } },
      reviews: {
        orderBy: { createdAt: 'desc' },
        include: { dispute: { select: { status: true, resolution: true } } },
      },
    },
  });
  const schema = projectSchema(project);
  return {
    projectId: project.id,
    annotator,
    ...(signs ? { signs } : {}),
    ...(behind ? { behind: { title: behind.title, tasks: behind.taskIds.length } } : {}),
    page,
    work: work.map((a) => ({
      id: a.id,
      taskId: a.task.id,
      externalId: a.task.externalId,
      preview: taskPreview(schema, a.task.data, 60),
      isGold: a.task.isGold,
      goldRetired: a.task.goldRetiredAt !== null,
      status: a.status,
      reviewStatus: a.reviewStatus,
      goldScore: a.goldScore,
      // the score of an overturned decision is not shown, the dispute is
      qaScore: shownReview(decidingReview(a.reviewStatus, a.reviews)).qaScore,
      dispute: decidingReview(a.reviewStatus, a.reviews)?.dispute?.status ?? null,
      skipReason: a.skipReason,
      // accepted work that no reviewer has seen can be pulled in for a look
      spotCheckable:
        can(current.membership.role, 'review') &&
        spotCheckRefusal({
          status: a.status,
          reviewStatus: a.reviewStatus,
          isGold: a.task.isGold,
          isQualification: a.task.isQualification,
          reviews: a._count.reviews,
          ownWork: a.userId === current.user.id,
        }) === null,
      spotChecked: a.reviews.at(0)?.spotCheck ?? false,
      activeSeconds: a.activeSeconds,
      at: a.submittedAt ?? a.claimedAt,
    })),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const form = await request.formData();
  const intent = form.get('intent');
  if (intent !== 'sign-reviews' && intent !== 'sign-aside') throw badRequest('Unknown action');
  const signId = String(form.get('signId') ?? '');
  const reason = parseSignReason(form.get('reason'));
  if (intent === 'sign-aside' && !reason.ok) {
    return data(
      { signId, error: reason.error, reason: String(form.get('reason') ?? '') },
      { status: 400 },
    );
  }
  const done = await decideSign(
    project,
    signId,
    intent === 'sign-aside' && reason.ok
      ? { reviews: false, reason: reason.reason }
      : { reviews: true },
    current.user.id,
  );
  const message = !done.ok
    ? done.error === 'decided'
      ? 'Someone else has decided about that sign already.'
      : 'That sign is not there any more.'
    : intent === 'sign-aside'
      ? 'Put aside.'
      : `Everything ${done.names.join(' and ')} hand${done.names.length === 1 ? 's' : ''} in from now on goes to a reviewer.`;
  return redirectWithFlash(request, `/projects/${project.id}/annotators/${params.userId}`, message);
}

export default function ProjectAnnotator({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, annotator, work, page, signs, behind } = loaderData;
  return (
    <div>
      <PageHeader
        title={annotator.name}
        subtitle={
          <span>
            {annotator.email} ·{' '}
            <Link to={`/projects/${projectId}/quality`} className="text-indigo-700 hover:underline">
              back to quality
            </Link>
          </span>
        }
      />
      {signs && !behind && (
        <WorkSigns
          signs={signs}
          projectId={projectId}
          userId={annotator.id}
          problem={actionData ?? null}
        />
      )}
      {behind && (
        <SignFilter
          title={behind.title}
          shown={page.total}
          behind={behind.tasks}
          all={`/projects/${projectId}/annotators/${annotator.id}`}
        />
      )}
      {work.length === 0 ? (
        <EmptyState title="No work in this project yet" />
      ) : (
        <ul className="divide-y divide-slate-100 rounded-lg bg-white text-sm shadow-sm ring-1 ring-slate-200">
          {work.map((w) => {
            const badge = w.reviewStatus ? REVIEW_BADGES[w.reviewStatus] : null;
            return (
              <li key={w.id} className="flex flex-wrap items-center gap-3 px-4 py-2">
                <Link
                  to={`/projects/${projectId}/tasks/${w.taskId}`}
                  className="min-w-0 flex-1 truncate hover:text-indigo-700"
                >
                  {w.externalId && (
                    <span className="mr-2 font-mono text-xs text-slate-500">{w.externalId}</span>
                  )}
                  {w.preview}
                </Link>
                {w.status === 'SKIPPED' ? (
                  <Badge tone="slate">Skipped: {w.skipReason}</Badge>
                ) : w.isGold ? (
                  <Badge
                    tone={
                      w.goldRetired
                        ? 'slate'
                        : w.goldScore !== null && w.goldScore >= 0.8
                          ? 'emerald'
                          : 'rose'
                    }
                  >
                    Gold {w.goldScore === null ? '–' : `${Math.round(w.goldScore * 100)}%`}
                    {w.goldRetired && ', retired, not counted'}
                  </Badge>
                ) : (
                  badge && <Badge tone={badge.tone}>{badge.label}</Badge>
                )}
                {w.dispute && (
                  <Badge tone={DISPUTE_BADGES[w.dispute].tone}>
                    {DISPUTE_BADGES[w.dispute].label}
                  </Badge>
                )}
                {w.spotChecked && <Badge tone="sky">Spot checked</Badge>}
                {w.qaScore !== null && (
                  <span className="text-xs text-slate-500">QA {w.qaScore}/5</span>
                )}
                {w.spotCheckable && (
                  <Link
                    to={`/review/${w.id}`}
                    className="text-xs text-indigo-700 hover:underline"
                    aria-label={`Spot check the work on ${w.externalId ?? 'this task'}`}
                  >
                    Spot check
                  </Link>
                )}
                <span className="w-40 text-right text-xs text-slate-500">
                  {formatDuration(w.activeSeconds)} · {formatDateTime(w.at)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <Pagination info={page} />
    </div>
  );
}
