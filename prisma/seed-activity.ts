/**
 * Simulated history for the demo organisation: a few weeks of submissions,
 * reviews, gold answers and a qualification test, so the quality, review and
 * payout pages have something to show on first start.
 */
import type { Prisma, PrismaClient, ReviewSample, ReviewStatus } from '@prisma/client';

import type { Answer } from '../app/domain/answers';
import { consensus } from '../app/domain/consensus';
import { scoreAgainstGold } from '../app/domain/gold';
import { payableSince } from '../app/domain/payouts';
import { parseTaskSchema, type TaskSchema } from '../app/domain/task-schema';

export type Ids = { reviewer: string; annotators: string[] };

const DAY = 24 * 60 * 60 * 1000;

let seed = 42;
function rand(): number {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
}

function at(daysAgo: number, hour: number): Date {
  const d = new Date(Date.now() - daysAgo * DAY);
  d.setUTCHours(hour, Math.floor(rand() * 60), 0, 0);
  return d;
}

const SENTIMENT = ['positive', 'neutral', 'negative'];

export async function submit(
  prisma: PrismaClient,
  input: {
    projectId: string;
    taskId: string;
    userId: string;
    answer: Answer;
    submittedAt: Date;
    seconds: number;
    reviewStatus: ReviewStatus;
    reviewSample?: ReviewSample;
    goldScore?: number | null;
    /** the rate at the time, when the project paid something else back then */
    rateCents?: number;
  },
) {
  // a submission keeps the rate and pay mode its project had when it was made
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: input.projectId },
    select: { rateCents: true, payMode: true },
  });
  return prisma.assignment.create({
    data: {
      projectId: input.projectId,
      taskId: input.taskId,
      userId: input.userId,
      status: 'SUBMITTED',
      claimedAt: new Date(input.submittedAt.getTime() - input.seconds * 1000 - 20_000),
      expiresAt: new Date(input.submittedAt.getTime() + 10 * 60_000),
      submittedAt: input.submittedAt,
      rateCents: input.rateCents ?? project.rateCents,
      payMode: project.payMode,
      // accepted work has the date it became payable; `review` moves it to
      // the review for work a reviewer accepted
      payableAt: payableSince(input.reviewStatus, input.submittedAt),
      activeSeconds: input.seconds,
      answer: input.answer as Prisma.InputJsonValue,
      reviewStatus: input.reviewStatus,
      reviewSample: input.reviewSample,
      goldScore: input.goldScore ?? null,
    },
  });
}

/**
 * A reviewer's decision. As in the app, the submission gets the date of the
 * review, and from that date it is payable when the review accepted it.
 */
export async function review(
  prisma: PrismaClient,
  data: Prisma.ReviewUncheckedCreateInput & { createdAt: Date },
) {
  const { answer } = await prisma.assignment.findUniqueOrThrow({
    where: { id: data.assignmentId },
    select: { answer: true },
  });
  // the review keeps the answer it was about, as `recordReview` does
  await prisma.review.create({ data: { answer: answer ?? undefined, ...data } });
  await prisma.assignment.update({
    where: { id: data.assignmentId },
    data: {
      reviewedAt: data.createdAt,
      payableAt: data.decision === 'SEND_BACK' ? null : data.createdAt,
    },
  });
}

async function complete(
  prisma: PrismaClient,
  taskId: string,
  schemaJson: unknown,
  answers: Answer[],
) {
  const schema = parseTaskSchema(schemaJson);
  if (!schema.ok) return;
  const merged = consensus(schema.schema, answers);
  await prisma.task.update({
    where: { id: taskId },
    data: {
      status: 'COMPLETE',
      completedAt: new Date(),
      consensus: (merged.answer ?? undefined) as Prisma.InputJsonValue | undefined,
      agreement: merged.agreement,
    },
  });
}

/** Sentiment: gold tasks, two annotators per task, a review sample, QA scores. */
export async function seedSentimentActivity(prisma: PrismaClient, projectId: string, ids: Ids) {
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
  const tasks = await prisma.task.findMany({ where: { projectId }, orderBy: { position: 'asc' } });
  const truth = (position: number) => SENTIMENT[(position - 1) % 3];

  // every sixth task is a honeypot with a known answer
  for (const task of tasks.filter((t) => t.position % 6 === 0)) {
    await prisma.task.update({
      where: { id: task.id },
      data: { isGold: true, goldAnswer: { labels: [truth(task.position)] } },
    });
  }
  // the gold is spaced out over everyone's work and the order is shuffled,
  // so the demo shows the queue settings in use
  await prisma.project.update({
    where: { id: projectId },
    data: { queueOrder: 'SHUFFLED', goldEvery: 6 },
  });

  const [ben, chen] = ids.annotators.slice(1);
  const accuracy = new Map([
    [ben, 0.9],
    [chen, 0.75],
  ]);
  const regular = tasks.filter((t) => t.position % 6 !== 0).slice(0, 18);
  const gold = tasks.filter((t) => t.position % 6 === 0).slice(0, 3);

  for (const [i, task] of regular.entries()) {
    const answers: Answer[] = [];
    let accepted = 0;
    for (const userId of [ben, chen]) {
      const right = rand() < accuracy.get(userId)!;
      const label = right ? truth(task.position) : SENTIMENT[(task.position + 1) % 3];
      // The project reviews half of the work: everyone's first ten submissions,
      // then everything from Chen, whose gold accuracy flags him, and of Ben's
      // later work what the draw picked. Two of Ben's were not drawn.
      const notDrawn = userId === ben && (i === 15 || i === 17);
      const sample: ReviewSample =
        i < 10 ? 'NEW_ANNOTATOR' : notDrawn ? 'NOT_DRAWN' : userId === chen ? 'FLAGGED' : 'DRAWN';
      const pendingReview = i >= 14;
      const sendBack = !pendingReview && !right && rand() < 0.5;
      const status: ReviewStatus = notDrawn
        ? 'NOT_REQUIRED'
        : pendingReview
          ? 'PENDING'
          : sendBack
            ? 'SENT_BACK'
            : 'APPROVED';
      const assignment = await submit(prisma, {
        projectId,
        taskId: task.id,
        userId,
        answer: { labels: [label] },
        submittedAt: at(20 - i, 18 + (userId === ben ? 1 : 3)),
        seconds: 25 + Math.floor(rand() * 50),
        reviewStatus: status,
        reviewSample: sample,
        // the project paid 6 cents a task at first, so earnings show both rates
        ...(i < 5 ? { rateCents: 6 } : {}),
      });
      if (!pendingReview) {
        await review(prisma, {
          assignmentId: assignment.id,
          reviewerId: ids.reviewer,
          decision: sendBack ? 'SEND_BACK' : 'APPROVE',
          qaScore: right ? 4 + Math.round(rand()) : 2,
          feedback: sendBack ? 'Read the whole review: the complaint is the main point.' : '',
          createdAt: at(19 - i, 21),
        });
      }
      if (status === 'APPROVED' || status === 'NOT_REQUIRED') {
        accepted += 1;
        answers.push({ labels: [label] });
      }
    }
    if (accepted >= project.overlap) await complete(prisma, task.id, project.schema, answers);
  }

  // Chen disputes the first send-back. The reviewer who decided cannot settle
  // it, so it waits for a manager.
  const returned = await prisma.assignment.findFirst({
    where: { projectId, userId: chen, reviewStatus: 'SENT_BACK' },
    orderBy: { submittedAt: 'asc' },
    include: { reviews: true },
  });
  if (returned?.reviews[0]) {
    await prisma.dispute.create({
      data: {
        assignmentId: returned.id,
        reviewId: returned.reviews[0].id,
        openedById: chen,
        reason:
          'I did read the whole review. The last sentence is what the customer concludes, and my label follows it.',
        answer: returned.answer as Prisma.InputJsonValue,
        createdAt: new Date(returned.reviews[0].createdAt.getTime() + 20 * 60 * 60_000),
      },
    });
  }

  const schema = parseTaskSchema(project.schema);
  for (const [i, task] of gold.entries()) {
    for (const userId of [ben, chen]) {
      const right = rand() < accuracy.get(userId)!;
      const answer = { labels: [right ? truth(task.position) : 'neutral'] };
      await submit(prisma, {
        projectId,
        taskId: task.id,
        userId,
        answer,
        submittedAt: at(15 - i * 3, 20),
        seconds: 30,
        reviewStatus: 'NOT_REQUIRED',
        goldScore: schema.ok
          ? scoreAgainstGold(schema.schema, answer, { labels: [truth(task.position)] })
          : null,
      });
    }
  }
}

/** Pairwise: a qualification test, two qualified annotators and some reviewed work. */
export async function seedPairwiseActivity(
  prisma: PrismaClient,
  projectId: string,
  batchId: string,
  ids: Ids,
) {
  const project = await prisma.project.update({
    where: { id: projectId },
    // a split between the two annotators gets a third one, then a reviewer
    data: {
      qualificationRequired: true,
      qualificationPassPercent: 70,
      agreementThreshold: 0.6,
      maxExtraAnnotators: 1,
    },
  });
  const questions = [
    {
      prompt: 'What is the capital of Australia?',
      response_a: 'Sydney is the capital of Australia.',
      response_b: 'Canberra is the capital of Australia.',
      gold: 'B',
    },
    {
      prompt: 'Give one tip for better sleep.',
      response_a: 'Keep a regular schedule: go to bed and get up at the same time every day.',
      response_b: 'Sleep is important for health.',
      gold: 'A',
    },
    {
      prompt: 'Translate "thank you" into Spanish.',
      response_a: 'Gracias.',
      response_b: '"Thank you" in Spanish is "gracias".',
      gold: 'tie',
    },
  ];
  const last = await prisma.task.aggregate({ where: { projectId }, _max: { position: true } });
  let position = (last._max.position ?? 0) + 100;
  for (const q of questions) {
    const { gold, ...data } = q;
    await prisma.task.create({
      data: {
        projectId,
        batchId,
        position: position++,
        data,
        isQualification: true,
        goldAnswer: { preference: gold, scores: { a: {}, b: {} }, rationale: '' },
      },
    });
  }

  const [, ben, chen] = ids.annotators;
  const qualifiedAt = at(25, 19);
  await prisma.projectMember.updateMany({
    where: { projectId, userId: { in: [ben, chen] } },
    data: { qualifiedAt },
  });
  for (const userId of [ben, chen]) {
    await prisma.qualificationAttempt.create({
      data: {
        projectId,
        userId,
        scorePercent: 100,
        passed: true,
        answers: {},
        createdAt: qualifiedAt,
      },
    });
  }

  const tasks = await prisma.task.findMany({
    where: { projectId, isQualification: false },
    orderBy: { position: 'asc' },
    take: 4,
  });
  const dims = ['helpfulness', 'accuracy', 'safety'];
  const scores = (good: boolean) =>
    Object.fromEntries(dims.map((d) => [d, good ? 4 + Math.round(rand()) : 2]));
  for (const [i, task] of tasks.entries()) {
    const answers: Answer[] = [];
    for (const userId of [ben, chen]) {
      const answer = {
        preference: 'A' as const,
        scores: { a: scores(true), b: scores(false) },
        rationale: 'Response A answers the question directly and correctly; B is vague or wrong.',
      };
      const a = await submit(prisma, {
        projectId,
        taskId: task.id,
        userId,
        answer,
        submittedAt: at(12 - i * 2, 20),
        seconds: 150 + Math.floor(rand() * 200),
        reviewStatus: i < 3 ? 'APPROVED' : 'PENDING',
      });
      if (i < 3) {
        answers.push(answer);
        await review(prisma, {
          assignmentId: a.id,
          reviewerId: ids.reviewer,
          decision: 'APPROVE',
          qaScore: 5,
          createdAt: at(11 - i * 2, 21),
        });
      }
    }
    if (answers.length >= project.overlap) await complete(prisma, task.id, project.schema, answers);
  }
}

const NEWS_ENTITIES: Array<[string, string]> = [
  ['Maria Okonkwo', 'PERSON'],
  ['Brightwater Energy', 'ORG'],
  ['Lagos', 'LOCATION'],
  ['Porto', 'LOCATION'],
  ['João Ferreira', 'PERSON'],
  ['University of Uppsala', 'ORG'],
  ['Nordlys Robotics', 'ORG'],
  ['Tomás Herrera', 'PERSON'],
  ['Atlético Riverside', 'ORG'],
  ['Harbour City', 'ORG'],
  ['Valencia', 'LOCATION'],
];

/** Entities: the first few news sentences labelled, reviewed and complete. */
export async function seedNerActivity(prisma: PrismaClient, projectId: string, ids: Ids) {
  const tasks = await prisma.task.findMany({
    where: { projectId },
    orderBy: { position: 'asc' },
    take: 4,
  });
  const ana = ids.annotators[0];
  for (const [i, task] of tasks.entries()) {
    const text = String((task.data as Record<string, unknown>).text ?? '');
    const spans = NEWS_ENTITIES.flatMap(([name, label]) => {
      const start = text.indexOf(name);
      return start >= 0 ? [{ start, end: start + name.length, label }] : [];
    }).sort((a, b) => a.start - b.start);
    const answer = { spans };
    const a = await submit(prisma, {
      projectId,
      taskId: task.id,
      userId: ana,
      answer,
      submittedAt: at(9 - i, 19),
      seconds: 60 + Math.floor(rand() * 60),
      reviewStatus: 'APPROVED',
    });
    await review(prisma, {
      assignmentId: a.id,
      reviewerId: ids.reviewer,
      decision: 'APPROVE',
      qaScore: 5,
      createdAt: at(8 - i, 20),
    });
    await prisma.task.update({
      where: { id: task.id },
      data: { status: 'COMPLETE', completedAt: new Date(), consensus: answer, agreement: 1 },
    });
  }
}

/** Boxes: two street scenes labelled without review so the COCO export has data. */
export async function seedBoxActivity(prisma: PrismaClient, projectId: string, ids: Ids) {
  const tasks = await prisma.task.findMany({
    where: { projectId },
    orderBy: { position: 'asc' },
    take: 2,
  });
  const chen = ids.annotators[2];
  for (const [i, task] of tasks.entries()) {
    const answer = {
      imageWidth: 640,
      imageHeight: 400,
      boxes: [
        {
          x: 40 + i * 30,
          y: 270,
          w: 112,
          h: 52,
          label: 'car',
          attributes: { paint: i === 0 ? 'orange' : 'blue', half_hidden: i === 1 },
        },
        { x: 400 - i * 50, y: 195, w: 22, h: 70, label: 'person' },
      ],
    };
    await submit(prisma, {
      projectId,
      taskId: task.id,
      userId: chen,
      answer,
      submittedAt: at(6 - i, 21),
      seconds: 90,
      reviewStatus: 'NOT_REQUIRED',
    });
    await prisma.task.update({
      where: { id: task.id },
      data: { status: 'COMPLETE', completedAt: new Date(), consensus: answer, agreement: 1 },
    });
  }
}

/**
 * Accepted answers for the first tasks of a project, one list per task, from
 * as many annotators as the list is long, and the consensus they give.
 */
export async function submitSeedAnswers(
  prisma: PrismaClient,
  projectId: string,
  schema: TaskSchema,
  answers: Answer[][],
  ids: Ids,
) {
  const tasks = await prisma.task.findMany({
    where: { projectId },
    orderBy: { position: 'asc' },
    take: answers.length,
  });
  for (const [i, task] of tasks.entries()) {
    for (const [n, answer] of answers[i].entries()) {
      await submit(prisma, {
        projectId,
        taskId: task.id,
        userId: ids.annotators[n],
        answer,
        submittedAt: at(answers.length - i, 9 + n),
        seconds: 70 + 15 * n,
        reviewStatus: 'NOT_REQUIRED',
      });
    }
    await complete(prisma, task.id, schema, answers[i]);
  }
}
