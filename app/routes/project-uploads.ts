import { requireUser } from '~/lib/auth.server';
import { jsonError, requireSameOrigin } from '~/lib/http';
import { readBoundedBody } from '~/lib/upload.server';
import { dropUpload, startUpload } from '~/models/files.server';
import { requireProject } from '~/models/projects.server';

import type { Route } from './+types/project-uploads';

/**
 * The files of an import, before it is posted, for managers of the project.
 * POST `{ name, bytes }` answers `{ ok, id, address }`: the browser then PUTs
 * the file to the address. DELETE `{ id }` removes one again.
 */
export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  requireSameOrigin(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const body = await readBoundedBody(request, 4096);
  let input: Record<string, unknown> = {};
  try {
    if (body !== 'too_large') input = Object(JSON.parse(new TextDecoder().decode(body)));
  } catch {
    // answered like a body without a name
  }
  if (request.method === 'DELETE') {
    await dropUpload(current.user.id, project.id, String(input.id ?? ''));
    return Response.json({ ok: true });
  }
  const started = await startUpload(current.user.id, project, {
    name: input.name,
    bytes: input.bytes,
  });
  if (!started.ok) throw jsonError(started.error, 400);
  return Response.json(started, { headers: { 'Cache-Control': 'no-store' } });
}
