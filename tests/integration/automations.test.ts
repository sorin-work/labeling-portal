import type { Project, Role } from '@prisma/client';
import { beforeEach, describe, expect, it } from 'vitest';

import type { Action, Condition, Rule, Trigger } from '~/domain/automations';
import { enqueueJob } from '~/lib/jobs.server';
import { adjudicateTask } from '~/models/adjudication.server';
import { endHold } from '~/models/annotator-holds.server';
import { queueMoved } from '~/models/automation-events.server';
import {
  createAutomation,
  decideProposal,
  listProposals,
  removeAutomation,
  removeOldRuns,
  scheduleDay,
  switchAutomation,
  updateAutomation,
} from '~/models/automations.server';
import { createBatch, setBatchPaused } from '~/models/batches.server';
import { applyRescore, previewRescore, setGoldRetired } from '~/models/gold.server';
import { runDueJobs } from '~/models/jobs.server';
import { payoutReport } from '~/models/payouts.server';
import { projectSchema } from '~/models/projects.server';
import { projectQuality } from '~/models/quality.server';
import { claimNextTask, countAvailable } from '~/models/queue.server';
import { recordReview } from '~/models/reviews.server';
import { moveTasks, planMove } from '~/models/task-bulk.server';
import { taskChanged } from '~/models/task-events.server';
import { deleteWebhook, setWebhookEnabled } from '~/models/webhooks.server';

import {
  addToProject,
  createMember,
  createOrg,
  createTasks,
  createTestProject,
  prisma,
  resetDb,
  submitWork,
} from './helpers';

/** A task before its last answer, for the tests that complete one by hand. */
const OPEN = { status: 'OPEN', consensus: null } as const;
const good = { labels: ['positive'] };
const bad = { labels: ['negative'] };
const tell: Action = { kind: 'notify', to: 'managers', message: '' };

/** An organisation with a project, one person of each role and what the tests do most. */
async function setup(overrides: Parameters<typeof createTestProject>[1] = {}) {
  const org = await createOrg();
  const project = await createTestProject(org.id, { reviewRequired: false, ...overrides });
  const person = (role: Role, name: string) => createMember(org.id, role, { name });
  const pm = await person('PROJECT_MANAGER', 'Pam');
  const reviewer = await person('REVIEWER', 'Rita');
  const ann = await person('ANNOTATOR', 'Ann');
  await addToProject(project.id, reviewer, ann);
  let made = 0;
  const automate = async (
    trigger: Trigger,
    actions: Action[] = [tell],
    conditions: Condition[] = [],
    name = `Rule ${++made}`,
  ) => {
    const rule: Rule = { trigger, conditions, actions };
    const input = { name, rule, enabled: true, requestKey: `key-${name}` };
    return (await createAutomation(project, input, pm.id)).id;
  };
  return { org, project, pm, reviewer, ann, automate };
}

/** Gold tasks in a batch of their own, all with "positive" as the answer. */
async function goldTasks(project: Project, count: number) {
  const tasks = await createTasks(
    project.id,
    Array.from({ length: count }, (_, i) => ({ text: `gold ${i}` })),
  );
  await prisma.task.updateMany({
    where: { id: { in: tasks.map((t) => t.id) } },
    data: { isGold: true, goldAnswer: good },
  });
  return tasks;
}

const runs = (automationId: string) =>
  prisma.automationRun.findMany({ where: { automationId }, orderBy: { createdAt: 'asc' } });
const notices = (kind = 'automation.message') =>
  prisma.notification.findMany({ where: { kind }, orderBy: { id: 'asc' } });
const trail = (action: string) => prisma.activity.findMany({ where: { action } });
const accuracy: Trigger = { kind: 'gold.accuracy', under: 70, scored: 3 };

beforeEach(resetDb);

describe('a batch is done', () => {
  it('fires with the last task, and tells the managers once', async () => {
    const { project, ann, pm, automate } = await setup();
    await createTasks(project.id, [{ text: 'a' }, { text: 'b' }]);
    const id = await automate({ kind: 'batch.completed' }, [{ ...tell, message: 'Export it.' }]);

    await submitWork(project, ann.id, good);
    expect(await runs(id)).toHaveLength(0);
    await submitWork(project, ann.id, good);
    expect(await runs(id)).toMatchObject([
      { state: 'WAITING', facts: { batchName: 'batch', batchTasks: 2 } },
    ]);

    await runDueJobs();
    await runDueJobs();
    expect(await runs(id)).toMatchObject([{ state: 'DONE', results: [{ ok: true }] }]);
    expect(await notices()).toMatchObject([
      { userId: pm.id, detail: { what: 'the batch “batch” is done', message: 'Export it.' } },
    ]);
    // done by the automation, not by a person
    expect(await trail('automation.told')).toMatchObject([
      { actorId: null, actorName: 'Automation “Rule 1”' },
    ]);
  });

  it('leaves gold and test questions out', async () => {
    const { project, ann, automate } = await setup();
    const [first] = await createTasks(project.id, [{ text: 'a' }, { text: 'gold' }, { text: 'q' }]);
    await prisma.task.updateMany({
      where: { batchId: first.batchId, position: 2 },
      data: { isGold: true, goldAnswer: good },
    });
    await prisma.task.updateMany({
      where: { batchId: first.batchId, position: 3 },
      data: { isQualification: true, goldAnswer: good },
    });
    const id = await automate({ kind: 'batch.completed' });
    await submitWork(project, ann.id, good);
    expect(await runs(id)).toMatchObject([{ facts: { batchTasks: 1 } }]);
  });

  it('fires once when the last two tasks finish at the same moment', async () => {
    const { project, automate } = await setup();
    const tasks = await createTasks(project.id, [{ text: 'a' }, { text: 'b' }]);
    const id = await automate({ kind: 'batch.completed' });
    await Promise.all(
      tasks.map((task) =>
        prisma.$transaction(async (tx) => {
          const now = new Date();
          const done = await tx.task.update({
            where: { id: task.id },
            data: { status: 'COMPLETE', completedAt: now },
          });
          // both have written before either looks
          await new Promise((resolve) => setTimeout(resolve, 100));
          await taskChanged(tx, OPEN, done, now);
        }),
      ),
    );
    expect(await runs(id)).toHaveLength(1);
  });

  it('fires when an adjudicated task was the last one', async () => {
    const { project, pm, automate } = await setup();
    const [task] = await createTasks(project.id, [{ text: 'a' }]);
    await prisma.task.update({ where: { id: task.id }, data: { status: 'ADJUDICATION' } });
    const id = await automate({ kind: 'batch.completed' });
    const answer = { kind: 'answer', answer: good } as never;
    const settled = await adjudicateTask(project, task.id, pm.id, answer, '');
    expect(settled).toMatchObject({ ok: true });
    expect(await runs(id)).toHaveLength(1);
  });

  it('fires when the unfinished tasks were moved out', async () => {
    const { project, ann, pm, automate } = await setup();
    const [, second] = await createTasks(project.id, [{ text: 'a' }, { text: 'b' }]);
    await submitWork(project, ann.id, good);
    const [other] = await createTasks(project.id, [{ text: 'c' }]);
    const id = await automate({ kind: 'batch.completed' });
    const selection = { kind: 'ids', ids: [second.id] } as never;
    const planned = await planMove(project, selection, other.batchId);
    if (!planned.ok) throw new Error(planned.message);
    const { digest } = planned.plan;
    expect(await moveTasks(project, selection, other.batchId, digest, pm.id)).toMatchObject({
      ok: true,
    });
    expect(await runs(id)).toMatchObject([{ facts: { batchId: second.batchId, batchTasks: 1 } }]);
  });

  it('an event that was rolled back leaves no run and no job', async () => {
    const { project, automate } = await setup();
    const [task] = await createTasks(project.id, [{ text: 'a' }]);
    const id = await automate({ kind: 'batch.completed' });
    const failing = prisma.$transaction(async (tx) => {
      const done = await tx.task.update({ where: { id: task.id }, data: { status: 'COMPLETE' } });
      await taskChanged(tx, OPEN, done, new Date());
      expect(await tx.automationRun.count()).toBe(1);
      throw new Error('no');
    });
    await expect(failing).rejects.toThrow('no');
    expect(await runs(id)).toHaveLength(0);
    expect(await prisma.job.count({ where: { kind: 'automation' } })).toBe(0);
  });

  it('is not heard by one that is off or belongs to another project', async () => {
    const { org, project, pm, ann, automate } = await setup();
    await createTasks(project.id, [{ text: 'a' }]);
    const off = await automate({ kind: 'batch.completed' });
    await switchAutomation(project, off, false, pm.id);
    const elsewhere = await createTestProject(org.id);
    const rule: Rule = { trigger: { kind: 'batch.completed' }, conditions: [], actions: [tell] };
    await createAutomation(elsewhere, { name: 'x', rule, enabled: true, requestKey: 'k' }, pm.id);
    await submitWork(project, ann.id, good);
    expect(await prisma.automationRun.count()).toBe(0);
  });
});

describe('the other events', () => {
  it('a task that goes to adjudication', async () => {
    const { org, project, ann, automate } = await setup({ overlap: 2 });
    await prisma.project.update({
      where: { id: project.id },
      data: { agreementThreshold: 80, maxExtraAnnotators: 0 },
    });
    const ben = await createMember(org.id, 'ANNOTATOR');
    await addToProject(project.id, ben);
    await createTasks(project.id, [{ text: 'a' }]);
    const agreement: Condition = { fact: 'agreement', op: 'at_most', value: 50 };
    const id = await automate({ kind: 'task.adjudication' }, [tell], [agreement]);
    await submitWork(project, ann.id, good);
    await submitWork(project, ben.id, bad);
    expect(await prisma.task.count({ where: { status: 'ADJUDICATION' } })).toBe(1);
    await runDueJobs();
    expect(await runs(id)).toMatchObject([{ state: 'DONE', facts: { position: 1 } }]);
  });

  it('a submission that is sent back, with how often', async () => {
    const { project, ann, reviewer, automate } = await setup({ reviewRequired: true });
    await createTasks(project.id, [{ text: 'a' }, { text: 'b' }]);
    const often: Condition = { fact: 'sentBackLately', op: 'at_least', value: 2 };
    const id = await automate({ kind: 'submission.sent_back' }, [{ kind: 'review_all' }], [often]);
    for (let i = 0; i < 2; i += 1) {
      const work = await submitWork(project, ann.id, good);
      const input = { decision: 'SEND_BACK', comment: 'Look again', qaScore: 2 } as never;
      expect(await recordReview(work.id, reviewer.id, input)).toMatchObject({ ok: true });
    }
    await runDueJobs();
    const states = (await runs(id)).map((run) => run.state).sort();
    expect(states).toEqual(['DONE', 'NOT_MET']);
    expect(await prisma.automationProposal.findMany()).toMatchObject([
      { userId: ann.id, kind: 'review_all', facts: { sentBackLately: 2, qaScore: 2 } },
    ]);
  });

  it('an approval is none', async () => {
    const { project, ann, reviewer, automate } = await setup({ reviewRequired: true });
    await createTasks(project.id, [{ text: 'a' }]);
    await automate({ kind: 'submission.sent_back' });
    const work = await submitWork(project, ann.id, good);
    await recordReview(work.id, reviewer.id, { decision: 'APPROVE', comment: '' } as never);
    expect(await prisma.automationRun.count()).toBe(0);
  });

  it('neither is a return to the review stage before, which the annotator never hears of', async () => {
    const { project, ann, reviewer, pm, automate } = await setup({ reviewRequired: true });
    const stage = { who: { kind: 'reviewers' }, share: 100 };
    await prisma.project.update({
      where: { id: project.id },
      data: {
        reviewStages: [
          { ...stage, key: 'a', name: 'First', sendBack: 'annotator' },
          { ...stage, key: 'b', name: 'Expert', sendBack: 'previous' },
        ],
      },
    });
    await createTasks(project.id, [{ text: 'a' }]);
    await automate({ kind: 'submission.sent_back' });
    const work = await submitWork(project, ann.id, good);
    await recordReview(work.id, reviewer.id, { decision: 'APPROVE', qaScore: null, feedback: '' });
    const back = { decision: 'SEND_BACK', qaScore: 2, feedback: 'Look again' } as const;
    expect(await recordReview(work.id, pm.id, back)).toMatchObject({
      ok: true,
      review: { decision: 'RETURN' },
    });
    expect(await prisma.automationRun.count()).toBe(0);
    await recordReview(work.id, reviewer.id, back);
    expect(await prisma.automationRun.count()).toBe(1);
  });
});

describe('gold accuracy', () => {
  it('fires on the way under the value, with the number of the quality page, once', async () => {
    const { project, ann, automate } = await setup();
    await goldTasks(project, 8);
    const id = await automate(accuracy, [{ kind: 'take_off_queue' }]);
    // 1 of 1, 1 of 2: too few scores
    await submitWork(project, ann.id, good);
    await submitWork(project, ann.id, bad);
    expect(await runs(id)).toHaveLength(0);
    // 2 of 3 is 66.67%
    await submitWork(project, ann.id, good);
    const [run] = await runs(id);
    const quality = await projectQuality(project);
    expect(run.facts).toMatchObject({
      userId: ann.id,
      accuracy: quality.annotators[0].goldAccuracy,
      scored: 3,
      under: 70,
    });
    // still under
    await submitWork(project, ann.id, bad);
    expect(await runs(id)).toHaveLength(1);
    await submitWork(project, ann.id, good);
    expect(await runs(id)).toHaveLength(1);
  });

  it('can fire again after the person was back over it', async () => {
    const { project, ann, automate } = await setup();
    await goldTasks(project, 9);
    const id = await automate({ kind: 'gold.accuracy', under: 70, scored: 3 });
    // 2/3 fires, 3/4 is back, 3/5 fires
    for (const answer of [good, good, bad]) await submitWork(project, ann.id, answer);
    expect(await runs(id)).toHaveLength(1);
    await submitWork(project, ann.id, good);
    expect(await prisma.automationMark.count()).toBe(0);
    await submitWork(project, ann.id, bad);
    expect(await runs(id)).toHaveLength(2);
  });

  it('follows a rescore and a retired task', async () => {
    const { project, ann, pm, automate } = await setup();
    const tasks = await goldTasks(project, 4);
    const id = await automate(accuracy);
    for (let i = 0; i < 4; i += 1) await submitWork(project, ann.id, good);
    expect(await runs(id)).toHaveLength(0);
    for (const task of tasks.slice(0, 2)) {
      await prisma.task.update({ where: { id: task.id }, data: { goldAnswer: bad } });
      const preview = await previewRescore(project, task.id);
      if (!preview) throw new Error('no preview');
      expect(await applyRescore(project, task.id, pm.id, preview.digest)).toMatchObject({
        ok: true,
      });
    }
    expect(await runs(id)).toMatchObject([{ facts: { accuracy: 0.5, scored: 4 } }]);
    // without one of the two wrong ones it is 2 of 3: still under
    const retire = { retired: true, reason: 'wrong' };
    await setGoldRetired(project, tasks[0].id, pm.id, retire);
    expect(await prisma.automationMark.count()).toBe(1);
  });

  it('does not fire for people who were under it already', async () => {
    const { project, ann, pm, automate } = await setup();
    await goldTasks(project, 6);
    for (let i = 0; i < 3; i += 1) await submitWork(project, ann.id, bad);
    const id = await automate(accuracy);
    await submitWork(project, ann.id, bad);
    expect(await runs(id)).toHaveLength(0);
    // a lower value starts over, and says who is under that one too
    const rule: Rule = { trigger: { ...accuracy, under: 50 }, conditions: [], actions: [tell] };
    const saved = await updateAutomation(project, id, { name: 'x', rule, enabled: true }, pm.id);
    expect(saved).toMatchObject({ ok: true, present: { people: ['Ann'] } });
  });
});

describe('the queue is nearly empty', () => {
  const low: Trigger = { kind: 'queue.low', under: 2 };

  it('fires with the claim that takes it under, and again after an import', async () => {
    const { project, ann, pm, automate } = await setup();
    await createTasks(project.id, [{ text: 'a' }, { text: 'b' }, { text: 'c' }]);
    const id = await automate(low);
    await submitWork(project, ann.id, good);
    expect(await runs(id)).toHaveLength(0);
    await submitWork(project, ann.id, good);
    expect(await runs(id)).toMatchObject([{ facts: { tasksLeft: 1, under: 2 } }]);
    await submitWork(project, ann.id, good);
    expect(await runs(id)).toHaveLength(1);

    await createBatch(project.id, {
      name: 'more',
      format: 'JSONL',
      rows: [{ data: { text: 'd' } }, { data: { text: 'e' } }] as never,
      schema: projectSchema(project),
      actorId: pm.id,
    });
    await submitWork(project, ann.id, good);
    expect(await runs(id)).toHaveLength(2);
  });

  it('fires when a manager pauses a batch, not when an automation does', async () => {
    const { project, pm, automate } = await setup();
    const [task] = await createTasks(project.id, [{ text: 'a' }, { text: 'b' }]);
    const id = await automate(low);
    await setBatchPaused(project.id, task.batchId, pm.id, true);
    expect(await runs(id)).toHaveLength(1);
    await setBatchPaused(project.id, task.batchId, pm.id, false);

    const pauser = await automate({ kind: 'time', at: '00:00', days: 'every' }, [
      { kind: 'batch_pause', batch: task.batchId },
    ]);
    await prisma.automationRun.create({
      data: { automationId: pauser, eventKey: 'by hand', trigger: 'time', facts: {} },
    });
    const [run] = await runs(pauser);
    await enqueueJob(prisma, { kind: 'automation', payload: { runId: run.id } });
    await runDueJobs();
    expect(await runs(pauser)).toMatchObject([{ state: 'DONE' }]);
    expect((await prisma.batch.findFirstOrThrow()).pausedAt).not.toBeNull();
    // one automation never starts another, not at the next claim either
    await prisma.$transaction((tx) => queueMoved(tx, project.id));
    expect(await runs(id)).toHaveLength(1);
    expect(await trail('batch.paused')).toMatchObject([
      { actorId: pm.id },
      { actorId: null, actorName: 'Automation “Rule 2”' },
    ]);
  });

  it('counts nothing that is paused, taken or gold', async () => {
    const { project, automate } = await setup();
    await goldTasks(project, 5);
    const [task] = await createTasks(project.id, [{ text: 'a' }, { text: 'b' }]);
    const id = await automate(low);
    await prisma.batch.update({ where: { id: task.batchId }, data: { pausedAt: new Date() } });
    await prisma.$transaction((tx) => queueMoved(tx, project.id));
    expect(await runs(id)).toMatchObject([{ facts: { tasksLeft: 0 } }]);
  });
});

describe('a time of day', () => {
  // a Wednesday
  const day = '2030-01-02';
  const at = (time: string) => new Date(`${day}T${time}:00Z`);

  it('fires at that time, once a day, however often the day is planned', async () => {
    const { automate } = await setup();
    const id = await automate({ kind: 'time', at: '08:00', days: 'workdays' });
    await prisma.job.deleteMany();
    await Promise.all([scheduleDay(day), scheduleDay(day)]);
    expect(await prisma.job.findMany()).toMatchObject([{ runAt: at('08:00') }]);
    await runDueJobs(at('07:59'));
    expect(await runs(id)).toHaveLength(0);
    await runDueJobs(at('08:00'));
    await scheduleDay(day);
    await runDueJobs(at('09:00'));
    expect(await runs(id)).toMatchObject([{ state: 'DONE', facts: { day, at: '08:00' } }]);
  });

  it('not on other days, not when the time was changed, and not in a project that is over', async () => {
    const { project, pm, automate } = await setup();
    const id = await automate({ kind: 'time', at: '08:00', days: '4' });
    await prisma.job.deleteMany();
    await scheduleDay(day);
    expect(await prisma.job.count()).toBe(0);
    const save = (time: string) => {
      const trigger: Trigger = { kind: 'time', at: time, days: 'every' };
      const rule: Rule = { trigger, conditions: [], actions: [tell] };
      return updateAutomation(project, id, { name: 'x', rule, enabled: true }, pm.id, at('06:00'));
    };
    await save('08:00');
    await save('10:00');
    await runDueJobs(at('08:00'));
    expect(await runs(id)).toHaveLength(0);
    await prisma.project.update({ where: { id: project.id }, data: { status: 'ARCHIVED' } });
    await runDueJobs(at('10:00'));
    expect(await runs(id)).toHaveLength(0);
  });
});

describe('running', () => {
  it('two workers do it once', async () => {
    const { project, ann, automate } = await setup();
    await createTasks(project.id, [{ text: 'a' }]);
    await automate({ kind: 'batch.completed' });
    await submitWork(project, ann.id, good);
    await Promise.all([
      runDueJobs(new Date(), { workerId: 'a' }),
      runDueJobs(new Date(), { workerId: 'b' }),
    ]);
    // and a second job for the same run finds it done
    const [run] = await prisma.automationRun.findMany();
    await enqueueJob(prisma, { kind: 'automation', payload: { runId: run.id } });
    await runDueJobs();
    expect(await notices()).toHaveLength(1);
  });

  it('does batches at once: priority and pause', async () => {
    const { project, ann, automate } = await setup();
    await createTasks(project.id, [{ text: 'a' }]);
    const [next] = await createTasks(project.id, [{ text: 'b' }]);
    const id = await automate({ kind: 'batch.completed' }, [
      { kind: 'batch_priority', batch: next.batchId, priority: 7 },
      { kind: 'batch_pause', batch: 'event' },
    ]);
    await submitWork(project, ann.id, good);
    await runDueJobs();
    const batches = await prisma.batch.findMany({ orderBy: { createdAt: 'asc' } });
    expect(batches.map((b) => [b.priority, b.pausedAt !== null])).toEqual([
      [0, true],
      [7, false],
    ]);
    expect(await runs(id)).toMatchObject([
      {
        results: [{ text: 'Set the priority of “batch” to 7' }, { text: 'Paused “batch”' }],
      },
    ]);
  });

  it('tells only people who may see the project’s quality, never the annotator it is about', async () => {
    const { org, project, reviewer, ann, automate } = await setup();
    const outsider = await createMember(org.id, 'REVIEWER');
    await goldTasks(project, 3);
    await automate(accuracy, [{ kind: 'notify', to: 'reviewers', message: '' }]);
    await automate(accuracy, [{ kind: 'notify', to: `person:${ann.id}`, message: '' }]);
    for (let i = 0; i < 3; i += 1) await submitWork(project, ann.id, bad);
    await runDueJobs();
    const told = (await notices()).map((n) => n.userId);
    expect(told).toEqual([reviewer.id]);
    expect(told).not.toContain(outsider.id);
    expect((await prisma.automationRun.findMany()).map((r) => r.state).sort()).toEqual([
      'DONE',
      'FAILED',
    ]);
  });

  it('turns itself off after three failures in a row and tells its maker', async () => {
    const { org, project, ann, pm, automate } = await setup();
    await createMember(org.id, 'ADMIN');
    const gone: Action = { kind: 'batch_pause', batch: 'gone' };
    const id = await automate({ kind: 'batch.completed' }, [gone]);
    for (let i = 0; i < 4; i += 1) {
      await createTasks(project.id, [{ text: `t${i}` }]);
      await submitWork(project, ann.id, good);
      await runDueJobs();
    }
    expect(await runs(id)).toHaveLength(3);
    expect(await prisma.automation.findFirstOrThrow()).toMatchObject({
      enabled: false,
      failures: 3,
      turnedOffWhy: 'The batch is not there any more',
    });
    expect(await notices('automation.turned_off')).toMatchObject([{ userId: pm.id }]);
    expect(await trail('automation.turned_off')).toMatchObject([{ actorId: null }]);
    // on again starts a new count
    await switchAutomation(project, id, true, pm.id);
    expect(await prisma.automation.findFirstOrThrow()).toMatchObject({
      failures: 0,
      turnedOffAt: null,
    });
  });

  it('a run that cannot start at all fails when its job gives up', async () => {
    const { project, ann, automate } = await setup();
    await createTasks(project.id, [{ text: 'a' }]);
    const id = await automate({ kind: 'batch.completed' });
    await submitWork(project, ann.id, good);
    const { automationJob } = await import('~/models/automations.server');
    const [run] = await runs(id);
    await automationJob.giveUp?.({ runId: run.id }, 'the database went away');
    expect(await runs(id)).toMatchObject([
      { state: 'FAILED', note: 'It could not run: the database went away' },
    ]);
    // the job that comes late finds nothing to do
    await runDueJobs();
    expect(await notices()).toHaveLength(0);
  });

  it('forgets runs after ninety days, and never one that still waits', async () => {
    const { ann, automate } = await setup();
    const automationId = await automate({ kind: 'submission.sent_back' });
    const long = new Date(Date.now() - 91 * 24 * 3_600_000);
    const facts = { userId: ann.id };
    const about = { automationId, trigger: 'submission.sent_back', facts, createdAt: long };
    await prisma.automationRun.createMany({
      data: [
        { ...about, eventKey: 'old', state: 'DONE', finishedAt: long },
        { ...about, eventKey: 'waits' },
        { ...about, eventKey: 'new', state: 'DONE', finishedAt: new Date() },
      ],
    });
    await removeOldRuns(new Date());
    expect((await runs(automationId)).map((r) => r.eventKey).sort()).toEqual(['new', 'waits']);
  });

  it('one that was turned off or removed meanwhile does nothing', async () => {
    const { project, ann, pm, automate } = await setup();
    await createTasks(project.id, [{ text: 'a' }]);
    const off = await automate({ kind: 'batch.completed' });
    const removed = await automate({ kind: 'batch.completed' });
    await submitWork(project, ann.id, good);
    await switchAutomation(project, off, false, pm.id);
    expect(await removeAutomation(project, removed, pm.id)).toBe(true);
    await runDueJobs();
    expect(await prisma.automationRun.findMany()).toMatchObject([{ state: 'SKIPPED' }]);
    expect(await notices()).toHaveLength(0);
    expect(await prisma.job.count({ where: { doneAt: null } })).toBe(0);
  });
});

describe('calling a webhook', () => {
  const webhook = (project: Project, over: Partial<{ enabled: boolean }> = {}) =>
    prisma.webhook.create({
      data: {
        projectId: project.id,
        url: 'https://hooks.example.test/in?key=hidden',
        secret: 'sealed',
        events: ['batch.completed'],
        ...over,
      },
    });
  const settleAll = async () => {
    // the runs only: nothing is sent from a test
    const { automationJob } = await import('~/models/automations.server');
    for (const job of await prisma.job.findMany({ where: { kind: 'automation', doneAt: null } })) {
      await automationJob.run(job.payload, {
        job,
        holds: async () => true,
        now: () => new Date(),
      } as never);
    }
  };

  it('queues one message with the batch, and names the host only in the trail', async () => {
    const { project, ann, automate } = await setup();
    await createTasks(project.id, [{ text: 'a' }]);
    const { id } = await webhook(project);
    await automate({ kind: 'batch.completed' }, [{ kind: 'webhook', webhook: id }]);
    await submitWork(project, ann.id, good);
    await settleAll();
    await settleAll();
    const messages = await prisma.webhookMessage.findMany({ where: { event: 'automation' } });
    expect(messages).toMatchObject([
      {
        webhookId: id,
        state: 'WAITING',
        payload: {
          event: 'automation',
          trigger: 'batch.completed',
          automation: { name: 'Rule 1' },
          batch: { name: 'batch' },
          numbers: { batchTasks: 1 },
        },
      },
    ]);
    expect(await prisma.job.count({ where: { kind: 'webhook' } })).toBe(2);
    const [entry] = await trail('automation.called');
    expect(entry).toMatchObject({ actorId: null, detail: { host: 'hooks.example.test' } });
    expect(JSON.stringify(await prisma.activity.findMany())).not.toContain('hidden');
  });

  it('says nothing about who did the work', async () => {
    const { project, ann, reviewer, automate } = await setup({ reviewRequired: true });
    const [task] = await createTasks(project.id, [{ text: 'a' }]);
    const { id } = await webhook(project);
    await automate({ kind: 'submission.sent_back' }, [{ kind: 'webhook', webhook: id }]);
    const work = await submitWork(project, ann.id, good);
    const input = { decision: 'SEND_BACK', comment: 'Look again', qaScore: 2 } as never;
    await recordReview(work.id, reviewer.id, input);
    await settleAll();
    const [{ payload }] = await prisma.webhookMessage.findMany();
    expect(payload).toMatchObject({
      task: { id: task.id, externalId: task.externalId },
      numbers: { qaScore: 2, timesSentBack: 1 },
    });
    const body = JSON.stringify(payload);
    for (const secret of [ann.id, 'Ann', reviewer.id, 'Rita']) expect(body).not.toContain(secret);
  });

  it('fails, and says why, when the webhook was turned off or deleted since', async () => {
    const { project, ann, pm, automate } = await setup();
    await createTasks(project.id, [{ text: 'a' }]);
    const [first, second] = [await webhook(project), await webhook(project)];
    const call = (id: string) =>
      automate({ kind: 'batch.completed' }, [{ kind: 'webhook', webhook: id }]);
    const off = await call(first.id);
    const gone = await call(second.id);
    await setWebhookEnabled(project, first.id, false, pm.id);
    await deleteWebhook(project, second.id, pm.id);
    await submitWork(project, ann.id, good);
    await settleAll();
    expect(await runs(off)).toMatchObject([
      { state: 'FAILED', results: [{ text: 'The webhook to hooks.example.test is turned off' }] },
    ]);
    expect(await runs(gone)).toMatchObject([
      { state: 'FAILED', results: [{ text: 'The webhook is not there any more' }] },
    ]);
    expect((await prisma.automation.findMany()).map((a) => a.failures)).toEqual([1, 1]);
    expect(await prisma.webhookMessage.count()).toBe(0);
  });

  it('gives no hint of gold: not in the numbers, and no event for a gold task', async () => {
    const { project, ann, automate } = await setup();
    const [gold] = await createTasks(project.id, [{ text: 'gold' }, { text: 'a' }]);
    await prisma.task.update({
      where: { id: gold.id },
      data: { isGold: true, goldAnswer: good },
    });
    const { id } = await webhook(project);
    await prisma.webhook.update({ where: { id }, data: { events: ['task.completed'] } });
    const call: Action[] = [{ kind: 'webhook', webhook: id }];
    await automate({ kind: 'batch.completed' }, call);
    await automate({ kind: 'queue.low', under: 1 }, call);
    await submitWork(project, ann.id, good);
    await submitWork(project, ann.id, bad);
    await settleAll();
    const messages = await prisma.webhookMessage.findMany({ where: { event: 'automation' } });
    const numbers = messages.map((m) => (m.payload as { numbers: object }).numbers);
    expect(numbers).toHaveLength(2);
    expect(numbers).toContainEqual({ batchTasks: 1 });
    expect(numbers).toContainEqual({ tasksLeft: 0 });
    const body = JSON.stringify(await prisma.webhookMessage.findMany());
    expect(body).not.toMatch(/gold/i);
    expect(body).not.toContain(gold.id);
  });
});

describe('proposals', () => {
  /** Ann drops under the value with three wrong gold answers. */
  async function dropped(actions: Action[]) {
    const all = await setup();
    await goldTasks(all.project, 3);
    await all.automate(accuracy, actions);
    for (let i = 0; i < 3; i += 1) await submitWork(all.project, all.ann.id, bad);
    await runDueJobs();
    const proposals = await prisma.automationProposal.findMany();
    return { ...all, proposals };
  }
  const both: Action[] = [{ kind: 'review_all' }, { kind: 'take_off_queue' }];

  it('changes nothing by itself', async () => {
    const { project, ann, pm, proposals } = await dropped(both);
    expect(proposals).toHaveLength(2);
    expect(await prisma.annotatorHold.count()).toBe(0);
    await createTasks(project.id, [{ text: 'a' }]);
    expect(await countAvailable([project.id], ann.id)).toEqual(new Map([[project.id, 1]]));
    const { open } = await listProposals(project, pm.id);
    expect(open[0]).toMatchObject({
      userName: 'Ann',
      numbers: ['gold accuracy 0% over 3 scored gold tasks'],
      own: false,
    });
    // managers are asked, and Ann hears nothing
    const asked = await notices('automation.proposal');
    expect(new Set(asked.map((n) => n.userId))).toEqual(new Set([pm.id]));
  });

  it('accepted: no new tasks, until a manager ends it', async () => {
    const { project, ann, pm, proposals } = await dropped([{ kind: 'take_off_queue' }]);
    await createTasks(project.id, [{ text: 'a' }]);
    expect(await decideProposal(project, proposals[0].id, true, pm.id)).toMatchObject({ ok: true });
    expect(await claimNextTask(project, ann.id)).toEqual({ ok: false, reason: 'held' });
    expect(await countAvailable([project.id], ann.id)).toEqual(new Map([[project.id, 0]]));
    expect(await endHold(project, ann.id, 'take_off_queue', pm.id)).toBe(true);
    expect(await endHold(project, ann.id, 'take_off_queue', pm.id)).toBe(false);
    expect(await claimNextTask(project, ann.id)).toMatchObject({ ok: true });
    expect(await trail('hold.ended')).toHaveLength(1);
  });

  it('a task that was started before can still be handed in', async () => {
    const { project, ann, pm, proposals } = await dropped([{ kind: 'take_off_queue' }]);
    await createTasks(project.id, [{ text: 'a' }]);
    const claimedAt = new Date(Date.now() - 60_000);
    expect(await claimNextTask(project, ann.id, claimedAt)).toMatchObject({ ok: true });
    await decideProposal(project, proposals[0].id, true, pm.id);
    expect(await claimNextTask(project, ann.id)).toMatchObject({ ok: true, resumed: true });
  });

  it('accepted: all new work is reviewed, and what was accepted stays accepted and paid', async () => {
    const { project, ann, pm, proposals } = await dropped([{ kind: 'review_all' }]);
    await prisma.project.update({ where: { id: project.id }, data: { rateCents: 50 } });
    await createTasks(project.id, [{ text: 'a' }, { text: 'b' }]);
    const before = await submitWork(project, ann.id, good);
    const range = { from: '2020-01-01', to: '2100-01-01' };
    const pay = () => payoutReport(project.orgId, range);
    const paid = JSON.stringify(await pay());
    await decideProposal(project, proposals[0].id, true, pm.id);
    expect(JSON.stringify(await pay())).toBe(paid);
    expect(await prisma.assignment.findUniqueOrThrow({ where: { id: before.id } })).toEqual(before);
    // this project reviews nothing otherwise
    const after = await submitWork(project, ann.id, good);
    expect(after).toMatchObject({ reviewStatus: 'PENDING', reviewSample: 'PERSON' });
  });

  it('one open proposal of a kind for a person, and none for what is in force', async () => {
    const { project, ann, pm, automate, proposals } = await dropped([{ kind: 'review_all' }]);
    const fireAgain = async (name: string) => {
      const id = await automate(
        { kind: 'submission.sent_back' },
        [{ kind: 'review_all' }],
        [],
        name,
      );
      const run = await prisma.automationRun.create({
        data: {
          automationId: id,
          eventKey: name,
          trigger: 'submission.sent_back',
          facts: { userId: ann.id, userName: 'Ann' },
        },
      });
      await enqueueJob(prisma, { kind: 'automation', payload: { runId: run.id } });
      await runDueJobs();
    };
    await fireAgain('while open');
    expect(await prisma.automationProposal.count()).toBe(1);
    await decideProposal(project, proposals[0].id, true, pm.id);
    await fireAgain('in force');
    expect(await prisma.automationProposal.count()).toBe(1);
    await endHold(project, ann.id, 'review_all', pm.id);
    await fireAgain('after the end');
    expect(await prisma.automationProposal.count()).toBe(2);
  });

  it('two managers at once: one decides', async () => {
    const { org, project, pm, proposals } = await dropped([{ kind: 'review_all' }]);
    const other = await createMember(org.id, 'ADMIN');
    const results = await Promise.all([
      decideProposal(project, proposals[0].id, true, pm.id),
      decideProposal(project, proposals[0].id, false, other.id),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toMatchObject({ error: 'decided' });
    const accepted = await trail('automation.accepted');
    const declined = await trail('automation.declined');
    expect(accepted.length + declined.length).toBe(1);
    expect(await prisma.annotatorHold.count()).toBe(accepted.length);
  });

  it('nobody decides about themselves, and nobody from another project', async () => {
    const { org, project, ann, pm, proposals } = await dropped([{ kind: 'review_all' }]);
    expect(await decideProposal(project, proposals[0].id, false, ann.id)).toEqual({
      ok: false,
      error: 'own',
    });
    const other = await createTestProject(org.id);
    expect(await decideProposal(other, proposals[0].id, true, pm.id)).toEqual({
      ok: false,
      error: 'not_found',
    });
  });
});

describe('making and changing', () => {
  it('the same form twice makes one, and everything is in the trail', async () => {
    const { project, pm } = await setup();
    const rule: Rule = { trigger: { kind: 'batch.completed' }, conditions: [], actions: [tell] };
    const input = { name: '', rule, enabled: true, requestKey: 'one' };
    const [a, b] = await Promise.all([
      createAutomation(project, input, pm.id),
      createAutomation(project, input, pm.id),
    ]);
    expect(a.id).toBe(b.id);
    expect(await trail('automation.created')).toMatchObject([
      { actorId: pm.id, detail: { name: 'When a batch is done' } },
    ]);
    const changed = { name: 'Done', rule, enabled: false };
    expect(await updateAutomation(project, a.id, changed, pm.id)).toMatchObject({ changed: true });
    expect(await updateAutomation(project, a.id, changed, pm.id)).toMatchObject({ changed: false });
    expect(await trail('automation.changed')).toHaveLength(1);
    expect(await trail('automation.switched')).toHaveLength(1);
    expect(await removeAutomation(project, a.id, pm.id)).toBe(true);
    expect(await removeAutomation(project, a.id, pm.id)).toBe(false);
    expect(await trail('automation.removed')).toHaveLength(1);
  });

  it('another project’s automation is out of reach', async () => {
    const { org, project, pm, automate } = await setup();
    const id = await automate({ kind: 'batch.completed' });
    const other = await createTestProject(org.id);
    const rule: Rule = { trigger: { kind: 'batch.completed' }, conditions: [], actions: [tell] };
    const input = { name: 'x', rule, enabled: false };
    expect(await updateAutomation(other, id, input, pm.id)).toEqual({ ok: false });
    expect(await switchAutomation(other, id, false, pm.id)).toEqual({ ok: false });
    expect(await removeAutomation(other, id, pm.id)).toBe(false);
    expect(await prisma.automation.count({ where: { projectId: project.id, enabled: true } })).toBe(
      1,
    );
  });

  it('removing one while an event of it is being written does not fail the event', async () => {
    const { project, pm, automate } = await setup();
    const [task] = await createTasks(project.id, [{ text: 'a' }]);
    const id = await automate({ kind: 'batch.completed' });
    const event = prisma.$transaction(async (tx) => {
      const done = await tx.task.update({ where: { id: task.id }, data: { status: 'COMPLETE' } });
      await taskChanged(tx, OPEN, done, new Date());
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const [, removed] = await Promise.all([event, removeAutomation(project, id, pm.id)]);
    expect(removed).toBe(true);
    expect(await prisma.automationRun.count()).toBe(0);
  });
});
