import { requireUser } from '~/lib/auth.server';
import { jsonError } from '~/lib/http';
import { renewAddress } from '~/models/files.server';

import type { Route } from './+types/file-again';

/**
 * GET /files/:sealed/again: a new address for a picture whose address ran out
 * while the page was open (`useImageFailed` asks). Who gets one is decided
 * anew, so somebody who gave the task back gets none.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request, { clients: true });
  const address = await renewAddress(current, params.sealed);
  if (!address) throw jsonError('not_found', 404);
  return Response.json({ address }, { headers: { 'Cache-Control': 'no-store' } });
}
