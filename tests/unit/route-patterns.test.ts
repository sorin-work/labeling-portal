import type { RouteConfigEntry } from '@react-router/dev/routes';
import { matchRoutes, type RouteObject } from 'react-router';
import { describe, expect, it } from 'vitest';

import { isReadablePath, pagePath, routePatterns, type RouteEntry } from '~/domain/route-patterns';

import routes from '../../app/routes';

const table = routes as RouteConfigEntry[];

/** The routes as the server build has them: flat, under a root. */
const flat = (entries: RouteConfigEntry[], parentId = 'root'): RouteEntry[] =>
  entries.flatMap((entry) => [
    { id: entry.file, parentId, path: entry.path, index: entry.index },
    ...flat(entry.children ?? [], entry.file),
  ]);
const entries: RouteEntry[] = [{ id: 'root', path: '' }, ...flat(table)];
const patternOf = routePatterns(entries);

const objects = (list: RouteConfigEntry[]): RouteObject[] =>
  list.map((entry) =>
    entry.index
      ? { index: true }
      : { path: entry.path, children: entry.children && objects(entry.children) },
  );
const router = [{ path: '', children: objects(table) }];
/** What the router itself finds, which is what counts. */
function byRouter(path: string): string {
  const found = matchRoutes(router, path)?.flatMap((m) => m.route.path || []) ?? ['*'];
  return found[0] === '*' ? '*' : `/${found.join('/')}`;
}

describe('routePatterns', () => {
  it('finds what the router finds, for every route of the app', () => {
    const paths = new Set<string>(['/', '/nothing', '/projects/a/nothing', '/api', '/api/v2/x/y']);
    const full = entries.map((entry) => {
      const parts: string[] = [];
      for (
        let at: RouteEntry | undefined = entry;
        at;
        at = entries.find((e) => e.id === at?.parentId)
      )
        parts.unshift(...(at.path ?? '').split('/').filter(Boolean));
      return parts;
    });
    const isWord = (part: string | undefined) => part !== undefined && !/^[:*]/.test(part);
    for (const parts of full) {
      const filled = parts.map((part) => (isWord(part) ? part : 'cm3x0abc'));
      paths.add(`/${filled.join('/')}`);
      // a word other routes have in the place of a parameter, which is where the rank matters
      for (const [i, part] of parts.entries()) {
        if (isWord(part)) continue;
        for (const word of new Set(full.map((other) => other[i]).filter(isWord)))
          paths.add(`/${filled.with(i, word!).join('/')}`);
      }
    }
    expect(paths.size).toBeGreaterThan(500);
    const wrong = [...paths].filter((path) => patternOf(path) !== byRouter(path));
    expect(wrong.map((path) => `${path}: ${patternOf(path)}, not ${byRouter(path)}`)).toEqual([]);
  });

  it('gives patterns and never a part of the address', () => {
    expect(patternOf('/projects/cm3x0abc/tasks/cm3x1def')).toBe(
      '/projects/:projectId/tasks/:taskId',
    );
    expect(patternOf('/projects/new')).toBe('/projects/new');
    expect(patternOf('/')).toBe('/');
    // as the router reads them
    expect(patternOf('/Projects/NEW/')).toBe('/projects/new');
    expect(patternOf('/ann@example.com')).toBe('*');
    expect(patternOf('/api/v9/ann@example.com')).toBe('/api/*');
  });

  it('is quick, since it runs for every request', () => {
    const began = performance.now();
    for (let i = 0; i < 10_000; i += 1) patternOf('/projects/cm3x0abc/tasks/cm3x1def');
    // about 10 ms; the router's own takes ten seconds for as many
    expect(performance.now() - began).toBeLessThan(1000);
  });
});

describe('the path of a page', () => {
  it('is behind the address its data comes from', () => {
    expect(pagePath('/projects.data')).toBe('/projects');
    expect(pagePath('/_root.data')).toBe('/');
    expect(pagePath('/projects/_.data')).toBe('/projects/');
    expect(pagePath('/projects/a/quality.csv')).toBe('/projects/a/quality.csv');
  });

  it('can be told from one nobody can decode', () => {
    expect(isReadablePath('/projects/%C3%A9')).toBe(true);
    expect(isReadablePath('/projects/%E0%A4%A')).toBe(false);
  });
});
