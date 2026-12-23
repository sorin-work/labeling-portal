import { metricsAnswer } from '~/models/metrics.server';

import type { Route } from './+types/metrics';

/**
 * Numbers for Prometheus. Only for who has `METRICS_TOKEN`, which is for a
 * machine: nobody's session or API token opens it, and without the setting it
 * is not there.
 */
export async function loader({ request }: Route.LoaderArgs) {
  const { status, headers, body } = await metricsAnswer(request.headers.get('Authorization'), {
    database: true,
  });
  return new Response(body, { status, headers });
}
