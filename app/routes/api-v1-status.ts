import type { ProjectStatus } from '@prisma/client';

import { ENDPOINTS } from '~/domain/api-endpoints';
import { STATUS_FROM } from '~/domain/project-status';
import { apiRoute, otherMethods } from '~/lib/api.server';
import { apiError } from '~/lib/auth.server';
import { requireProject, setProjectStatus } from '~/models/projects.server';

export const loader = otherMethods(ENDPOINTS.setStatus.path);

/** PUT /api/v1/projects/:projectId/status: the buttons of the settings page. */
export const action = apiRoute(
  ENDPOINTS.setStatus,
  ({ current, params }) => requireProject(current, params.projectId ?? '', 'manageProjects'),
  ({ current, body: { status }, once }, project) =>
    once<{ status: ProjectStatus; changed: boolean }>({
      run: async (api) => {
        if (project.status === status) return { status, changed: false };
        const change = { from: STATUS_FROM[status], to: status };
        const done = await setProjectStatus(project, current.user.id, change, api);
        if (done.ok) return { status, changed: true };
        return apiError(
          409,
          `A project that is ${project.status.toLowerCase()} cannot become ${status.toLowerCase()}.`,
        );
      },
      answer: (result) => result,
    }),
);
