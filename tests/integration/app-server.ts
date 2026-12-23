import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { RouteConfigEntry } from '@react-router/dev/routes';
import { createRequestHandler } from '@react-router/express';
// @ts-expect-error: express has no types of its own, and nothing else here needs them
import express from 'express';
import {
  UNSAFE_withComponentProps,
  UNSAFE_withErrorBoundaryProps,
  type ServerBuild,
} from 'react-router';

import routes from '../../app/routes';

/**
 * The app behind its web server, put together as docker/server.mjs does it but
 * from the sources instead of the build: real requests, the real router, the
 * real entry. For tests of what only exists around a loader: the log, the id of
 * a request, an error page.
 */

const modules = import.meta.glob<Record<string, unknown>>('../../app/{root.tsx,routes/**/*}');

/** Pages get `loaderData` and `error` as props from a step of the build, so here from this. */
function withProps(module: Record<string, unknown>) {
  const { default: Page, ErrorBoundary, ...rest } = module as Record<string, never>;
  return {
    ...rest,
    ...(Page ? { default: UNSAFE_withComponentProps(Page) } : {}),
    ...(ErrorBoundary ? { ErrorBoundary: UNSAFE_withErrorBoundaryProps(ErrorBoundary) } : {}),
  };
}

type BuildRoute = NonNullable<ServerBuild['routes'][string]>;

async function serverBuild(): Promise<ServerBuild> {
  // the entry starts the job loop as it is loaded; the tests run jobs themselves
  process.env.JOBS_IN_WEB = 'false';
  const entry = await import('../../app/entry.server');
  const found: Record<string, BuildRoute> = {};
  const add = async (route: Omit<BuildRoute, 'module' | 'id'>, file: string, id = file) => {
    const load = modules[`../../app/${file}`];
    if (!load) throw new Error(`No module for ${file}`);
    found[id] = {
      ...route,
      id,
      module: withProps(await load()) as unknown as BuildRoute['module'],
    };
  };
  const walk = async (entries: RouteConfigEntry[], parentId: string): Promise<void> => {
    for (const { file, path, index, children } of entries) {
      await add({ parentId, path, index }, file);
      await walk(children ?? [], file);
    }
  };
  // the router looks for the frame of the page under this id
  await add({ path: '' }, 'root.tsx', 'root');
  await walk(routes as RouteConfigEntry[], 'root');
  const assets = Object.values(found).map(({ id, parentId, path, index }) => [
    id,
    { id, parentId, path, index, module: `/${id}`, imports: [], css: [] },
  ]);
  return {
    entry: { module: entry },
    routes: found,
    assets: {
      entry: { module: '/entry.js', imports: [] },
      routes: Object.fromEntries(assets),
      url: '/manifest.js',
      version: 'test',
    },
    publicPath: '/',
    assetsBuildDirectory: '',
    future: {},
    ssr: true,
    isSpaMode: false,
    prerender: [],
    routeDiscovery: { mode: 'initial' },
  } as unknown as ServerBuild;
}

export type AppServer = { url: string; stop: () => Promise<void> };

export async function startApp(): Promise<AppServer> {
  const build = await serverBuild();
  const { requestLog } = await import('~/lib/request-log.server');
  const requests = requestLog(build as never);
  const app = express();
  app.use(requests.watch as never);
  app.all(
    '*',
    // as in production: errors are made plain before they leave the server
    createRequestHandler({ build, mode: 'production', getLoadContext: () => ({}) }) as never,
  );
  app.use(requests.failed as never);
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    stop: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
