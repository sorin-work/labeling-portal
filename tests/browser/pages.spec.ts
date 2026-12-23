import type { RouteConfigEntry } from '@react-router/dev/routes';
import type { BrowserContext, TestInfo } from '@playwright/test';
import { matchRoutes, type RouteObject } from 'react-router';

import routes from '../../app/routes';

import { expect, open, PEOPLE, path, sideways, signIn, test, Watch, WIDTHS } from './fixtures';

/**
 * Opens every kind of page that each role can get to by following links, on a
 * phone and on a desktop. A page fails on an error in the console, on a
 * status of 400 or more (of the page or of anything it loads) and when it
 * scrolls sideways. A kind of page is a route module of `app/routes.ts`.
 */

/** How many addresses of one kind are opened; each parameter in a link counts once more. */
const PER_KIND = 2;

/**
 * Modules that no link in the demo data leads to, and why. The other tests of
 * this folder open the ones that are pages.
 */
const NOT_BY_LINK = new Set([
  // only an action, and a redirect for who types the address
  'routes/logout.tsx',
  'routes/project-work.tsx',
  // before or beside the app
  'routes/login.tsx',
  'routes/login-two-step.tsx',
  'routes/not-found.tsx',
  // behind a button, or made by someone first
  'routes/work.tsx',
  'routes/project-qualification.tsx',
  'routes/project-webhook.tsx',
  'routes/dataset-compare.tsx',
  // only while there is no organisation
  'routes/setup.tsx',
  'routes/model-run-compare.tsx',
  // offered where files can be stored, which the browser tests do without
  'routes/scheduled-export-new.tsx',
  // from the sign-in page and from a mail
  'routes/forgot-password.tsx',
  'routes/set-password.tsx',
  // the public demo runs on a server of its own: demo.spec.ts
  'routes/try.tsx',
]);

const table = routes as RouteConfigEntry[];

/** The routes as React Router matches them, each with its module as its id. */
const asObjects = (entries: RouteConfigEntry[]): RouteObject[] =>
  entries.map((entry) =>
    entry.index
      ? { id: entry.file, index: true }
      : {
          id: entry.file,
          path: entry.path,
          children: entry.children && asObjects(entry.children),
        },
  );
const matched = asObjects(table);

/** The module of the page a link goes to; null for a file, a download or the API. */
function kindOf(link: string): string | null {
  const file = matchRoutes(matched, path(link))?.at(-1)?.route.id;
  if (!file) throw new Error(`${link} is no route`);
  return file.endsWith('.tsx') ? file : null;
}

const allPages = (entries: RouteConfigEntry[]): string[] =>
  entries.flatMap((entry) =>
    entry.children ? allPages(entry.children) : entry.file.endsWith('.tsx') ? [entry.file] : [],
  );

async function crawl(context: BrowserContext, watch: Watch, who: string, testInfo: TestInfo) {
  const page = await context.newPage();
  await signIn(page, who);
  const queue = ['/'];
  const known = new Set(queue);
  /** how many addresses of a kind without parameters were asked for */
  const asked = new Map<string, number>([[kindOf(new URL('/', page.url()).href)!, 1]]);
  /** the kinds that were really shown, after any redirect */
  const shown = new Set<string>();
  const parameters = new Set<string>();

  /** Whether a link leads to something that has not been seen often enough. */
  const wanted = (link: string): boolean => {
    const kind = kindOf(link);
    if (kind === null || kind === 'routes/logout.tsx') return false;
    const keys = [...new URL(link).searchParams.keys()].map((key) => `${kind}?${key}`);
    if (keys.length === 0) {
      const count = asked.get(kind) ?? 0;
      asked.set(kind, count + 1);
      return count < PER_KIND;
    }
    const fresh = keys.filter((key) => !parameters.has(key));
    for (const key of fresh) parameters.add(key);
    return fresh.length > 0;
  };

  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const before = watch.problems.length;
    await open(page, next);
    await expect(page.locator('main').first()).toBeVisible();
    await watch.settled();
    shown.add(kindOf(page.url()) ?? page.url());
    const wide = await sideways(page);
    if (wide) watch.problems.push(`${who} at ${next}: ${wide}`);
    if (watch.problems.length > before) {
      await testInfo.attach(`${who} ${next}`, {
        body: await page.screenshot({ fullPage: true }),
        contentType: 'image/png',
      });
    }
    const links = await page
      .locator('a[href]')
      .evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).href));
    for (const link of links) {
      if (new URL(link).origin !== new URL(page.url()).origin) continue;
      const to = path(link);
      if (known.has(to)) continue;
      known.add(to);
      if (kindOf(link) === 'routes/not-found.tsx') {
        // a file of `public/`, or a link to nothing
        const answer = await context.request.get(link);
        if (!answer.ok())
          watch.problems.push(`${who} at ${next}: a link to ${to}, which is not there`);
      } else if (wanted(link)) queue.push(to);
    }
  }
  return shown;
}

// a trace of so many pages is slow and large; a page that fails leaves a picture
test.use({ trace: 'off' });

for (const width of WIDTHS) {
  test(`every page of every role at ${width} px`, async ({ browser }, testInfo) => {
    test.setTimeout(400_000);
    const crawls = Object.values(PEOPLE).map(async ({ email }) => {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      const watch = new Watch(context, email);
      const kinds = await crawl(context, watch, email, testInfo);
      await context.close();
      return { kinds: [...kinds], problems: watch.problems };
    });
    const results = await Promise.all(crawls);
    expect.soft(results.flatMap((result) => result.problems)).toEqual([]);

    const reached = new Set(results.flatMap((result) => result.kinds));
    expect(
      allPages(table).filter((page) => !reached.has(page) && !NOT_BY_LINK.has(page)),
      'pages no role gets to by a link: add demo data that leads there, or name them in NOT_BY_LINK',
    ).toEqual([]);
  });
}
