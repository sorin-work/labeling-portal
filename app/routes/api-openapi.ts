import { openApi } from '~/domain/openapi';
import { apiError } from '~/lib/auth.server';

let made: string | undefined;

/**
 * GET /api/v1/openapi.json: what the API can do, for tools. The same for
 * everybody and with nothing of anybody in it, so it takes no token.
 */
export function loader() {
  made ??= JSON.stringify(openApi());
  return new Response(made, {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' },
  });
}

export const action = () => apiError(405, 'Use GET here.', { Allow: 'GET, HEAD' });
