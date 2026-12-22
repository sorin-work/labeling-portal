import { ENDPOINTS } from '~/domain/api-endpoints';
import { apiRoute, otherMethods } from '~/lib/api.server';
import { apiError } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { requireTaskViewer } from '~/models/projects.server';

/**
 * GET /api/v1/projects/:projectId/tasks?externalId= or ?id=: status, consensus
 * and agreement of the task with that external id or id. The same people as on the
 * task page may ask (managers and reviewers).
 */
export const loader = apiRoute(ENDPOINTS.findTasks, async ({ current, params, query }) => {
  const project = await requireTaskViewer(current, params.projectId ?? '');
  const { externalId, id } = query;
  if (!externalId && !id) return apiError(400, 'Say which task: ?externalId= or ?id=');
  // ids are unique within a file, not within a project: every match is listed
  const tasks = await prisma.task.findMany({
    where: { projectId: project.id, ...(externalId ? { externalId } : {}), ...(id ? { id } : {}) },
    orderBy: { position: 'asc' },
    select: {
      id: true,
      externalId: true,
      position: true,
      status: true,
      consensus: true,
      agreement: true,
      completedAt: true,
      batchId: true,
    },
  });
  if (tasks.length === 0) {
    return apiError(404, `No task has that ${externalId ? 'external id' : 'id'} in this project.`);
  }
  return {
    tasks: tasks.map((t) => ({
      ...t,
      consensus: t.consensus as Record<string, unknown> | null,
      completedAt: t.completedAt?.toISOString() ?? null,
    })),
  };
});

export const action = otherMethods(ENDPOINTS.findTasks.path);
