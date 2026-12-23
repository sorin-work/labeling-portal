/**
 * Checks and tests the Python client in python/ against the app itself: the
 * production build, on a database of its own with the demo data in it.
 *
 *   npm run test:python              everything
 *   npm run test:python -- -k retry  only pytest, with what follows the --
 *
 * It takes the Python of python/.venv, or the one PYTHON names, and never
 * installs anything. How to make one is in python/README.md.
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';

import type { ApiScope } from '@prisma/client';

import { readTestDatabase } from '../browser/database';

const ROOT = path.resolve(import.meta.dirname, '../..');
const DEFAULT_URL = 'postgresql://labeling:labeling@localhost:5432/labeling_python_e2e';

/** A token may make 120 requests a minute, so every test takes one of its own. */
const TOKENS: Record<string, { email: string; scopes: ApiScope[]; count: number }> = {
  all: { email: 'pm@example.com', scopes: ['READ', 'IMPORT', 'MANAGE'], count: 150 },
  read: { email: 'pm@example.com', scopes: ['READ'], count: 10 },
  import: { email: 'pm@example.com', scopes: ['IMPORT'], count: 10 },
  annotator: { email: 'annotator@example.com', scopes: ['READ'], count: 5 },
};

function findPython(): string {
  const python = process.env.PYTHON || path.join(ROOT, 'python/.venv/bin/python');
  if (!existsSync(python)) {
    throw new Error(
      `There is no Python at ${python}. Make it as python/README.md says, or name one in PYTHON.`,
    );
  }
  return path.resolve(python);
}

/** A server that is there already may be on somebody's own database. */
async function requireFreePort(port: number) {
  await new Promise<void>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', () => reject(new Error(`Port ${port} is taken. Set PYTHON_E2E_PORT.`)));
    probe.listen(port, () => probe.close(() => resolve()));
  });
}

async function untilReady(server: ChildProcess, address: string) {
  for (let i = 0; i < 240; i++) {
    if (server.exitCode !== null) throw new Error('The server did not start.');
    const ready = await fetch(`${address}/healthz`).then(
      (response) => response.ok,
      () => false,
    );
    if (ready) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('The server was not ready within a minute.');
}

async function makeTokens(): Promise<Record<string, string[]>> {
  // only now: the client connects to what DATABASE_URL says when it is loaded
  const { prisma } = await import('~/lib/db.server');
  const { createApiToken } = await import('~/models/api-tokens.server');
  const made: Record<string, string[]> = {};
  for (const [name, { email, scopes, count }] of Object.entries(TOKENS)) {
    const { orgId, userId } = await prisma.membership.findFirstOrThrow({
      where: { user: { email } },
    });
    made[name] = [];
    for (let i = 1; i <= count; i++) {
      const input = { name: `python ${name} ${i}`, scopes, expiresInDays: 30 };
      made[name].push((await createApiToken(orgId, userId, input)).token);
    }
  }
  await prisma.$disconnect();
  return made;
}

async function main(): Promise<number> {
  const only = process.argv.slice(2);
  const python = findPython();
  const run = (args: string[], env = process.env) =>
    spawnSync(python, ['-m', ...args], { cwd: path.join(ROOT, 'python'), env, stdio: 'inherit' })
      .status ?? 1;

  if (only.length === 0) {
    const checks = [['ruff', 'format', '--check', '.'], ['ruff', 'check', '.'], ['mypy']].map(
      (args) => run(args),
    );
    if (checks.some((status) => status !== 0)) return 1;
  }

  if (!existsSync(path.join(ROOT, 'build/server/index.js'))) {
    throw new Error('There is no build. Run npm run build first.');
  }
  const database = readTestDatabase(process.env.PYTHON_E2E_DATABASE_URL || DEFAULT_URL);
  const port = Number(process.env.PYTHON_E2E_PORT || 4425);
  const address = `http://localhost:${port}`;
  await requireFreePort(port);

  // emptied and filled with the demo data, by the rules of the browser tests
  execFileSync('npx', ['tsx', 'tests/browser/prepare.ts'], {
    cwd: ROOT,
    env: { ...process.env, E2E_DATABASE_URL: database.url },
    stdio: 'inherit',
  });
  process.env.DATABASE_URL = database.url;
  const tokens = await makeTokens();

  const server = spawn('node', ['docker/server.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      SESSION_SECRET: 'only-for-the-python-tests-0123456789',
      TOTP_KEY: 'only-for-the-python-tests-0123456789',
      COOKIE_SECURE: 'false',
      JOBS_IN_WEB: 'true',
      PUBLIC_URL: address,
      // nothing leaves the machine, whatever the shell has set
      ANTHROPIC_API_KEY: '',
      SMTP_URL: '',
      FILES_DIR: '',
      S3_ENDPOINT: '',
      S3_BUCKET: '',
      WEBHOOK_INTERNAL_HOSTS: '',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  try {
    await untilReady(server, address);
    return run(['pytest', ...only], {
      ...process.env,
      LABELING_TEST_ADDRESS: address,
      LABELING_TEST_TOKENS: JSON.stringify(tokens),
    });
  } finally {
    server.kill();
  }
}

main().then(
  (status) => {
    process.exitCode = status;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  },
);
