import type { PrismaClient } from '@prisma/client';

/** Saved views of the tasks, one of them a board, shared by the project manager. */
export async function seedTaskViews(prisma: PrismaClient, projectId: string, ownerId: string) {
  await prisma.taskView.createMany({
    data: [
      {
        name: 'Annotators disagree',
        query:
          'max=99&sort=agreement&col=task&col=status&col=result&col=agreement&col=annotators&col=reviewers',
      },
      {
        name: 'Waiting for review',
        query:
          'review=PENDING&sort=changed&col=task&col=answers&col=review&col=annotators&col=changed',
      },
      { name: 'Where work waits', query: 'show=board' },
    ].map((view) => ({ ...view, projectId, ownerId, shared: true })),
  });
}
