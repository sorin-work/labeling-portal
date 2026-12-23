import { Prisma } from '@prisma/client';

import { JOB_KIND_NAMES, JOB_KINDS, type JobKindName, type JobOwner } from '~/domain/job-kinds';
import {
  FAILED_SHOWN_DAYS,
  isLlmServiceError,
  LLM_SERVICE_ERRORS,
  type StatusFacts,
} from '~/domain/server-status';
import { webhookHost } from '~/domain/webhooks';
import { prisma, utc } from '~/lib/db.server';
import { anthropicKey, metricsSetting } from '~/lib/env.server';
import { mailSettings } from '~/lib/mail.server';
import { requestsLately } from '~/lib/metrics.server';

import { backupStatus } from './attention.server';
import { jobsInWeb } from './jobs.server';
import { lastMailTrouble, mailStuckSince } from './mail-notices.server';

/**
 * What the page about the server knows, for one organisation. What belongs to
 * another one is left out in the queries, not on the page.
 */

const DAY_MS = 24 * 3600_000;
/** Failed jobs and webhooks the page lists. */
const SHOWN = 10;

/** The project a job is for, out of its payload; null for the owners that have none. */
const PROJECT_OF: Record<JobOwner, Prisma.Sql | null> = {
  projectId: Prisma.sql`j.payload->>'projectId'`,
  batchId: Prisma.sql`(SELECT "projectId" FROM "Batch" WHERE id = j.payload->>'batchId')`,
  versionId: Prisma.sql`(SELECT "projectId" FROM "DatasetVersion" WHERE id = j.payload->>'versionId')`,
  automationId: Prisma.sql`(SELECT "projectId" FROM "Automation" WHERE id = j.payload->>'automationId')`,
  resultId: Prisma.sql`(SELECT "projectId" FROM "LlmCheckResult" WHERE id = j.payload->>'resultId')`,
  automationRunId: Prisma.sql`(
    SELECT a."projectId" FROM "AutomationRun" r JOIN "Automation" a ON a.id = r."automationId"
    WHERE r.id = j.payload->>'runId')`,
  suggestionRunId: Prisma.sql`(SELECT "projectId" FROM "LlmSuggestionRun" WHERE id = j.payload->>'runId')`,
  exportScheduleId: Prisma.sql`(SELECT "projectId" FROM "ExportSchedule" WHERE id = j.payload->>'scheduleId')`,
  exportRunId: Prisma.sql`(SELECT "projectId" FROM "ExportRun" WHERE id = j.payload->>'runId')`,
  modelRunId: Prisma.sql`(SELECT "projectId" FROM "ModelRun" WHERE id = j.payload->>'runId')`,
  // mails and webhooks have a line of their own on the page
  orgId: null,
  messageId: null,
  server: null,
  nobody: null,
};

const kindsOf = (owner: JobOwner) =>
  JOB_KIND_NAMES.filter((kind) => JOB_KINDS[kind].owner === owner);

/**
 * Jobs that broke for good: those of the organisation's projects, and the daily
 * ones of nobody in particular until one of a later day has worked.
 */
export async function failedJobs(orgId: string, now: Date, limit: number) {
  const since = new Date(now.getTime() - FAILED_SHOWN_DAYS * DAY_MS);
  const cases = (Object.keys(PROJECT_OF) as JobOwner[]).flatMap((owner) => {
    const project = PROJECT_OF[owner];
    const kinds = kindsOf(owner);
    return project && kinds.length > 0
      ? [Prisma.sql`WHEN j.kind IN (${Prisma.join(kinds)}) THEN ${project}`]
      : [];
  });
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      kind: JobKindName;
      at: Date;
      projectId: string | null;
      projectName: string | null;
    }>
  >`
    SELECT j.id, j.kind, j."failedAt" AS at, p.id AS "projectId", p.name AS "projectName"
    FROM "Job" j
    LEFT JOIN "Project" p ON p."orgId" = ${orgId}
      AND p.id = CASE ${Prisma.join(cases, ' ')} END
    WHERE j."failedAt" > ${utc(since)} AND (
      p.id IS NOT NULL
      OR (
        j.kind IN (${Prisma.join(kindsOf('server'))})
        AND NOT EXISTS (
          SELECT 1 FROM "Job" d
          WHERE d.kind = j.kind AND d."doneAt" IS NOT NULL AND d."runAt" > j."runAt"
        )
      )
    )
    ORDER BY j."failedAt" DESC, j.id
    LIMIT ${limit}`;
  return rows.map(({ id, kind, at, projectId, projectName }) => ({
    id,
    kind,
    at,
    project: projectId === null ? null : { id: projectId, name: projectName ?? '' },
  }));
}

/** When the job that waits longest was due, and whether any is being worked on. */
async function jobQueue(now: Date) {
  const [row] = await prisma.$queryRaw<Array<{ oldest: Date | null; working: boolean | null }>>`
    SELECT min("runAt") FILTER (
        WHERE "runAt" <= ${utc(now)} AND ("lockedUntil" IS NULL OR "lockedUntil" <= ${utc(now)})
      ) AS oldest,
      bool_or("lockedUntil" > ${utc(now)}) AS working
    FROM "Job" WHERE "doneAt" IS NULL AND "failedAt" IS NULL`;
  return { oldestDue: row.oldest, working: row.working === true };
}

/** Webhooks of the organisation that fail, or that were turned off for it. */
async function brokenWebhooks(orgId: string): Promise<StatusFacts['webhooks']> {
  const rows = await prisma.webhook.findMany({
    where: {
      project: { orgId, status: { not: 'ARCHIVED' } },
      OR: [
        { enabled: true, failingSince: { not: null } },
        { enabled: false, gaveUpAt: { not: null } },
      ],
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    take: SHOWN,
    select: {
      id: true,
      url: true,
      enabled: true,
      failingSince: true,
      gaveUpAt: true,
      createdAt: true,
      project: { select: { id: true, name: true } },
    },
  });
  return rows.map((row) => ({
    id: row.id,
    // the rest of the address can hold a key
    host: webhookHost(row.url),
    off: !row.enabled,
    since: (row.enabled ? row.failingSince : row.gaveUpAt) ?? row.createdAt,
    project: row.project,
  }));
}

/** The last call for the organisation that the service did not answer, unless one worked since. */
async function llmTrouble(orgId: string, now: Date): Promise<StatusFacts['llm']['trouble']> {
  const since = { gte: new Date(now.getTime() - DAY_MS) };
  const project = { select: { id: true, name: true } };
  const latest = { createdAt: 'desc' } as const;
  const [check, run] = await Promise.all([
    prisma.llmCheckResult.findFirst({
      where: { project: { orgId }, createdAt: since, error: { in: [...LLM_SERVICE_ERRORS] } },
      orderBy: latest,
      select: { createdAt: true, error: true, project },
    }),
    prisma.llmSuggestionRun.findFirst({
      where: { project: { orgId }, createdAt: since, stopReason: { in: [...LLM_SERVICE_ERRORS] } },
      orderBy: latest,
      select: { createdAt: true, finishedAt: true, stopReason: true, project },
    }),
  ]);
  const found = [
    check && { at: check.createdAt, error: check.error, project: check.project },
    run && { at: run.finishedAt ?? run.createdAt, error: run.stopReason, project: run.project },
  ]
    .filter((row) => row !== null)
    .sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  if (!found || !isLlmServiceError(found.error)) return null;
  const [checked, suggested] = await Promise.all([
    prisma.llmCheckResult.findFirst({
      where: { project: { orgId }, state: 'DONE', createdAt: { gt: found.at } },
      select: { id: true },
    }),
    prisma.llmSuggestionRun.findFirst({
      where: { project: { orgId }, state: 'DONE', createdAt: since, finishedAt: { gt: found.at } },
      select: { id: true },
    }),
  ]);
  return checked || suggested ? null : { ...found, error: found.error };
}

async function mailFacts(orgId: string, now: Date): Promise<StatusFacts['mail']> {
  const settings = mailSettings();
  if (!settings.on) return settings;
  const [last, since] = await Promise.all([
    lastMailTrouble(orgId, now),
    mailStuckSince(orgId, now),
  ]);
  return { on: true, last, since };
}

export async function statusFacts(orgId: string, now = new Date()): Promise<StatusFacts> {
  const [queue, failed, mail, webhooks, backups, trouble] = await Promise.all([
    jobQueue(now),
    failedJobs(orgId, now, SHOWN + 1),
    mailFacts(orgId, now),
    brokenWebhooks(orgId),
    backupStatus(now),
    llmTrouble(orgId, now),
  ]);
  const metrics = metricsSetting();
  return {
    now,
    requests: requestsLately(now.getTime()),
    jobs: {
      ...queue,
      inWeb: jobsInWeb(),
      failed: failed.slice(0, SHOWN),
      more: failed.length > SHOWN,
    },
    mail,
    webhooks,
    backups,
    llm: { key: anthropicKey() !== null, trouble },
    metrics: { on: metrics.on, reason: metrics.on ? null : metrics.reason },
  };
}
