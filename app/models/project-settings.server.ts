import { createHash } from 'node:crypto';

import type { Project } from '@prisma/client';

import type { ProjectInput } from '~/domain/project-form';

/**
 * The settings of the project form as they are stored. The form, the API and
 * the version below all mean these. The schema is what is stored, parsed or
 * not.
 */
export function storedSettings(
  project: Project,
): Omit<Required<ProjectInput>, 'schema'> & { schema: unknown } {
  return {
    name: project.name,
    description: project.description,
    instructions: project.instructions,
    schema: project.schema,
    overlap: project.overlap,
    timeLimitMinutes: project.timeLimitMinutes,
    reviewRequired: project.reviewRequired,
    reviewSamplePercent: project.reviewSamplePercent,
    disputeWindowDays: project.disputeWindowDays,
    goldFeedback: project.goldFeedback,
    queueOrder: project.queueOrder,
    goldEvery: project.goldEvery,
    agreementThreshold: project.agreementThreshold,
    maxExtraAnnotators: project.maxExtraAnnotators,
    dailyTaskLimit: project.dailyTaskLimit,
    qualificationRequired: project.qualificationRequired,
    qualificationPassPercent: project.qualificationPassPercent,
    payMode: project.payMode,
    rateCents: project.rateCents,
    reviewRateCents: project.reviewRateCents,
    workLayout: project.workLayout,
    workLayoutLocked: project.workLayoutLocked,
  };
}

/** JSON with the keys of every object in order, so equal values give equal text. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, inner]) => [key, canonical(inner)]),
  );
}

/**
 * Stands for exactly these settings: whoever saves says which ones they
 * started from, and the save is refused when they are not the stored ones any
 * more. It is worked out from the values, so whatever writes a setting
 * changes it and nothing has to remember to count up. A time of the last
 * change would not do: other things on the project's row move it, and clocks
 * go back.
 */
export function settingsVersion(project: Project): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical(storedSettings(project))))
    .digest('hex')
    .slice(0, 32);
}
