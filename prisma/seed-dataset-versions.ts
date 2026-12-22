/**
 * Two versions of the sentiment dataset, so that the export page has something
 * to download and to compare. They are made the way the app makes them. For
 * the first one a few results are set back to what they could have been a week
 * before, and put right again before the second.
 */
import type { Prisma, PrismaClient } from '@prisma/client';

import { readTaskView } from '../app/domain/task-filters';
import { createVersion, datasetVersionJob } from '../app/models/dataset-versions.server';

const OTHER: Record<string, string> = {
  positive: 'neutral',
  neutral: 'negative',
  negative: 'neutral',
};

export async function seedDatasetVersions(
  prisma: PrismaClient,
  projectId: string,
  manager: { id: string },
) {
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
  const make = async (name: string, note: string) => {
    const made = await createVersion(project, manager, {
      name,
      note,
      filter: readTaskView(new URLSearchParams()).filter,
      shares: null,
      requestKey: `demo:${name}`,
    });
    if (!made.ok) throw new Error(made.error);
    const { id } = await prisma.datasetVersion.findUniqueOrThrow({
      where: { projectId_number: { projectId, number: made.number } },
    });
    // here and now, without the queue; its job then finds the version ready
    await datasetVersionJob.run(
      { versionId: id },
      {
        job: { id: 'seed', attempts: 1, maxAttempts: 1 },
        now: () => new Date(),
        holds: async () => true,
      },
    );
  };

  const finished = await prisma.task.findMany({
    where: { projectId, status: 'COMPLETE', isGold: false, isQualification: false },
    orderBy: { position: 'asc' },
    select: { id: true, consensus: true },
  });
  if (finished.length < 5) return;
  const relabelled = finished.filter((task) => task.consensus !== null).slice(0, 3);
  const reopened = finished.slice(-2);
  for (const task of relabelled) {
    const [label] = (task.consensus as { labels: string[] }).labels;
    await prisma.task.update({
      where: { id: task.id },
      data: { consensus: { labels: [OTHER[label] ?? 'neutral'] } },
    });
  }
  const last = { id: { in: reopened.map((task) => task.id) } };
  await prisma.task.updateMany({ where: last, data: { status: 'OPEN' } });
  await make('First delivery', 'What the first model was trained on.');

  for (const task of relabelled) {
    await prisma.task.update({
      where: { id: task.id },
      data: { consensus: task.consensus as Prisma.InputJsonValue },
    });
  }
  await prisma.task.updateMany({ where: last, data: { status: 'COMPLETE' } });
  await make('After the second look', 'Three labels corrected, and the tasks finished since.');
}
