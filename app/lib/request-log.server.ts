import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { isRequestId } from '~/domain/log';
import { CLIENT_LEFT, methodLabel } from '~/domain/metrics';
import { isReadablePath, pagePath, routePatterns, type RouteEntry } from '~/domain/route-patterns';

import { trustProxy } from './env.server';
import { inLog, log, logError } from './log.server';
import { countRequest } from './metrics.server';

/**
 * The part of the web server (docker/server.mjs) that gives each request an
 * id, measures it and writes its line. Files of the build are served before it
 * and are neither logged nor counted.
 */

export const REQUEST_ID_HEADER = 'X-Request-Id';

type Next = (error?: unknown) => void;
type Req = IncomingMessage & { originalUrl?: string };

/**
 * The id of a request: the one the proxy in front gave it, if this server is
 * told to trust it (`TRUST_PROXY`) and it looks like one, or a new one. A
 * client could send anything, and it would be in the log.
 */
export function requestIdOf(header: string | string[] | undefined): string {
  if (trustProxy() && isRequestId(header)) return header;
  return randomBytes(6).toString('hex');
}

/** What `/__manifest` is: React Router asks it which routes a link needs. */
const MANIFEST = '/__manifest';

export function requestLog(build: { routes: Record<string, RouteEntry | undefined> }) {
  const patternOf = routePatterns(Object.values(build.routes).filter((r) => r !== undefined));
  const pathOf = (req: Req) => (req.originalUrl ?? req.url ?? '/').split('?', 1)[0];

  const start = (req: Req, res: ServerResponse): string => {
    const id = requestIdOf(req.headers['x-request-id']);
    res.setHeader(REQUEST_ID_HEADER, id);
    // not the clock on the wall, which can be set back in between
    const began = performance.now();
    const path = pathOf(req);
    const route = path === MANIFEST ? MANIFEST : patternOf(pagePath(path));
    const method = methodLabel(req.method);
    res.once('close', () => {
      const ms = performance.now() - began;
      const status = res.headersSent ? res.statusCode : CLIENT_LEFT;
      countRequest({ at: Date.now(), route, method, status, ms });
      log(status >= 500 ? 'error' : 'info', 'request', {
        id,
        method,
        route,
        status,
        ms: Math.round(ms),
        // the client left, or the answer broke off, before its end
        ...(res.writableFinished ? {} : { cut: true }),
      });
    });
    return id;
  };

  return {
    /** Before the app: everything after it runs with the id. */
    watch(req: Req, res: ServerResponse, next: Next): void {
      const id = start(req, res);
      // the router would print the address, and answer 400 or 404 all the same
      if (!isReadablePath(pathOf(req))) return answer(res, 400, 'Bad request');
      inLog({ id }, () => next());
    },

    /** The last one: what no page could answer, instead of the one of Express, which prints it. */
    // Express knows a handler for errors by its four arguments
    failed(error: unknown, req: Req, res: ServerResponse, _next: Next): void {
      const known = res.getHeader(REQUEST_ID_HEADER);
      const id = typeof known === 'string' ? known : start(req, res);
      const said = (error as { status?: unknown } | null)?.status;
      const status = typeof said === 'number' && said >= 400 && said < 500 ? said : 500;
      if (status === 500) logError('a request broke', error, { id });
      if (res.headersSent) res.destroy();
      else answer(res, status, status === 500 ? `Something went wrong (${id})` : 'Bad request');
    },
  };
}

function answer(res: ServerResponse, status: number, text: string): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.end(`${text}\n`);
}
