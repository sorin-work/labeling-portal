import { createHash } from 'node:crypto';

import type { z } from 'zod';

import { methodsAt, type Endpoint } from '~/domain/api-endpoints';
import { scopeRefusal } from '~/domain/api-scopes';
import { MAX_IMPORT_BYTES } from '~/domain/import';
import {
  findAnswer,
  isKeyTaken,
  pruneAnswers,
  storeAnswer,
  type Answer,
  type ApiCall,
} from '~/models/api-answers.server';

import { apiError, requireApiUser, type ApiUser } from './auth.server';
import { prisma } from './db.server';
import { readBoundedBody } from './upload.server';

type RouteArgs = { request: Request; params: Record<string, string | undefined> };

type QueryOf<E extends Endpoint> = E extends { query: infer Q extends z.ZodType }
  ? z.output<Q>
  : Record<string, never>;
type BodyOf<E extends Endpoint> = E extends { body: infer B extends z.ZodType }
  ? z.output<B>
  : undefined;
type AnswerOf<E extends Endpoint> = E extends { success: { body: infer A extends z.ZodType } }
  ? z.input<A>
  : never;

/** What one write does: `run` makes the change, `answer` says it, `headers` go with it. */
type Write<E extends Endpoint, Result> = {
  run: (api: ApiCall<Result>) => Promise<Result | Response>;
  answer: (result: Result) => Omit<AnswerOf<E>, 'repeated'>;
  headers?: (result: Result) => Record<string, string>;
};

export type ApiArgs<E extends Endpoint> = RouteArgs & {
  current: ApiUser;
  query: QueryOf<E>;
  body: BodyOf<E>;
  /** the ETag the request goes out from, for a call that needs one */
  ifMatch: string;
  /**
   * Makes the change of a write, once per `Idempotency-Key`. Call it after
   * the checks of who may do this, so that a repeat passes them too.
   */
  once: <Result>(write: Write<E, Result>) => Promise<Response>;
};

type ApiRoute = ((args: RouteArgs) => Promise<Response>) & { endpoint: Endpoint };

const NO_STORE = { 'Cache-Control': 'no-store' };
export const MAX_KEY = 200;

/**
 * Marks a resource route as part of the JSON API and gives it its entry in
 * the table of calls (`domain/api-endpoints.ts`). Only routes made with this
 * take a token:
 *
 *   - the method must be the entry's (HEAD too where it is GET);
 *   - the token must have the entry's scope, asked here and nowhere else;
 *   - the parameters and a JSON body are checked with the entry's schemas;
 *   - what the handler throws comes back as JSON with its status (the 404 of
 *     `requireProject` for another organisation's project, its 403 for a
 *     missing capability), and a redirect becomes 401, never a page.
 *
 * The handler gets the same `CurrentUser` shape the pages get, and uses the
 * same model functions and checks they use. A write gives `may` first: who may
 * do this is asked before a body is read or an earlier answer is given out,
 * and the handler gets what it found, the project.
 */
export function apiRoute<const E extends Endpoint>(
  endpoint: E,
  handler: (args: ApiArgs<E>) => Promise<AnswerOf<E> | Response>,
): ApiRoute;
export function apiRoute<const E extends Endpoint, Seen>(
  endpoint: E,
  may: (args: RouteArgs & { current: ApiUser }) => Promise<Seen>,
  handler: (args: ApiArgs<E>, seen: Seen) => Promise<AnswerOf<E> | Response>,
): ApiRoute;
export function apiRoute<E extends Endpoint, Seen>(
  endpoint: E,
  first: unknown,
  second?: (args: ApiArgs<E>, seen: Seen) => Promise<AnswerOf<E> | Response>,
): ApiRoute {
  const handler = (second ?? first) as NonNullable<typeof second>;
  const may = second && (first as (args: RouteArgs & { current: ApiUser }) => Promise<Seen>);
  const route = async (args: RouteArgs): Promise<Response> => {
    const { request } = args;
    const method = request.method.toUpperCase();
    if (method !== endpoint.method && !(method === 'HEAD' && endpoint.method === 'GET')) {
      return wrongMethod(endpoint.path);
    }
    try {
      const current = await requireApiUser(request);
      // the one place a token without the scope is refused
      if (!current.token.scopes.includes(endpoint.scope)) {
        return apiError(403, scopeRefusal(current.token.scopes, endpoint.scope));
      }
      const seen = (await may?.({ ...args, current })) as Seen;
      const query = check(endpoint.query, readQuery(endpoint, request), 'parameter');
      const ifMatch = request.headers.get('If-Match')?.trim() ?? '';
      if (endpoint.ifMatch && ifMatch === '') {
        return apiError(428, 'Send If-Match with the ETag of the settings you read.');
      }
      let bytes = new Uint8Array(0);
      let body: unknown;
      if (endpoint.body && endpoint.body !== 'file') {
        const read = await readBoundedBody(request, MAX_IMPORT_BYTES);
        if (read === 'too_large') return apiError(413, 'A body can be at most 5 MB.');
        bytes = read;
        body = check(endpoint.body, readJson(bytes), 'body');
      }
      const result = await handler(
        {
          ...args,
          current,
          query: query as QueryOf<E>,
          body: body as BodyOf<E>,
          ifMatch,
          once: (write) => once(endpoint, request, current, [ifMatch, bytes], write),
        },
        seen,
      );
      if (result instanceof Response) return result;
      return Response.json(result, { headers: NO_STORE });
    } catch (thrown) {
      return asJson(thrown);
    }
  };
  // the tests compare the entry with the address the route is served at
  return Object.assign(route, { endpoint });
}

/** For the methods a path of the API has no route for, which React Router would answer with a page. */
export function otherMethods(path: Endpoint['path']) {
  return () => wrongMethod(path);
}

function wrongMethod(path: string): Response {
  const allowed = methodsAt(path);
  const said = allowed.filter((m) => m !== 'HEAD').join(' or ');
  return apiError(405, `Use ${said} here.`, { Allow: allowed.join(', ') });
}

/** A thrown response as JSON with its status; anything else goes on as the error it is. */
async function asJson(thrown: unknown): Promise<Response> {
  if (!(thrown instanceof Response)) throw thrown;
  if (thrown.headers.get('Content-Type')?.includes('application/json')) return thrown;
  if (thrown.status >= 300 && thrown.status < 400) return apiError(401, 'Not signed in.');
  const text = (await thrown.text()) || thrown.statusText || 'Request failed';
  return apiError(thrown.status, text);
}

function readQuery(endpoint: Endpoint, request: Request): Record<string, unknown> {
  const given = new URL(request.url).searchParams;
  const shape = endpoint.query?.shape ?? {};
  const read: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(shape)) {
    if (!given.has(name)) continue;
    const inner = field instanceof Object && 'unwrap' in field ? field.unwrap() : field;
    read[name] = inner.def?.type === 'array' ? given.getAll(name) : given.get(name);
  }
  return read;
}

function readJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw apiError(400, 'The body has to be JSON in UTF-8.');
  }
}

/** Problems of a request as its errors say them: where, and what. At most twenty. */
export function badBody(errors: Array<{ path: string; message: string }>, status = 400): Response {
  const [first] = errors;
  const more = errors.length > 1 ? ` (and ${errors.length - 1} more)` : '';
  return Response.json(
    {
      error: `${first.path ? `${first.path}: ` : ''}${first.message}${more}`,
      errors: errors.slice(0, 20),
    },
    { status, headers: NO_STORE },
  );
}

function check(schema: z.ZodType | 'file' | undefined, value: unknown, what: string): unknown {
  if (!schema || schema === 'file') return {};
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw badBody(
    parsed.error.issues.map((issue) => ({
      path: issue.path.join('.') || (what === 'body' ? '' : what),
      message: issue.message,
    })),
  );
}

/** The key of a request, or null without one; one that cannot be a key is refused. */
export function readKey(request: Request): string | null {
  const key = request.headers.get('Idempotency-Key');
  if (key !== null && (key.trim() === '' || key.length > MAX_KEY)) {
    throw apiError(400, `Idempotency-Key must be 1 to ${MAX_KEY} characters.`);
  }
  return key;
}

/**
 * Runs a write once per key. A request that is sent again with its key gets
 * the first answer, also when both arrive together: the second one's change
 * is undone when its key turns out to be taken, or refused because the first
 * one was faster, and either way it then finds the first one's answer.
 */
async function once<E extends Endpoint, Result>(
  endpoint: Endpoint,
  request: Request,
  current: ApiUser,
  parts: Array<string | Uint8Array>,
  write: Write<E, Result>,
): Promise<Response> {
  const tokenId = current.token.id;
  const key = readKey(request);
  const sha = createHash('sha256').update(`${endpoint.method} ${new URL(request.url).pathname}`);
  for (const part of parts) sha.update('\n').update(part);
  const hash = sha.digest('hex');

  const earlier = async (): Promise<Response | null> => {
    const found = key === null ? null : await findAnswer(tokenId, key, hash);
    if (found === null) return null;
    if (found === 'other_request') {
      return apiError(
        422,
        'This Idempotency-Key was used for another request. Use a new key for a new request.',
      );
    }
    const { body, headers } = found.answer;
    return Response.json({ ...body, repeated: true }, { headers: { ...NO_STORE, ...headers } });
  };
  const say = (result: Result): Answer => ({
    body: { ...write.answer(result), repeated: false },
    headers: write.headers?.(result) ?? {},
  });

  const before = await earlier();
  if (before) return before;
  if (key !== null) await pruneAnswers(tokenId);
  let kept = false;
  let result: Result | Response;
  try {
    result = await write.run({
      token: current.token,
      keep: async (tx, made) => {
        if (key !== null) await storeAnswer(tx, { tokenId, key, hash }, say(made));
        kept = true;
      },
    });
    // nothing was changed, so there was no transaction to keep the answer in
    if (!(result instanceof Response) && !kept && key !== null) {
      await storeAnswer(prisma, { tokenId, key, hash }, say(result));
    }
  } catch (error) {
    const again = isKeyTaken(error) || error instanceof Response ? await earlier() : null;
    if (again) return again;
    throw error;
  }
  if (result instanceof Response) return (await earlier()) ?? result;
  const { body, headers } = say(result);
  return Response.json(body, {
    status: endpoint.creates ? 201 : 200,
    headers: { ...NO_STORE, ...headers },
  });
}
