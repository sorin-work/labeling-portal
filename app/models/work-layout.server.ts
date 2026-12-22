import type { Project, TaskKind } from '@prisma/client';

import { NO_CHOICE, type LayoutChoice, type WorkViewData } from '~/domain/work-layout';
import { prisma } from '~/lib/db.server';

/** What a labeling page needs to draw itself right the first time, on the server. */
export async function workView(
  project: Pick<Project, 'kind' | 'workLayout' | 'workLayoutLocked'>,
  userId: string,
): Promise<WorkViewData> {
  const own = await prisma.layoutChoice.findUnique({
    where: { userId_kind: { userId, kind: project.kind } },
    select: { layout: true, textSize: true, density: true },
  });
  return {
    project: { layout: project.workLayout, locked: project.workLayoutLocked },
    choice: own ?? NO_CHOICE,
  };
}

/** Keeps a person's choice for one kind. It says nothing about any project, so none is asked for. */
export async function saveLayoutChoice(userId: string, kind: TaskKind, choice: LayoutChoice) {
  await prisma.layoutChoice.upsert({
    where: { userId_kind: { userId, kind } },
    create: { userId, kind, ...choice },
    update: choice,
  });
}
