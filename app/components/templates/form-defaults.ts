import { centsToDecimal } from '~/domain/payouts';
import type { ProjectSetup } from '~/domain/project-setup';

import type { ProjectFormDefaults } from '../project-form';

/**
 * A template as the project form shows it. The name is left for the manager:
 * two projects of one template should not be called the same. The settings
 * without a field in the form are in `TemplateExtras`.
 */
export function formDefaults(template: {
  description: string;
  setup: ProjectSetup;
  pay: {
    payMode: 'PER_TASK' | 'HOURLY';
    rateCents: number;
    reviewRateCents?: number | null;
  } | null;
}): ProjectFormDefaults {
  const { description, setup, pay } = template;
  return {
    name: '',
    description,
    instructions: setup.instructions,
    schema: JSON.stringify(setup.schema, null, 2),
    overlap: setup.overlap,
    timeLimitMinutes: setup.timeLimitMinutes,
    reviewRequired: setup.reviewRequired,
    reviewSamplePercent: setup.reviewSamplePercent,
    disputeWindowDays: setup.disputeWindowDays,
    goldFeedback: setup.goldFeedback,
    queueOrder: setup.queueOrder,
    goldEvery: setup.goldEvery,
    agreementThreshold:
      setup.agreementThreshold === null ? null : Math.round(setup.agreementThreshold * 100),
    maxExtraAnnotators: setup.maxExtraAnnotators,
    dailyTaskLimit: setup.dailyTaskLimit,
    qualificationRequired: setup.qualificationRequired,
    qualificationPassPercent: setup.qualificationPassPercent,
    payMode: pay?.payMode ?? 'PER_TASK',
    rate: centsToDecimal(pay?.rateCents ?? 0),
    reviewRate: pay?.reviewRateCents ? centsToDecimal(pay.reviewRateCents) : '',
    workLayout: setup.workLayout,
    workLayoutLocked: setup.workLayoutLocked,
  };
}
