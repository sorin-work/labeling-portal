import { redirect } from 'react-router';

import { isTheme } from '~/domain/theme';
import { requireUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { jsonError, requireSameOrigin } from '~/lib/http';

import type { Route } from './+types/theme';

/**
 * POST: keeps whether the signed-in person wants the pages light or dark. A
 * plain `fetch` as for `/layout-choice`: it can come from the middle of a task,
 * and a save that fails must not put the error page in its place.
 */
export async function action({ request }: Route.ActionArgs) {
  requireSameOrigin(request);
  const { user } = await requireUser(request, { clients: true });
  const theme = (await request.formData()).get('theme');
  if (!isTheme(theme)) return jsonError('unknown_theme', 400);
  await prisma.user.update({ where: { id: user.id }, data: { theme } });
  return Response.json({ ok: true });
}

export async function loader() {
  return redirect('/account');
}
