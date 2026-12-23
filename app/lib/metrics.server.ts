import { JOB_KIND_NAMES, jobKindLabel } from '~/domain/job-kinds';
import { isLlmModel } from '~/domain/llm-check';
import {
  Counter,
  gauge,
  Histogram,
  recentRequests,
  statusClass,
  type Metric,
  type RecentRequests,
  type ServedRequest,
} from '~/domain/metrics';
import { WEBHOOK_ERRORS } from '~/domain/webhooks';

import type { LlmReply } from './llm.server';
import pkg from '../../package.json';

/**
 * What this process has counted since it started. Counting is an addition in
 * memory: no request, job or call waits for it, and none of it is in the
 * database. A process that starts again begins at 0, which Prometheus knows how
 * to read. With the jobs in the `worker` service, the numbers of jobs, mails,
 * webhooks and the language model are counted there. What the database knows is
 * in models/metrics.server.ts.
 */

const requests = new Histogram(
  'labeling_http_request_duration_seconds',
  'Requests by route pattern, method and class of the status, with the time until the last byte.',
  [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
);

const JOB_ENDS = ['done', 'later', 'again', 'failed'] as const;
/** done; put off by itself; broke and is tried again; broke for good */
export type JobEnd = (typeof JOB_ENDS)[number];
const jobRuns = new Counter(
  'labeling_job_runs_total',
  'Runs of background jobs in this process, by kind and how they ended.',
  JOB_KIND_NAMES.flatMap((kind) => JOB_ENDS.map((result) => ({ kind, result }))),
);

const webhooks = new Counter(
  'labeling_webhook_requests_total',
  'Requests to the addresses of webhooks from this process: ok, or why one did not arrive.',
  ['ok', ...Object.keys(WEBHOOK_ERRORS)].map((result) => ({ result })),
);

const mails = new Counter(
  'labeling_mails_total',
  'Mails this process handed to the mail server, and tries that failed.',
  [{ result: 'sent' }, { result: 'failed' }],
);

const llmCalls = new Counter(
  'labeling_llm_calls_total',
  'Calls to the language model from this process, by the model that was asked: ok, or what went wrong.',
);
const llmTokens = new Counter(
  'labeling_llm_tokens_total',
  'Tokens the calls to the language model used, in and out.',
);

const errors = new Counter('labeling_errors_total', 'Errors this process wrote to its log.', [{}]);

/** Requests that are kept to say how fast the pages are right now. */
const KEPT = 2000;
const served: ServedRequest[] = [];
let next = 0;
/** They say nothing about the pages, and come every few seconds. */
const PROBES = ['/healthz', '/metrics'];

export function countRequest(
  request: ServedRequest & { /** one of the labels, see `methodLabel` */ method: string },
): void {
  const { route, method, status, ms, at } = request;
  requests.observe({ route, method, status: statusClass(status) }, ms / 1000);
  if (PROBES.includes(route)) return;
  served[next] = { at, route, ms, status };
  next = (next + 1) % KEPT;
}

/** How this process has answered in the last hour. */
export function requestsLately(now = Date.now()): RecentRequests {
  return recentRequests(served, now);
}

export function countJob(kind: string, result: JobEnd): void {
  jobRuns.add({ kind: jobKindLabel(kind), result });
}

export function countWebhook(result: 'ok' | keyof typeof WEBHOOK_ERRORS): void {
  webhooks.add({ result });
}

export function countMail(result: 'sent' | 'failed'): void {
  mails.add({ result });
}

export function countLlmCall(asked: string, reply: LlmReply): void {
  const model = isLlmModel(asked) ? asked : 'other';
  llmCalls.add({ model, result: reply.ok ? 'ok' : reply.error });
  llmTokens.add({ model, direction: 'input' }, reply.usage.inputTokens);
  llmTokens.add({ model, direction: 'output' }, reply.usage.outputTokens);
}

export function countError(): void {
  errors.add();
}

const startedAt = Date.now() / 1000 - process.uptime();

/** Every number of this process. */
export function processMetrics(): Metric[] {
  return [
    gauge('labeling_build_info', 'Always 1; the version is in the label.', [
      { labels: { version: pkg.version }, value: 1 },
    ]),
    gauge('process_start_time_seconds', 'When this process started, in Unix time.', startedAt),
    gauge('process_resident_memory_bytes', 'Memory this process holds.', process.memoryUsage.rss()),
    ...[requests, errors, jobRuns, webhooks, mails, llmCalls, llmTokens].map((m) => m.read()),
  ];
}
