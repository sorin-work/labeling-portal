import { PassThrough } from 'node:stream';

import { createReadableStreamFromReadable } from '@react-router/node';
import { isbot } from 'isbot';
import type { RenderToPipeableStreamOptions } from 'react-dom/server';
import { renderToPipeableStream } from 'react-dom/server';
import type { EntryContext } from 'react-router';
import { ServerRouter } from 'react-router';

import { publicDemo } from '~/lib/env.server';
import { fileStorage } from '~/lib/file-storage.server';
import { DEMO_HEADERS } from '~/lib/public-demo.server';
import { jobsInWeb, runJobWorker, startJobs } from '~/models/jobs.server';
import { startPublicDemo } from '~/models/public-demo.server';

// The server entry of React Router, as it ships, plus the background jobs:
// the web process runs the job loop unless JOBS_IN_WEB=false. The worker
// service loads this build too and calls `runJobWorker` (docker/worker.mjs).
export { runJobWorker };

// half a setup of the file storage stops the server here, with what is missing
fileStorage();
// and so does a public demo on somebody's own data
await startPublicDemo();

declare global {
  var __jobSignals: (() => void) | undefined;
}

if (jobsInWeb() && process.env.JOBS_WORKER !== 'true') {
  // a reload in development evaluates this again: startJobs stops the old
  // loop, and the old signal listener goes too
  if (globalThis.__jobSignals) {
    process.off('SIGTERM', globalThis.__jobSignals);
    process.off('SIGINT', globalThis.__jobSignals);
  }
  const loop = startJobs();
  // react-router-serve closes the server on these; the loop stops taking jobs
  const onSignal = () => void loop.stop();
  globalThis.__jobSignals = onSignal;
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
}

export const streamTimeout = 5_000;

export default function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
) {
  if (publicDemo()) {
    for (const [name, value] of Object.entries(DEMO_HEADERS)) responseHeaders.set(name, value);
  }
  // https://httpwg.org/specs/rfc9110.html#HEAD
  if (request.method.toUpperCase() === 'HEAD') {
    return new Response(null, { status: responseStatusCode, headers: responseHeaders });
  }

  return new Promise((resolve, reject) => {
    let shellRendered = false;
    const userAgent = request.headers.get('user-agent');
    // bots and SPA mode wait for all content
    const readyOption: keyof RenderToPipeableStreamOptions =
      (userAgent && isbot(userAgent)) || routerContext.isSpaMode ? 'onAllReady' : 'onShellReady';

    let timeoutId: ReturnType<typeof setTimeout> | undefined = setTimeout(
      () => abort(),
      streamTimeout + 1000,
    );

    const { pipe, abort } = renderToPipeableStream(
      <ServerRouter context={routerContext} url={request.url} />,
      {
        [readyOption]() {
          shellRendered = true;
          const body = new PassThrough({
            final(callback) {
              clearTimeout(timeoutId);
              timeoutId = undefined;
              callback();
            },
          });
          const stream = createReadableStreamFromReadable(body);
          responseHeaders.set('Content-Type', 'text/html');
          pipe(body);
          resolve(new Response(stream, { headers: responseHeaders, status: responseStatusCode }));
        },
        onShellError(error: unknown) {
          reject(error);
        },
        onError(error: unknown) {
          responseStatusCode = 500;
          // errors in the initial shell are logged by handleDocumentRequest
          if (shellRendered) console.error(error);
        },
      },
    );
  });
}
