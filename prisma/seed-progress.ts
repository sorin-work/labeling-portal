/**
 * A demo project in the middle of its run: four weeks of steady work by three
 * annotators, none of it on weekends, with a due date and a budget. It is what
 * the Progress tab has to show on first start.
 */
import { randomUUID } from 'node:crypto';

import type { Prisma, PrismaClient, ReviewStatus } from '@prisma/client';

import { consensus } from '../app/domain/consensus';
import type { TaskSchema } from '../app/domain/task-schema';

const DAY = 24 * 3600_000;
const TASKS = 700;
const RATE_CENTS = 10;
const LABELS = ['billing', 'delivery', 'account', 'something else'];

const SCHEMA = {
  kind: 'text_classification',
  textField: 'text',
  labels: LABELS,
  multiple: false,
} satisfies TaskSchema;

const INSTRUCTIONS = `# Support ticket topics

Say what each ticket is about, going by what the customer wants and not by the words they use.

- **billing**: charges, refunds, invoices
- **delivery**: where an order is, damage on the way
- **account**: signing in, changing details
- **something else**: anything that fits none of these
`;

const TICKETS: Array<[string, string]> = [
  ['I was charged twice for order {n}. Please refund one of them.', 'billing'],
  ['Order {n} was due on Tuesday and has not arrived.', 'delivery'],
  ['I cannot sign in since I changed my phone. My customer number is {n}.', 'account'],
  ['Do you sell gift cards? I would like to buy {n} of them for my team.', 'something else'],
  ['The invoice for order {n} has the wrong company name on it.', 'billing'],
  ['Parcel {n} came with a broken corner and one part is missing.', 'delivery'],
  ['Please change the email address on account {n}.', 'account'],
];

// numbers of its own, so that this file changes nothing in the other seed data
let seed = 7;
function rand(): number {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
}

const isWeekend = (date: Date) => date.getUTCDay() === 0 || date.getUTCDay() === 6;

export async function seedProgressProject(
  prisma: PrismaClient,
  orgId: string,
  people: { reviewer: string; annotators: string[] },
) {
  const now = new Date();
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const project = await prisma.project.create({
    data: {
      orgId,
      name: 'Support ticket topics',
      description: 'Sort customer tickets by what they are about.',
      instructions: INSTRUCTIONS,
      kind: 'TEXT_CLASSIFICATION',
      schema: SCHEMA,
      status: 'ACTIVE',
      overlap: 2,
      timeLimitMinutes: 10,
      payMode: 'PER_TASK',
      rateCents: RATE_CENTS,
      dueDate: new Date(midnight + 16 * DAY),
      budgetCents: 14_500,
      createdAt: new Date(midnight - 29 * DAY),
      members: {
        create: [people.reviewer, ...people.annotators].map((userId) => ({ userId })),
      },
    },
  });
  const batch = await prisma.batch.create({
    data: { projectId: project.id, name: 'Tickets of the autumn', format: 'CSV' },
  });
  const tasks = Array.from({ length: TASKS }, (_, i) => {
    const [text, label] = TICKETS[i % TICKETS.length];
    return {
      id: randomUUID(),
      position: i + 1,
      text: text.replace('{n}', String(4100 + i)),
      label,
      isGold: i % 25 === 12,
    };
  });
  await prisma.task.createMany({
    data: tasks.map((task) => ({
      id: task.id,
      projectId: project.id,
      batchId: batch.id,
      externalId: `ticket-${task.position}`,
      position: task.position,
      data: { id: `ticket-${task.position}`, text: task.text },
      isGold: task.isGold,
      goldAnswer: task.isGold ? { labels: [task.label] } : undefined,
    })),
  });

  const assignments: Prisma.AssignmentCreateManyInput[] = [];
  const reviews: Prisma.ReviewCreateManyInput[] = [];
  const accepted = new Map<string, { labels: string[]; at: Date[] }>();
  // two of the three annotators share each task and everyone gets the gold
  // ones; each works through theirs in order
  const queues = people.annotators.map((_, who) =>
    tasks.filter((task, i) => task.isGold || i % 3 === who || (i + 1) % 3 === who),
  );
  for (let ago = 28; ago >= 1; ago--) {
    const day = midnight - ago * DAY;
    if (isWeekend(new Date(day))) continue;
    for (const [who, userId] of people.annotators.entries()) {
      const answers = [16, 13, 11][who] + Math.floor(rand() * 7);
      const seconds = [28, 36, 47][who];
      let at = day + (8 + who) * 3600_000;
      for (const task of queues[who].splice(0, answers)) {
        const active = Math.round(seconds * (0.6 + rand() * 0.9));
        at += active * 1000 + Math.floor(rand() * 20 * 60_000);
        const submittedAt = new Date(at);
        const label = rand() < 0.93 ? task.label : LABELS[Math.floor(rand() * LABELS.length)];
        const id = randomUUID();
        // reviewed on the next day or two that somebody works; newer work waits
        let reviewAt = new Date(at + (16 + rand() * 24) * 3600_000);
        while (isWeekend(reviewAt)) reviewAt = new Date(reviewAt.getTime() + DAY);
        const reviewed = !task.isGold && reviewAt < now;
        const sentBack = reviewed && label !== task.label && rand() < 0.5;
        const reviewStatus: ReviewStatus = task.isGold
          ? 'NOT_REQUIRED'
          : !reviewed
            ? 'PENDING'
            : sentBack
              ? 'SENT_BACK'
              : 'APPROVED';
        assignments.push({
          id,
          projectId: project.id,
          taskId: task.id,
          userId,
          status: 'SUBMITTED',
          claimedAt: new Date(at - active * 1000 - 5000),
          expiresAt: new Date(at + 10 * 60_000),
          submittedAt,
          rateCents: RATE_CENTS,
          payMode: 'PER_TASK',
          payableAt: task.isGold ? submittedAt : reviewStatus === 'APPROVED' ? reviewAt : null,
          activeSeconds: active,
          answer: { labels: [label] },
          reviewStatus,
          reviewedAt: reviewed ? reviewAt : null,
          goldScore: task.isGold ? Number(label === task.label) : null,
        });
        if (!reviewed) continue;
        reviews.push({
          assignmentId: id,
          reviewerId: people.reviewer,
          decision: sentBack ? 'SEND_BACK' : 'APPROVE',
          qaScore: sentBack ? 2 : 4 + Math.round(rand()),
          feedback: sentBack ? 'Look at what the customer asks for, not at the words.' : '',
          createdAt: reviewAt,
        });
        if (sentBack) continue;
        const done = accepted.get(task.id) ?? { labels: [], at: [] };
        accepted.set(task.id, { labels: [...done.labels, label], at: [...done.at, reviewAt] });
      }
    }
  }
  await prisma.assignment.createMany({ data: assignments });
  await prisma.review.createMany({ data: reviews });
  await prisma.$transaction(
    [...accepted].flatMap(([taskId, { labels, at }]) => {
      if (labels.length < 2) return [];
      const merged = consensus(
        SCHEMA,
        labels.map((label) => ({ labels: [label] })),
      );
      return prisma.task.update({
        where: { id: taskId },
        data: {
          status: 'COMPLETE',
          completedAt: new Date(Math.max(...at.map(Number))),
          consensus: (merged.answer ?? undefined) as Prisma.InputJsonValue | undefined,
          agreement: merged.agreement,
        },
      });
    }),
  );
}
