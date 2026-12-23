import { Prisma, type Automation, type Project } from '@prisma/client';

import {
  COUNTED_FACTS,
  countsOn,
  defaultName,
  describeCondition,
  describeEvent,
  describeNumbers,
  describeRule,
  firstUnmet,
  isPersonAction,
  MAX_FAILURES,
  RUNS_KEPT_DAYS,
  storedRule,
  type ActionResult,
  type EventFacts,
  type Known,
  type Names,
  type Rule,
} from '~/domain/automations';
import { webhookHost } from '~/domain/webhooks';
import { prisma, retryOnLockConflict } from '~/lib/db.server';
import { errorText } from '~/domain/jobs';
import { enqueueJob, wakeJobs, type JobHandler } from '~/lib/jobs.server';
import { can } from '~/lib/permissions';

import { logActivity } from './activity.server';
import { HOLD_COLUMN } from './annotator-holds.server';
import { actorOf, runAction } from './automation-actions.server';
import {
  AUTOMATION_JOB,
  fire,
  markPresent,
  queueMoved,
  tasksLeft,
  triggerOf,
} from './automation-events.server';
import { managersOf, notify } from './notifications.server';
import { goldStandings } from './quality.server';

/**
 * Automations of a project: making and changing them, the job that runs one,
 * the clock behind "a time of day", and what managers decide about its
 * proposals. Events are written in automation-events.server.ts and actions
 * are in automation-actions.server.ts.
 */

type Tx = Prisma.TransactionClient;
type ProjectRef = Pick<Project, 'id' | 'orgId'>;

/**
 * One writer of an automation at a time. Lock order: a job's own row, the
 * automation, its run, and then what an action writes.
 */
async function lockAutomation(tx: Tx, id: string): Promise<Automation | null> {
  await tx.$queryRaw`SELECT id FROM "Automation" WHERE id = ${id} FOR NO KEY UPDATE`;
  return tx.automation.findUnique({ where: { id } });
}

// Making and changing -------------------------------------------------------------

/** What the form offers and a rule may name: the project's batches and the people of the organisation. */
export async function automationChoices(project: ProjectRef) {
  const [batches, webhooks, exports, members] = await Promise.all([
    prisma.batch.findMany({
      // a batch of test questions is never handed out and never done
      where: { projectId: project.id, tasks: { none: { isQualification: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, name: true },
    }),
    prisma.webhook.findMany({
      where: { projectId: project.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, url: true, enabled: true },
    }),
    prisma.exportSchedule.findMany({
      where: { projectId: project.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true },
    }),
    prisma.membership.findMany({
      where: { orgId: project.orgId },
      orderBy: { user: { name: 'asc' } },
      select: {
        role: true,
        user: {
          select: {
            id: true,
            name: true,
            projects: { where: { projectId: project.id }, select: { id: true } },
          },
        },
      },
    }),
  ]);
  const people = members.map(({ role, user }) => ({
    id: user.id,
    name: user.name,
    role,
    onProject: user.projects.length > 0,
  }));
  const named = ({ id, name }: { id: string; name: string }) => ({ id, name });
  return {
    batches,
    // the address, since two can have one host; managers see it on its page too
    webhooks: webhooks.map(({ id, url, enabled }) => ({
      id,
      name: enabled ? url : `${url} (off)`,
    })),
    exports,
    annotators: people
      .filter((p) => can(p.role, 'annotate') && (p.onProject || p.role === 'ADMIN'))
      .map(named),
    recipients: people
      .filter((p) => can(p.role, 'manageProjects') || (p.role === 'REVIEWER' && p.onProject))
      .map(named),
  };
}

export type AutomationChoices = Awaited<ReturnType<typeof automationChoices>>;

export function knownFrom(choices: AutomationChoices): Known {
  const ids = (list: Array<{ id: string }>) => new Set(list.map((item) => item.id));
  return {
    batches: ids(choices.batches),
    annotators: ids(choices.annotators),
    recipients: ids(choices.recipients),
    webhooks: ids(choices.webhooks),
    exports: ids(choices.exports),
  };
}

/** The names behind the ids in the rules of a project, people who left the project included. */
export async function ruleNames(project: ProjectRef, db: Tx = prisma): Promise<Names> {
  const [batches, webhooks, exports, members] = await Promise.all([
    db.batch.findMany({ where: { projectId: project.id }, select: { id: true, name: true } }),
    db.webhook.findMany({ where: { projectId: project.id }, select: { id: true, url: true } }),
    db.exportSchedule.findMany({
      where: { projectId: project.id },
      select: { id: true, name: true },
    }),
    db.membership.findMany({
      where: { orgId: project.orgId },
      select: { user: { select: { id: true, name: true } } },
    }),
  ]);
  return {
    batches: Object.fromEntries(batches.map((b) => [b.id, b.name])),
    // the host only: a path or a query can hold a key, and the sentence goes to the audit trail
    webhooks: Object.fromEntries(webhooks.map((w) => [w.id, webhookHost(w.url)])),
    exports: Object.fromEntries(exports.map((e) => [e.id, e.name])),
    people: Object.fromEntries(members.map((m) => [m.user.id, m.user.name])),
  };
}

const UNREADABLE = 'This automation can no longer be read. Set it up again.';

function sentence(automation: Automation, names: Names): string {
  const rule = storedRule(automation);
  return rule ? describeRule(rule, names) : UNREADABLE;
}

function columns(rule: Rule) {
  const { kind, ...settings } = rule.trigger;
  return {
    trigger: kind,
    settings: settings as Prisma.InputJsonObject,
    conditions: rule.conditions as Prisma.InputJsonValue,
    actions: rule.actions as Prisma.InputJsonValue,
  };
}

/** Who and what is under the value already, so nothing fires for them until they are back over it. */
export type Present = { people: string[]; queue: boolean };

/** The sentence about them for the message after saving; empty when there is nobody. */
export function presentText({ people, queue }: Present): string {
  if (queue) {
    return ' The queue is that short already, so it runs the next time that happens and not now.';
  }
  if (people.length === 0) return '';
  const shown = people.slice(0, 5).join(', ');
  const more = people.length > 5 ? ` and ${people.length - 5} more` : '';
  return ` Under the value already: ${shown}${more}. It runs for them only after they were back over it.`;
}

/** What a rule needs once it is on: marks for what is under its value, and today's job for a time still to come. */
async function start(tx: Tx, automation: Automation, now: Date): Promise<Present> {
  const present = await markPresent(tx, automation, now);
  await scheduleOn(tx, automation, now.toISOString().slice(0, 10), now);
  const users = await tx.user.findMany({
    where: { id: { in: present.people } },
    select: { name: true },
    orderBy: { name: 'asc' },
  });
  return { ...present, people: users.map((u) => u.name) };
}

export type AutomationInput = { name: string; rule: Rule; enabled: boolean };

const NOTHING: Present = { people: [], queue: false };

/** Makes an automation. The same form posted twice makes one. */
export async function createAutomation(
  project: ProjectRef,
  input: AutomationInput & { requestKey: string },
  actorId: string,
  now = new Date(),
): Promise<{ id: string; present: Present }> {
  const { requestKey, rule, enabled } = input;
  return prisma.$transaction(async (tx) => {
    const actor = await tx.user.findUniqueOrThrow({
      where: { id: actorId },
      select: { name: true },
    });
    const name = input.name || defaultName(rule);
    const [automation] = await tx.automation.createManyAndReturn({
      data: [
        {
          projectId: project.id,
          name,
          ...columns(rule),
          enabled,
          requestKey,
          createdById: actorId,
          createdByName: actor.name,
          createdAt: now,
        },
      ],
      skipDuplicates: true,
    });
    if (!automation) {
      const first = await tx.automation.findUniqueOrThrow({
        where: { projectId_requestKey: { projectId: project.id, requestKey } },
      });
      return { id: first.id, present: NOTHING };
    }
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'automation.created',
      detail: {
        automationId: automation.id,
        name,
        rule: describeRule(rule, await ruleNames(project, tx)),
        on: enabled,
      },
      createdAt: now,
    });
    const present = enabled ? await start(tx, automation, now) : NOTHING;
    return { id: automation.id, present };
  });
}

/**
 * Saves a changed automation. The count of failures starts over, since it is
 * about the rule as it was.
 */
export async function updateAutomation(
  project: ProjectRef,
  id: string,
  input: AutomationInput,
  actorId: string,
  now = new Date(),
): Promise<{ ok: true; changed: boolean; present: Present } | { ok: false }> {
  return retryOnLockConflict(() =>
    prisma.$transaction(async (tx) => {
      const before = await lockAutomation(tx, id);
      if (before?.projectId !== project.id) return { ok: false };
      const names = await ruleNames(project, tx);
      const name = input.name || defaultName(input.rule);
      const rule = columns(input.rule);
      // JSONB keeps its keys in an order of its own, so both sides are read the same way
      const ruleChanged =
        JSON.stringify(storedRule(before)) !==
        JSON.stringify(storedRule({ ...rule, settings: rule.settings }));
      const switched = before.enabled !== input.enabled;
      const renamed = before.name !== name;
      if (!ruleChanged && !switched && !renamed) {
        return { ok: true, changed: false, present: NOTHING };
      }
      const automation = await tx.automation.update({
        where: { id },
        data: {
          name,
          ...rule,
          enabled: input.enabled,
          failures: 0,
          turnedOffAt: null,
          turnedOffWhy: null,
        },
      });
      if (ruleChanged || renamed) {
        const was = sentence(before, names);
        const is = describeRule(input.rule, names);
        await logActivity(tx, {
          orgId: project.orgId,
          projectId: project.id,
          actorId,
          action: 'automation.changed',
          detail: {
            automationId: id,
            name,
            rule: is,
            ...(renamed ? { nameBefore: before.name } : {}),
            ...(was !== is ? { before: was } : {}),
          },
          createdAt: now,
        });
      }
      if (switched) await logSwitch(tx, project, automation, input.enabled, actorId, now);
      const restarted = input.enabled && (ruleChanged || switched);
      return {
        ok: true,
        changed: true,
        present: restarted ? await start(tx, automation, now) : NOTHING,
      };
    }),
  );
}

function logSwitch(
  tx: Tx,
  project: ProjectRef,
  automation: Automation,
  on: boolean,
  actorId: string,
  now: Date,
) {
  return logActivity(tx, {
    orgId: project.orgId,
    projectId: project.id,
    actorId,
    action: 'automation.switched',
    detail: { automationId: automation.id, name: automation.name, on },
    createdAt: now,
  });
}

/** Turns one on or off from the list. What happened while it was off is not made up for. */
export async function switchAutomation(
  project: ProjectRef,
  id: string,
  on: boolean,
  actorId: string,
  now = new Date(),
): Promise<{ ok: true; present: Present } | { ok: false }> {
  return retryOnLockConflict(() =>
    prisma.$transaction(async (tx) => {
      const before = await lockAutomation(tx, id);
      if (before?.projectId !== project.id) return { ok: false };
      if (before.enabled === on) return { ok: true, present: NOTHING };
      const automation = await tx.automation.update({
        where: { id },
        data: {
          enabled: on,
          ...(on ? { failures: 0, turnedOffAt: null, turnedOffWhy: null } : {}),
        },
      });
      await logSwitch(tx, project, automation, on, actorId, now);
      return { ok: true, present: on ? await start(tx, automation, now) : NOTHING };
    }),
  );
}

/** Removes one with its run history. Its open proposals stay: they are about a person, not about it. */
export async function removeAutomation(
  project: ProjectRef,
  id: string,
  actorId: string,
  now = new Date(),
): Promise<boolean> {
  return retryOnLockConflict(() =>
    prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Automation" WHERE id = ${id} FOR UPDATE`;
      const automation = await tx.automation.findFirst({ where: { id, projectId: project.id } });
      if (!automation) return false;
      await tx.automation.delete({ where: { id } });
      await logActivity(tx, {
        orgId: project.orgId,
        projectId: project.id,
        actorId,
        action: 'automation.removed',
        detail: {
          automationId: id,
          name: automation.name,
          rule: sentence(automation, await ruleNames(project, tx)),
        },
        createdAt: now,
      });
      return true;
    }),
  );
}

// Running one ----------------------------------------------------------------------

/** The counts of the project that conditions can ask about, as they are now. */
async function countFacts(tx: Tx, projectId: string): Promise<EventFacts> {
  const [toReview, toAdjudicate, left] = await Promise.all([
    tx.assignment.count({ where: { projectId, status: 'SUBMITTED', reviewStatus: 'PENDING' } }),
    tx.task.count({ where: { projectId, status: 'ADJUDICATION' } }),
    tasksLeft(tx, projectId),
  ]);
  return { toReview, toAdjudicate, tasksLeft: left };
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Does what one run is for, in the transaction that also ends the run: its
 * actions happen together with that, once, or not at all.
 */
async function perform(tx: Tx, runId: string, now: Date): Promise<void> {
  const about = await tx.automationRun.findUnique({
    where: { id: runId },
    select: { automationId: true },
  });
  const automation = about && (await lockAutomation(tx, about.automationId));
  if (!automation) return;
  const run = await tx.automationRun.findUnique({ where: { id: runId } });
  if (run?.state !== 'WAITING') return;
  const end = (data: Prisma.AutomationRunUpdateInput) =>
    tx.automationRun.update({ where: { id: runId }, data: { ...data, finishedAt: now } });

  if (!automation.enabled) {
    await end({ state: 'SKIPPED', note: 'The automation was off when its turn came.' });
    return;
  }
  if (automation.trigger !== run.trigger) {
    await end({ state: 'SKIPPED', note: 'The automation was changed before its turn came.' });
    return;
  }
  const project = await tx.project.findUniqueOrThrow({ where: { id: automation.projectId } });
  const rule = storedRule(automation);
  if (!rule) {
    await end({ state: 'FAILED', note: UNREADABLE });
    await countFailure(tx, automation, project, UNREADABLE, now);
    return;
  }

  let facts = run.facts as EventFacts;
  if (rule.conditions.some((c) => (COUNTED_FACTS as readonly string[]).includes(c.fact))) {
    // what the event itself measured stays as it was
    facts = { ...(await countFacts(tx, project.id)), ...facts };
  }
  const unmet = firstUnmet(rule.conditions, facts);
  if (unmet) {
    await end({
      state: 'NOT_MET',
      facts: facts as Prisma.InputJsonObject,
      note: `Nothing was done, since this did not hold: ${describeCondition(unmet, await ruleNames(project, tx))}.`,
    });
    return;
  }

  const results: ActionResult[] = [];
  for (const action of rule.actions) {
    const outcome = await runAction({ tx, automation, project, run, facts, now }, action);
    results.push({ kind: action.kind, ...outcome });
  }
  // A pause can leave the queue short: known from here on, but no event for
  // another automation. After every action, since its lock comes after the rows
  // of batches, as in setBatchPaused.
  if (rule.actions.some((action) => action.kind === 'batch_pause')) {
    await queueMoved(tx, project.id, now, { silent: true });
  }
  const failed = results.filter((result) => !result.ok);
  await end({
    state: failed.length > 0 ? 'FAILED' : 'DONE',
    facts: facts as Prisma.InputJsonObject,
    results: results as Prisma.InputJsonValue,
  });
  if (failed.length > 0) {
    await countFailure(tx, automation, project, failed.map((f) => f.text).join('; '), now);
  } else if (automation.failures > 0) {
    await tx.automation.update({ where: { id: automation.id }, data: { failures: 0 } });
  }
}

/**
 * Counts a failed run. After `MAX_FAILURES` in a row the automation turns
 * itself off and tells the person who made it, or the managers when that
 * person no longer manages projects here.
 */
async function countFailure(
  tx: Tx,
  automation: Automation,
  project: Project,
  why: string,
  now: Date,
): Promise<void> {
  const failures = automation.failures + 1;
  const off = failures >= MAX_FAILURES;
  await tx.automation.update({
    where: { id: automation.id },
    data: { failures, ...(off ? { enabled: false, turnedOffAt: now, turnedOffWhy: why } : {}) },
  });
  if (!off) return;
  await logActivity(tx, {
    orgId: project.orgId,
    projectId: project.id,
    ...actorOf(automation),
    action: 'automation.turned_off',
    detail: { automationId: automation.id, name: automation.name, failures, why },
    createdAt: now,
  });
  const managers = await managersOf(tx, project.orgId);
  const maker = managers.filter((id) => id === automation.createdById);
  await notify(
    tx,
    (maker.length > 0 ? maker : managers).map((userId) => ({
      userId,
      orgId: project.orgId,
      projectId: project.id,
      kind: 'automation.turned_off' as const,
      link: `/projects/${project.id}/automations/${automation.id}`,
      detail: { projectName: project.name, name: automation.name },
      createdAt: now,
    })),
  );
}

const text = (payload: unknown, name: string) =>
  String((payload as Record<string, unknown> | null)?.[name] ?? '');

/**
 * The job of one run. Safe to run twice and by several workers: only the
 * attempt that holds the job works, and only on a run that still waits. An
 * exception rolls everything back and the job is tried again; when it gives
 * up, the run has failed.
 */
export const automationJob: JobHandler = {
  async run(payload, run) {
    await retryOnLockConflict(() =>
      prisma.$transaction(async (tx) => {
        if (!(await run.holds(tx))) return;
        await perform(tx, text(payload, 'runId'), run.now());
      }),
    );
    // a webhook it called goes out at once, and so does an export it started
    wakeJobs();
  },
  async giveUp(payload, error) {
    const now = new Date();
    await retryOnLockConflict(() =>
      prisma.$transaction(async (tx) => {
        const row = await tx.automationRun.findUnique({
          where: { id: text(payload, 'runId') },
          select: { id: true, automationId: true },
        });
        const automation = row && (await lockAutomation(tx, row.automationId));
        if (!automation) return;
        const note = `It could not run: ${errorText(error)}`;
        const failed = await tx.automationRun.updateMany({
          where: { id: row.id, state: 'WAITING' },
          data: { state: 'FAILED', note, finishedAt: now },
        });
        if (failed.count === 0) return;
        const project = await tx.project.findUniqueOrThrow({ where: { id: automation.projectId } });
        await countFailure(tx, automation, project, note, now);
      }),
    );
  },
};

// The clock --------------------------------------------------------------------------

export const AUTOMATION_DAY_JOB = 'automation-day';
export const AUTOMATION_TIME_JOB = 'automation-time';

/**
 * Adds the job of a timed automation for one day, if the day counts and the
 * time is still to come after `since`. The key holds the time, so a changed
 * time gets a job of its own, and the old one finds that it is not wanted.
 */
async function scheduleOn(tx: Tx, automation: Automation, day: string, since: Date) {
  const trigger = triggerOf(automation, 'time');
  if (!trigger || !countsOn(trigger.days, day)) return;
  const runAt = new Date(`${day}T${trigger.at}:00Z`);
  if (runAt <= since) return;
  await enqueueJob(tx, {
    kind: AUTOMATION_TIME_JOB,
    payload: { automationId: automation.id, day, at: trigger.at },
    key: `${AUTOMATION_TIME_JOB}:${automation.id}:${day}T${trigger.at}`,
    once: true,
    runAt,
  });
}

/**
 * At the start of each UTC day: the jobs of that day's timed automations.
 * When the server was off at the time, the job is late and not lost, as long
 * as it is the same day. One saved after its time waits for tomorrow.
 */
export async function scheduleDay(day: string): Promise<void> {
  const automations = await prisma.automation.findMany({
    where: { trigger: 'time', enabled: true },
    orderBy: { id: 'asc' },
  });
  for (const automation of automations) {
    await prisma.$transaction((tx) => scheduleOn(tx, automation, day, automation.updatedAt));
  }
}

/** Removes runs that ended long ago and the jobs that were theirs. The audit trail keeps what they did. */
export async function removeOldRuns(now: Date): Promise<void> {
  const before = new Date(now.getTime() - RUNS_KEPT_DAYS * 24 * 3600_000);
  await prisma.automationRun.deleteMany({ where: { finishedAt: { lt: before } } });
  await prisma.job.deleteMany({
    where: {
      kind: { in: [AUTOMATION_JOB, AUTOMATION_TIME_JOB] },
      OR: [{ doneAt: { lt: before } }, { failedAt: { lt: before } }],
    },
  });
}

export const automationDayJob: JobHandler = {
  daily: true,
  async run(payload, run) {
    await scheduleDay(text(payload, 'day'));
    await removeOldRuns(run.now());
  },
};

/** The time has come: writes the event, unless the automation has changed or the project is over. */
export const automationTimeJob: JobHandler = {
  async run(payload, run) {
    const [day, at] = [text(payload, 'day'), text(payload, 'at')];
    await prisma.$transaction(async (tx) => {
      const automation = await lockAutomation(tx, text(payload, 'automationId'));
      if (!automation?.enabled) return;
      const trigger = triggerOf(automation, 'time');
      if (trigger?.at !== at || !countsOn(trigger.days, day)) return;
      const project = await tx.project.findUniqueOrThrow({
        where: { id: automation.projectId },
        select: { status: true },
      });
      if (project.status !== 'ACTIVE' && project.status !== 'PAUSED') return;
      await fire(tx, automation, `time:${day}T${at}`, { day, at }, run.now());
    });
    wakeJobs();
  },
};

// Proposals --------------------------------------------------------------------------

export type DecideRefusal = 'not_found' | 'decided' | 'own';

/**
 * A manager accepts or declines a proposal. Accepting changes what the queue
 * does from the next request on, and nothing about work that exists. The
 * write names the state it expects, so of two managers one decides.
 */
export async function decideProposal(
  project: ProjectRef,
  proposalId: string,
  accept: boolean,
  actorId: string,
  now = new Date(),
): Promise<{ ok: true; userName: string } | { ok: false; error: DecideRefusal }> {
  return prisma.$transaction(async (tx) => {
    const proposal = await tx.automationProposal.findFirst({
      where: { id: proposalId, projectId: project.id },
      include: { user: { select: { name: true } } },
    });
    if (!proposal || !isPersonAction(proposal.kind)) return { ok: false, error: 'not_found' };
    if (proposal.userId === actorId) return { ok: false, error: 'own' };
    const actor = await tx.user.findUniqueOrThrow({
      where: { id: actorId },
      select: { name: true },
    });
    const decided = await tx.automationProposal.updateMany({
      where: { id: proposalId, state: 'OPEN' },
      data: {
        state: accept ? 'ACCEPTED' : 'DECLINED',
        openKey: null,
        decidedAt: now,
        decidedById: actorId,
        decidedByName: actor.name,
      },
    });
    if (decided.count === 0) return { ok: false, error: 'decided' };
    const { userId, kind } = proposal;
    if (accept) {
      const since = { [HOLD_COLUMN[kind]]: now };
      await tx.annotatorHold.upsert({
        where: { projectId_userId: { projectId: project.id, userId } },
        create: { projectId: project.id, userId, ...since },
        update: since,
      });
    }
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: accept ? 'automation.accepted' : 'automation.declined',
      detail: {
        proposalId,
        name: proposal.automationName,
        kind,
        userId,
        userName: proposal.user.name,
      },
      createdAt: now,
    });
    return { ok: true, userName: proposal.user.name };
  });
}

/** How many decisions on proposals the page keeps in sight. */
const DECIDED_SHOWN = 10;

/** The open proposals with the numbers as they were and as they are, and the last decisions. */
export async function listProposals(project: ProjectRef, viewerId: string) {
  const include = { user: { select: { name: true } } } as const;
  const [open, decided] = await Promise.all([
    prisma.automationProposal.findMany({
      where: { projectId: project.id, state: 'OPEN' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include,
    }),
    prisma.automationProposal.findMany({
      where: { projectId: project.id, state: { not: 'OPEN' } },
      orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }],
      take: DECIDED_SHOWN,
      include,
    }),
  ]);
  const people = [...new Set(open.map((p) => p.userId))];
  const unseen = await prisma.assignment.groupBy({
    by: ['userId'],
    where: {
      projectId: project.id,
      userId: { in: people },
      status: 'SUBMITTED',
      reviewStatus: 'NOT_REQUIRED',
      reviews: { none: {} },
      task: { isGold: false, isQualification: false },
    },
    _count: { _all: true },
  });
  const now = await goldStandings(prisma, project.id, people);
  type Row = (typeof open)[number];
  const view = (p: Row) => {
    const facts = p.facts as EventFacts;
    return {
      id: p.id,
      kind: isPersonAction(p.kind) ? p.kind : ('review_all' as const),
      userId: p.userId,
      userName: p.user.name,
      automationId: p.automationId,
      automationName: p.automationName,
      createdAt: p.createdAt,
      event: capital(describeEvent(p.trigger, facts)),
      numbers: describeNumbers(facts),
    };
  };
  return {
    open: open.map((p) => {
      const standing = now.find((n) => n.userId === p.userId);
      return {
        ...view(p),
        own: p.userId === viewerId,
        /** the same number today, when it was about gold */
        today:
          p.trigger === 'gold.accuracy' && standing
            ? describeNumbers({ accuracy: standing.accuracy, scored: standing.scored })
            : [],
        /** accepted without a reviewer: it stays so, and can be spot checked */
        unseen: unseen.find((u) => u.userId === p.userId)?._count._all ?? 0,
      };
    }),
    decided: decided.map((p) => ({
      ...view(p),
      accepted: p.state === 'ACCEPTED',
      decidedAt: p.decidedAt,
      decidedByName: p.decidedByName,
    })),
  };
}

// What the pages show -------------------------------------------------------------------

const RUN_VIEW = {
  id: true,
  trigger: true,
  facts: true,
  state: true,
  results: true,
  note: true,
  createdAt: true,
  finishedAt: true,
} satisfies Prisma.AutomationRunSelect;

function runView(run: Prisma.AutomationRunGetPayload<{ select: typeof RUN_VIEW }>) {
  const facts = run.facts as EventFacts;
  return {
    id: run.id,
    state: run.state,
    event: capital(describeEvent(run.trigger, facts)),
    numbers: describeNumbers(facts),
    results: run.results as ActionResult[],
    note: run.note,
    createdAt: run.createdAt,
  };
}

export type RunView = ReturnType<typeof runView>;

/** Every automation of the project with its sentence and its last run, by name. */
export async function listAutomations(project: ProjectRef) {
  const [rows, names] = await Promise.all([
    prisma.automation.findMany({
      where: { projectId: project.id },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      include: {
        runs: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1, select: RUN_VIEW },
      },
    }),
    ruleNames(project),
  ]);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    sentence: sentence(row, names),
    enabled: row.enabled,
    turnedOffAt: row.turnedOffAt,
    turnedOffWhy: row.turnedOffWhy,
    lastRun: row.runs[0] ? runView(row.runs[0]) : null,
  }));
}

/** One automation of the project, for its page; null when it is not there. */
export async function findAutomation(project: ProjectRef, id: string) {
  const row = await prisma.automation.findFirst({ where: { id, projectId: project.id } });
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    sentence: sentence(row, await ruleNames(project)),
    rule: storedRule(row),
    enabled: row.enabled,
    turnedOffAt: row.turnedOffAt,
    turnedOffWhy: row.turnedOffWhy,
    createdByName: row.createdByName,
    createdAt: row.createdAt,
  };
}

export function countRuns(automationId: string): Promise<number> {
  return prisma.automationRun.count({ where: { automationId } });
}

/** Runs, the latest first. */
export async function listRuns(automationId: string, page: { skip: number; take: number }) {
  const runs = await prisma.automationRun.findMany({
    where: { automationId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    ...page,
    select: RUN_VIEW,
  });
  return runs.map(runView);
}
