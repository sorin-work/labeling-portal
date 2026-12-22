/**
 * Rule checks for the comparison project of the demo, with one submission
 * that waits for review and was handed in over a warning, so the review page
 * and the quality page have something to show.
 */
import type { Prisma, PrismaClient } from '@prisma/client';

import { runChecks, type Check } from '../app/domain/checks';
import type { Answer } from '../app/domain/answers';
import { parseTaskSchema } from '../app/domain/task-schema';

const CHECKS: Check[] = [
  { id: 'demo-time', rule: 'too_fast', severity: 'warning', settings: { seconds: 20 } },
  { id: 'demo-repeat', rule: 'repeated_text', severity: 'block', settings: { percent: 50 } },
  { id: 'demo-last', rule: 'same_as_last', severity: 'warning', settings: { last: 5 } },
  {
    id: 'demo-tie',
    rule: 'needs',
    severity: 'warning',
    settings: { when: 'tie', needs: 'text:rationale', min: 80 },
  },
  {
    id: 'demo-words',
    rule: 'banned_words',
    severity: 'warning',
    settings: { words: ['both are good', 'no comment', 'n/a'] },
  },
];

export async function seedChecks(prisma: PrismaClient, projectId: string) {
  const project = await prisma.project.update({
    where: { id: projectId },
    data: { checks: CHECKS as unknown as Prisma.InputJsonValue },
  });
  const schema = parseTaskSchema(project.schema);
  const waiting = await prisma.assignment.findFirst({
    where: { projectId, status: 'SUBMITTED', reviewStatus: 'PENDING' },
    orderBy: { submittedAt: 'asc' },
  });
  if (!schema.ok || !waiting) return;
  const answer = {
    ...(waiting.answer as object),
    rationale: 'Both are good, but A gets to the point sooner.',
  };
  // what the checks say about it, so the demo shows what the app would
  const findings = runChecks(CHECKS, {
    schema: schema.schema,
    answer: answer as Answer,
    seconds: waiting.activeSeconds,
    timeLimitMinutes: project.timeLimitMinutes,
  }).filter((f) => f.severity === 'warning');
  await prisma.assignment.update({
    where: { id: waiting.id },
    data: {
      answer,
      checkWarnings: findings.map(({ id, rule, message }) => ({ id, rule, message })),
    },
  });
  await prisma.checkFiring.createMany({
    data: findings.map(({ id, rule }) => ({
      projectId,
      assignmentId: waiting.id,
      checkId: id,
      rule,
      firedAt: waiting.submittedAt!,
      ignoredAt: waiting.submittedAt,
    })),
  });
}
