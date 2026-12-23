// The production web server: what react-router-serve does (compression,
// static files with the same cache headers, request log, a clean stop on
// SIGTERM), plus two things it cannot do: hand the socket's peer address to
// the app as `context.clientAddress`, for the sign-in limits per client, and
// log requests by the pattern of their route, with an id that is on the error
// page too (app/lib/request-log.server.ts).
// Behind a proxy that peer is the proxy; set TRUST_PROXY=true there so the
// app reads X-Forwarded-For instead, and takes the X-Request-Id of the proxy.
/* global process */
import path from 'node:path';

import { createRequestHandler } from '@react-router/express';
import compression from 'compression';
import express from 'express';

const build = await import('../build/server/index.js');
const { log, logCrashes, requestLog } = build.entry.module;
const port = Number(process.env.PORT || 3000);
logCrashes();

const app = express();
app.disable('x-powered-by');
// The proxy in front takes the https off. Without its X-Forwarded-Proto a
// request looks like plain http, and the drafts and uploads that a page sends
// from its https address are refused as coming from another site.
if (process.env.TRUST_PROXY === 'true') app.set('trust proxy', 1);
app.use(compression());
app.use(
  path.posix.join(build.publicPath, 'assets'),
  express.static(path.join(build.assetsBuildDirectory, 'assets'), {
    immutable: true,
    maxAge: '1y',
  }),
);
app.use(build.publicPath, express.static(build.assetsBuildDirectory));
app.use(express.static('public', { maxAge: '1h' }));
const requests = requestLog(build);
app.use(requests.watch);
// In the public demo strangers post. A body says how long it is, and one that
// is longer than the largest import is not read (MAX_UPLOAD_BYTES).
if (process.env.PUBLIC_DEMO === 'true') {
  app.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    if (req.headers['transfer-encoding'] !== undefined) return void res.sendStatus(411);
    if (Number(req.headers['content-length'] ?? 0) > 5 * 1024 * 1024 + 64 * 1024) {
      return void res.sendStatus(413);
    }
    next();
  });
}
app.all(
  '*',
  createRequestHandler({
    build,
    mode: process.env.NODE_ENV,
    getLoadContext: (req) => ({ clientAddress: req.socket.remoteAddress ?? undefined }),
  }),
);
app.use(requests.failed);

const server = app.listen(port, () => log('info', 'server started', { port }));
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => server.close(() => log('info', 'server stopped')));
}
