import {
  test as base,
  expect,
  type BrowserContext,
  type Locator,
  type Page,
  type Request,
} from '@playwright/test';
import type { Role } from '@prisma/client';

export { expect };

/** The demo account of each role. A new role does not compile until it has one. */
export const PEOPLE = {
  ADMIN: { email: 'admin@example.com', name: 'Alex Morgan' },
  PROJECT_MANAGER: { email: 'pm@example.com', name: 'Priya Natarajan' },
  REVIEWER: { email: 'reviewer@example.com', name: 'Rafael Costa' },
  ANNOTATOR: { email: 'annotator@example.com', name: 'Ana Lindqvist' },
  CLIENT: { email: 'client@example.com', name: 'Carla Menezes' },
} satisfies Record<Role, { email: string; name: string }>;

export const PASSWORD = 'labeling-demo';

/** The one picture of the demo data that is missing on purpose. */
const MISSING_PICTURE = '/demo/street-missing.svg';

/** Collects what goes wrong in the pages of a context, whatever the test looks at. */
export class Watch {
  readonly problems: string[] = [];
  private readonly open = new Set<Request>();

  constructor(context: BrowserContext, who: string) {
    const note = (page: Page | null, what: string) =>
      this.problems.push(`${who} at ${page ? path(page.url()) : '?'}: ${what}`);
    context.on('weberror', (error) => note(error.page(), `error: ${error.error().message}`));
    context.on('console', (message) => {
      // the response below says more about these
      if (message.text().startsWith('Failed to load resource')) return;
      if (message.type() === 'error') note(message.page(), `console: ${message.text()}`);
    });
    context.on('response', (response) => {
      const url = path(response.url());
      if (response.status() < 400 || url === MISSING_PICTURE) return;
      note(pageOf(response.request()), `${response.status()} for ${url}`);
    });
    context.on('request', (request) => this.open.add(request));
    context.on('requestfinished', (request) => this.open.delete(request));
    context.on('requestfailed', (request) => {
      this.open.delete(request);
      const why = request.failure()?.errorText ?? '';
      // leaving a page ends what it was still loading, and a download ends the navigation
      if (why === 'net::ERR_ABORTED') return;
      note(pageOf(request), `${why} for ${path(request.url())}`);
    });
  }

  /** Until nothing is loading, so that the last answer has been looked at too. */
  async settled() {
    await expect.poll(() => this.open.size, { intervals: [10, 25, 50, 100] }).toBe(0);
  }
}

function pageOf(request: Request): Page | null {
  try {
    return request.frame().page();
  } catch {
    return null; // the first request of a page that is only just there
  }
}

export function path(url: string): string {
  const { pathname, search } = new URL(url);
  return pathname + search;
}

/** Until the page answers to clicks and keys; before that only links and forms work. */
export async function ready(page: Page) {
  await page.locator('html[data-ready]').waitFor({ state: 'attached' });
}

export async function open(page: Page, to: string) {
  await page.goto(to);
  await ready(page);
}

export async function signIn(page: Page, email: string) {
  await open(page, '/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
}

/** What sticks out of the page to the right; empty when nothing does. */
export async function sideways(page: Page): Promise<string> {
  return page.evaluate(() => {
    const room = document.documentElement.clientWidth;
    const over = document.documentElement.scrollWidth - room;
    if (over <= 0) return '';
    // the smallest elements that end outside and are not inside something that scrolls
    const out = [...document.querySelectorAll('body *')].filter((element) => {
      if (element.getBoundingClientRect().right <= room + 0.5) return false;
      for (let at = element.parentElement; at; at = at.parentElement) {
        if (at !== document.body && getComputedStyle(at).overflowX !== 'visible') return false;
      }
      return true;
    });
    const last = out.filter((element) => !out.some((o) => o !== element && element.contains(o)));
    const named = last
      .slice(0, 3)
      .map((e) => `<${e.tagName.toLowerCase()}> "${(e.textContent ?? '').trim().slice(0, 40)}"`);
    return `${over} px wider than the screen: ${named.join(', ')}`;
  });
}

export const WIDTHS = [390, 1440] as const;

/** The page fits on a phone and on a desktop. Leaves it at the width it had. */
export async function expectNoSidewaysScrolling(page: Page) {
  const before = page.viewportSize()!;
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: before.height });
    await expect
      .poll(() => sideways(page), { message: `${path(page.url())} at ${width} px` })
      .toBe('');
  }
  await page.setViewportSize(before);
}

type Tools = {
  /** a page of someone who is signed in; the same one for the same role in a test */
  as: (role: Role) => Promise<Page>;
};
type Sessions = Map<Role, Awaited<ReturnType<BrowserContext['storageState']>>>;

export const test = base.extend<Tools, { sessions: Sessions }>({
  // signed in once per worker: the sign-in itself has its own test
  // eslint-disable-next-line no-empty-pattern -- Playwright reads the names from the pattern
  sessions: [async ({}, provide) => provide(new Map()), { scope: 'worker' }],

  as: async ({ browser, sessions }, provide) => {
    const pages = new Map<Role, Page>();
    const contexts: BrowserContext[] = [];
    const watches: Watch[] = [];
    await provide(async (role) => {
      const has = pages.get(role);
      if (has) return has;
      const context = await browser.newContext({ storageState: sessions.get(role) });
      contexts.push(context);
      watches.push(new Watch(context, PEOPLE[role].name));
      const page = await context.newPage();
      pages.set(role, page);
      if (!sessions.has(role)) {
        await signIn(page, PEOPLE[role].email);
        sessions.set(role, await context.storageState());
      }
      return page;
    });
    for (const context of contexts) await context.close();
    expect.soft(watches.flatMap((watch) => watch.problems)).toEqual([]);
  },
});

/** Ticks a radio button or a checkbox whose own box is hidden behind its label. */
export async function pick(
  within: Page | Locator,
  role: 'radio' | 'checkbox',
  name: string | RegExp,
) {
  const input = within.getByRole(role, { name, exact: true });
  await input.locator('xpath=ancestor::label[1]').click();
  await expect(input).toBeChecked();
}
