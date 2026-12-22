/**
 * A demo project without reviews in which one of the three annotators gives
 * nearly always the first label, so that there is a sign of careless work to
 * look at. The sign itself is not written here: the job that finds them is
 * queued, and the app runs it when it starts.
 */
import { randomUUID } from 'node:crypto';

import type { Prisma, PrismaClient } from '@prisma/client';

import { consensus } from '../app/domain/consensus';
import type { TaskSchema } from '../app/domain/task-schema';

const DAY = 24 * 3600_000;
const TASKS = 90;
const LABELS = ['does not fit', 'damaged', 'not as described', 'changed their mind'];

const SCHEMA = {
  kind: 'text_classification',
  textField: 'text',
  labels: LABELS,
  multiple: false,
} satisfies TaskSchema;

const NOTES: Array<[string, string]> = [
  ['Order {n}: the shoes are a size too small, can I swap them?', 'does not fit'],
  ['The glass of the lamp in order {n} was broken when I opened the box.', 'damaged'],
  [
    'It said wool on the page. The label in the jumper from order {n} says acrylic.',
    'not as described',
  ],
  [
    'I bought the same thing for my sister, so I do not need order {n} any more.',
    'changed their mind',
  ],
  ['The zip of the bag from order {n} came off on the first day.', 'damaged'],
  ['The colour in order {n} is nothing like the picture.', 'not as described'],
  ['The sleeves are far too long. Return for order {n}, please.', 'does not fit'],
];

// numbers of its own, so that this file changes nothing in the other seed data
let seed = 66;
function rand(): number {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
}

export async function seedWorkSigns(prisma: PrismaClient, orgId: string, annotators: string[]) {
  const start = Date.now() - 6 * DAY;
  const project = await prisma.project.create({
    data: {
      orgId,
      name: 'Reasons for returns',
      description: 'Why customers send something back, in their own words.',
      instructions: 'Say why the customer returns the order. Take the first reason they give.',
      kind: 'TEXT_CLASSIFICATION',
      schema: SCHEMA,
      status: 'ACTIVE',
      overlap: 3,
      reviewRequired: false,
      timeLimitMinutes: 10,
      payMode: 'PER_TASK',
      rateCents: 6,
      createdAt: new Date(start - DAY),
      members: { create: annotators.map((userId) => ({ userId })) },
    },
  });
  const batch = await prisma.batch.create({
    data: { projectId: project.id, name: 'Returns of last week', format: 'CSV' },
  });
  const tasks: Prisma.TaskCreateManyInput[] = [];
  const assignments: Prisma.AssignmentCreateManyInput[] = [];
  for (let i = 0; i < TASKS; i += 1) {
    const [text, right] = NOTES[i % NOTES.length];
    const id = randomUUID();
    const given = annotators.map((userId, who) => {
      const careless = who === annotators.length - 1 && rand() < 0.93;
      const slip = rand() < 0.06;
      const label = careless ? LABELS[0] : slip ? LABELS[Math.floor(rand() * 4)] : right;
      const seconds = Math.round((careless ? 4 : 14) * (0.7 + rand()));
      const claimedAt = new Date(start + who * DAY + i * 90_000);
      const submittedAt = new Date(claimedAt.getTime() + (seconds + 2) * 1000);
      assignments.push({
        projectId: project.id,
        taskId: id,
        userId,
        status: 'SUBMITTED',
        claimedAt,
        expiresAt: new Date(claimedAt.getTime() + 600_000),
        submittedAt,
        rateCents: 6,
        payMode: 'PER_TASK',
        payableAt: submittedAt,
        activeSeconds: seconds,
        answer: { labels: [label] },
        reviewStatus: 'NOT_REQUIRED',
      });
      return { labels: [label] };
    });
    const merged = consensus(SCHEMA, given);
    tasks.push({
      id,
      projectId: project.id,
      batchId: batch.id,
      externalId: `return-${i + 1}`,
      position: i + 1,
      data: { id: `return-${i + 1}`, text: text.replace('{n}', String(7300 + i)) },
      status: 'COMPLETE',
      completedAt: new Date(start + 3 * DAY),
      consensus: (merged.answer ?? undefined) as Prisma.InputJsonValue | undefined,
      agreement: merged.agreement,
    });
  }
  await prisma.task.createMany({ data: tasks });
  await prisma.assignment.createMany({ data: assignments });
  // WORK_SIGNS_JOB in app/models/work-signs.server.ts
  await prisma.job.create({
    data: {
      kind: 'work-signs',
      payload: { projectId: project.id },
      runAt: new Date(),
      maxAttempts: 3,
    },
  });
}
