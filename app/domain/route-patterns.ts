/**
 * The pattern of the route that answers an address: `/projects/:projectId`
 * for `/projects/cm3x...`. Logs and metrics name requests by it, since an
 * address holds ids, search texts and the tokens of links.
 *
 * React Router has `matchRoutes`, which ranks every route again at each call
 * and takes about a millisecond with the routes of this app. This makes a tree
 * once and walks down it. A test holds the two against each other for every
 * route there is.
 */

/** A route of the server build. */
export type RouteEntry = { id: string; parentId?: string; path?: string; index?: boolean };

/** What no route answers. It is the pattern of the not-found page too. */
export const NO_ROUTE = '*';

type Node = {
  words: Map<string, Node>;
  param: Node | null;
  /** of the route that ends here */
  pattern: string | null;
  /** of a route that takes whatever follows */
  rest: string | null;
};

const newNode = (): Node => ({ words: new Map(), param: null, pattern: null, rest: null });
const parts = (path: string) => path.split('/').filter(Boolean);

export function routePatterns(routes: readonly RouteEntry[]): (pathname: string) => string {
  const byId = new Map(routes.map((route) => [route.id, route]));
  const fullPath = (route: RouteEntry): string[] => {
    const parent = route.parentId === undefined ? undefined : byId.get(route.parentId);
    return [...(parent ? fullPath(parent) : []), ...parts(route.path ?? '')];
  };

  const root = newNode();
  for (const route of routes) {
    // a layout without a path of its own answers nothing by itself
    if (!route.path && !route.index) continue;
    const segments = fullPath(route);
    const pattern = segments[0] === NO_ROUTE ? NO_ROUTE : `/${segments.join('/')}`;
    let node = root;
    for (const segment of segments) {
      if (segment === '*') break;
      if (segment.startsWith(':')) node = node.param ??= newNode();
      else {
        const word = segment.toLowerCase();
        const next = node.words.get(word) ?? newNode();
        node.words.set(word, next);
        node = next;
      }
    }
    if (segments.at(-1) === '*') node.rest ??= pattern;
    else node.pattern ??= pattern;
  }

  const walk = (node: Node, segments: string[], at: number): string | null => {
    if (at === segments.length) return node.pattern ?? node.rest;
    const word = node.words.get(segments[at].toLowerCase());
    return (
      (word && walk(word, segments, at + 1)) ??
      (node.param && walk(node.param, segments, at + 1)) ??
      node.rest
    );
  };
  return (pathname) => walk(root, parts(pathname), 0) ?? NO_ROUTE;
}

/**
 * The path of a page behind the address its data is fetched from:
 * `/projects.data` for `/projects`, `/_root.data` for `/`.
 */
export function pagePath(pathname: string): string {
  if (!pathname.endsWith('.data')) return pathname;
  const page = pathname.slice(0, -'.data'.length);
  return page === '/_root' ? '/' : page.replace(/\/_$/, '/');
}

/** Whether every part of a path can be decoded. React Router prints the address of one that cannot. */
export function isReadablePath(pathname: string): boolean {
  try {
    decodeURIComponent(pathname);
    return true;
  } catch {
    return false;
  }
}
