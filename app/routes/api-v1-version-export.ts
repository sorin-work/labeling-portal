import { apiRoute } from '~/lib/api.server';
import { versionExport } from '~/models/dataset-export.server';

/**
 * GET /api/v1/projects/:projectId/versions/:number/export: the same file as
 * the download on the version's page, with the same `format`, `part`,
 * `annotators`, `versions` and `split`.
 */
export const loader = apiRoute('read', ({ current, params, request }) =>
  versionExport(current, params.projectId ?? '', params.number, request, 'api'),
);
