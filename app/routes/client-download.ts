import { requireUser } from '~/lib/auth.server';
import { requireClientProject } from '~/models/client-access.server';
import { clientExport } from '~/models/client-export.server';

import type { Route } from './+types/client-download';

/** The finished labels as a file, for a client of the project when its managers allow it. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request, { clients: true });
  const project = await requireClientProject(current, params.projectId);
  return clientExport(current, project, request);
}
