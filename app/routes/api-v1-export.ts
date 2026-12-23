import { ENDPOINTS } from '~/domain/api-endpoints';
import { apiRoute, otherMethods } from '~/lib/api.server';
import { labelExport } from '~/models/label-export.server';

/**
 * GET /api/v1/projects/:projectId/export: the same file as the download on
 * the export page, with the same `format`, `scope`, `batch`,
 * `annotators` and `versions`.
 */
export const loader = apiRoute(ENDPOINTS.exportLabels, ({ current, params, request }) =>
  labelExport(current, params.projectId ?? '', request, 'api'),
);

export const action = otherMethods(ENDPOINTS.exportLabels.path);
