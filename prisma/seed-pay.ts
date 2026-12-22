/**
 * Pay besides work, for the demo: the project with two review stages pays its
 * reviewer for each decision, and an admin made two lines, a bonus and a
 * correction. Both are under the amount from which a second admin is needed,
 * since the demo has one admin.
 */
import type { PrismaClient } from '@prisma/client';

const REVIEW_RATE_CENTS = 5;

export async function seedPay(
  prisma: PrismaClient,
  orgId: string,
  people: { admin: string; reviewer: string; annotators: string[] },
): Promise<void> {
  const project = await prisma.project.findFirstOrThrow({
    where: { orgId, reviewStages: { not: { equals: null } } },
    select: { id: true, name: true },
  });
  const tickets = await prisma.project.findFirstOrThrow({
    where: { orgId, name: 'Support ticket topics' },
    select: { id: true, name: true },
  });
  await prisma.project.update({
    where: { id: project.id },
    data: { reviewRateCents: REVIEW_RATE_CENTS },
  });
  const decisions = await prisma.review.findMany({
    where: { reviewerId: people.reviewer, assignment: { projectId: project.id } },
    select: { id: true, createdAt: true },
  });
  await prisma.reviewPay.createMany({
    data: decisions.map((review) => ({
      reviewId: review.id,
      projectId: project.id,
      userId: people.reviewer,
      rateCents: REVIEW_RATE_CENTS,
      payableAt: review.createdAt,
    })),
  });

  const users = await prisma.user.findMany({
    where: { id: { in: [people.admin, ...people.annotators] } },
    select: { id: true, name: true, email: true },
  });
  const user = (id: string) => users.find((u) => u.id === id)!;
  const now = new Date();
  const lines = [
    {
      of: people.annotators[1],
      amountCents: 1500,
      reason: 'Helped two new people through their first tasks',
      project: null,
    },
    {
      of: people.annotators[2],
      amountCents: -100,
      reason: 'Ten tickets were imported twice, and labeled and paid twice',
      project: tickets,
    },
  ];
  await prisma.payLine.createMany({
    data: lines.map((line, i) => ({
      orgId,
      userId: line.of,
      userName: user(line.of).name,
      userEmail: user(line.of).email,
      amountCents: line.amountCents,
      reason: line.reason,
      projectId: line.project?.id,
      projectName: line.project?.name,
      day: now,
      requestKey: `seed:${i}`,
      madeById: people.admin,
      madeByName: user(people.admin).name,
      createdAt: now,
      state: 'COUNTS' as const,
      payableAt: now,
    })),
  });
}
