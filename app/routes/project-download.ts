import { readSelection, filterParams } from '~/domain/task-filters';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { countExportSelection } from '~/models/export.server';
import { labelExport } from '~/models/label-export.server';
import { requireProject } from '~/models/projects.server';

import type { Route } from './+types/project-download';

/**
 * The label download of the export page and of the task table. `labelExport`
 * has the rules. The task table sends which tasks (`select`, see
 * `readSelection`) and in `expect` how many the person was told; when it is
 * another number by now, nothing is sent and the table says so.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const query = new URL(request.url).searchParams;
  if (!query.has('select')) return labelExport(current, params.projectId, request);

  const project = await requireProject(current, params.projectId, 'exportLabels');
  const selection = readSelection(query);
  const count = selection ? await countExportSelection(project, selection) : 0;
  if (!selection || String(count) !== query.get('expect')) {
    const filters = selection?.kind === 'filter' ? filterParams(selection.filter).toString() : '';
    return redirectWithFlash(
      request,
      `/projects/${project.id}/tasks${filters ? `?${filters}` : ''}`,
      `Nothing was downloaded: the export would hold ${count} task${count === 1 ? '' : 's'} by now, not what you confirmed. Export again to see the new number.`,
    );
  }
  return labelExport(current, project.id, request, 'page', selection);
}
