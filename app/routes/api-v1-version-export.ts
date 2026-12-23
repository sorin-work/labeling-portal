import { ENDPOINTS } from '~/domain/api-endpoints';
import { apiRoute, otherMethods } from '~/lib/api.server';
import { versionExport } from '~/models/dataset-export.server';

/**
 * GET /api/v1/projects/:projectId/versions/:number/export: the same file as
 * the download on the version's page, with the same `format`, `part`,
 * `annotators`, `versions` and `split`.
 */
export const loader = apiRoute(ENDPOINTS.exportVersion, ({ current, params, request }) =>
  versionExport(current, params.projectId ?? '', params.number, request, 'api'),
);

export const action = otherMethods(ENDPOINTS.exportVersion.path);
