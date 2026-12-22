import { ENDPOINTS } from '~/domain/api-endpoints';
import { apiRoute, otherMethods } from '~/lib/api.server';
import { listVersions } from '~/models/dataset-versions.server';
import { requireProject } from '~/models/projects.server';

/** GET /api/v1/projects/:projectId/versions: the versions of the dataset, the newest first. */
export const loader = apiRoute(ENDPOINTS.listVersions, async ({ current, params }) => {
  const project = await requireProject(current, params.projectId ?? '', 'exportLabels');
  const versions = await listVersions(project.id);
  return {
    versions: versions.map((version) => ({
      number: version.number,
      name: version.name,
      note: version.note,
      state: version.state,
      filter: version.filter || null,
      tasks: version.state === 'READY' ? version.total : null,
      /** tasks deleted since, which are missing from the files */
      missing: version.gaps,
      shares: version.shares,
      takenAt: version.takenAt?.toISOString() ?? null,
      createdAt: version.createdAt.toISOString(),
      createdBy: version.createdByName,
    })),
  };
});

export const action = otherMethods(ENDPOINTS.listVersions.path);
