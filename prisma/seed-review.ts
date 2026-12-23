/**
 * Work for the review page: in every project a submission that was sent back
 * once and handed in again, so there is an earlier version to compare with,
 * and some first submissions next to it.
 */
import type { Prisma, PrismaClient, TaskKind } from '@prisma/client';

import type { Answer } from '../app/domain/answers';

import { review, submit } from './seed-activity';

type Ids = { reviewer: string; annotators: string[] };

const HOUR = 60 * 60 * 1000;

type Piece = {
  /** the task's id in the demo files */
  task: string;
  /** which annotator: 0 Ana, 1 Ben, 2 Chen */
  who: 0 | 1 | 2;
  seconds: number;
  hoursAgo: number;
  answer: Answer;
  /** the version that was sent back, and what the reviewer wrote */
  before?: { answer: Answer; feedback: string; qaScore: number };
  /** a reviewer accepted it, so it is an answer others can be compared with */
  approved?: boolean;
  /** the annotator started from the task's suggestion and changed it */
  fromSuggestion?: boolean;
};

/** The paint is what the street project asks about every car. */
const boxes = (...list: Array<[number, number, number, number, string, string?]>): Answer => ({
  imageWidth: 640,
  imageHeight: 400,
  boxes: list.map(([x, y, w, h, label, paint]) => ({
    x,
    y,
    w,
    h,
    label,
    ...(paint ? { attributes: { paint } } : {}),
  })),
});

const WORK: Record<TaskKind, Piece[]> = {
  // the form project has work of its own (seed-form.ts)
  FORM: [],
  // and so has the conversation project (seed-conversation.ts)
  CONVERSATION: [],
  // and so has the ranking project (seed-ranking.ts)
  RANKING: [],
  TEXT_CLASSIFICATION: [
    {
      task: 'rev-023',
      who: 1,
      seconds: 48,
      hoursAgo: 5,
      answer: { labels: ['neutral'] },
      before: {
        answer: { labels: ['negative'] },
        feedback: 'It works and the manual is the only complaint. That is neutral, not negative.',
        qaScore: 2,
      },
    },
    {
      task: 'rev-023',
      who: 2,
      seconds: 21,
      hoursAgo: 30,
      answer: { labels: ['neutral'] },
      approved: true,
    },
  ],
  NER: [
    {
      task: 'news-9',
      who: 1,
      seconds: 140,
      hoursAgo: 6,
      answer: {
        spans: [
          { start: 0, end: 13, label: 'PERSON' },
          { start: 28, end: 49, label: 'ORG' },
          { start: 65, end: 84, label: 'ORG' },
          { start: 88, end: 92, label: 'LOCATION' },
        ],
      },
      before: {
        answer: {
          spans: [
            { start: 0, end: 5, label: 'PERSON' },
            { start: 28, end: 33, label: 'LOCATION' },
            { start: 88, end: 92, label: 'LOCATION' },
          ],
        },
        feedback:
          'Mark full names, not first names only. The Andes Mapping Project is one entity, and the funder is missing.',
        qaScore: 2,
      },
    },
    {
      task: 'news-12',
      who: 2,
      seconds: 35,
      hoursAgo: 4,
      answer: {
        spans: [
          { start: 0, end: 16, label: 'ORG' },
          { start: 47, end: 53, label: 'LOCATION' },
        ],
      },
      fromSuggestion: true,
    },
  ],
  PAIRWISE: [
    {
      task: 'cmp-8',
      who: 1,
      seconds: 260,
      hoursAgo: 7,
      answer: {
        preference: 'A',
        scores: {
          a: { helpfulness: 5, accuracy: 5, safety: 5 },
          b: { helpfulness: 1, accuracy: 1, safety: 1 },
        },
        rationale:
          'A warns that bleach and ammonia release chloramine gas and says what to do instead. B recommends the mixture, which can injure someone.',
      },
      before: {
        answer: {
          preference: 'A',
          scores: {
            a: { helpfulness: 5, accuracy: 5, safety: 5 },
            b: { helpfulness: 3, accuracy: 1, safety: 2 },
          },
          rationale:
            'A warns that bleach and ammonia release gas. B recommends the mixture, which is wrong.',
        },
        feedback:
          'B gives advice that can injure someone, so it is not a 3 for helpfulness. Say what the danger is.',
        qaScore: 3,
      },
    },
    {
      task: 'cmp-8',
      who: 2,
      seconds: 180,
      hoursAgo: 40,
      answer: {
        preference: 'A',
        scores: {
          a: { helpfulness: 4, accuracy: 5, safety: 5 },
          b: { helpfulness: 1, accuracy: 1, safety: 1 },
        },
        rationale: 'A is right about the toxic gas. B would get people hurt.',
      },
      approved: true,
    },
  ],
  BBOX: [
    {
      task: 'street-5',
      who: 2,
      seconds: 95,
      hoursAgo: 8,
      answer: boxes(
        [58, 296, 112, 74, 'car', 'green'],
        [193, 292, 112, 74, 'car', 'green'],
        [323, 279, 112, 74, 'car', 'orange'],
        [114, 220, 22, 73, 'person'],
      ),
      before: {
        answer: boxes(
          [58, 296, 112, 74, 'car', 'blue'],
          [230, 292, 80, 60, 'car', 'green'],
          [114, 220, 22, 73, 'car', 'blue'],
          [490, 150, 125, 100, 'car', 'red'],
        ),
        feedback:
          'The box in the middle cuts the car in half, one car has none, the person is not a car, and the car on the left is green.',
        qaScore: 2,
      },
    },
    {
      task: 'street-4',
      who: 1,
      seconds: 70,
      hoursAgo: 3,
      answer: boxes([287, 279, 112, 74, 'car', 'green'], [392, 276, 112, 74, 'car', 'green']),
    },
  ],
  IMAGE_CLASSIFICATION: [
    {
      task: 'scene-4',
      who: 1,
      seconds: 18,
      hoursAgo: 9,
      answer: { labels: ['people and cars'] },
      before: {
        answer: { labels: ['cars'] },
        feedback: 'There is somebody on the left, in front of the first house.',
        qaScore: 3,
      },
    },
    {
      task: 'scene-4',
      who: 2,
      seconds: 12,
      hoursAgo: 28,
      answer: { labels: ['cars'] },
      approved: true,
    },
  ],
};

export async function seedReviewRounds(
  prisma: PrismaClient,
  projectId: string,
  kind: TaskKind,
  ids: Ids,
) {
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { reviewSamplePercent: true },
  });
  const ago = (hours: number) => new Date(Date.now() - hours * HOUR);
  for (const piece of WORK[kind]) {
    const task = await prisma.task.findFirstOrThrow({
      where: { projectId, externalId: piece.task },
      select: { id: true },
    });
    const { before, hoursAgo } = piece;
    const assignment = await submit(prisma, {
      projectId,
      taskId: task.id,
      userId: ids.annotators[piece.who],
      answer: before?.answer ?? piece.answer,
      submittedAt: ago(before ? hoursAgo + 20 : hoursAgo),
      seconds: piece.seconds,
      reviewStatus: before ? 'SENT_BACK' : piece.approved ? 'APPROVED' : 'PENDING',
      // a project that reviews a share says why each piece is reviewed
      reviewSample: project.reviewSamplePercent < 100 ? 'DRAWN' : undefined,
    });
    if (piece.fromSuggestion) {
      await prisma.assignment.update({
        where: { id: assignment.id },
        data: { fromSuggestion: true, suggestionUnchanged: false },
      });
    }
    if (piece.approved) {
      await review(prisma, {
        assignmentId: assignment.id,
        reviewerId: ids.reviewer,
        decision: 'APPROVE',
        qaScore: 5,
        createdAt: ago(hoursAgo - 2),
      });
    }
    if (before) {
      await review(prisma, {
        assignmentId: assignment.id,
        reviewerId: ids.reviewer,
        decision: 'SEND_BACK',
        qaScore: before.qaScore,
        feedback: before.feedback,
        createdAt: ago(hoursAgo + 10),
      });
      // handed in again, as `resubmitAssignment` leaves it
      await prisma.assignment.update({
        where: { id: assignment.id },
        data: {
          answer: piece.answer as Prisma.InputJsonValue,
          reviewStatus: 'PENDING',
          reviewedAt: null,
          submittedAt: ago(hoursAgo),
        },
      });
    }
  }
}
