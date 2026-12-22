import { data, redirect } from 'react-router';

import { EMPTY_PROJECT, ProjectForm } from '~/components/project-form';
import { PageHeader } from '~/components/ui';
import { DEFAULT_DISPUTE_WINDOW_DAYS } from '~/domain/disputes';
import { readOptionalNumber } from '~/domain/form-fields';
import { parseProjectForm } from '~/domain/project-form';
import { readSamplePercent } from '~/domain/review-sampling';
import { isWorkLayout } from '~/domain/work-layout';
import { requireRole } from '~/lib/auth.server';
import { createProject } from '~/models/projects.server';

import type { Route } from './+types/project-new';

const MANAGERS = ['ADMIN', 'PROJECT_MANAGER'] as const;

export function meta() {
  return [{ title: 'New project · Labeling Portal' }];
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireRole(request, [...MANAGERS]);
  return null;
}

export async function action({ request }: Route.ActionArgs) {
  const { membership, user } = await requireRole(request, [...MANAGERS]);
  const form = await request.formData();
  const parsed = parseProjectForm(form);
  if (!parsed.ok) {
    return data(
      {
        errors: parsed.errors,
        values: Object.fromEntries(form) as Record<string, string>,
      },
      { status: 400 },
    );
  }
  const project = await createProject(membership.orgId, parsed.value, user.id);
  return redirect(`/projects/${project.id}`);
}

export default function NewProject({ actionData }: Route.ComponentProps) {
  const values = actionData?.values;
  const samplePercent = readSamplePercent(values?.reviewSamplePercent);
  const disputeWindow = readOptionalNumber(values?.disputeWindowDays, DEFAULT_DISPUTE_WINDOW_DAYS);
  const defaults = values
    ? {
        ...EMPTY_PROJECT,
        ...values,
        overlap: Number(values.overlap) || 1,
        timeLimitMinutes: Number(values.timeLimitMinutes) || 30,
        reviewRequired: values.reviewRequired === 'on',
        reviewSamplePercent: Number.isFinite(samplePercent) ? samplePercent : 100,
        disputeWindowDays: Number.isFinite(disputeWindow)
          ? disputeWindow
          : DEFAULT_DISPUTE_WINDOW_DAYS,
        goldFeedback: values.goldFeedback === 'on',
        queueOrder: values.queueOrder === 'SHUFFLED' ? ('SHUFFLED' as const) : ('IMPORT' as const),
        goldEvery: Number(values.goldEvery) || null,
        agreementThreshold: Number(values.agreementThreshold) || null,
        maxExtraAnnotators: Number.isInteger(Number(values.maxExtraAnnotators))
          ? Number(values.maxExtraAnnotators)
          : 1,
        dailyTaskLimit: Number(values.dailyTaskLimit) || null,
        qualificationRequired: values.qualificationRequired === 'on',
        qualificationPassPercent: Number(values.qualificationPassPercent) || 80,
        payMode: values.payMode === 'HOURLY' ? ('HOURLY' as const) : ('PER_TASK' as const),
        workLayout: isWorkLayout(values.workLayout) ? values.workLayout : ('STANDARD' as const),
        workLayoutLocked: values.workLayoutLocked === 'on',
      }
    : EMPTY_PROJECT;

  return (
    <div className="max-w-3xl">
      <PageHeader
        title="New project"
        subtitle="Pick a labeling kind, adjust the schema and write instructions for annotators."
      />
      <ProjectForm
        defaults={defaults}
        errors={actionData?.errors}
        submitLabel="Create project"
        allowTemplates
      />
    </div>
  );
}
