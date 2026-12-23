import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

import { JOB_KIND_NAMES, jobKindLabel } from '~/domain/job-kinds';
import { gauge, METRICS_TYPE, metricsText, type Metric } from '~/domain/metrics';
import { prisma, utc } from '~/lib/db.server';
import { metricsSetting, workerMetricsPort } from '~/lib/env.server';
import { log, logError } from '~/lib/log.server';
import { processMetrics } from '~/lib/metrics.server';

import { backupStatus } from './attention.server';

/**
 * `/metrics`: the numbers of this process (lib/metrics.server.ts) and, from the
 * web server, what the database knows, for every organisation together. What
 * each means is in docs/monitoring.md.
 */

const DAY_MS = 24 * 3600_000;
/** One statement may take this long, */
const STATEMENT_MS = 1_500;
/** and all of them together, with the wait for a free connection. */
const READ_MS = 3_000;

const seconds = (from: Date, to: Date) => Math.max(0, (to.getTime() - from.getTime()) / 1000);

type OpenJobs = {
  kind: string;
  waiting: number;
  running: number;
  retrying: number;
  oldest: Date | null;
};

/** What the database knows. Each statement reads through an index that holds only such rows. */
async function databaseMetrics(now: Date): Promise<Metric[]> {
  const since = new Date(now.getTime() - DAY_MS);
  const { open, failed, webhooks, messages, connections, backups } = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${STATEMENT_MS}`);
      const open = await tx.$queryRaw<OpenJobs[]>`
        SELECT kind,
          (count(*) FILTER (WHERE NOT held))::int AS waiting,
          (count(*) FILTER (WHERE held))::int AS running,
          (count(*) FILTER (WHERE NOT held AND "lastError" IS NOT NULL))::int AS retrying,
          min("runAt") FILTER (WHERE NOT held AND "runAt" <= ${utc(now)}) AS oldest
        FROM (
          SELECT kind, "runAt", "lastError",
            "lockedUntil" IS NOT NULL AND "lockedUntil" > ${utc(now)} AS held
          FROM "Job" WHERE "doneAt" IS NULL AND "failedAt" IS NULL
        ) j
        GROUP BY kind`;
      const failed = await tx.$queryRaw<Array<{ kind: string; count: number }>>`
        SELECT kind, count(*)::int AS count FROM "Job"
        WHERE "failedAt" > ${utc(since)} GROUP BY kind`;
      // a handful per project, so the table is read as it is
      const [webhooks] = await tx.$queryRaw<Array<{ failing: number; off: number }>>`
        SELECT (count(*) FILTER (WHERE enabled AND "failingSince" IS NOT NULL))::int AS failing,
          (count(*) FILTER (WHERE NOT enabled AND "gaveUpAt" IS NOT NULL))::int AS off
        FROM "Webhook"`;
      const [messages] = await tx.$queryRaw<Array<{ failed: number }>>`
        SELECT count(*)::int AS failed FROM "WebhookMessage"
        WHERE state = 'FAILED' AND "finishedAt" > ${utc(since)} AND event <> 'test'`;
      // Every process with the same name in its DATABASE_URL, without this query
      const [connections] = await tx.$queryRaw<Array<{ busy: number; idle: number }>>`
        SELECT (count(*) FILTER (WHERE state <> 'idle'))::int AS busy,
          (count(*) FILTER (WHERE state = 'idle'))::int AS idle
        FROM pg_stat_activity
        WHERE datname = current_database() AND usename = current_user
          AND application_name = current_setting('application_name')
          AND pid <> pg_backend_pid()`;
      const backups = await backupStatus(now, tx);
      return { open, failed, webhooks, messages, connections, backups };
    },
    { maxWait: READ_MS, timeout: READ_MS },
  );

  /** One number per kind, also for the kinds that have none, so that no series comes and goes. */
  const byKind = <Row extends { kind: string }>(
    rows: Row[],
    value: (row: Row) => number,
    join: (a: number, b: number) => number = (a, b) => a + b,
  ) => {
    const numbers = new Map(JOB_KIND_NAMES.map((kind): [string, number] => [kind, 0]));
    for (const row of rows) {
      const kind = jobKindLabel(row.kind);
      numbers.set(kind, join(numbers.get(kind) ?? 0, value(row)));
    }
    return [...numbers].map(([kind, value]) => ({ labels: { kind }, value }));
  };

  const metrics = [
    gauge(
      'labeling_jobs_waiting',
      'Background jobs that wait: for a free moment, for their time or for another try.',
      byKind(open, (row) => row.waiting),
    ),
    gauge(
      'labeling_jobs_retrying',
      'Those of the waiting jobs that broke before.',
      byKind(open, (row) => row.retrying),
    ),
    gauge(
      'labeling_jobs_running',
      'Background jobs a process is working on.',
      byKind(open, (row) => row.running),
    ),
    gauge(
      'labeling_jobs_oldest_due_seconds',
      'How long the job that waits longest is past its time; 0 when none is.',
      byKind(open, (row) => (row.oldest ? seconds(row.oldest, now) : 0), Math.max),
    ),
    gauge(
      'labeling_jobs_failed_last_day',
      'Background jobs that broke for good in the last 24 hours.',
      byKind(failed, (row) => row.count),
    ),
    gauge(
      'labeling_webhooks_failing',
      'Webhooks whose last request did not arrive.',
      webhooks.failing,
    ),
    gauge(
      'labeling_webhooks_turned_off',
      'Webhooks that were turned off after a day of failures.',
      webhooks.off,
    ),
    gauge(
      'labeling_webhook_messages_failed_last_day',
      'Webhook messages given up in the last 24 hours.',
      messages.failed,
    ),
    gauge(
      'labeling_database_connections',
      'Connections of the app to the database: busy with a query or a transaction, or idle.',
      [
        { labels: { state: 'busy' }, value: connections.busy },
        { labels: { state: 'idle' }, value: connections.idle },
      ],
    ),
  ];
  // an installation without the backup service has no row, and no number
  if (backups) {
    const has = (kind: string) => (backups.items.some((item) => item.kind === kind) ? 1 : 0);
    metrics.push(
      gauge(
        'labeling_backup_failed',
        '1 when the last dump of the database failed.',
        has('backup-failed'),
      ),
      gauge(
        'labeling_backup_late',
        '1 when the newest good dump is older than one and a half intervals, or there is none.',
        has('backup-late'),
      ),
    );
    if (backups.lastGood) {
      metrics.push(
        gauge(
          'labeling_backup_age_seconds',
          'Age of the newest dump that worked.',
          seconds(backups.lastGood.finishedAt, now),
        ),
      );
    }
  }
  return metrics;
}

let reading: Promise<Metric[] | null> | null = null;

/**
 * The numbers of the database, or null when it did not give them in time. Two
 * who ask at once share one reading, and one that hangs is not joined by more:
 * measuring must not be what brings a slow database down.
 */
async function readDatabase(now: Date): Promise<Metric[] | null> {
  reading ??= databaseMetrics(now)
    .catch((error: unknown) => {
      logError('could not read the numbers of the database', error, {}, 'warn');
      return null;
    })
    .finally(() => (reading = null));
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), READ_MS);
  });
  const read = await Promise.race([reading, late]);
  clearTimeout(timer);
  return read;
}

const digest = (text: string) => createHash('sha256').update(text).digest();

/** Compares by digest: the same length for both, and no time that tells how much was right. */
function isToken(authorization: string | null | undefined, token: string): boolean {
  const given = /^Bearer +(\S+)$/i.exec(authorization ?? '')?.[1] ?? '';
  return timingSafeEqual(digest(given), digest(token));
}

type Answer = { status: number; headers: Record<string, string>; body: string };

/** What `/metrics` answers: 404 when it is off, 401 without the token, or the numbers. */
export async function metricsAnswer(
  authorization: string | null | undefined,
  options: { database: boolean; now?: Date },
): Promise<Answer> {
  const plain = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' };
  const setting = metricsSetting();
  if (!setting.on) return { status: 404, headers: plain, body: 'Not found\n' };
  if (!isToken(authorization, setting.token)) {
    const headers = { ...plain, 'WWW-Authenticate': 'Bearer' };
    return { status: 401, headers, body: 'A token is needed: Authorization: Bearer ...\n' };
  }
  const metrics = processMetrics();
  if (options.database) {
    const read = await readDatabase(options.now ?? new Date());
    metrics.push(
      gauge(
        'labeling_database_up',
        '0 when the database did not answer in time; the numbers from it are then missing.',
        read ? 1 : 0,
      ),
      ...(read ?? []),
    );
  }
  const headers = { ...plain, 'Content-Type': METRICS_TYPE };
  return { status: 200, headers, body: metricsText(metrics) };
}

/**
 * The worker has no web server, so its own numbers get a small one, only while
 * there is a token. It leaves out those of the database, which the app has.
 */
export function serveWorkerMetrics(
  port = workerMetricsPort(),
): { port: () => number | null; close: () => Promise<void> } | null {
  const setting = metricsSetting();
  if (!setting.on) {
    if (setting.reason) log('warn', 'metrics are off', { what: setting.reason });
    return null;
  }
  const server = createServer((req, res) => {
    const send = ({ status, headers, body }: Answer) => {
      res.writeHead(status, headers);
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    const path = (req.url ?? '').split('?', 1)[0];
    if (path !== '/metrics' || (req.method !== 'GET' && req.method !== 'HEAD')) {
      send({ status: 404, headers: { 'Content-Type': 'text/plain' }, body: 'Not found\n' });
      return;
    }
    metricsAnswer(req.headers.authorization, { database: false }).then(send, (error: unknown) => {
      logError('could not write the metrics', error);
      res.destroy();
    });
  });
  // the jobs are what the worker is for: a port that is taken does not stop it
  server.on('error', (error) => logError('could not serve the metrics', error, { port }));
  server.listen(port);
  return {
    port: () => {
      const address = server.address();
      return address && typeof address === 'object' ? address.port : null;
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
