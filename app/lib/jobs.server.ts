import { randomUUID } from 'node:crypto';

import type { Job } from '@prisma/client';
import { Prisma } from '@prisma/client';

import { errorText, retryDelayMs } from '~/domain/jobs';
import { jobKindLabel } from '~/domain/job-kinds';
import { PlainError } from '~/domain/log';

import { prisma, utc } from './db.server';
import { inLog, log, logError } from './log.server';
import { countJob, type JobEnd } from './metrics.server';

/**
 * Background jobs, kept in the `Job` table so that they survive a restart and
 * so that several processes can share them.
 *
 * - A loop takes due jobs with `FOR UPDATE SKIP LOCKED` in one statement of
 *   its own, which sets a lease (`lockedUntil`) and counts the attempt. Two
 *   loops never take the same job while its lease holds.
 * - The handler that `JobHandlers` names for the kind runs outside any
 *   transaction of the loop, so the loop never holds a lock while a handler
 *   takes the task and assignment locks of the claim path.
 * - Done, the job gets `doneAt`. Failed, it is put back with a growing delay
 *   until `maxAttempts`, then gets `failedAt` and the handler's `giveUp`.
 * - A lease that runs out while a handler still works lets another loop take
 *   the job, so a handler must be safe to run twice. Finishing and putting
 *   back check the attempt they belong to, so a late run cannot undo what a
 *   newer one wrote.
 */

/** How long a taken job is left alone before another loop may take it. */
export const LEASE_MS = 60_000;
/** How often a running handler renews its lease. */
export const HEARTBEAT_MS = 20_000;
/** How often an idle loop looks for due jobs. */
export const POLL_MS = 5_000;

/** What a handler gets besides its payload. */
export type JobRun = {
  job: Pick<Job, 'id' | 'attempts' | 'maxAttempts'>;
  /**
   * Inside the handler's own transaction: locks the job row and says whether
   * this attempt still holds it. A run whose lease ran out and was taken by
   * another loop gets false, and should then write nothing that the newer run
   * owns. Lock order: the job row first, then what the handler writes.
   */
  holds: (tx: Prisma.TransactionClient) => Promise<boolean>;
  /** the time as the loop sees it; the tests set it */
  now: () => Date;
};

/**
 * Thrown by a handler that keeps its own count of tries: the job is put back
 * until `at` and the take is not counted as an attempt, so `maxAttempts` only
 * counts runs that broke or were cut short.
 */
export class JobLater extends Error {
  constructor(readonly at: Date) {
    super('later');
  }
}

/**
 * Thrown by a handler when another try cannot help: the job fails now, as after its last attempt.
 * Its message goes to the log, so it is a sentence of our own without anything somebody entered.
 */
export class JobFailed extends PlainError {}

export type JobHandler = {
  /**
   * The work is mostly waiting for another service, so the jobs of one take
   * run at the same time, beside the others: a slow service then holds up
   * neither them nor its own later jobs until their leases run out.
   */
  beside?: boolean;
  run: (payload: unknown, run: JobRun) => Promise<void>;
  /** after the last attempt failed */
  giveUp?: (payload: unknown, error: string) => Promise<void>;
  /** runs once per UTC day by itself: the loop adds the job (`addDailyJobs`) */
  daily?: boolean;
};

export type JobHandlers = Readonly<Record<string, JobHandler>>;

type Db = Prisma.TransactionClient | typeof prisma;

/**
 * Adds a job. With a `key`, a job with the same key that is not finished yet
 * makes this a no-op, so a batch has one run of its rule waiting at most. Pass
 * the transaction that makes the change the job belongs to, so both commit
 * together. The key is guarded by an advisory lock taken last in that
 * transaction; nothing else waits on it while holding other locks.
 */
export async function enqueueJob(
  db: Db,
  input: {
    kind: string;
    payload: Prisma.InputJsonValue;
    key?: string;
    runAt?: Date;
    maxAttempts?: number;
    /** with a `key`: a finished job with it makes this a no-op too, so the key runs once ever */
    once?: boolean;
  },
): Promise<{ id: string; added: boolean }> {
  const add = async (tx: Prisma.TransactionClient) => {
    if (input.key) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.key}))`;
      const open = await tx.job.findFirst({
        where: { key: input.key, ...(input.once ? {} : { doneAt: null, failedAt: null }) },
        select: { id: true },
      });
      if (open) return { id: open.id, added: false };
    }
    const job = await tx.job.create({
      data: {
        kind: input.kind,
        payload: input.payload,
        key: input.key ?? null,
        runAt: input.runAt ?? new Date(),
        maxAttempts: input.maxAttempts ?? 5,
      },
      select: { id: true },
    });
    return { id: job.id, added: true };
  };
  return '$transaction' in db ? db.$transaction(add) : add(db);
}

/** Finished daily jobs older than this are removed when the next one is added. */
const DAILY_KEPT_MS = 30 * 24 * 3600_000;

/**
 * Adds today's job (UTC) of every daily kind, unless the day has one already,
 * whatever became of it. There is no scheduler and no chain of jobs that
 * could break: every process that runs a loop calls this at its first look of
 * each day, and the key `<kind>:<day>` with `once` lets one of them win. A day
 * on which no process ran is skipped, not made up for.
 */
export async function addDailyJobs(handlers: JobHandlers, now: Date = new Date()) {
  const day = now.toISOString().slice(0, 10);
  for (const kind of Object.keys(handlers).filter((k) => handlers[k].daily)) {
    const key = `${kind}:${day}`;
    // the usual answer, without a lock
    if ((await prisma.job.count({ where: { key } })) > 0) continue;
    const { added } = await enqueueJob(prisma, {
      kind,
      payload: { day },
      key,
      once: true,
      runAt: now,
    });
    if (!added) continue;
    await prisma.job.deleteMany({
      where: {
        kind,
        createdAt: { lt: new Date(now.getTime() - DAILY_KEPT_MS) },
        OR: [{ doneAt: { not: null } }, { failedAt: { not: null } }],
      },
    });
  }
}

/** What a job whose last attempt was never heard of again is failed with. */
export const LOST_ATTEMPT = 'The last attempt never finished: its process stopped or hung.';

/**
 * Takes up to `limit` due jobs for `workerId` and leases them until `now +
 * leaseMs`. Every take is an attempt, also one whose process was killed, so
 * a job whose lease ran out on its last attempt is not taken again: it is
 * failed (`LOST_ATTEMPT`) and returned in `lost`, for its `giveUp`. Dates go
 * through `utc()`, so a session in another time zone compares them right.
 */
export async function takeJobs(
  now: Date,
  workerId: string,
  options: { limit?: number; leaseMs?: number } = {},
): Promise<Job[] & { lost?: Job[] }> {
  const until = new Date(now.getTime() + (options.leaseMs ?? LEASE_MS));
  const lost = await prisma.$queryRaw<Job[]>`
    UPDATE "Job" SET "failedAt" = ${utc(now)}, "lastError" = ${LOST_ATTEMPT},
      "lockedUntil" = NULL, "lockedBy" = NULL
    WHERE id IN (
      SELECT id FROM "Job"
      WHERE "doneAt" IS NULL AND "failedAt" IS NULL AND attempts >= "maxAttempts"
        AND "lockedUntil" IS NOT NULL AND "lockedUntil" <= ${utc(now)}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING *`;
  const taken: Job[] & { lost?: Job[] } = await prisma.$queryRaw<Job[]>`
    UPDATE "Job" SET "lockedUntil" = ${utc(until)}, "lockedBy" = ${workerId}, attempts = attempts + 1
    WHERE id IN (
      SELECT id FROM "Job"
      WHERE "doneAt" IS NULL AND "failedAt" IS NULL AND "runAt" <= ${utc(now)}
        AND attempts < "maxAttempts"
        AND ("lockedUntil" IS NULL OR "lockedUntil" <= ${utc(now)})
      ORDER BY "runAt", id
      LIMIT ${options.limit ?? 10}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING *`;
  taken.lost = lost;
  return taken;
}

/**
 * Runs one taken job and records how it went. While the handler works, the
 * lease is renewed every `HEARTBEAT_MS`, through the same attempt fence, so a
 * slow but live run keeps its job.
 */
async function runJob(
  handlers: JobHandlers,
  job: Job,
  now: () => Date,
  leaseMs: number,
  heartbeatMs: number,
): Promise<boolean> {
  // this attempt only: a newer one, after the lease ran out, owns the job
  const mine = { id: job.id, attempts: job.attempts };
  const began = performance.now();
  const ended = (result: JobEnd) => {
    countJob(job.kind, result);
    log('info', 'job', {
      kind: jobKindLabel(job.kind),
      result,
      attempt: job.attempts,
      ms: Math.round(performance.now() - began),
    });
  };
  const handler = handlers[job.kind];
  const heartbeat = setInterval(() => {
    prisma.job
      .updateMany({
        where: { ...mine, doneAt: null, failedAt: null },
        data: { lockedUntil: new Date(Date.now() + leaseMs) },
      })
      .catch((error: unknown) => logError('could not renew a job lease', error));
  }, heartbeatMs);
  heartbeat.unref();
  const holds = async (tx: Prisma.TransactionClient) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "Job"
      WHERE id = ${job.id} AND attempts = ${job.attempts} AND "doneAt" IS NULL AND "failedAt" IS NULL
      FOR UPDATE`;
    return rows.length > 0;
  };
  try {
    if (!handler) throw new Error(`No handler for jobs of kind "${job.kind}".`);
    await handler.run(job.payload, { job, holds, now });
    clearInterval(heartbeat);
    await prisma.job.updateMany({
      where: mine,
      data: { doneAt: now(), lockedUntil: null, lockedBy: null },
    });
    ended('done');
    return true;
  } catch (error) {
    clearInterval(heartbeat);
    if (error instanceof JobLater) {
      await prisma.job.updateMany({
        where: mine,
        data: {
          runAt: error.at,
          attempts: { decrement: 1 },
          lockedUntil: null,
          lockedBy: null,
        },
      });
      ended('later');
      return false;
    }
    const message = errorText(error);
    const last = error instanceof JobFailed || job.attempts >= job.maxAttempts;
    const at = now();
    const put = await prisma.job.updateMany({
      where: mine,
      data: last
        ? { failedAt: at, lastError: message, lockedUntil: null, lockedBy: null }
        : {
            lastError: message,
            runAt: new Date(at.getTime() + retryDelayMs(job.attempts)),
            lockedUntil: null,
            lockedBy: null,
          },
    });
    // a newer run may have the job by now, and then it is not over
    const over = last && put.count > 0;
    const kind = jobKindLabel(job.kind);
    if (over) logError('a job gave up', error, { kind });
    else logError('a job broke and is tried again', error, { kind }, 'warn');
    ended(over ? 'failed' : 'again');
    if (over && handler?.giveUp) {
      await handler
        .giveUp(job.payload, message)
        .catch((e: unknown) => logError('could not clear up after a job', e));
    }
    return false;
  }
}

/**
 * Takes the jobs that are due at `now` and runs them one after the other,
 * except for kinds marked `beside`, which run at the same time. The loop
 * calls this, and so do the tests, in place of timers. Returns how many it
 * took and how many of those worked.
 */
export async function processDueJobs(
  handlers: JobHandlers,
  now: Date = new Date(),
  options: {
    workerId?: string;
    limit?: number;
    leaseMs?: number;
    heartbeatMs?: number;
    clock?: () => Date;
  } = {},
): Promise<{ taken: number; done: number }> {
  const jobs = await takeJobs(now, options.workerId ?? workerName(), options);
  for (const job of jobs.lost ?? []) {
    await inLog({ job: job.id }, async () => {
      logError('a job gave up', new PlainError(LOST_ATTEMPT), { kind: jobKindLabel(job.kind) });
      countJob(job.kind, 'failed');
      await handlers[job.kind]
        ?.giveUp?.(job.payload, LOST_ATTEMPT)
        .catch((e: unknown) => logError('could not clear up after a job', e));
    });
  }
  let done = 0;
  const clock = options.clock ?? (() => new Date());
  const runOne = async (job: Job) => {
    const lease = options.leaseMs ?? LEASE_MS;
    const run = () => runJob(handlers, job, clock, lease, options.heartbeatMs ?? HEARTBEAT_MS);
    if (await inLog({ job: job.id }, run)) done += 1;
  };
  const inTurn = async () => {
    for (const job of jobs) if (!handlers[job.kind]?.beside) await runOne(job);
  };
  const beside = jobs.filter((job) => handlers[job.kind]?.beside);
  // all of them settle before the loop goes on, also when one throws
  const ends = await Promise.allSettled([inTurn(), ...beside.map(runOne)]);
  const broken = ends.find((end) => end.status === 'rejected');
  if (broken) throw broken.reason;
  return { taken: jobs.length, done };
}

let name: string | null = null;
/** This process's name on the jobs it holds: host, pid and a random part. */
export function workerName(): string {
  name ??= `${process.env.HOSTNAME ?? 'local'}:${process.pid}:${randomUUID().slice(0, 8)}`;
  return name;
}

export type JobLoop = {
  /** takes no more jobs; resolves once the jobs it is running have finished */
  stop: () => Promise<void>;
  wake: () => void;
};

declare global {
  var __jobLoop: JobLoop | undefined;
}

/**
 * Starts the loop of this process: it looks for due jobs every `POLL_MS`, at
 * once again after it found some, and at once when `wakeJobs` is called. One
 * loop per process: a second call (a reload in development) stops the first,
 * so the loop always runs the current handlers. After `stop` (the
 * callers call it on SIGTERM) it takes no more jobs. A job it is running
 * finishes, or the process is killed first and its lease runs out, and then
 * another process takes it.
 */
export function startJobLoop(handlers: JobHandlers, pollMs = POLL_MS): JobLoop {
  void globalThis.__jobLoop?.stop();
  let stopped = false;
  let busy: Promise<void> | null = null;
  let timer: NodeJS.Timeout | undefined;
  // the UTC day whose daily jobs this loop has seen to
  let dailyDone = '';
  const schedule = (ms: number) => {
    clearTimeout(timer);
    if (stopped) return;
    timer = setTimeout(tick, ms);
    // a waiting loop does not keep the process alive
    timer.unref();
  };
  const tick = () => {
    if (stopped || busy) return;
    // a request may have woken the loop, and its id has no part in what follows
    busy = inLog(null, async () => {
      let again = false;
      const now = new Date();
      const today = now.toISOString().slice(0, 10);
      if (dailyDone !== today) {
        try {
          await addDailyJobs(handlers, now);
          dailyDone = today;
        } catch (error) {
          logError('the job loop could not add the daily jobs', error);
        }
      }
      try {
        again = (await processDueJobs(handlers)).taken > 0;
      } catch (error) {
        logError('the job loop could not take jobs', error);
      }
      busy = null;
      schedule(again ? 0 : pollMs);
    });
  };
  const loop: JobLoop = {
    stop: async () => {
      stopped = true;
      clearTimeout(timer);
      await busy;
    },
    wake: () => {
      if (!busy) schedule(0);
    },
  };
  globalThis.__jobLoop = loop;
  schedule(0);
  return loop;
}

/** Tells this process's loop, if it runs one, that a job was just added. */
export function wakeJobs(): void {
  globalThis.__jobLoop?.wake();
}
