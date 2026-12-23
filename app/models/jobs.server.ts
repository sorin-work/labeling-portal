import { log, logCrashes } from '~/lib/log.server';
import { processDueJobs, startJobLoop, type JobHandlers, type JobLoop } from '~/lib/jobs.server';

import {
  AUTOMATION_DAY_JOB,
  AUTOMATION_TIME_JOB,
  automationDayJob,
  automationJob,
  automationTimeJob,
} from './automations.server';
import { AUTOMATION_JOB } from './automation-events.server';
import {
  DATASET_JOB,
  DATASET_SWEEP_JOB,
  datasetSweepJob,
  datasetVersionJob,
} from './dataset-versions.server';
import { TASK_HASH_JOB, taskHashJob } from './duplicates.server';
import { LLM_CHECK_JOB, llmCheckJob } from './llm-check.server';
import { LLM_SUGGEST_JOB, llmSuggestJob } from './llm-suggest.server';
import {
  FILES_CLEANUP_JOB,
  FILES_UNUSED_JOB,
  filesCleanupJob,
  filesUnusedJob,
} from './files.server';
import { exportDayJob, exportRunJob } from './export-files.server';
import {
  EXPORT_DAY_JOB,
  EXPORT_RUN_JOB,
  EXPORT_TIME_JOB,
  exportTimeJob,
} from './scheduled-exports.server';
import { FORECAST_JOB, forecastJob } from './forecast.server';
import {
  MAIL_DAY_JOB,
  MAIL_NOTICES_JOB,
  MAIL_ORG_DAY_JOB,
  mailDayJob,
  mailNoticesJob,
  mailOrgDayJob,
} from './mail-notices.server';
import { MAIL_INVITE_JOB, MAIL_RESET_JOB, mailInviteJob, mailResetJob } from './mail.server';
import { serveWorkerMetrics } from './metrics.server';
import { MODEL_RUN_JOB, modelRunJob } from './model-runs.server';
import { PRELABEL_JOB, prelabelJob } from './prelabel.server';
import { DEMO_DAY_JOB, DEMO_TEND_JOB, demoDayJob, demoTendJob } from './public-demo.server';
import { WEBHOOK_CLEANUP_JOB, WEBHOOK_JOB, webhookCleanupJob, webhookJob } from './webhooks.server';
import {
  WORK_SIGNS_DAY_JOB,
  WORK_SIGNS_JOB,
  workSignsDayJob,
  workSignsJob,
} from './work-signs.server';

/** Every kind of background job, with the handler that runs it. */
export const JOB_HANDLERS: JobHandlers = {
  [PRELABEL_JOB]: prelabelJob,
  [LLM_CHECK_JOB]: llmCheckJob,
  [LLM_SUGGEST_JOB]: llmSuggestJob,
  [FORECAST_JOB]: forecastJob,
  [AUTOMATION_JOB]: automationJob,
  [AUTOMATION_DAY_JOB]: automationDayJob,
  [AUTOMATION_TIME_JOB]: automationTimeJob,
  [WEBHOOK_JOB]: webhookJob,
  [WEBHOOK_CLEANUP_JOB]: webhookCleanupJob,
  [MAIL_INVITE_JOB]: mailInviteJob,
  [MAIL_RESET_JOB]: mailResetJob,
  [MAIL_NOTICES_JOB]: mailNoticesJob,
  [MAIL_ORG_DAY_JOB]: mailOrgDayJob,
  [MAIL_DAY_JOB]: mailDayJob,
  [DATASET_JOB]: datasetVersionJob,
  [DATASET_SWEEP_JOB]: datasetSweepJob,
  [TASK_HASH_JOB]: taskHashJob,
  [WORK_SIGNS_DAY_JOB]: workSignsDayJob,
  [WORK_SIGNS_JOB]: workSignsJob,
  [FILES_UNUSED_JOB]: filesUnusedJob,
  [FILES_CLEANUP_JOB]: filesCleanupJob,
  [DEMO_TEND_JOB]: demoTendJob,
  [DEMO_DAY_JOB]: demoDayJob,
  [MODEL_RUN_JOB]: modelRunJob,
  [EXPORT_TIME_JOB]: exportTimeJob,
  [EXPORT_RUN_JOB]: exportRunJob,
  [EXPORT_DAY_JOB]: exportDayJob,
};

/** Runs the jobs that are due at `now`, with every handler. The tests call this in place of timers. */
export function runDueJobs(now: Date = new Date(), options?: Parameters<typeof processDueJobs>[2]) {
  return processDueJobs(JOB_HANDLERS, now, options);
}

/** Starts this process's job loop with every handler. */
export function startJobs(): JobLoop {
  return startJobLoop(JOB_HANDLERS);
}

/**
 * Whether the web process runs the loop too. `JOBS_IN_WEB=false` leaves the
 * jobs to the `worker` service.
 */
export function jobsInWeb(): boolean {
  return process.env.JOBS_IN_WEB !== 'false';
}

/**
 * The worker: the loop and nothing else. On SIGTERM it takes no more jobs,
 * lets the one it runs finish and exits; a kill before that leaves the
 * lease to run out, and another process takes the job.
 */
export async function runJobWorker(): Promise<void> {
  logCrashes();
  const metrics = serveWorkerMetrics();
  const loop = startJobs();
  // the loop's timer does not hold the process; this does, until a signal
  const alive = setInterval(() => {}, 1 << 30);
  log('info', 'worker started');
  await new Promise<void>((resolve) => {
    for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => resolve());
  });
  log('info', 'worker stopping');
  clearInterval(alive);
  await loop.stop();
  await metrics?.close();
  const { prisma } = await import('~/lib/db.server');
  await prisma.$disconnect();
}
