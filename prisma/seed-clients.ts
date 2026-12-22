/**
 * A demo project somebody else ordered: a client follows it and decides on
 * its batches. One batch is accepted, one is with the reviewers again, one
 * waits for the client and one is still being labeled. A question is open to
 * the client, and the result of a quality audit too.
 */
import type { Prisma, PrismaClient } from '@prisma/client';

import type { TaskSchema } from '../app/domain/task-schema';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const RATE_CENTS = 6;

const SCHEMA = {
  kind: 'text_classification',
  textField: 'message',
  labels: ['booking', 'payment', 'luggage', 'complaint'],
  multiple: false,
} satisfies TaskSchema;

type Label = (typeof SCHEMA.labels)[number];
/** a message and what the two annotators said about it */
type Row = [message: string, first?: Label, second?: Label];

const BATCHES: Array<{ name: string; rows: Row[] }> = [
  {
    name: 'Messages of September',
    rows: [
      ['Can I move my trip from Friday to Sunday?', 'booking', 'booking'],
      ['You took the money for my ticket twice.', 'payment', 'payment'],
      ['My blue suitcase did not arrive in Lisbon.', 'luggage', 'luggage'],
      ['The train was two hours late and nobody told us why.', 'complaint', 'complaint'],
    ],
  },
  {
    name: 'Messages of October',
    rows: [
      ['How many bags may I bring?', 'luggage', 'luggage'],
      [
        'I paid for a seat at the window and got none. I want my money back.',
        'payment',
        'complaint',
      ],
      ['Please book a wheelchair space for my mother.', 'booking', 'booking'],
      ['The toilets were closed for the whole ride.', 'complaint', 'complaint'],
    ],
  },
  {
    name: 'Messages of November',
    rows: [
      ['Is there a discount for groups of ten?', 'booking', 'payment'],
      ['My card was refused but the money is gone.', 'payment', 'payment'],
      ['A stroller was damaged on the way.', 'luggage', 'luggage'],
      ['I would like to cancel both tickets.', 'booking', 'booking'],
      ['Your driver was rude to an old man.', 'complaint', 'complaint'],
    ],
  },
  {
    name: 'Messages of December',
    rows: [
      ['Where do I get an invoice for my company?', 'payment', 'payment'],
      ['Can a dog travel without a cage?', 'luggage', 'luggage'],
      ['The night bus never came.'],
      ['I typed the wrong date of birth.'],
      ['Somebody else took my backpack.'],
      ['Do I pay for a baby?'],
    ],
  },
];

export async function seedClients(
  prisma: PrismaClient,
  orgId: string,
  people: { client: string; manager: string; reviewer: string; annotators: string[] },
) {
  const [ana, ben] = people.annotators;
  const project = await prisma.project.create({
    data: {
      orgId,
      name: 'Travel support messages',
      description:
        'What travellers write to the support desk of a client. The client follows along.',
      instructions:
        '# Travel support messages\n\nWhat does the traveller want something done about? One label, for the main request.\n',
      kind: 'TEXT_CLASSIFICATION',
      schema: SCHEMA,
      status: 'ACTIVE',
      overlap: 2,
      timeLimitMinutes: 10,
      payMode: 'PER_TASK',
      rateCents: RATE_CENTS,
      clientsMayExport: true,
      members: {
        create: [people.reviewer, ...people.annotators].map((userId) => ({ userId })),
      },
      clients: { create: { userId: people.client } },
    },
  });

  const start = Date.now() - 20 * DAY;
  const made: Array<{ id: string; tasks: Array<{ id: string; work: string[] }> }> = [];
  let position = 0;
  for (const [b, { name, rows }] of BATCHES.entries()) {
    const importedAt = new Date(start + b * 4 * DAY);
    const batch = await prisma.batch.create({
      data: { projectId: project.id, name, format: 'CSV', createdAt: importedAt },
    });
    const tasks = [];
    for (const [i, [message, first, second]] of rows.entries()) {
      position += 1;
      const submittedAt = new Date(importedAt.getTime() + (i + 2) * HOUR);
      const reviewedAt = new Date(submittedAt.getTime() + 20 * HOUR);
      const externalId = `message-${String(position).padStart(3, '0')}`;
      const answers = [first, second].flatMap((label) => (label ? [{ labels: [label] }] : []));
      const task = await prisma.task.create({
        data: {
          projectId: project.id,
          batchId: batch.id,
          externalId,
          position,
          data: { id: externalId, message },
          ...(first
            ? {
                status: 'COMPLETE',
                completedAt: reviewedAt,
                consensus: first === second ? { labels: [first] } : undefined,
                agreement: first === second ? 1 : 0.5,
              }
            : {}),
          assignments: {
            create: answers.map((answer, n) => ({
              projectId: project.id,
              userId: n === 0 ? ana : ben,
              status: 'SUBMITTED',
              claimedAt: new Date(submittedAt.getTime() - 60_000),
              expiresAt: new Date(submittedAt.getTime() + 9 * 60_000),
              submittedAt,
              activeSeconds: 18 + ((position * 5 + n) % 25),
              rateCents: RATE_CENTS,
              payMode: 'PER_TASK',
              answer,
              reviewStatus: 'APPROVED',
              reviewedAt,
              payableAt: reviewedAt,
              reviews: {
                create: {
                  reviewerId: people.reviewer,
                  decision: 'APPROVE',
                  qaScore: 4,
                  answer,
                  createdAt: reviewedAt,
                },
              },
            })),
          },
        },
        include: { assignments: { select: { id: true } } },
      });
      tasks.push({ id: task.id, work: task.assignments.map((a) => a.id) });
    }
    made.push({ id: batch.id, tasks });
  }
  const [september, october, november] = made;
  const decided = (days: number) => new Date(start + days * DAY);

  await prisma.clientVerdict.create({
    data: {
      projectId: project.id,
      batchId: september.id,
      round: 1,
      decision: 'ACCEPTED',
      comment: 'All good, thank you.',
      tasks: september.tasks.length,
      decidedById: people.client,
      createdAt: decided(3),
    },
  });
  await prisma.batch.update({
    where: { id: september.id },
    data: { clientRound: 1, clientDecision: 'ACCEPTED' },
  });

  const sentBack = await prisma.clientVerdict.create({
    data: {
      projectId: project.id,
      batchId: october.id,
      round: 1,
      decision: 'SENT_BACK',
      comment: 'Two of these do not match how our desk sorts them. Please have another look.',
      tasks: 2,
      decidedById: people.client,
      createdAt: decided(8),
    },
  });
  await prisma.batch.update({
    where: { id: october.id },
    data: { clientRound: 1, clientDecision: 'SENT_BACK' },
  });
  const returned = (task: { id: string }, note: string) => ({
    projectId: project.id,
    batchId: october.id,
    taskId: task.id,
    markedById: people.client,
    note,
    verdictId: sentBack.id,
    createdAt: decided(8),
  });
  await prisma.clientReturn.create({
    data: {
      ...returned(october.tasks[0], 'Questions before the trip are bookings for us.'),
      resolvedAt: decided(9),
      resolvedById: people.reviewer,
      outcome: 'KEPT',
      reply: 'The guideline puts everything about bags under luggage, also before the trip.',
    },
  });
  await prisma.clientReturn.create({
    data: returned(october.tasks[1], 'The money is what this traveller asks for.'),
  });
  await prisma.clientReturn.create({
    data: {
      projectId: project.id,
      batchId: november.id,
      taskId: november.tasks[3].id,
      markedById: people.client,
      note: 'A cancellation is not a booking.',
    },
  });

  const say = (
    authorId: string,
    body: string,
    days: number,
  ): Prisma.CommentCreateManyThreadInput => ({
    authorId,
    body,
    clientKey: `demo-client-${days}-${authorId}`,
    createdAt: decided(days),
  });
  await prisma.commentThread.create({
    data: {
      projectId: project.id,
      taskId: november.tasks[0].id,
      assignmentId: november.tasks[0].work[0],
      openedById: ana,
      anchor: { on: 'task' },
      createdAt: decided(9),
      lastCommentAt: decided(10),
      clientSeesAt: decided(10),
      comments: {
        createMany: {
          data: [
            say(ana, 'Is a question about a discount a booking or a payment?', 9),
            say(
              people.reviewer,
              'Good question, Ana. The client has to say which desk gets it.',
              10,
            ),
          ],
        },
      },
    },
  });

  await prisma.qualityAudit.create({
    data: {
      projectId: project.id,
      name: 'September, before the invoice',
      scope: {
        batchId: september.id,
        batchName: BATCHES[0].name,
        annotatorId: null,
        reviewerId: null,
        from: null,
        to: null,
      },
      schema: SCHEMA,
      seed: 'demo-clients',
      population: 8,
      requestedSize: 4,
      requestKey: 'demo-clients',
      createdById: people.manager,
      createdByName: 'Priya Natarajan',
      createdAt: decided(2),
      closedAt: decided(3),
      closedByName: 'Priya Natarajan',
      clientSeesAt: decided(3),
      items: {
        create: september.tasks.map((task, i) => ({
          position: i + 1,
          assignmentId: task.work[i % 2],
          answer: { labels: [BATCHES[0].rows[i][1]!] },
          reviewStatus: 'APPROVED',
          reviewerId: people.reviewer,
          verdict: 'RIGHT',
          auditedById: people.manager,
          auditedAt: decided(3),
        })),
      },
    },
  });

  const told = (kind: string, batch: { id: string }, name: string, days: number) => ({
    userId: people.client,
    orgId,
    projectId: project.id,
    kind,
    link: `/client/projects/${project.id}/batches/${batch.id}`,
    detail: { projectName: project.name, batchName: name },
    createdAt: decided(days),
  });
  await prisma.notification.createMany({
    data: [
      { ...told('client.batch_ready', september, BATCHES[0].name, 2), readAt: decided(3) },
      { ...told('client.batch_ready', october, BATCHES[1].name, 6), readAt: decided(8) },
      told('client.batch_ready', november, BATCHES[2].name, 10),
    ],
  });
}
