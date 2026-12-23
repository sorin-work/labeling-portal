import {
  DEMO_FORM_BYTES,
  DEMO_OFF,
  DEMO_POSTS,
  DEMO_POSTS_PER_MINUTE,
  DEMO_STARTS_PER_HOUR,
  type DemoOff,
} from '~/domain/public-demo';

import { publicDemo } from './env.server';
import { forbidden } from './http';
import { RateLimiter } from './rate-limit.server';

/**
 * Whether something on the list `DEMO_OFF` is off here. The one place that
 * decides it, for every part of the app that has to know. The demo is a matter
 * of the whole installation: with `PUBLIC_DEMO=true` nobody gets into an
 * organisation that the demo did not make (`getCurrentUser`), so there is
 * nothing to look up, and what has no signed-in person (a job, a mail) gets the
 * same answer.
 */
export function offInDemo(what: DemoOff): boolean {
  return publicDemo() && what in DEMO_OFF;
}

/** Answers 403 with the sentence of the list, for a change that is off in the demo. */
export function refuseInDemo(what: DemoOff): void {
  if (offInDemo(what)) throw forbidden(DEMO_OFF[what]);
}

/** Starts per client address (`addressBlock`). */
export const demoStartLimiter = new RateLimiter('demo-start', DEMO_STARTS_PER_HOUR, 60 * 60_000);
const minuteLimiter = new RateLimiter('demo-minute', DEMO_POSTS_PER_MINUTE, 60_000);
/** a demo is gone before the window is */
const lifeLimiter = new RateLimiter('demo-life', DEMO_POSTS, 7 * 24 * 60 * 60_000);

const LARGE_FORM = /\/(batches\/new|projects\/move)\/?$/i;

/**
 * Asked by `requireUser` for everything a visitor posts: how large it is and
 * how much there was already. The two imports read their own body with a limit;
 * every other form is small. `docker/server.mjs` refuses a body without a length, so
 * the header can be believed.
 */
export async function limitDemoPost(request: Request, orgId: string): Promise<void> {
  if (request.method === 'GET' || request.method === 'HEAD') return;
  const bytes = Number(request.headers.get('Content-Length') ?? 0);
  if (bytes > DEMO_FORM_BYTES && !LARGE_FORM.test(new URL(request.url).pathname)) {
    const message = 'That is more than this demo takes at once.';
    throw new Response(message, { status: 413, statusText: message });
  }
  const minute = await minuteLimiter.hit(orgId);
  if (!minute.allowed) throw tooMany('That was too fast. Wait a minute.', minute.retryAfterSeconds);
  const life = await lifeLimiter.hit(orgId);
  if (!life.allowed) {
    throw tooMany('This demo has taken all it can. End it and start a new one.', 60 * 60);
  }
}

function tooMany(message: string, retryAfterSeconds: number): Response {
  return new Response(message, {
    status: 429,
    statusText: message,
    headers: { 'Retry-After': String(retryAfterSeconds) },
  });
}

/**
 * For every page of the demo. Search engines stay out, and a browser loads
 * nothing from another site for what a visitor typed: a picture in the
 * instructions, or a column of an import that becomes a picture later. The
 * inline scripts are the ones React Router starts a page with.
 */
export const DEMO_HEADERS = {
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
  'Referrer-Policy': 'same-origin',
} as const;
