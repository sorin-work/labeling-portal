import type { Project } from '@prisma/client';

import { taskPicture, type TaskPicture } from '~/domain/task-picture';
import { prisma } from '~/lib/db.server';

import { projectSchema } from './projects.server';

/**
 * The pictures of these tasks by task id, for the gallery. Apart from
 * `taskRows` because a list cuts long cells and an address has to be whole.
 */
export async function taskPictures(
  project: Pick<Project, 'id' | 'schema'>,
  ids: string[],
): Promise<Record<string, TaskPicture>> {
  const schema = projectSchema(project);
  const tasks = await prisma.task.findMany({
    where: { id: { in: ids }, projectId: project.id },
    select: { id: true, data: true, consensus: true },
  });
  return Object.fromEntries(tasks.map((t) => [t.id, taskPicture(schema, t.data, t.consensus)]));
}
