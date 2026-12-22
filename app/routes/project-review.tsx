import { Form, Link, redirect } from 'react-router';

import { FlaggedByCheck } from '~/components/llm-check-panel';
import { QueueFilters } from '~/components/review/queue-strip';
import { StageOverview } from '~/components/review/stage-overview';
import { Alert, Badge, Button, EmptyState } from '~/components/ui';
import { formatDuration } from '~/components/use-active-time';
import { taskPreview } from '~/domain/preview';
import { activeHold, REVIEW_HOLD_MINUTES } from '~/domain/review-hold';
import {
  isFiltered,
  readReviewFilter,
  SAMPLE_FILTERS,
  sampleFilterOf,
  withFilter,
} from '~/domain/review-queue';
import { countOpenReturns } from '~/models/client-batches.server';
import { Pagination } from '~/components/pagination';
import { requireUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { projectTitle } from '~/lib/meta';
import { paginate, readPage } from '~/lib/pagination';
import { redirectWithFlash } from '~/lib/flash.server';
import { formatDateTime } from '~/lib/format';
import { can } from '~/lib/permissions';
import { flaggedForSpotCheck } from '~/models/llm-check.server';
import { projectSchema, requireProject } from '~/models/projects.server';
import { stageCounts } from '~/models/review-stages.server';
import { cameBack, queueFacets } from '~/models/review-view.server';
import {
  countPendingReviews,
  listPendingReviews,
  releaseReviewHold,
  reserveNextReview,
} from '~/models/reviews.server';

import type { Route } from './+types/project-review';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Review');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'review');
  const url = new URL(request.url);
  const now = new Date();

  const filter = readReviewFilter(url.searchParams);
  // what waits where; null for a project without review stages
  const stages = await stageCounts(project, current.user.id);
  const stageNames = new Map(stages?.map((s) => [s.key, s.name]));
  const [facets, total] = await Promise.all([
    queueFacets(project.id, filter, stages),
    countPendingReviews(project.id, filter),
  ]);
  const page = paginate(total, readPage(url));
  const pending = await listPendingReviews(project.id, {
    filter,
    skip: page.skip,
    take: page.take,
  });
  const schema = projectSchema(project);
  return {
    // managers can free a reservation a reviewer walked away from
    canRelease: can(current.membership.role, 'manageProjects'),
    done: url.searchParams.has('done'),
    flagged: await flaggedForSpotCheck(project.id, current.user.id),
    fromClient: await countOpenReturns(project.id),
    page,
    filter,
    facets,
    ...(stages ? { stages } : {}),
    projectId: project.id,
    pending: pending.map((a) => {
      const hold = activeHold(a, current.user.id, now);
      return {
        id: a.id,
        heldBy: hold ? (hold.mine ? 'You' : hold.reviewer) : null,
        // whose live hold a manager would release; the write checks it is still theirs
        holderId: hold && !hold.mine ? a.reviewHeldById : null,
        annotator: a.user.name,
        submittedAt: a.submittedAt,
        activeSeconds: a.activeSeconds,
        // it was reviewed before and came back
        revised: stages ? cameBack(a).revised : a._count.reviews > 0,
        // where it waits, and whether the stage after sent it back there
        ...(stages
          ? {
              stage: stageNames.get(a.reviewStage ?? '') ?? stages[0].name,
              returned: cameBack(a).returned,
            }
          : {}),
        why: SAMPLE_FILTERS[sampleFilterOf(a.reviewSample)],
        externalId: a.task.externalId,
        preview: taskPreview(schema, a.task.data, 70),
      };
    }),
  };
}

/**
 * POST: reserve the next submission for this reviewer and open it. Reserving
 * is a write, so "Start reviewing" posts here, like the claim in
 * `project-work.tsx`.
 */
export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const form = await request.formData();
  // the filters of the queue go along to the review page
  const filter = readReviewFilter(new URL(request.url).searchParams);
  if (form.get('intent') === 'release-hold') {
    const project = await requireProject(current, params.projectId, 'manageProjects');
    const released = await releaseReviewHold(
      project,
      String(form.get('assignmentId') ?? ''),
      String(form.get('holderId') ?? ''),
      current.user.id,
    );
    return redirectWithFlash(
      request,
      withFilter(`/projects/${project.id}/review`, filter),
      released
        ? 'Released. Any reviewer can take that submission now.'
        : 'Nothing to release: that reviewer no longer holds the submission.',
    );
  }
  const project = await requireProject(current, params.projectId, 'review');
  const next = await reserveNextReview(project.id, current.user.id, new Date(), prisma, filter);
  return redirect(
    next
      ? withFilter(`/review/${next.id}`, filter)
      : withFilter(`/projects/${project.id}/review`, filter, { done: '1' }),
  );
}

export default function ProjectReview({ loaderData }: Route.ComponentProps) {
  const { pending, done, filter, facets, page, canRelease, flagged, stages } = loaderData;
  const filtered = isFiltered(filter);
  // worth a column only where work waits for different reasons
  const showWhy = facets.samples.length > 1;
  return (
    <div className="space-y-4">
      {done && (
        <Alert tone="success">
          {filtered ? (
            <>
              Nothing else is waiting for you with these filters.{' '}
              <Link to="?" className="font-medium underline">
                Show everything
              </Link>
            </>
          ) : (
            'You are all caught up. Nothing else is waiting for you.'
          )}
        </Alert>
      )}
      {loaderData.fromClient > 0 && (
        <Alert tone="info">
          <Link
            to={`/projects/${loaderData.projectId}/client-returns`}
            className="font-medium underline"
          >
            {loaderData.fromClient === 1
              ? '1 task the client sent back'
              : `${loaderData.fromClient} tasks the client sent back`}
          </Link>{' '}
          {loaderData.fromClient === 1 ? 'waits' : 'wait'} for a second look at the result.
        </Alert>
      )}
      {stages && (
        <StageOverview
          stages={stages}
          filter={filter}
          canManage={canRelease}
          queueHref={`/projects/${loaderData.projectId}/review`}
          settingsHref={`/projects/${loaderData.projectId}/settings#review-stages`}
        />
      )}
      {/* the stages above filter too, and stay on when one of these changes */}
      <QueueFilters
        facets={stages ? { ...facets, stages: undefined } : facets}
        filter={filter}
        keep={filter.stage ? { stage: filter.stage } : {}}
      />
      {pending.length === 0 ? (
        <EmptyState title="Nothing to review">
          {filtered
            ? 'Nothing waits for review with these filters.'
            : 'New submissions will show up here.'}
        </EmptyState>
      ) : (
        <>
          <div className="flex items-center justify-between">
            <p className="text-sm text-slate-600">
              {page.total} submission{page.total === 1 ? '' : 's'} waiting, oldest first.
            </p>
            <Form method="post">
              <Button
                title={`Reserves the next submission for you for ${REVIEW_HOLD_MINUTES} minutes`}
              >
                Start reviewing
              </Button>
            </Form>
          </div>
          <div className="overflow-x-auto rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
            <table className="w-full min-w-[44rem] text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="w-2/5 px-4 py-2">Task</th>
                  <th className="px-4 py-2">Annotator</th>
                  {stages && <th className="px-4 py-2">Stage</th>}
                  {showWhy && <th className="px-4 py-2">Why it is here</th>}
                  <th className="px-4 py-2">Time</th>
                  <th className="px-4 py-2">Submitted</th>
                  <th className="px-4 py-2">Reviewer</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pending.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50">
                    <td className="max-w-0 px-4 py-2">
                      <Link
                        to={withFilter(`/review/${item.id}`, filter)}
                        className="block truncate hover:text-indigo-700"
                      >
                        {item.externalId && (
                          <span className="mr-2 font-mono text-xs text-slate-500">
                            {item.externalId}
                          </span>
                        )}
                        {item.returned && (
                          <span className="mr-2">
                            <Badge tone="amber">Returned</Badge>
                          </span>
                        )}
                        {item.revised && (
                          <span className="mr-2">
                            <Badge tone="amber">Revised</Badge>
                          </span>
                        )}
                        {item.preview}
                      </Link>
                    </td>
                    <td className="px-4 py-2">{item.annotator}</td>
                    {stages && <td className="px-4 py-2 text-slate-600">{item.stage}</td>}
                    {showWhy && <td className="px-4 py-2 text-slate-500">{item.why}</td>}
                    <td className="px-4 py-2 text-slate-500">
                      {formatDuration(item.activeSeconds)}
                    </td>
                    <td className="px-4 py-2 text-slate-500">
                      {item.submittedAt ? formatDateTime(item.submittedAt) : ''}
                    </td>
                    <td className="px-4 py-2 text-slate-500">
                      {item.heldBy ?? ''}
                      {canRelease && item.holderId && (
                        <Form method="post" className="ml-2 inline">
                          <input type="hidden" name="assignmentId" value={item.id} />
                          <input type="hidden" name="holderId" value={item.holderId} />
                          <Button
                            name="intent"
                            value="release-hold"
                            variant="secondary"
                            aria-label={`Release the reservation ${item.heldBy} has`}
                          >
                            Release
                          </Button>
                        </Form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination info={page} />
        </>
      )}
      <FlaggedByCheck flagged={flagged} />
    </div>
  );
}
