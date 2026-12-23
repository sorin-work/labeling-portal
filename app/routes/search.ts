import { requireUser } from '~/lib/auth.server';
import { searchLimiter } from '~/lib/rate-limit.server';
import { search } from '~/models/search.server';

import type { Route } from './+types/search';

/**
 * GET /search?q=&at=: what the search in the header shows, as JSON. `at` is
 * the address of the page it was opened on. Open to every role: `search` only
 * returns what leads to a page the person may open.
 */
export async function loader({ request }: Route.LoaderArgs) {
  const current = await requireUser(request, { clients: true });
  const headers = { 'Cache-Control': 'private, no-store' };
  const limit = await searchLimiter.hit(current.user.id);
  if (!limit.allowed) {
    return Response.json(
      { error: 'Too many searches. Wait a moment.' },
      { status: 429, headers: { ...headers, 'Retry-After': String(limit.retryAfterSeconds) } },
    );
  }
  const params = new URL(request.url).searchParams;
  const results = await search(current, params.get('q') ?? '', params.get('at') ?? '');
  return Response.json({ results }, { headers });
}
