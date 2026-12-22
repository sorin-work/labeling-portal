/**
 * Two quality audits of the sentiment project: a finished one, and an open one
 * the reviewer was asked to work on. The demo reviewer decided on nearly all
 * of the work, so nearly all of the open one is for the managers, which shows
 * the rule that nobody audits work they had a hand in.
 */
import type { Prisma, PrismaClient } from '@prisma/client';

import { finalAnswer } from '../app/domain/outcome';
import { drawSample, type Finding } from '../app/domain/quality-audit';

type Person = { id: string; name: string };

const DAY = 24 * 60 * 60 * 1000;
const SENTIMENT = ['positive', 'neutral', 'negative'];

export async function seedQualityAudits(
  prisma: PrismaClient,
  projectId: string,
  people: { admin: Person; manager: Person; reviewer: Person },
) {
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });

  const draw = async (input: {
    name: string;
    size: number;
    drawnAt: Date;
    by: Person;
    closedAt?: Date;
    /** how many of the items are audited, and by whom */
    audited: number;
    auditor: Person;
  }) => {
    const pool = await prisma.assignment.findMany({
      where: {
        projectId,
        status: 'SUBMITTED',
        reviewStatus: { in: ['APPROVED', 'FIXED', 'NOT_REQUIRED'] },
        payableAt: { lt: input.drawnAt },
        task: { isGold: false, isQualification: false },
      },
      include: { reviews: true, task: { select: { position: true } } },
    });
    if (pool.length === 0) return null;
    const byId = new Map(pool.map((a) => [a.id, a]));
    const seed = `demo:${input.name}`;
    const drawn = drawSample([...byId.keys()], input.size, seed);
    return prisma.qualityAudit.create({
      data: {
        projectId,
        name: input.name,
        scope: { batchId: null, annotatorId: null, reviewerId: null, from: null, to: null },
        schema: project.schema as Prisma.InputJsonValue,
        seed,
        population: pool.length,
        requestedSize: input.size,
        requestKey: seed,
        createdById: input.by.id,
        createdByName: input.by.name,
        createdAt: input.drawnAt,
        closedAt: input.closedAt,
        closedByName: input.closedAt ? input.by.name : undefined,
        items: {
          create: drawn.map((assignmentId, i) => {
            const work = byId.get(assignmentId)!;
            const answer = finalAnswer<{ labels: string[] }>(work.answer, work.reviews);
            // what the demo texts are about, see seed-data.ts
            const right = answer.labels[0] === SENTIMENT[(work.task.position - 1) % 3];
            const findings: Finding[] = right
              ? i % 7 === 3
                ? [
                    {
                      category: 'instructions',
                      severity: 'MINOR',
                      note: 'A mixed review; the instructions ask for the main point.',
                    },
                  ]
                : []
              : [
                  {
                    category: 'wrong_choice',
                    severity: 'MAJOR',
                    note: `The review reads as ${SENTIMENT[(work.task.position - 1) % 3]}.`,
                  },
                ];
            return {
              position: i + 1,
              assignmentId,
              answer,
              reviewStatus: work.reviewStatus!,
              submittedAt: work.submittedAt,
              reviewerId: work.reviews[0]?.reviewerId,
              ...(i < input.audited
                ? {
                    verdict: right ? ('RIGHT' as const) : ('WRONG' as const),
                    findings,
                    auditedById: input.auditor.id,
                    auditedAt: new Date(input.drawnAt.getTime() + (i + 1) * 4 * 60_000),
                    revision: 1,
                  }
                : {}),
            };
          }),
        },
      },
    });
  };

  const now = Date.now();
  await draw({
    name: 'First two weeks',
    size: 20,
    drawnAt: new Date(now - 5 * DAY),
    by: people.manager,
    closedAt: new Date(now - 4 * DAY),
    audited: 20,
    auditor: people.manager,
  });
  const open = await draw({
    name: 'Before the delivery',
    size: 24,
    drawnAt: new Date(now - DAY),
    by: people.manager,
    audited: 6,
    auditor: people.admin,
  });
  if (open) {
    await prisma.qualityAuditor.create({ data: { auditId: open.id, userId: people.reviewer.id } });
  }
}
