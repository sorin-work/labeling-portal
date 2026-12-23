import type { Prisma } from '@prisma/client';

import type { CurrentUser } from '~/lib/auth.server';
import { recordReview } from '~/models/reviews.server';

import {
  addToProject,
  cookieFor,
  createMember,
  createOrg,
  createTasks,
  createTestProject,
  prisma,
  submitWork,
} from './helpers';

/**
 * A project with one of everything, for the tests of what clients may see.
 * People, prices and texts have values that occur nowhere else, so a test can
 * look for them in whatever a client is sent.
 */
export async function clientWorld() {
  const org = await createOrg('Northwind');
  const created = await createTestProject(org.id, { name: 'Reviews', overlap: 2 });
  const project = await prisma.project.update({
    where: { id: created.id },
    data: { rateCents: 7313, clientsMayExport: true, description: 'internal-description' },
  });
  const tasks = await createTasks(project.id, [
    { text: 'the first text' },
    { text: 'the second text' },
  ]);
  const batchId = tasks[0].batchId;
  const [ann, ben, rita, pm, client] = [
    await createMember(org.id, 'ANNOTATOR', { name: 'Annika Zwart', email: 'zwart@staff.test' }),
    await createMember(org.id, 'ANNOTATOR', { name: 'Benno Quist', email: 'quist@staff.test' }),
    await createMember(org.id, 'REVIEWER', { name: 'Ritva Yrjo', email: 'yrjo@staff.test' }),
    await createMember(org.id, 'PROJECT_MANAGER', {
      name: 'Pavla Xenos',
      email: 'xenos@staff.test',
    }),
    await createMember(org.id, 'CLIENT', { name: 'Clio Buyer', email: 'clio@buyer.test' }),
  ];
  await addToProject(project.id, ann, ben, rita);
  await prisma.projectClient.create({ data: { projectId: project.id, userId: client.id } });

  const work: Array<Awaited<ReturnType<typeof submitWork>> & { reviewId: string }> = [];
  for (const who of [ann, ben, ann, ben]) {
    const done = await submitWork(project, who.id, { labels: ['positive'] });
    const review = await recordReview(done.id, rita.id, {
      decision: 'APPROVE',
      qaScore: 4,
      feedback: 'internal-feedback',
    });
    if (!review.ok) throw new Error(review.error);
    work.push({ ...done, reviewId: review.review.id });
  }
  // a gold task in the same batch, finished like the others
  const gold = await prisma.task.create({
    data: {
      projectId: project.id,
      batchId,
      position: 99,
      externalId: 'gold-external',
      data: { text: 'gold-text' },
      isGold: true,
      goldAnswer: { labels: ['negative'] },
      status: 'COMPLETE',
      consensus: { labels: ['negative'] },
    },
  });

  const thread = (body: string, more: Partial<Prisma.CommentThreadUncheckedCreateInput> = {}) =>
    prisma.commentThread.create({
      data: {
        projectId: project.id,
        taskId: work[0].taskId,
        assignmentId: work[0].id,
        openedById: ann.id,
        anchor: { on: 'task' },
        comments: { create: { authorId: ann.id, body, clientKey: `key-${body.slice(0, 20)}` } },
        ...more,
      },
    });
  const closed = await thread('internal-comment about pay');
  const opened = await thread('Is this one sarcastic? Annika asked Ritva Yrjo (yrjo@staff.test).', {
    clientSeesAt: new Date(),
  });
  await prisma.comment.create({
    data: {
      threadId: opened.id,
      authorId: rita.id,
      body: 'Benno Quist thinks so, and @Pavla Xenos too.',
      mentions: [{ id: pm.id, text: '@Pavla Xenos' }],
      clientKey: 'key-reply',
    },
  });
  const goldThread = await thread('gold-comment', {
    taskId: gold.id,
    assignmentId: null,
    clientSeesAt: new Date(),
  });

  const audit = (name: string, scope: object, more: object = {}) =>
    prisma.qualityAudit.create({
      data: {
        projectId: project.id,
        name,
        scope: {
          batchId: null,
          annotatorId: null,
          reviewerId: null,
          from: null,
          to: null,
          ...scope,
        },
        schema: project.schema as Prisma.InputJsonValue,
        seed: 'internal-seed',
        population: 4,
        requestedSize: 1,
        requestKey: name,
        createdById: pm.id,
        createdByName: pm.name,
        closedAt: new Date(),
        closedByName: pm.name,
        clientSeesAt: new Date(),
        items: {
          create: {
            position: 1,
            assignmentId: work[0].id,
            answer: { labels: ['positive'] },
            reviewStatus: 'APPROVED',
            reviewerId: rita.id,
            verdict: 'WRONG',
            findings: [{ category: 'wrong_label', severity: 'MAJOR', note: 'internal-finding' }],
            auditedById: pm.id,
            auditedAt: new Date(),
          },
        },
        ...more,
      },
      include: { items: true },
    });
  const shared = await audit('internal-audit-name', {});
  // shared by hand in the database: the page still has to leave it out
  await audit('about one person', { annotatorId: ann.id, annotatorName: ann.name });

  const verdict = await prisma.clientVerdict.create({
    data: {
      projectId: project.id,
      batchId,
      round: 1,
      decision: 'SENT_BACK',
      comment: 'Please look again.',
      tasks: 1,
      decidedById: client.id,
    },
  });
  await prisma.batch.update({
    where: { id: batchId },
    data: { clientRound: 1, clientDecision: 'SENT_BACK' },
  });
  await prisma.clientReturn.create({
    data: {
      projectId: project.id,
      batchId,
      taskId: work[0].taskId,
      verdictId: verdict.id,
      note: 'Not positive.',
      resolvedAt: new Date(),
      resolvedById: rita.id,
      outcome: 'KEPT',
      reply: 'Annika Zwart and I agree that it is.',
    },
  });
  const open = await prisma.clientReturn.create({
    data: { projectId: project.id, batchId, taskId: tasks[1].id, verdictId: verdict.id },
  });

  const webhook = await prisma.webhook.create({
    data: { projectId: project.id, url: 'https://internal-hook.test/', secret: 'x', events: [] },
  });
  const automation = await prisma.automation.create({
    data: {
      projectId: project.id,
      name: 'internal-rule',
      trigger: 'batch_done',
      actions: [],
      requestKey: 'rule',
      createdByName: pm.name,
    },
  });
  const schedule = await prisma.exportSchedule.create({
    data: {
      projectId: project.id,
      name: 'internal-export',
      settings: {
        format: 'jsonl',
        content: 'complete',
        query: '',
        annotators: 'pseudonym',
        versions: false,
      },
      days: 'every',
      keepDays: 30,
      requestKey: 'export',
      createdByName: pm.name,
      runs: {
        create: {
          projectId: project.id,
          eventKey: 'hand:1',
          cause: 'hand',
          causeName: pm.name,
          settings: {},
          key: `exports/${project.id}/internal/internal-file.jsonl`,
          state: 'DONE',
          bytes: 10,
          tasks: 1,
        },
      },
    },
    include: { runs: true },
  });
  const dispute = await prisma.dispute.create({
    data: {
      assignmentId: work[0].id,
      reviewId: work[0].reviewId,
      openedById: ann.id,
      reason: 'internal-reason',
      answer: { labels: ['positive'] },
    },
  });
  const template = await prisma.projectTemplate.create({
    data: {
      orgId: org.id,
      name: 'internal-template',
      kind: 'TEXT_CLASSIFICATION',
      setup: {},
      createdById: pm.id,
    },
  });
  const payRun = await prisma.payRun.create({
    data: {
      orgId: org.id,
      periodStart: new Date('2026-09-01'),
      periodEnd: new Date('2026-10-01'),
      closedById: pm.id,
      closedByName: pm.name,
      totalCents: 7313,
    },
  });
  // what a model said about the task the client may see
  const modelRun = await prisma.modelRun.create({
    data: {
      projectId: project.id,
      name: 'Model run nobody may see',
      scope: 'PROJECT',
      state: 'READY',
      fileName: 'answers.jsonl',
      requestKey: 'model-run-1',
      createdById: pm.id,
      createdByName: pm.name,
    },
  });
  // with its answer and the reason, which are for the people who learn from it
  const practice = await prisma.practiceTask.create({
    data: {
      projectId: project.id,
      position: 1,
      data: { text: 'practice nobody outside may see' },
      answer: { labels: ['positive'] },
      explanation: 'An explanation nobody outside may see',
    },
  });
  // from a time before they were a client
  await prisma.notification.create({
    data: {
      userId: client.id,
      orgId: org.id,
      projectId: project.id,
      kind: 'review.sent_back',
      link: '/my-work',
      detail: { actorName: 'Ritva Yrjo', projectName: 'Reviews' },
    },
  });
  await prisma.notification.create({
    data: {
      userId: client.id,
      orgId: org.id,
      projectId: project.id,
      kind: 'client.batch_ready',
      link: `/client/projects/${project.id}/batches/${batchId}`,
      detail: { projectName: 'Reviews', batchName: 'batch' },
    },
  });

  return {
    org,
    project,
    batchId,
    tasks,
    gold,
    work,
    ann,
    ben,
    rita,
    pm,
    client,
    opened,
    closed,
    goldThread,
    shared,
    returned: open,
    cookie: await cookieFor(client, org.id),
    /** a value for every parameter there is in a path */
    params: {
      projectId: project.id,
      batchId,
      taskId: work[0].taskId,
      assignmentId: work[0].id,
      threadId: opened.id,
      auditId: shared.id,
      itemId: shared.items[0].id,
      returnId: open.id,
      webhookId: webhook.id,
      automationId: automation.id,
      scheduleId: schedule.id,
      exportRunId: schedule.runs[0].id,
      disputeId: dispute.id,
      templateId: template.id,
      runId: payRun.id,
      modelRunId: modelRun.id,
      userId: ann.id,
      number: '1',
      sealed: 'none',
      uploadId: 'none',
      practiceId: practice.id,
      '*': 'nowhere',
    } as Record<string, string>,
  };
}

export type ClientWorld = Awaited<ReturnType<typeof clientWorld>>;

/** The signed-in person as the models get them. */
export async function signedIn(orgId: string, userId: string): Promise<CurrentUser> {
  const membership = await prisma.membership.findUniqueOrThrow({
    where: { orgId_userId: { orgId, userId } },
    include: { user: true },
  });
  const { user } = membership;
  return {
    user: { id: user.id, name: user.name, email: user.email },
    membership: { id: membership.id, orgId, role: membership.role },
  } as unknown as CurrentUser;
}
