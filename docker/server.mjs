// The production web server: what react-router-serve does (compression,
// static files with the same cache headers, request log, a clean stop on
// SIGTERM), plus one thing it cannot do: hand the socket's peer address to
// the app as `context.clientAddress`, for the sign-in limits per client.
// Behind a proxy that peer is the proxy; set TRUST_PROXY=true there so the
// app reads X-Forwarded-For instead.
/* global process, console */
import path from 'node:path';

import { createRequestHandler } from '@react-router/express';
import compression from 'compression';
import express from 'express';
import morgan from 'morgan';

const build = await import('../build/server/index.js');
const port = Number(process.env.PORT || 3000);

const app = express();
app.disable('x-powered-by');
// behind a proxy the address of a request is the one the browser used: its
// scheme too, which the calls of the pages are compared with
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
// the link in a mail holds a token that sets a password: it stays out of the log
morgan.token('url', (req) =>
  (req.originalUrl || req.url).replace(/([?&]token=)[^&]*/g, '$1[hidden]'),
);
app.use(morgan('tiny'));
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

const server = app.listen(port, () => console.log(`[server] http://localhost:${port}`));
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => server.close(console.error));
}
