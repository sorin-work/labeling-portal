import { ENDPOINTS } from '~/domain/api-endpoints';
import { apiRoute, otherMethods } from '~/lib/api.server';
import { projectPeople } from '~/models/project-people.server';
import { requireProject } from '~/models/projects.server';

/** GET /api/v1/projects/:projectId/people: who is on it, with their row of the quality page. */
export const loader = apiRoute(ENDPOINTS.listPeople, async ({ request, current, params }) => {
  const project = await requireProject(current, params.projectId ?? '', 'manageProjects');
  const people = await projectPeople(project, {
    actorId: current.user.id,
    token: current.token,
    record: request.method.toUpperCase() !== 'HEAD',
  });
  return {
    people: people.map(({ qualifiedAt, numbers: n, ...person }) => ({
      ...person,
      qualifiedAt: qualifiedAt?.toISOString() ?? null,
      numbers: n && {
        submitted: n.submitted,
        skipped: n.skipped,
        reviewed: n.reviewed,
        reviewedShare: n.reviewedShare,
        approved: n.approved,
        sentBack: n.sentBack,
        approvalRate: n.approvalRate,
        avgQaScore: n.avgQaScore,
        avgSeconds: n.avgSeconds,
        tasksPerHour: n.tasksPerHour,
        goldAttempts: n.goldAttempts,
        goldAccuracy: n.goldAccuracy,
        flagged: n.flagged,
        spotChecks: n.spotChecks,
        spotCheckSendBacks: n.spotCheckSendBacks,
      },
    })),
  };
});

export const action = otherMethods(ENDPOINTS.listPeople.path);
