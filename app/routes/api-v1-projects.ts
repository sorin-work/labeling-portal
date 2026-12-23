import type { Project } from '@prisma/client';

import { ENDPOINTS } from '~/domain/api-endpoints';
import { apiRoute } from '~/lib/api.server';
import { settingsAnswer } from '~/lib/api-settings.server';
import { forbidden } from '~/lib/http';
import { can } from '~/lib/permissions';
import { createProject, listProjects } from '~/models/projects.server';

const inList = (
  p: Pick<Project, 'id' | 'name' | 'description' | 'kind' | 'status' | 'overlap' | 'createdAt'>,
) => ({
  id: p.id,
  name: p.name,
  description: p.description,
  kind: p.kind,
  status: p.status,
  overlap: p.overlap,
  createdAt: p.createdAt.toISOString(),
});

/** GET /api/v1/projects: the projects the token's person can see, as on the projects page. */
export const loader = apiRoute(ENDPOINTS.listProjects, async ({ current }) => {
  const projects = await listProjects(current);
  return { projects: projects.map(inList) };
});

/** POST /api/v1/projects: makes a project as the “New project” page does, as a draft. */
export const action = apiRoute(
  ENDPOINTS.createProject,
  async ({ current }) => {
    // the same roles as the page asks for
    if (!can(current.membership.role, 'manageProjects')) {
      throw forbidden('Your role may not make projects.');
    }
  },
  ({ current, body, once }) =>
    once<Project>({
      run: (api) => createProject(current.membership.orgId, body, current.user.id, undefined, api),
      answer: (project) => ({ project: inList(project), ...settingsAnswer(project).body }),
      headers: (project) => ({
        ...settingsAnswer(project).headers,
        Location: `/api/v1/projects/${project.id}`,
      }),
    }),
);
