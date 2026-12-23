import { format, resolveConfig } from 'prettier';
import { describe, expect, it } from 'vitest';

import { ENDPOINTS, methodsAt, type Endpoint } from '~/domain/api-endpoints';
import { callsPage } from '~/domain/openapi';
import { action as noAction, loader as openapi } from '~/routes/api-openapi';

import { apiRoutes, description } from './api-client';

const table = Object.values(ENDPOINTS) as Endpoint[];

/** The description itself is served without an entry in the table. */
const OWN = '/api/v1/openapi.json';

describe('the table of calls and the routes', () => {
  it('has an entry for every address of the API and an address for every entry', () => {
    const served = apiRoutes.map((r) => r.path).filter((path) => path !== OWN);
    expect([...new Set(table.map((e) => e.path))].sort()).toEqual(served.sort());
  });

  it('gives every route the entry of its own address and method', () => {
    const made: string[] = [];
    for (const { path, module } of apiRoutes) {
      if (path === OWN) continue;
      for (const fn of [module.loader, module.action]) {
        // both are there, so React Router never answers with a page of its own
        expect(fn, path).toBeTypeOf('function');
        if (!fn?.endpoint) continue;
        expect(fn.endpoint.path).toBe(path);
        expect(fn.endpoint.method === 'GET').toBe(fn === module.loader);
        made.push(`${fn.endpoint.method} ${path}`);
      }
    }
    expect(made.sort()).toEqual(table.map((e) => `${e.method} ${e.path}`).sort());
  });

  it('answers 405 with the methods the address takes for every other one', async () => {
    for (const { path, module } of apiRoutes) {
      if (path === OWN) continue;
      const allowed = methodsAt(path);
      for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
        if (allowed.includes(method)) continue;
        const fn = method === 'GET' ? module.loader : module.action;
        const request = new Request(`http://localhost${path}`, { method });
        const response = (await fn!({ request, params: {} } as never)) as Response;
        expect(response.status, `${method} ${path}`).toBe(405);
        expect(response.headers.get('Allow')).toBe(allowed.join(', '));
      }
    }
  });
});

describe('the OpenAPI description', () => {
  it('is served to anybody, as it is made from the table', async () => {
    const response = openapi();
    expect(response.headers.get('Content-Type')).toBe('application/json');
    const served = (await response.json()) as typeof description;
    expect(served).toEqual(JSON.parse(JSON.stringify(description)));
    expect(served).toMatchObject({ openapi: '3.1.0' });
    expect(noAction().status).toBe(405);
  });

  it('refers only to schemas it has, and names every call once', () => {
    const text = JSON.stringify(description);
    const refs = [...text.matchAll(/"\$ref":"([^"]+)"/g)].map((m) => m[1]);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of new Set(refs)) {
      expect(description.components.schemas).toHaveProperty([
        ref.replace('#/components/schemas/', ''),
      ]);
    }
    // left over from how zod writes a schema of its own
    expect(text).not.toContain('$defs');
    const ids = Object.values(description.paths).flatMap((path) =>
      Object.values(path).map((operation) => operation.operationId),
    );
    expect(ids.sort()).toEqual(Object.keys(ENDPOINTS).sort());
  });

  it('says what a request may leave out, and what an answer always has', () => {
    const { schemas } = description.components;
    expect(schemas.NewProjectInput.required).toEqual(['name', 'schema']);
    expect(schemas.NewProjectInput.additionalProperties).toBe(false);
    expect(schemas.SettingsChangeInput.required).toBeUndefined();
    expect(schemas.ProjectSettings.required).toContain('rateCents');
    // fields can be added to an answer later
    expect(schemas.ProjectSettings.additionalProperties).toBeUndefined();
    expect((schemas.NewProjectInput.properties as Record<string, unknown>).overlap).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 10,
      default: 1,
    });
  });

  it('is in docs/api-calls.md as it is now (npm run docs:api writes it)', async () => {
    const file = new URL('../../docs/api-calls.md', import.meta.url).pathname;
    const options = await resolveConfig(file);
    const page = await format(callsPage(), { ...options, parser: 'markdown' });
    await expect(page).toMatchFileSnapshot(file);
  });
});
