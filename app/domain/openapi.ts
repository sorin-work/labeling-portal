import { z } from 'zod';

import { ENDPOINTS, type Endpoint } from './api-endpoints';
import { errorBody } from './api-schemas';
import { API_SCOPES, SCOPE_ORDER } from './api-scopes';

/**
 * The OpenAPI 3.1 description of the JSON API, made from the table of calls
 * and the zod schemas the routes check with. Nothing here is written down a
 * second time, and what is made is served at /api/v1/openapi.json.
 */

type Json = Record<string, unknown>;

/** Finds every object in a JSON value, itself included. */
function eachObject(value: unknown, visit: (node: Json) => void): void {
  if (Array.isArray(value)) value.forEach((item) => eachObject(item, visit));
  else if (value && typeof value === 'object') {
    visit(value as Json);
    Object.values(value).forEach((item) => eachObject(item, visit));
  }
}

/**
 * One zod schema as JSON Schema. Schemas with a name go to the shared
 * components. What a request may leave out an answer always has (a default),
 * so a schema that both use is there twice, the request's with `Input`.
 */
function schemaOf(schema: z.ZodType, io: 'input' | 'output', components: Json): Json {
  const made = z.toJSONSchema(schema, { io, unrepresentable: 'any' }) as Json;
  const { $schema: _, $defs, ...own } = made;
  const named = (id: string) => (io === 'input' ? `${id}Input` : id);
  const found = { ...(($defs as Json | undefined) ?? {}) };
  // the schema itself has a name
  let result = own;
  if (typeof own.id === 'string') {
    found[own.id] = own;
    result = { $ref: `#/$defs/${own.id}` };
  }
  eachObject([found, result], (node) => {
    if (typeof node.$ref === 'string') {
      const id = node.$ref === '#' ? String(own.id) : node.$ref.replace('#/$defs/', '');
      node.$ref = `#/components/schemas/${named(id)}`;
    }
    // new fields can be added to an answer; a request with one is refused
    if (io === 'output' && node.additionalProperties === false) delete node.additionalProperties;
  });
  for (const [id, definition] of Object.entries(found)) {
    const { id: _name, ...rest } = definition as Json;
    components[named(id)] = rest;
  }
  return result;
}

const RATE = 'Each token may make 120 requests a minute, all calls together.';

const HEADERS = {
  ETag: { description: 'Stands for exactly these settings.', schema: { type: 'string' } },
  RetryAfter: { description: 'Seconds to wait.', schema: { type: 'integer' } },
};

/** The refusals that come in the call's own form, where it has one. */
const OWN_ERRORS = [400, 409, 413, 422];

/** The refusals of a call with their reasons, by status. */
function refusalsOf(endpoint: Endpoint): Map<number, string> {
  const inProject = endpoint.path.includes('{projectId}');
  const refusals: Array<[number, string | false | undefined]> = [
    [400, (endpoint.query || endpoint.body) && 'A parameter or the body is missing or wrong.'],
    [401, 'No token, or one that is unknown, revoked or expired.'],
    [403, 'The token does not have the scope, or your role may not do this.'],
    [404, inProject && 'No such project in your organisation, or nothing by that id in it.'],
    [412, endpoint.ifMatch && 'The settings were changed since you read them.'],
    [413, endpoint.body !== undefined && 'The body is larger than 5 MB.'],
    [422, endpoint.key && 'The Idempotency-Key was used for another request.'],
    [428, endpoint.ifMatch && 'If-Match is missing.'],
    [429, 'Too many requests with this token.'],
  ];
  const all = new Map<number, string>();
  for (const [status, text] of refusals) if (text) all.set(status, text);
  for (const [status, text] of Object.entries(endpoint.refusals ?? {}))
    all.set(Number(status), text);
  return new Map([...all].sort(([a], [b]) => a - b));
}

function parametersOf(endpoint: Endpoint): Json[] {
  const parameters: Json[] = [...endpoint.path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
    name,
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
  for (const [name, field] of Object.entries(endpoint.query?.shape ?? {})) {
    // what a number in an address may be, not that it is text
    const { $schema: _, description, ...schema } = z.toJSONSchema(field as z.ZodType) as Json;
    parameters.push({ name, in: 'query', required: false, description, schema });
  }
  if (endpoint.ifMatch) {
    parameters.push({
      name: 'If-Match',
      in: 'header',
      required: true,
      description: 'The ETag of the settings this change goes out from.',
      schema: { type: 'string' },
    });
  }
  if (endpoint.key) {
    parameters.push({
      name: 'Idempotency-Key',
      in: 'header',
      required: false,
      description:
        endpoint.key === 'project'
          ? 'The same file sent again with the same key, in the same project, answers with the batch the first one made.'
          : 'The same request sent again with the same key and token within 30 days gets the first answer and changes nothing.',
      schema: { type: 'string', minLength: 1, maxLength: 200 },
    });
  }
  return parameters;
}

function operationOf(id: string, endpoint: Endpoint, components: Json): Json {
  const { success } = endpoint;
  const ok: Json =
    'body' in success
      ? {
          description: success.description,
          ...(success.etag ? { headers: { ETag: HEADERS.ETag } } : {}),
          content: { 'application/json': { schema: schemaOf(success.body, 'output', components) } },
        }
      : {
          description: success.description,
          content: Object.fromEntries(success.files.map((type) => [type, {}])),
        };
  const error = schemaOf(errorBody, 'output', components);
  // what a check of the file or of its key says; the others are said before it
  const own = endpoint.errorBody && schemaOf(endpoint.errorBody, 'output', components);
  const responses: Json = endpoint.creates
    ? { 200: { ...ok, description: 'A repeat: what the first request made' }, 201: ok }
    : { 200: ok };
  for (const [status, description] of refusalsOf(endpoint)) {
    responses[status] = {
      description,
      ...(status === 429 ? { headers: { 'Retry-After': HEADERS.RetryAfter } } : {}),
      content: { 'application/json': { schema: own && OWN_ERRORS.includes(status) ? own : error } },
    };
  }
  return {
    operationId: id,
    summary: endpoint.summary,
    description: endpoint.description,
    security: [{ token: [API_SCOPES[endpoint.scope].name] }],
    parameters: parametersOf(endpoint),
    ...(endpoint.body === undefined
      ? {}
      : {
          requestBody: {
            required: true,
            content:
              endpoint.body === 'file'
                ? Object.fromEntries(
                    [
                      'text/csv',
                      'text/tab-separated-values',
                      'application/x-ndjson',
                      'application/json',
                    ].map((type) => [type, {}]),
                  )
                : {
                    'application/json': { schema: schemaOf(endpoint.body, 'input', components) },
                  },
          },
        }),
    responses,
  };
}

export function openApi(): Json {
  const schemas: Json = {};
  const paths: Record<string, Json> = {};
  for (const [id, endpoint] of Object.entries(ENDPOINTS) as Array<[string, Endpoint]>) {
    paths[endpoint.path] = {
      ...paths[endpoint.path],
      [endpoint.method.toLowerCase()]: operationOf(id, endpoint, schemas),
    };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Labeling Portal API',
      version: '1',
      description: `Make a token on the account page. ${RATE} New fields can be added to answers: ignore what you do not know.`,
    },
    paths,
    components: {
      securitySchemes: {
        token: {
          type: 'http',
          scheme: 'bearer',
          description: `A token of the account page. Each call needs one of these scopes. ${SCOPE_ORDER.map(
            (s) => `${API_SCOPES[s].name}: ${API_SCOPES[s].explains}`,
          ).join(' ')}`,
        },
      },
      schemas,
    },
  };
}

/** The calls as a Markdown page, made from the same table: docs/api-calls.md. */
export function callsPage(): string {
  const cell = (text: string) => text.replace(/\|/g, '\\|');
  const lines = [
    '<!-- Made from app/domain/api-endpoints.ts. Do not edit: run `npm run docs:api`. -->',
    '',
    '# Calls of the JSON API',
    '',
    'Every call with its scope, its parameters and what it can answer. How they are meant to be used is in [api](api.md). The same as an OpenAPI 3.1 description, with the bodies, is served at `/api/v1/openapi.json`.',
    '',
    '| Call | Scope | What it does |',
    '| --- | --- | --- |',
  ];
  const all = Object.values(ENDPOINTS) as Endpoint[];
  for (const e of all) {
    lines.push(`| \`${e.method} ${e.path}\` | ${API_SCOPES[e.scope].name} | ${e.summary} |`);
  }
  for (const e of all) {
    lines.push('', `## ${e.summary}`, '', `\`${e.method} ${e.path}\``, '', e.description);
    const parameters = parametersOf(e).filter((p) => p.in !== 'path');
    if (parameters.length > 0) {
      lines.push('', '| Parameter | In | What it says |', '| --- | --- | --- |');
      for (const p of parameters) {
        const name = p.required ? `\`${String(p.name)}\` (needed)` : `\`${String(p.name)}\``;
        lines.push(`| ${name} | ${String(p.in)} | ${cell(String(p.description ?? ''))} |`);
      }
    }
    lines.push('', '| Status | When |', '| --- | --- |');
    lines.push(`| ${e.creates ? 201 : 200} | ${cell(e.success.description)} |`);
    if (e.creates) lines.push('| 200 | A repeat: what the first request made |');
    for (const [status, text] of refusalsOf(e)) lines.push(`| ${status} | ${cell(text)} |`);
  }
  return `${lines.join('\n')}\n`;
}
