import { requireUser } from '~/lib/auth.server';
import { checkUploadAddress } from '~/lib/file-address.server';
import { FolderStorage, fileStorage, storageKey } from '~/lib/file-storage.server';
import { jsonError, requireSameOrigin } from '~/lib/http';
import { ownUpload } from '~/models/files.server';
import { requireProject } from '~/models/projects.server';

import type { Route } from './+types/upload';

/**
 * PUT /uploads/:uploadId: where the browser sends a file when the storage is a
 * folder (a bucket takes it in itself). The address is signed and runs out, and
 * the person has to be the one who asked for it. The body goes to the disk as it
 * comes in and has to have exactly the size that was announced.
 */
export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  requireSameOrigin(request);
  if (request.method !== 'PUT') throw jsonError('method_not_allowed', 405);
  const storage = fileStorage();
  const query = new URL(request.url).searchParams;
  const address = checkUploadAddress(params.uploadId, query, new Date());
  if (!(storage instanceof FolderStorage) || (!address.ok && address.why === 'forged')) {
    throw jsonError('not_found', 404);
  }
  if (!address.ok) throw jsonError('This address has run out.', 410);
  const upload = await ownUpload(current, params.uploadId);
  if (!upload) throw jsonError('not_found', 404);
  await requireProject(current, upload.projectId, 'manageProjects');
  const announced = request.headers.get('Content-Length');
  if (!request.body || (announced !== null && Number(announced) !== upload.bytes)) {
    throw jsonError('The file does not have the size it was announced with.', 400);
  }
  if (!(await storage.receive(storageKey.upload(upload), request.body, upload.bytes))) {
    throw jsonError('The file does not have the size it was announced with.', 400);
  }
  // removed from the list, or imported, while it was still coming in: nothing would find it again
  if (!(await ownUpload(current, upload.id))) {
    await storage.remove(storageKey.upload(upload));
    throw jsonError('not_found', 404);
  }
  return Response.json({ ok: true });
}
