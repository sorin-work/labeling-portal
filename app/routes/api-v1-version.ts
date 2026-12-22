import { ENDPOINTS } from '~/domain/api-endpoints';
import { apiRoute, otherMethods } from '~/lib/api.server';
import { requireVersion, versionFacts } from '~/models/dataset-versions.server';
import { projectSchema, requireProject } from '~/models/projects.server';

/**
 * GET /api/v1/projects/:projectId/versions/:number: one version with its
 * schema, how many tasks each part has, and the tasks that were deleted since.
 */
export const loader = apiRoute(ENDPOINTS.getVersion, async ({ current, params }) => {
  const project = await requireProject(current, params.projectId ?? '', 'exportLabels');
  const version = await requireVersion(project.id, params.number);
  const ready = version.state === 'READY';
  const facts = ready ? await versionFacts(version) : null;
  return {
    version: {
      number: version.number,
      name: version.name,
      note: version.note,
      state: version.state,
      filter: version.filter || null,
      tasks: ready ? version.total : null,
      takenAt: version.takenAt?.toISOString() ?? null,
      createdAt: version.createdAt.toISOString(),
      createdBy: version.createdByName,
      schema: projectSchema(version),
      parts: facts?.parts.map(({ part, percent, tasks }) => ({ part, percent, tasks })) ?? null,
      missing:
        facts?.gaps.map(({ taskId, position, part }) => ({ id: taskId, position, part })) ?? null,
    },
  };
});

export const action = otherMethods(ENDPOINTS.getVersion.path);
