import type { PrismaClient } from '@prisma/client';

/**
 * The labeling layouts of the demo: comparisons are split, with the scores
 * beside the two responses, and everything else is standard, so the "View"
 * button on a labeling page has something to change.
 */
export async function seedLayouts(prisma: PrismaClient, orgId: string) {
  await prisma.project.updateMany({
    where: { orgId, kind: 'PAIRWISE' },
    data: { workLayout: 'SPLIT' },
  });
}
