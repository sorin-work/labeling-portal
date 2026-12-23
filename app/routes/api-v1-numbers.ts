import { ENDPOINTS } from '~/domain/api-endpoints';
import { readNumbersView } from '~/domain/project-numbers';
import { apiRoute, otherMethods } from '~/lib/api.server';
import { prisma } from '~/lib/db.server';
import { forbidden } from '~/lib/http';
import { can } from '~/lib/permissions';
import { logActivity } from '~/models/activity.server';
import { allProjects } from '~/models/all-projects.server';

/** GET /api/v1/projects/numbers: the table of /projects/numbers as it opens. */
export const loader = apiRoute(ENDPOINTS.projectNumbers, async ({ request, current }) => {
  const { orgId, role } = current.membership;
  if (!can(role, 'manageProjects')) throw forbidden('Your role may not see these numbers.');
  const { rows } = await allProjects(current, readNumbersView(new URLSearchParams()));
  if (request.method.toUpperCase() !== 'HEAD') {
    await logActivity(prisma, {
      orgId,
      actorId: current.user.id,
      token: current.token,
      action: 'export.numbers',
      detail: { table: 'projects' },
    });
  }
  return {
    projects: rows.map((row) => ({
      id: row.id,
      name: row.name,
      status: row.status,
      client: row.clientName || null,
      labels: row.ownLabels,
      tasks: row.tasks,
      complete: row.complete,
      answersLast7Days: row.pace,
      answersByWeek: row.weeks,
      forecast: {
        kind: row.forecast.kind,
        earliest: row.forecast.kind === 'range' ? row.forecast.earliest : null,
        latest: row.forecast.kind === 'range' ? row.forecast.latest : null,
      },
      dueDate: row.dueDate,
      due: row.due,
      agreement: { measure: row.agreement.kind, value: row.agreement.value },
      gold: row.gold,
      waitingForReview: row.waiting,
      money: row.money,
      attention: row.attention.map(({ kind, count }) => ({ kind, count })),
    })),
  };
});

export const action = otherMethods(ENDPOINTS.projectNumbers.path);
