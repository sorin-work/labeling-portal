import type { ProjectStatus } from '@prisma/client';

/** From which statuses a project can be launched, paused or archived. It never becomes a draft again. */
export const STATUS_FROM: Record<Exclude<ProjectStatus, 'DRAFT'>, ProjectStatus[]> = {
  ACTIVE: ['DRAFT', 'PAUSED', 'ARCHIVED'],
  PAUSED: ['ACTIVE'],
  ARCHIVED: ['DRAFT', 'ACTIVE', 'PAUSED'],
};
