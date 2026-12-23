import { requireUser } from '~/lib/auth.server';
import { badRequest } from '~/lib/http';
import { downloadFile } from '~/models/export-files.server';
import { requireProject } from '~/models/projects.server';

import type { Route } from './+types/scheduled-export-file';

/** A file a scheduled export wrote, for who may export the labels. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'exportLabels');
  const part = new URL(request.url).searchParams.get('part') ?? 'file';
  if (part !== 'file' && part !== 'taken-back') throw badRequest('Unknown file');
  const headOnly = request.method.toUpperCase() === 'HEAD';
  return downloadFile(current, project, params.exportRunId, part, headOnly);
}
