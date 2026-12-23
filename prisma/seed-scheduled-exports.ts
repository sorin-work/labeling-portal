/**
 * A weekly export for the demo, with what became of its last four files. None
 * is in a storage: the lines say that they were removed. It is on where the
 * server has a storage for files, and off where it has none.
 */
import type { Prisma, PrismaClient } from '@prisma/client';

import {
  exportFileBase,
  nextTimes,
  type ExportSettings,
  type ExportTimes,
} from '../app/domain/scheduled-exports';
import { fileStorage, storageKey } from '../app/lib/file-storage.server';
import { createExport } from '../app/models/scheduled-exports.server';

const MINUTE = 60_000;
const WEEK = 7 * 24 * 60 * MINUTE;

export async function seedScheduledExports(
  prisma: PrismaClient,
  projectId: string,
  manager: { id: string },
) {
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
  const now = new Date();
  const settings: ExportSettings = {
    format: 'csv',
    content: 'complete',
    query: '',
    annotators: 'pseudonym',
    versions: false,
  };
  const times: ExportTimes = { days: '1', dayOfMonth: 1, hour: 6 };
  const made = await createExport(
    project,
    manager.id,
    { name: 'For the training team', settings, times, keepDays: 2, requestKey: 'demo' },
    now,
  );
  if (!made.ok) throw new Error(made.error);

  const mondays = nextTimes(times, new Date(now.getTime() - 4 * WEEK), 4).filter((at) => at < now);
  const results: Array<Partial<Prisma.ExportRunUncheckedCreateInput>> = [
    { state: 'DONE', tasks: 6, bytes: 4_410 },
    { state: 'DONE', tasks: 8, bytes: 5_868 },
    { state: 'FAILED', error: 'The file storage answered 503 (SlowDown)' },
    { state: 'DONE', tasks: 10, bytes: 7_390 },
  ];
  for (const [i, dueAt] of mondays.entries()) {
    const result = results[i];
    const finishedAt = new Date(dueAt.getTime() + (result.state === 'FAILED' ? 2 : 0.1) * MINUTE);
    const name = `${exportFileBase('product-review-sentiment', dueAt, 'complete')}.csv`;
    await prisma.exportRun.create({
      data: {
        projectId,
        scheduleId: made.id,
        eventKey: `time:${dueAt.toISOString()}`,
        cause: 'time',
        settings: settings as Prisma.InputJsonObject,
        key: storageKey.export({ projectId, scheduleId: made.id, name }),
        createdAt: dueAt,
        takenAt: result.state === 'DONE' ? dueAt : null,
        finishedAt,
        removedAt: now,
        ...result,
      },
    });
  }
  await prisma.exportSchedule.update({
    where: { id: made.id },
    data: {
      createdAt: new Date(now.getTime() - 5 * WEEK),
      ...(fileStorage() ? {} : { enabled: false, nextAt: null }),
    },
  });
}
