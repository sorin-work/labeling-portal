import type { PreviewTask } from '~/components/builder/preview';
import { prisma } from '~/lib/db.server';

/** How many tasks the preview of the task builder offers. */
export const PREVIEW_TASKS = 5;

/** A row longer than this as JSON is left out: it would weigh on every visit to the settings. */
const LONGEST_ROW = 50_000;

/**
 * A few tasks of a project for the preview on its settings page, only their
 * imported columns. The order is the one of the index on status and position,
 * so a large project is not sorted for it. For managers: gold tasks are among
 * them and are not marked.
 */
export async function previewTasks(projectId: string): Promise<PreviewTask[]> {
  const tasks = await prisma.task.findMany({
    where: { projectId },
    orderBy: [{ status: 'asc' }, { position: 'asc' }],
    take: PREVIEW_TASKS,
    select: { id: true, externalId: true, data: true },
  });
  return tasks
    .filter((task) => JSON.stringify(task.data).length <= LONGEST_ROW)
    .map((task) => ({
      id: task.id,
      name: task.externalId ?? task.id.slice(-6),
      data: (task.data ?? {}) as Record<string, unknown>,
    }));
}
