import { isPictureType, PICTURE_TYPES } from '~/domain/files';
import { requireUser } from '~/lib/auth.server';
import { checkAddress } from '~/lib/file-address.server';
import { notFound } from '~/lib/http';
import { openFile } from '~/models/files.server';

import type { Route } from './+types/file';

/**
 * GET /files/:sealed: a picture of a task that the installation keeps itself.
 * The address has a date and a signature, was made for one person, and only
 * works in their session and while they may see the task (`openFile`).
 *
 * Whatever the bytes are, a browser is given no way to run them: the type is the
 * one that was read from them, it may not guess another, and opened by itself
 * the file is a sandboxed page that may load nothing.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request, { clients: true });
  const now = new Date();
  const address = checkAddress(params.sealed, new URL(request.url).searchParams, now);
  if (!address.ok && address.why === 'over') {
    throw new Response('This address has run out. Reload the page it was on.', {
      status: 410,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
  const file = address.ok ? await openFile(current, params.sealed, now) : null;
  if (!address.ok || !file || !isPictureType(file.type)) throw notFound('File not found');
  return new Response(file.body, {
    headers: {
      'Content-Type': file.type,
      'Content-Length': String(file.bytes),
      // not the name from the row: it came from outside, and this is a header
      'Content-Disposition': `inline; filename="picture.${PICTURE_TYPES[file.type]}"`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'no-referrer',
      // this browser only, and no longer than the address works
      'Cache-Control': `private, max-age=${address.secondsLeft}`,
    },
  });
}
