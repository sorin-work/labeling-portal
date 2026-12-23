/**
 * Which database the browser tests use. They empty it at the start of every
 * run, so it has to be one that nobody uses for anything else: its name has to
 * end in `_e2e`, and what is in it has to be from an earlier run
 * (`prepare.ts`).
 */
export const DEFAULT_URL = 'postgresql://labeling:labeling@localhost:5432/labeling_e2e';

export type TestDatabase = {
  url: string;
  name: string;
  /** the same server, for making the database when it is not there yet */
  serverUrl: string;
};

/** Reads the address and throws when the database does not look like one for these tests. */
export function readTestDatabase(address: string): TestDatabase {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new Error('E2E_DATABASE_URL is not an address of a database.');
  }
  const name = decodeURIComponent(url.pathname.slice(1));
  // letters, digits and _ only: the name goes into statements that take no parameters
  if (!/^[A-Za-z0-9_]+_e2e$/.test(name)) {
    throw new Error(
      `The browser tests empty their database, so its name has to end in _e2e. "${name}" is not used.`,
    );
  }
  if ((url.searchParams.get('schema') ?? 'public') !== 'public') {
    throw new Error('The browser tests use the schema "public" of their database.');
  }
  const server = new URL(url);
  server.pathname = '/postgres';
  return { url: url.toString(), name, serverUrl: server.toString() };
}

export function browserTestDatabase(): TestDatabase {
  return readTestDatabase(process.env.E2E_DATABASE_URL || DEFAULT_URL);
}

/** Beside it, for the public demo, which wants a database that holds nothing else. */
export function demoTestDatabase(): TestDatabase {
  const { url, name } = browserTestDatabase();
  const demo = new URL(url);
  demo.pathname = `/${name.replace(/_e2e$/, '_demo_e2e')}`;
  return readTestDatabase(demo.toString());
}
