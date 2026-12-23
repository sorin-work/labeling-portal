/**
 * Empties the database of the browser tests, brings its schema up to date and
 * puts in the demo data. Runs before the server starts, once for every run, and
 * with E2E_WITHOUT_DATA=true, without the demo data, for the first start and the
 * public demo.
 */
import { execFileSync } from 'node:child_process';

import { PrismaClient } from '@prisma/client';

import { browserTestDatabase, type TestDatabase } from './database';

/** Kept as the comment of the database, so that a later run knows it as its own. */
const MARK = 'labeling-portal browser tests: emptied at the start of every run';

async function withClient<T>(url: string, work: (client: PrismaClient) => Promise<T>): Promise<T> {
  const client = new PrismaClient({ datasourceUrl: url });
  try {
    return await work(client);
  } finally {
    await client.$disconnect();
  }
}

async function createIfMissing({ name, serverUrl }: TestDatabase) {
  await withClient(serverUrl, async (client) => {
    const found = await client.$queryRaw<unknown[]>`
      SELECT 1 FROM pg_database WHERE datname = ${name}`;
    if (found.length === 0) await client.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
  });
}

/** Refuses a database with tables in it that no earlier run has made. */
async function empty({ url, name }: TestDatabase) {
  await withClient(url, async (client) => {
    const [{ mark, tables }] = await client.$queryRaw<
      Array<{ mark: string | null; tables: number }>
    >`
      SELECT shobj_description(oid, 'pg_database') AS mark,
             (SELECT count(*)::int FROM pg_tables
              WHERE schemaname NOT IN ('pg_catalog', 'information_schema')) AS tables
      FROM pg_database WHERE datname = current_database()`;
    if (mark !== MARK && tables > 0) {
      throw new Error(
        `The database "${name}" has tables that the browser tests did not make, so they leave it alone. ` +
          'Name another one in E2E_DATABASE_URL (it is made if it is not there), or drop this one.',
      );
    }
    await client.$executeRawUnsafe(`COMMENT ON DATABASE "${name}" IS '${MARK}'`);
    await client.$executeRawUnsafe('DROP SCHEMA public CASCADE');
    await client.$executeRawUnsafe('CREATE SCHEMA public');
  });
}

async function main() {
  const database = browserTestDatabase();
  await createIfMissing(database);
  await empty(database);
  const env = { ...process.env, DATABASE_URL: database.url };
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { env, stdio: 'pipe' });
  // the first start and the public demo begin without any data
  if (process.env.E2E_WITHOUT_DATA === 'true') return;
  execFileSync('npx', ['tsx', 'prisma/seed.ts'], { env, stdio: 'pipe' });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
