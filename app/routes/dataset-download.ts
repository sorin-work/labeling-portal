import { requireUser } from '~/lib/auth.server';
import { versionExport } from '~/models/dataset-export.server';

import type { Route } from './+types/dataset-download';

/** A version of the dataset as a file. `versionExport` has the rules. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  return versionExport(current, params.projectId, params.number, request);
}
