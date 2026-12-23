import type { PrismaClient } from '@prisma/client';

/** Clients and labels for the page over all projects; the projects left out have neither. */
const SORTING: Record<string, { clientName: string; ownLabels: string[] }> = {
  'Travel support messages': { clientName: 'Wayfarer Travel', ownLabels: ['support'] },
  'Support ticket topics': { clientName: 'Wayfarer Travel', ownLabels: ['support'] },
  'Support reply check': { clientName: 'Wayfarer Travel', ownLabels: ['assistant', 'support'] },
  'Product review sentiment': { clientName: 'Oak Street Shop', ownLabels: [] },
  'Product categories': { clientName: 'Oak Street Shop', ownLabels: ['pilot'] },
  'Reasons for returns': { clientName: 'Oak Street Shop', ownLabels: ['support'] },
  'Assistant response comparison': { clientName: '', ownLabels: ['assistant'] },
  'Four assistants compared': { clientName: '', ownLabels: ['assistant', 'pilot'] },
  'Assistant conversations': { clientName: '', ownLabels: ['assistant'] },
};

export async function seedSorting(prisma: PrismaClient, orgId: string) {
  for (const [name, data] of Object.entries(SORTING)) {
    await prisma.project.updateMany({ where: { orgId, name }, data });
  }
}
