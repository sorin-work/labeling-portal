import type { Batch } from '@prisma/client';

import { ENDPOINTS } from '~/domain/api-endpoints';
import { apiRoute } from '~/lib/api.server';
import { notFound } from '~/lib/http';
import { batchProgress, changeBatch } from '~/models/batches.server';
import { requireProject } from '~/models/projects.server';

/** GET /api/v1/projects/:projectId/batches/:batchId: how far it is. */
export const loader = apiRoute(ENDPOINTS.getBatch, async ({ current, params }) => {
  const project = await requireProject(current, params.projectId ?? '', 'exportLabels');
  const batch = await batchProgress(project.id, params.batchId ?? '');
  if (!batch) throw notFound('Batch not found');
  return { batch };
});

/** PATCH /api/v1/projects/:projectId/batches/:batchId: pause, resume, priority. */
export const action = apiRoute(
  ENDPOINTS.changeBatch,
  ({ current, params }) => requireProject(current, params.projectId ?? '', 'manageProjects'),
  ({ current, params, body, once }, project) =>
    once<{ batch: Batch; changed: boolean }>({
      run: async (api) => {
        const id = params.batchId ?? '';
        const done = await changeBatch(project.id, id, current.user.id, body, api);
        if (!done) throw notFound('Batch not found');
        return done;
      },
      answer: ({ batch, changed }) => ({
        batch: {
          id: batch.id,
          name: batch.name,
          priority: batch.priority,
          pausedAt: batch.pausedAt?.toISOString() ?? null,
        },
        changed,
      }),
    }),
);
