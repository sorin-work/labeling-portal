import type { RouteConfigEntry } from '@react-router/dev/routes';
import { beforeAll, describe, expect, it } from 'vitest';

import { createApiToken } from '~/models/api-tokens.server';

import routes from '../../app/routes';
import { clientWorld, type ClientWorld } from './client-world';
import { locationOf, makeRequest, payload, prisma, resetDb, run, statusOf } from './helpers';

/**
 * Every route of the app, called as a client. The list comes from the route
 * config and the intents from the source, so a page that is added later is
 * walked without anybody thinking of it, and it has to refuse. A page that
 * should be open to clients goes into OPEN, with the reason, and is then
 * searched for what clients must not learn.
 */
const OPEN: Record<string, string> = {
  'routes/login.tsx': 'signing in, before anybody has a role',
  'routes/login-two-step.tsx': 'signing in, before anybody has a role',
  'routes/logout.tsx': 'signing out',
  'routes/forgot-password.tsx': 'asks for a new password, before anybody is known',
  'routes/file.ts': 'pictures of finished tasks, asked again at every request',
  'routes/file-again.ts': 'a new address for one of those',
  'routes/api-openapi.ts': 'the description of the API, the same for everybody',
  'routes/set-password.tsx': 'the link from a mail, before anybody is known',
  'routes/healthz.ts': 'says that the server runs, to anyone',
  'routes/app-layout.tsx': 'the frame: their own name, the menu for their role',
  'routes/dashboard.tsx': 'sends them on to /client',
  'routes/account.tsx': 'their own password and two-step sign-in',
  'routes/notifications.tsx': 'only the kinds in CLIENT_NOTIFICATIONS',
  'routes/search.ts': 'only their projects, pages and batches',
  'routes/theme.ts': 'whether they want their own pages light or dark',
  'routes/client-projects.tsx': 'a page for clients',
  'routes/client-project.tsx': 'a page for clients',
  'routes/client-overview.tsx': 'a page for clients',
  'routes/client-batch.tsx': 'a page for clients',
  'routes/client-task.tsx': 'a page for clients',
  'routes/client-quality.tsx': 'a page for clients',
  'routes/client-questions.tsx': 'a page for clients',
  'routes/client-question.tsx': 'a page for clients',
  'routes/client-download.ts': 'the export, when the project allows it',
};

/**
 * Routes for a POST that send whoever opens them in a browser on to the page
 * they belong to, before anyone is asked who they are. The address is all
 * they know, and the page itself refuses.
 */
const SENDS_ON = [
  'routes/work-draft.ts',
  'routes/my-work-draft.ts',
  'routes/layout-choice.ts',
  'routes/project-work.tsx',
];

type RouteModule = {
  loader?: (args: never) => unknown;
  action?: (args: never) => unknown;
  meta?: (args: never) => unknown;
};

const modules = import.meta.glob<RouteModule>('../../app/**/*.{ts,tsx}');
const sources = import.meta.glob<string>('../../app/{routes,components}/**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
});

type Entry = { file: string; path: string };

function flatten(entries: readonly RouteConfigEntry[], parent = ''): Entry[] {
  return entries.flatMap((entry) => {
    const path = [parent, entry.path].filter(Boolean).join('/');
    return [{ file: entry.file, path: `/${path}` }, ...flatten(entry.children ?? [], path)];
  });
}

const all = flatten(routes as RouteConfigEntry[]);

const load = async (file: string) => {
  const found = modules[`../../app/${file}`];
  if (!found) throw new Error(`No module for ${file}`);
  return found();
};

let w: ClientWorld;
let intents: string[];

/** The path with real ids in it. A parameter without one fails: it needs a row in the world. */
function address(path: string): string {
  return path.replace(/:(\w+)|\*/g, (_, name: string | undefined) => {
    const id = w.params[name ?? '*'];
    if (!id) throw new Error(`No value for the parameter "${name}" in ${path}: add one`);
    return id;
  });
}

// 405: an address of the API that does not take the method, whoever asks
const refused = (result: unknown) =>
  [401, 403, 404, 405].includes(statusOf(result)) ||
  locationOf(result)?.startsWith('/login') === true;

/** What an answer is, for the message of a failing test. */
const said = (result: unknown) => `${statusOf(result)} ${locationOf(result) ?? ''}`.trim();

/** Every row of every table, as one hash per table. */
async function fingerprint(): Promise<Record<string, string>> {
  const tables = await prisma.$queryRaw<Array<{ name: string }>>`
    SELECT tablename AS name FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY 1`;
  const prints: Record<string, string> = {};
  for (const { name } of tables) {
    const [row] = await prisma.$queryRawUnsafe<Array<{ hash: string }>>(
      `SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS hash FROM "${name}" t`,
    );
    prints[name] = row.hash;
  }
  return prints;
}

beforeAll(async () => {
  await resetDb();
  w = await clientWorld();
  const found = new Set<string>();
  const patterns = [
    /intent\b[^=\n]{0,30}===\s*'([\w-]+)'/g,
    /case '([\w-]+)':/g,
    /name="intent"[^>]*?value="([\w-]+)"/g,
    /intent:\s*'([\w-]+)'/g,
    /value=\{[^}]*\? '([\w-]+)' : '([\w-]+)'\}/g,
  ];
  for (const read of Object.values(sources)) {
    const text = await read();
    for (const pattern of patterns) {
      for (const [, ...words] of text.matchAll(pattern)) words.forEach((x) => found.add(x));
    }
  }
  intents = [...found].sort();
});

describe('every route as a client', () => {
  it('finds the routes and the intents it is about', () => {
    expect(all.length).toBeGreaterThan(70);
    expect(all.map((r) => r.file)).toContain('routes/project-members.tsx');
    // one of each way an intent is written down
    for (const intent of ['client-add', 'release-hold', 'reply', 'gold-copy', 'token-create']) {
      expect(intents).toContain(intent);
    }
    expect(intents.length).toBeGreaterThan(80);
  });

  it('has a reason only for routes that exist', () => {
    const files = all.map((r) => r.file);
    expect(Object.keys(OPEN).filter((file) => !files.includes(file))).toEqual([]);
  });

  it('refuses to show every page that is not open to them', async () => {
    const wrong: string[] = [];
    for (const { file, path } of all) {
      if (OPEN[file]) continue;
      const { loader } = await load(file);
      if (!loader) continue;
      const result = await run(loader, makeRequest(address(path), { cookie: w.cookie }), w.params);
      if (SENDS_ON.includes(file)) {
        // to a page that is walked here as well
        const to = locationOf(result);
        const page = all.find((r) => r.file !== file && address(r.path) === to);
        if (page && !OPEN[page.file]) continue;
      }
      if (!refused(result)) wrong.push(`${file}: ${said(result)}`);
    }
    expect(wrong, 'refuse clients here, or add the route to OPEN with a reason').toEqual([]);
  });

  it('refuses every action with every intent there is, and writes nothing', async () => {
    const before = await fingerprint();
    const wrong: string[] = [];
    for (const { file, path } of all) {
      if (OPEN[file]) continue;
      const { action } = await load(file);
      if (!action) continue;
      const send = async (intent: string | null) => {
        const request = makeRequest(address(path), {
          cookie: w.cookie,
          form: { ...w.params, ...(intent ? { intent } : {}) },
        });
        const result = await run(action, request, w.params);
        if (!refused(result)) wrong.push(`${file} ${intent}: ${said(result)}`);
      };
      // the API has no intents
      const each = path.startsWith('/api/') ? [null] : [null, ...intents];
      for (let i = 0; i < each.length; i += 8) await Promise.all(each.slice(i, i + 8).map(send));
    }
    expect(wrong, 'refuse clients here, or add the route to OPEN with a reason').toEqual([]);
    expect(await fingerprint()).toEqual(before);
  }, 180_000);

  it('refuses the API with a token of theirs', async () => {
    // the account page makes them none; this one is from an earlier role
    const { token } = await createApiToken(w.org.id, w.client.id, {
      name: 'old',
      scopes: ['READ', 'IMPORT', 'MANAGE'],
      expiresInDays: null,
    });
    const headers = { Authorization: `Bearer ${token}` };
    const wrong: string[] = [];
    let asked = 0;
    for (const { file, path } of all.filter((r) => r.path.startsWith('/api/'))) {
      const { loader, action } = await load(file);
      if (OPEN[file]) continue;
      for (const fn of [loader, action]) {
        // without an entry it only says which methods there are
        const { endpoint } = (fn ?? {}) as { endpoint?: { method: string } };
        if (!fn || !endpoint) continue;
        const { method } = endpoint;
        const body = method === 'GET' ? undefined : '{"text":"x"}';
        const request = makeRequest(address(path), { method, headers, body });
        const got = await run(fn, request, w.params);
        if (statusOf(got) !== 403) wrong.push(`${method} ${path}: ${said(got)}`);
        asked += 1;
      }
    }
    expect(wrong).toEqual([]);
    expect(asked).toBeGreaterThan(15);
  });
});

/** Everything a client is sent by a route: its data or file, and the title of the page. */
async function sent({ file, path }: Entry, matches: Array<{ id: string; data: unknown }>) {
  const { loader, meta } = await load(file);
  if (!loader) return null;
  const address_ = address(path);
  const result = await run(loader, makeRequest(address_, { cookie: w.cookie }), w.params);
  const data = result instanceof Response ? await result.text() : payload(result);
  const title = meta?.({ data, loaderData: data, matches, params: w.params } as never);
  return { data, title, status: statusOf(result) };
}

describe('what the pages that are open say', () => {
  it('names nobody, and neither gold tasks nor money nor anything internal', async () => {
    const secrets: Record<string, string> = {
      'the number of the gold task': '"position"',
      'a gold task': 'gold-',
      'the id of the gold task': w.gold.id,
      'a price': '7313',
      'something internal': 'internal-',
      'a mail address of staff': '@staff.test',
      'a working time': 'activeSeconds',
      'a review score': 'qaScore',
    };
    for (const person of [w.ann, w.ben, w.rita, w.pm]) {
      secrets[`the id of ${person.name}`] = person.id;
      for (const part of person.name.split(' ')) secrets[`the name ${part}`] = part;
    }
    for (const { id } of w.work) secrets[`a submission ${id}`] = id;
    const found: string[] = [];
    const layout = await sent(
      all.find((r) => r.file === 'routes/client-project.tsx')!,
      [],
    );
    const matches = [{ id: 'routes/client-project', data: layout?.data }];
    // the description of the API has the names of fields, and nothing anybody entered
    const pages = all.filter((r) => OPEN[r.file] && r.file !== 'routes/api-openapi.ts');
    for (const entry of pages) {
      const out = await sent(entry, matches);
      const text = JSON.stringify(out);
      for (const [what, secret] of Object.entries(secrets)) {
        if (text?.toLowerCase().includes(secret.toLowerCase())) {
          found.push(`${entry.file} says ${what}`);
        }
      }
      if (entry.file.startsWith('routes/client-')) {
        expect(out?.status, entry.file).toBe(200);
      }
    }
    expect(found).toEqual([]);
  });

  it('puts the same stand-ins on the pages and into the files', async () => {
    const of = async (file: string) =>
      JSON.stringify(
        await sent(
          all.find((r) => r.file === file)!,
          [],
        ),
      );
    const thread = await of('routes/client-question.tsx');
    const page = await of('routes/client-task.tsx');
    const file = await of('routes/client-download.ts');
    for (const text of [page, file]) {
      expect(text).toContain('Annotator 1');
      expect(text).toContain('Annotator 2');
    }
    const aliases = await prisma.clientAlias.findMany({ where: { projectId: w.project.id } });
    const annika = aliases.find((a) => a.userId === w.ann.id && a.kind === 'ANNOTATOR');
    // she started the thread, and her work is the first submission
    expect(thread).toContain(`"author":"Annotator ${annika?.number}"`);
    expect(thread).toContain('Reviewer 1');
    // takes no part in the thread, so there is nobody to number
    expect(thread).toContain('someone thinks so, and someone too.');
    // the answer of the reviewer named her in full
    expect(page).toContain(`Annotator ${annika?.number} and I agree`);
  });
});
