/**
 * What was wrong, on the demo's send-backs and fixes, so that the quality page
 * and "My work" have something to count. The entity project has a list of its
 * own, with a category that was taken off it; the others keep the standard one.
 */
import type { Prisma, PrismaClient, TaskKind } from '@prisma/client';

import type { ErrorCategory, PickedCategory } from '../app/domain/error-categories';

const ENTITIES: ErrorCategory[] = [
  { key: 'missed', label: 'Missed entity' },
  { key: 'wrong_choice', label: 'Wrong entity type' },
  { key: 'boundary', label: 'Wrong start or end' },
  { key: 'extra', label: 'Not an entity' },
  { key: 'instructions', label: 'Instructions not followed' },
  { key: 'other', label: 'Something else', needsNote: true },
  { key: 'title_marked', label: 'Title marked with the name', removed: true },
];

/** What the decisions of a project name, one after the other; an empty one names nothing. */
const PICKED: Record<TaskKind, string[][]> = {
  TEXT_CLASSIFICATION: [['wrong_choice'], ['wrong_choice', 'instructions'], ['wrong_choice'], []],
  IMAGE_CLASSIFICATION: [['missed']],
  NER: [['boundary', 'missed'], ['title_marked'], ['missed']],
  PAIRWISE: [['scores', 'rationale'], ['rationale']],
  BBOX: [['boundary', 'missed', 'wrong_choice'], ['boundary']],
  FORM: [['wrong_choice'], ['instructions']],
  CONVERSATION: [['scores'], ['missed', 'scores']],
  RANKING: [['rationale'], ['wrong_choice']],
};

export async function seedErrorCategories(prisma: PrismaClient, projectId: string, kind: TaskKind) {
  if (kind === 'NER') {
    await prisma.project.update({
      where: { id: projectId },
      data: { errorCategories: ENTITIES as unknown as Prisma.InputJsonValue },
    });
  }
  const reviews = await prisma.review.findMany({
    where: { decision: { in: ['SEND_BACK', 'FIX'] }, assignment: { projectId } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true },
  });
  for (const [i, { id }] of reviews.entries()) {
    const categories: PickedCategory[] = PICKED[kind][i % PICKED[kind].length].map((category) => ({
      category,
    }));
    await prisma.review.update({ where: { id }, data: { categories } });
  }
}
