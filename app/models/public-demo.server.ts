import { randomBytes } from 'node:crypto';

import {
  DEMO_AT_ONCE,
  DEMO_HOURS,
  DEMO_PEOPLE,
  DEMO_READY,
  type DemoRole,
} from '~/domain/public-demo';
import { prisma, retryOnLockConflict, utc } from '~/lib/db.server';
import { publicDemo } from '~/lib/env.server';
import { enqueueJob, wakeJobs, type JobHandler } from '~/lib/jobs.server';
import { rateLimitHash } from '~/lib/rate-limit.server';
import { log, logError } from '~/lib/log.server';

/**
 * The organisations of the public demo. Each has a `DemoOrganization` row from
 * the moment it is made: ready ahead of time, handed to one visitor, and
 * removed a day later with everything in it.
 */

export const DEMO_TEND_JOB = 'demo-tend';
export const DEMO_DAY_JOB = 'demo-day';

/** One that is not ready after this was left behind by a process that stopped. */
const MAKING_MS = 15 * 60_000;
/** One that waited longer is made anew: the demo data has dates that count from today. */
const FRESH_MS = 24 * 3600_000;
/** Finished jobs of an installation that is only a demo are of no use after this. */
const JOBS_KEPT_MS = 24 * 3600_000;

const OF_THEIR_OWN =
  'PUBLIC_DEMO=true needs a database of its own, and this one holds an organisation that the demo did not make. ' +
  'Point DATABASE_URL at an empty database, leave SEED_DEMO off, or take PUBLIC_DEMO away.';

/** Whether there is somebody's own organisation in the database. */
async function holdsOthers(): Promise<boolean> {
  return (await prisma.organization.findFirst({ where: { demo: null } })) !== null;
}

/**
 * Before the server or the worker does anything: stops it when the demo is to
 * run on somebody's data, and has the first organisations made. It is asked
 * again before each one is made or handed out, for data that comes later.
 */
export async function startPublicDemo(): Promise<void> {
  if (!publicDemo()) return;
  if (await holdsOthers()) throw new Error(OF_THEIR_OWN);
  await tendSoon();
}

function tendSoon() {
  return enqueueJob(prisma, { kind: DEMO_TEND_JOB, payload: {}, key: DEMO_TEND_JOB });
}

/** Its people have addresses nobody can have: `.example` is kept free for examples. */
const domainOf = (slug: string) => `${slug}.example`;

/** Makes one organisation with the demo data, ready to be handed out. */
export async function makeDemo(now = new Date()): Promise<string> {
  // the row that marks it comes with it, so it is never taken for somebody's own
  const org = await prisma.organization.create({
    data: {
      name: 'Harbor Data Labs',
      slug: `demo-${randomBytes(8).toString('hex')}`,
      demo: { create: { createdAt: now } },
    },
  });
  try {
    // loaded here, so that an installation without the demo never does
    const { seedOrganisation } = await import('../../prisma/seed');
    // no password fits this: the only way in is to be handed the organisation
    await seedOrganisation(prisma, org, { emailDomain: domainOf(org.slug), passwordHash: '!' });
    await prisma.demoOrganization.update({ where: { orgId: org.id }, data: { readyAt: now } });
  } catch (error) {
    // should this fail too, it is found again as one that was left half made
    await removeDemo(org.id).catch((e: unknown) =>
      logError('could not remove a demo that was half made', e),
    );
    throw error;
  }
  return org.id;
}

export type StartedDemo =
  { ok: true; orgId: string; endsAt: Date } | { ok: false; reason: 'full' | 'none_ready' | 'off' };

/**
 * Hands a ready organisation to a visitor. One statement takes the row, so two
 * visitors never get the same one, and the starts run one after the other, so
 * the highest number of them holds.
 */
export async function startDemo(now = new Date()): Promise<StartedDemo> {
  if (!publicDemo()) return { ok: false, reason: 'off' };
  if (await holdsOthers()) {
    log('error', 'demo is off', { what: OF_THEIR_OWN });
    return { ok: false, reason: 'off' };
  }
  const endsAt = new Date(now.getTime() + DEMO_HOURS * 3600_000);
  const started = await prisma.$transaction(async (tx): Promise<StartedDemo> => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('demo-start'))`;
    const taken = await tx.demoOrganization.count({ where: { startedAt: { not: null } } });
    if (taken >= DEMO_AT_ONCE) return { ok: false, reason: 'full' };
    const [row] = await tx.$queryRaw<Array<{ orgId: string }>>`
      UPDATE "DemoOrganization" SET "startedAt" = ${utc(now)}, "endsAt" = ${utc(endsAt)}
      WHERE "orgId" = (
        SELECT "orgId" FROM "DemoOrganization"
        WHERE "readyAt" IS NOT NULL AND "startedAt" IS NULL
        ORDER BY "readyAt", "orgId" LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "orgId"`;
    if (!row) return { ok: false, reason: 'none_ready' };
    return { ok: true, orgId: row.orgId, endsAt };
  });
  if (started.ok) {
    // the minute it ends in, so that the job says nothing about whose it was
    const at = new Date(Math.ceil(endsAt.getTime() / 60_000) * 60_000);
    await enqueueJob(prisma, {
      kind: DEMO_TEND_JOB,
      payload: {},
      key: `${DEMO_TEND_JOB}:${at.toISOString()}`,
      runAt: at,
    });
  }
  // in the place of the one that went, and also when there was none
  if (started.ok || started.reason === 'none_ready') {
    await tendSoon();
    wakeJobs();
  }
  return started;
}

/** Who a visitor is in a role: always somebody of the organisation they have. */
export async function demoPerson(
  orgId: string,
  role: DemoRole,
): Promise<{ id: string; sessionVersion: number } | null> {
  const org = await prisma.organization.findUnique({
    where: { id: orgId, demo: { isNot: null } },
    select: { slug: true },
  });
  if (!org) return null;
  return prisma.user.findFirst({
    where: {
      email: `${DEMO_PEOPLE[role]}@${domainOf(org.slug)}`,
      memberships: { some: { orgId, role } },
    },
    select: { id: true, sessionVersion: true },
  });
}

/** The visitor is done: nobody gets in from now on, and a job removes it. */
export async function endDemo(orgId: string, now = new Date()): Promise<void> {
  await prisma.demoOrganization.updateMany({
    where: { orgId, startedAt: { not: null }, endsAt: { gt: now } },
    data: { endsAt: now },
  });
  await tendSoon();
  wakeJobs();
}

/**
 * Deletes a demo organisation and every row that came with it. Nearly all of
 * them hang on the organisation or its people; what does not is named here.
 * `whileFree` leaves it alone when a visitor got it meanwhile. An organisation
 * without the row of the demo is never touched.
 */
export async function removeDemo(
  orgId: string,
  { whileFree = false }: { whileFree?: boolean } = {},
): Promise<boolean> {
  return retryOnLockConflict(() =>
    prisma.$transaction(
      async (tx) => {
        const [found] = await tx.$queryRaw<Array<{ slug: string; startedAt: Date | null }>>`
          SELECT o.slug, d."startedAt" FROM "DemoOrganization" d
          JOIN "Organization" o ON o.id = d."orgId"
          WHERE d."orgId" = ${orgId}
          FOR UPDATE OF d SKIP LOCKED`;
        if (!found || (whileFree && found.startedAt !== null)) return false;
        const people = await tx.user.findMany({
          where: { email: { endsWith: `@${domainOf(found.slug)}` } },
          select: { id: true },
        });
        const ids = people.map((person) => person.id);
        // jobs name what they are about in their payload, without a key to it
        await tx.$executeRaw`
          DELETE FROM "Job" j WHERE EXISTS (
            SELECT 1 FROM jsonb_each_text(
              CASE jsonb_typeof(j.payload) WHEN 'object' THEN j.payload ELSE '{}' END
            ) part WHERE part.value IN (
            SELECT ${orgId}
            UNION ALL SELECT unnest(${ids}::text[])
            UNION ALL SELECT id FROM "Project" WHERE "orgId" = ${orgId}
            UNION ALL SELECT b.id FROM "Batch" b JOIN "Project" p ON p.id = b."projectId"
              WHERE p."orgId" = ${orgId}
            UNION ALL SELECT v.id FROM "DatasetVersion" v JOIN "Project" p ON p.id = v."projectId"
              WHERE p."orgId" = ${orgId}
            UNION ALL SELECT m.id FROM "ModelRun" m JOIN "Project" p ON p.id = m."projectId"
              WHERE p."orgId" = ${orgId}
            UNION ALL SELECT s.id FROM "ExportSchedule" s JOIN "Project" p ON p.id = s."projectId"
              WHERE p."orgId" = ${orgId}
            UNION ALL SELECT x.id FROM "ExportRun" x JOIN "Project" p ON p.id = x."projectId"
              WHERE p."orgId" = ${orgId}
            UNION ALL SELECT a.id FROM "Automation" a JOIN "Project" p ON p.id = a."projectId"
              WHERE p."orgId" = ${orgId}
            UNION ALL SELECT r.id FROM "AutomationRun" r JOIN "Automation" a ON a.id = r."automationId"
              JOIN "Project" p ON p.id = a."projectId" WHERE p."orgId" = ${orgId}
          ))`;
        // the counts of what was posted, and of what each of them commented
        await tx.rateLimitHit.deleteMany({
          where: { subject: { in: [orgId, ...ids].map(rateLimitHash) } },
        });
        // the lines of a closed pay run first: see the migration of the demo
        await tx.payRunLine.deleteMany({ where: { payRun: { orgId } } });
        await tx.organization.delete({ where: { id: orgId } });
        await tx.user.deleteMany({ where: { id: { in: ids } } });
        return true;
      },
      { timeout: 60_000 },
    ),
  );
}

/**
 * Removes what has ended, what waited too long and what was left half made,
 * and makes new ones until enough are ready. Without `PUBLIC_DEMO` it removes
 * all that a demo left behind, so that nothing of it stays in the database.
 */
export async function tendDemos(now = new Date()): Promise<void> {
  const on = publicDemo();
  const old = await prisma.demoOrganization.findMany({
    where: on
      ? {
          OR: [
            { endsAt: { lte: now } },
            { startedAt: null, readyAt: { lt: new Date(now.getTime() - FRESH_MS) } },
            { readyAt: null, createdAt: { lt: new Date(now.getTime() - MAKING_MS) } },
          ],
        }
      : {},
    orderBy: { createdAt: 'asc' },
    select: { orgId: true, startedAt: true },
  });
  for (const { orgId, startedAt } of old) {
    await removeDemo(orgId, { whileFree: on && startedAt === null });
  }
  if (!on) return;
  await prisma.job.deleteMany({
    where: {
      OR: [
        { doneAt: { lt: new Date(now.getTime() - JOBS_KEPT_MS) } },
        { failedAt: { lt: new Date(now.getTime() - JOBS_KEPT_MS) } },
        { kind: DEMO_TEND_JOB, doneAt: { not: null } },
      ],
    },
  });
  if (await holdsOthers()) {
    log('error', 'demo is off', { what: OF_THEIR_OWN });
    return;
  }
  const ready = await prisma.demoOrganization.count({ where: { startedAt: null } });
  for (let made = ready; made < DEMO_READY; made += 1) await makeDemo(now);
}

export const demoTendJob: JobHandler = { run: (_, { now }) => tendDemos(now()) };
/** Once a day whatever happens, should a job of one organisation have been lost. */
export const demoDayJob: JobHandler = { ...demoTendJob, daily: true };
