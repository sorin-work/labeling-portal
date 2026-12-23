import { z } from 'zod';

import { ENDPOINTS, type Endpoint } from '~/domain/api-endpoints';
import { openApi } from '~/domain/openapi';
import routes from '~/routes';

import { makeRequest, run } from './helpers';

/**
 * Calls the API as a script would: by the name of the call in the OpenAPI
 * description, with the route that `app/routes.ts` serves at its address.
 * Every answer is compared with what the description says about its status,
 * so any test that calls the API through this checks the description too.
 */

type Json = Record<string, unknown>;
type RouteFn = ((args: never) => unknown) & { endpoint?: Endpoint };
type RouteModule = { loader?: RouteFn; action?: RouteFn };
export type CallName = keyof typeof ENDPOINTS;

const modules = import.meta.glob<RouteModule>('../../app/routes/api-*.ts', { eager: true });

type RouteEntry = { path?: string; file: string; children?: RouteEntry[] };
export const apiRoutes = (await (routes as unknown as Promise<RouteEntry[]> | RouteEntry[]))
  .filter((r) => r.path?.startsWith('api/v1/'))
  .map((r) => ({
    path: `/${r.path!.replace(/:(\w+)/g, '{$1}')}`,
    module: modules[`../../app/${r.file}`],
  }));

export const description = openApi() as unknown as {
  paths: Record<string, Record<string, Json>>;
  components: { schemas: Record<string, Json> };
};

/** In a test an answer may hold nothing the description does not know. */
function closed(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(closed);
  if (!value || typeof value !== 'object') return value;
  const node = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, closed(v)])) as Json;
  if (typeof node.$ref === 'string')
    node.$ref = node.$ref.replace('#/components/schemas/', '#/$defs/');
  if (node.type === 'object' && node.properties && node.additionalProperties === undefined) {
    node.additionalProperties = false;
  }
  return node;
}

const $defs = closed(description.components.schemas) as Json;

/** The calls and statuses that were seen and compared, as `listProjects 200`. */
export const seen = new Set<string>();

function compare(name: CallName, status: number, response: Response, body: unknown) {
  const { method, path } = ENDPOINTS[name];
  const operation = description.paths[path][method.toLowerCase()];
  const said = (operation.responses as Record<string, Json>)[status];
  if (!said) throw new Error(`The description of ${name} knows no answer ${status}`);
  const content = said.content as Record<string, { schema?: Json }>;
  const type = (response.headers.get('Content-Type') ?? '').split(';')[0];
  if (!content[type]) throw new Error(`The description of ${name} ${status} knows no ${type}`);
  for (const header of Object.keys((said.headers ?? {}) as Json)) {
    if (!response.headers.has(header)) throw new Error(`${name} ${status} came without ${header}`);
  }
  if (content[type].schema) {
    const schema = z.fromJSONSchema({ ...(closed(content[type].schema) as Json), $defs } as never);
    const checked = schema.safeParse(body);
    if (!checked.success) {
      throw new Error(
        `${name} answered ${status} with something else than its description says: ${z.prettifyError(checked.error)}`,
      );
    }
  }
  seen.add(`${name} ${status}`);
}

export type CallOptions = {
  token?: string;
  params?: Record<string, string>;
  query?: string;
  /** JSON, or text that is sent as it is */
  body?: unknown;
  headers?: Record<string, string>;
  method?: string;
};

export async function callApi(name: CallName, options: CallOptions = {}) {
  const endpoint: Endpoint = ENDPOINTS[name];
  const params = options.params ?? {};
  const path = endpoint.path.replace(/\{(\w+)\}/g, (_, key: string) => params[key]);
  const route = apiRoutes.find((r) => r.path === endpoint.path);
  const fn = endpoint.method === 'GET' ? route?.module.loader : route?.module.action;
  if (!fn) throw new Error(`No route answers ${endpoint.method} ${endpoint.path}`);
  const { body } = options;
  const response = (await run(
    fn,
    makeRequest(`${path}${options.query ?? ''}`, {
      method: options.method ?? endpoint.method,
      headers: {
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...options.headers,
      },
      ...(body === undefined
        ? {}
        : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    }),
    params,
  )) as Response;
  const text = await response.text();
  let json: Json = {};
  try {
    json = JSON.parse(text) as Json;
  } catch {
    // a file, not JSON
  }
  if (!options.method) compare(name, response.status, response, json);
  return { status: response.status, json, text, headers: response.headers };
}
