/**
 * Automations for the demo: one for finished batches, one for the morning,
 * one that turned itself off, and one about gold accuracy with a proposal
 * that waits for a manager. The history is what the app would have written.
 */
import type { Prisma, PrismaClient } from '@prisma/client';

import type { ActionResult, EventFacts, Rule } from '../app/domain/automations';

const HOUR = 3_600_000;

const TELL = { kind: 'notify', to: 'managers', message: '' } as const;

export async function seedAutomations(
  prisma: PrismaClient,
  projectId: string,
  manager: { id: string; name: string },
) {
  const ago = (hours: number) => new Date(Date.now() - hours * HOUR);

  const make = (
    name: string,
    { trigger: { kind, ...settings }, conditions, actions }: Rule,
    more: Partial<Prisma.AutomationUncheckedCreateInput> = {},
  ) =>
    prisma.automation.create({
      data: {
        projectId,
        name,
        trigger: kind,
        settings,
        conditions,
        actions,
        requestKey: `demo-${name}`,
        createdById: manager.id,
        createdByName: manager.name,
        createdAt: ago(24 * 14),
        ...more,
      },
    });
  const ran = (
    automation: { id: string; trigger: string },
    time: Date,
    state: 'DONE' | 'NOT_MET' | 'FAILED',
    facts: EventFacts,
    more: { results?: ActionResult[]; note?: string } = {},
  ) =>
    prisma.automationRun.create({
      data: {
        automationId: automation.id,
        eventKey: `demo:${time.toISOString()}`,
        trigger: automation.trigger,
        state,
        facts,
        createdAt: time,
        finishedAt: time,
        ...more,
      },
    });

  await make('Tell us about finished batches', {
    trigger: { kind: 'batch.completed' },
    conditions: [],
    actions: [{ ...TELL, message: 'Please export it for the client.' }],
  });

  const morning = await make('Reviews in the morning', {
    trigger: { kind: 'time', at: '07:30', days: 'workdays' },
    conditions: [{ fact: 'toReview', op: 'at_least', value: 5 }],
    actions: [{ ...TELL, to: 'reviewers' }],
  });
  // the last two working days that have had their morning, the later one first
  const mornings: Date[] = [];
  for (let back = 0; mornings.length < 2; back += 1) {
    const time = new Date(
      `${ago(back * 24)
        .toISOString()
        .slice(0, 10)}T07:30:00Z`,
    );
    if (time < new Date() && time.getUTCDay() % 6 !== 0) mornings.push(time);
  }
  const day = (time: Date) => ({ day: time.toISOString().slice(0, 10), at: '07:30' });
  await ran(
    morning,
    mornings[0],
    'NOT_MET',
    { ...day(mornings[0]), toReview: 3, toAdjudicate: 0, tasksLeft: 12 },
    {
      note: 'Nothing was done, since this did not hold: the number of submissions waiting for review is at least 5.',
    },
  );
  await ran(
    morning,
    mornings[1],
    'DONE',
    { ...day(mornings[1]), toReview: 9, toAdjudicate: 0, tasksLeft: 14 },
    {
      results: [{ kind: 'notify', ok: true, text: 'Told 1 person: the reviewers of the project' }],
    },
  );

  const gone = 'The batch is not there any more';
  const refill = await make(
    'Bring the spare batch forward',
    {
      trigger: { kind: 'queue.low', under: 10 },
      conditions: [],
      actions: [{ kind: 'batch_priority', batch: 'demo-removed', priority: 50 }],
    },
    { enabled: false, failures: 3, turnedOffAt: ago(30), turnedOffWhy: gone },
  );
  for (const hours of [30, 80, 120]) {
    await ran(
      refill,
      ago(hours),
      'FAILED',
      { tasksLeft: 9, under: 10 },
      { results: [{ kind: 'batch_priority', ok: false, text: gone }] },
    );
  }

  // the lowest gold accuracy of the demo, as the quality page counts it
  const [lowest] = await prisma.assignment.groupBy({
    by: ['userId'],
    where: {
      projectId,
      status: 'SUBMITTED',
      goldScore: { not: null },
      task: { isGold: true, goldRetiredAt: null },
    },
    _avg: { goldScore: true },
    _count: { _all: true },
    orderBy: { _avg: { goldScore: 'asc' } },
  });
  if (!lowest) return;
  const accuracy = Math.round((lowest._avg.goldScore ?? 0) * 10_000) / 10_000;
  const scored = lowest._count._all;
  const under = 70;
  const watch = await make('Watch the gold accuracy', {
    trigger: { kind: 'gold.accuracy', under, scored: 3 },
    conditions: [],
    actions: [{ kind: 'review_all' }],
  });
  if (scored < 3 || accuracy * 100 >= under) return;
  const { name } = await prisma.user.findUniqueOrThrow({ where: { id: lowest.userId } });
  const facts: EventFacts = { userId: lowest.userId, userName: name, accuracy, scored, under };
  const text = `Proposed to review all of the work of ${name} from now on`;
  const run = await ran(watch, ago(5), 'DONE', facts, {
    results: [{ kind: 'review_all', ok: true, text }],
  });
  await prisma.automationMark.create({
    data: { automationId: watch.id, subject: lowest.userId, since: ago(5) },
  });
  await prisma.automationProposal.create({
    data: {
      projectId,
      automationId: watch.id,
      runId: run.id,
      automationName: watch.name,
      kind: 'review_all',
      userId: lowest.userId,
      trigger: watch.trigger,
      facts,
      openKey: `${projectId}:review_all:${lowest.userId}`,
      createdAt: ago(5),
    },
  });
}
