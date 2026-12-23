import type { Automation, Prisma, Project } from '@prisma/client';

import {
  describeEvent,
  describeProposal,
  describeRecipients,
  outsideNumbers,
  THAT_BATCH,
  type Action,
  type ActionKind,
  type EventFacts,
  type PersonAction,
} from '~/domain/automations';
import { webhookHost } from '~/domain/webhooks';
import { publicUrl } from '~/lib/env.server';
import { can, ROLES } from '~/lib/permissions';

import { logActivity } from './activity.server';
import { HOLD_COLUMN } from './annotator-holds.server';
import { changeBatchPaused, changeBatchPriority } from './batches.server';
import { managersOf, notify } from './notifications.server';
import { lockExport, startRun } from './scheduled-exports.server';
import { queueWebhook } from './webhooks.server';

/**
 * What an automation does. A runner works in the transaction of the run, so
 * all of it happens once or not at all. It answers with a sentence for the run
 * history; `ok: false` is for what cannot be done, and an exception for what
 * may work on another try. What it did is in the audit trail under the
 * automation's name.
 *
 * No runner touches work that was handed in, a review or anything about pay,
 * and none starts another automation. What is about a person is a proposal.
 */

export type ActionContext = {
  tx: Prisma.TransactionClient;
  automation: Pick<Automation, 'id' | 'name' | 'createdById'>;
  project: Pick<Project, 'id' | 'orgId' | 'name'>;
  run: { id: string; trigger: string };
  facts: EventFacts;
  now: Date;
};

export type ActionOutcome = { ok: boolean; text: string };

type Runner<K extends ActionKind> = (
  ctx: ActionContext,
  action: Extract<Action, { kind: K }>,
) => Promise<ActionOutcome>;

/** Who the audit trail names: the automation itself. */
export function actorOf(automation: { name: string }) {
  return { actorId: null, actorName: `Automation “${automation.name}”` };
}

/** People who may see the project's quality numbers, with what they may open. */
async function audience(ctx: ActionContext, to: string) {
  const { tx, project } = ctx;
  const members = await tx.membership.findMany({
    where: { orgId: project.orgId, role: { in: ROLES.filter((r) => can(r, 'viewQuality')) } },
    select: {
      userId: true,
      role: true,
      user: { select: { name: true, projects: { where: { projectId: project.id } } } },
    },
  });
  const wanted = members.filter(({ userId, role, user }) => {
    const manages = can(role, 'manageProjects');
    // a reviewer sees the projects they are on
    if (!manages && user.projects.length === 0) return false;
    // somebody who labels here is an annotator where their own work is concerned
    if (userId === ctx.facts.userId) return false;
    switch (to) {
      case 'managers':
        return manages;
      case 'reviewers':
        return role === 'REVIEWER';
      case 'maker':
        return userId === ctx.automation.createdById;
      default:
        return to === `person:${userId}`;
    }
  });
  return wanted.map(({ userId, role, user }) => ({
    userId,
    name: user.name,
    manages: can(role, 'manageProjects'),
  }));
}

/** The page that shows what the event was about, among those the reader may open. */
function linkFor(ctx: ActionContext, manages: boolean): string {
  const base = `/projects/${ctx.project.id}`;
  const { taskId, userId, batchId } = ctx.facts;
  if (taskId) return `${base}/tasks/${taskId}`;
  if (userId) return `${base}/annotators/${userId}`;
  if (batchId && manages) return `${base}/batches/${batchId}`;
  return `${base}/progress`;
}

/** The batch an action names, or the one the event was about. */
function batchId(ctx: ActionContext, batch: string): string {
  return batch === THAT_BATCH ? (ctx.facts.batchId ?? '') : batch;
}

const GONE = { ok: false, text: 'The batch is not there any more' };

async function batchName(ctx: ActionContext, id: string): Promise<string> {
  const batch = await ctx.tx.batch.findUnique({ where: { id }, select: { name: true } });
  return `“${batch?.name ?? '?'}”`;
}

/**
 * Asks a manager. There is one open proposal of a kind for a person at a
 * time, whichever automation made it, and none for what is in force already.
 */
async function propose(ctx: ActionContext, { kind }: { kind: PersonAction }) {
  const { tx, project, automation, run, facts, now } = ctx;
  const { userId } = facts;
  const userName = facts.userName ?? 'someone';
  if (!userId) return { ok: false, text: 'There is no person this is about' };
  const hold = await tx.annotatorHold.findUnique({
    where: { projectId_userId: { projectId: project.id, userId } },
  });
  if (hold?.[HOLD_COLUMN[kind]]) {
    return { ok: true, text: `Nothing to propose: it is in force for ${userName} already` };
  }
  const [proposal] = await tx.automationProposal.createManyAndReturn({
    data: [
      {
        projectId: project.id,
        automationId: automation.id,
        runId: run.id,
        automationName: automation.name,
        kind,
        userId,
        trigger: run.trigger,
        facts: facts as Prisma.InputJsonObject,
        openKey: `${project.id}:${kind}:${userId}`,
        createdAt: now,
      },
    ],
    skipDuplicates: true,
    select: { id: true },
  });
  if (!proposal) {
    return { ok: true, text: `A proposal to ${describeProposal(kind, userName)} is open already` };
  }
  await logActivity(tx, {
    orgId: project.orgId,
    projectId: project.id,
    ...actorOf(automation),
    action: 'automation.proposed',
    detail: { automationId: automation.id, proposalId: proposal.id, kind, userId, userName },
    createdAt: now,
  });
  // nobody decides about themselves, so they are not asked either
  const managers = (await managersOf(tx, project.orgId)).filter((id) => id !== userId);
  await notify(
    tx,
    managers.map((id) => ({
      userId: id,
      orgId: project.orgId,
      projectId: project.id,
      kind: 'automation.proposal' as const,
      link: `/projects/${project.id}/automations`,
      detail: { projectName: project.name, name: automation.name, proposal: kind, userName },
      createdAt: now,
    })),
  );
  return { ok: true, text: `Proposed to ${describeProposal(kind, userName)}` };
}

/**
 * The body for a webhook: what started the automation, the batch or the task,
 * and numbers about the work. Nobody's name, and nothing about a person or
 * about gold.
 */
async function outsideData(ctx: ActionContext): Promise<Prisma.InputJsonObject> {
  const { tx, project, automation, run, facts } = ctx;
  const api = `${publicUrl()}/api/v1/projects/${project.id}`;
  const task = facts.taskId
    ? await tx.task.findUnique({
        where: { id: facts.taskId },
        select: { id: true, externalId: true },
      })
    : null;
  return {
    automation: { id: automation.id, name: automation.name },
    trigger: run.trigger,
    ...(facts.batchId ? { batch: { id: facts.batchId, name: facts.batchName ?? '' } } : {}),
    ...(task ? { task, links: { task: `${api}/tasks?id=${task.id}` } } : {}),
    numbers: outsideNumbers(facts),
  };
}

export const ACTION_RUNNERS: { [K in ActionKind]: Runner<K> } = {
  async notify(ctx, action) {
    const { tx, project, automation, run, facts, now } = ctx;
    const people = await audience(ctx, action.to);
    const to = describeRecipients(action.to, {
      batches: {},
      webhooks: {},
      exports: {},
      people: Object.fromEntries(people.map((p) => [p.userId, p.name])),
    });
    if (people.length === 0) {
      return { ok: false, text: `There was nobody to tell: ${to}` };
    }
    const what = describeEvent(run.trigger, facts);
    await notify(
      tx,
      people.map((person) => ({
        userId: person.userId,
        orgId: project.orgId,
        projectId: project.id,
        kind: 'automation.message' as const,
        link: linkFor(ctx, person.manages),
        detail: { projectName: project.name, name: automation.name, what, message: action.message },
        createdAt: now,
      })),
    );
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      ...actorOf(automation),
      action: 'automation.told',
      detail: { automationId: automation.id, people: people.length, to, what },
      createdAt: now,
    });
    const who = people.length === 1 ? '1 person' : `${people.length} people`;
    return { ok: true, text: `Told ${who}: ${to}` };
  },

  async batch_priority(ctx, action) {
    const { tx, project, automation, now } = ctx;
    const id = batchId(ctx, action.batch);
    const { priority } = action;
    const result = await changeBatchPriority(
      tx,
      project.id,
      id,
      actorOf(automation),
      priority,
      now,
    );
    if (!result.ok && result.error === 'not_found') return GONE;
    const name = await batchName(ctx, id);
    return {
      ok: true,
      text: result.ok
        ? `Set the priority of ${name} to ${priority}`
        : `The priority of ${name} was ${priority} already`,
    };
  },

  async batch_pause(ctx, action) {
    const { tx, project, automation, now } = ctx;
    const id = batchId(ctx, action.batch);
    const result = await changeBatchPaused(tx, project.id, id, actorOf(automation), true, now);
    if (!result.ok && result.error === 'not_found') return GONE;
    const name = await batchName(ctx, id);
    return { ok: true, text: result.ok ? `Paused ${name}` : `${name} was paused already` };
  },

  async webhook(ctx, action) {
    const { tx, project, automation, run, facts, now } = ctx;
    const webhook = await tx.webhook.findFirst({
      where: { id: action.webhook, projectId: project.id },
      select: { url: true },
    });
    const queued = await queueWebhook(tx, {
      projectId: project.id,
      webhookId: action.webhook,
      event: 'automation',
      data: await outsideData(ctx),
      now,
    });
    if (!webhook || (!queued.queued && queued.why === 'not_found')) {
      return { ok: false, text: 'The webhook is not there any more' };
    }
    const host = webhookHost(webhook.url);
    if (!queued.queued) return { ok: false, text: `The webhook to ${host} is turned off` };
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      ...actorOf(automation),
      action: 'automation.called',
      detail: { automationId: automation.id, host, what: describeEvent(run.trigger, facts) },
      createdAt: now,
    });
    return { ok: true, text: `Called the webhook to ${host}; its page says whether it arrived` };
  },

  // also one whose schedule is off: the automation is what starts it then
  async export(ctx, action) {
    const { tx, project, automation, run, facts, now } = ctx;
    const schedule = await lockExport(tx, action.schedule);
    if (schedule?.projectId !== project.id) {
      return { ok: false, text: 'The scheduled export is not there any more' };
    }
    const started = await startRun(
      tx,
      schedule,
      project,
      { cause: 'automation', causeName: automation.name, eventKey: `automation:${run.id}` },
      now,
    );
    const name = `“${schedule.name}”`;
    if (started !== 'started') return { ok: true, text: `${name} was about to be written already` };
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      ...actorOf(automation),
      action: 'scheduled_export.started',
      detail: {
        automationId: automation.id,
        exportId: schedule.id,
        name: schedule.name,
        what: describeEvent(run.trigger, facts),
      },
      createdAt: now,
    });
    return { ok: true, text: `Started ${name}; its page says whether the file was written` };
  },

  review_all: propose,
  take_off_queue: propose,
};

/** Runs one action with the runner of its kind. */
export function runAction(ctx: ActionContext, action: Action): Promise<ActionOutcome> {
  const runner = ACTION_RUNNERS[action.kind] as Runner<ActionKind>;
  return runner(ctx, action);
}
