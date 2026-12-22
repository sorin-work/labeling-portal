import type { Prisma, PrismaClient } from '@prisma/client';

import { setupOfProject } from '../app/domain/project-setup';

/** The demo's sentiment project saved as a template, as "Save as template" would. */
export async function seedTemplates(prisma: PrismaClient, orgId: string, managerId: string) {
  const project = await prisma.project.findFirst({
    where: { orgId, kind: 'TEXT_CLASSIFICATION' },
    orderBy: { name: 'asc' },
    include: { llmCheck: true, llmSuggester: true },
  });
  if (!project) return;
  const { llmCheck, llmSuggester } = project;
  const { setup } = setupOfProject({
    ...project,
    llmCheck: llmCheck && {
      rules: llmCheck.rules,
      model: llmCheck.model,
      samplePercent: llmCheck.samplePercent,
      onFail: llmCheck.onFail,
      dailyLimit: llmCheck.dailyLimit,
    },
    llmSuggester: llmSuggester && {
      guidance: llmSuggester.guidance,
      model: llmSuggester.model,
      holdoutPercent: llmSuggester.holdoutPercent,
      dailyLimit: llmSuggester.dailyLimit,
    },
  });
  await prisma.projectTemplate.create({
    data: {
      orgId,
      name: 'Monthly review sentiment',
      description: 'The setup of our sentiment project, for the reviews of the next month.',
      kind: project.kind,
      setup: setup as unknown as Prisma.InputJsonValue,
      payMode: project.payMode,
      rateCents: project.rateCents,
      createdById: managerId,
    },
  });
}
