import { ENDPOINTS } from '~/domain/api-endpoints';
import { apiRoute, otherMethods } from '~/lib/api.server';
import { apiError } from '~/lib/auth.server';
import { requireProject } from '~/models/projects.server';
import { listUnsuggested } from '~/models/suggestions.server';

/** GET .../batches/:batchId/unsuggested: the tasks a model outside can still suggest answers for. */
export const loader = apiRoute(ENDPOINTS.listUnsuggested, async ({ current, params, query }) => {
  const project = await requireProject(current, params.projectId ?? '', 'manageProjects');
  const list = await listUnsuggested(project, params.batchId ?? '', {
    after: query.after,
    limit: query.limit ?? 100,
  });
  if (!list.ok) return apiError(list.status, list.error);
  return { tasks: list.tasks, next: list.next };
});

export const action = otherMethods(ENDPOINTS.listUnsuggested.path);
