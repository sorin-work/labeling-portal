import { useRef } from 'react';
import { data, redirect } from 'react-router';

import { EMPTY_PROJECT, ProjectForm } from '~/components/project-form';
import { formDefaults } from '~/components/templates/form-defaults';
import { TemplateExtras } from '~/components/templates/template-extras';
import { TemplateGallery } from '~/components/templates/template-gallery';
import { useFormChanged } from '~/components/templates/use-form-changed';
import { Alert, PageHeader } from '~/components/ui';
import { DEFAULT_DISPUTE_WINDOW_DAYS } from '~/domain/disputes';
import { readOptionalNumber } from '~/domain/form-fields';
import { parseProjectForm } from '~/domain/project-form';
import { readCarried } from '~/domain/project-setup';
import { readSamplePercent } from '~/domain/review-sampling';
import { isWorkLayout } from '~/domain/work-layout';
import { requireRole } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { createProject } from '~/models/projects.server';
import { findTemplate, listTemplates, templateName } from '~/models/templates.server';

import type { Route } from './+types/project-new';

const MANAGERS = ['ADMIN', 'PROJECT_MANAGER'] as const;

export function meta() {
  return [{ title: 'New project · Labeling Portal' }];
}

export async function loader({ request }: Route.LoaderArgs) {
  const { membership } = await requireRole(request, [...MANAGERS]);
  const templates = await listTemplates(membership.orgId);
  const ref = new URL(request.url).searchParams.get('template');
  if (!ref) return { templates, picked: null, problem: null };
  // a link to a template that was removed still opens the page, empty
  const picked = await findTemplate(membership.orgId, ref);
  if (typeof picked === 'string') {
    return data({ templates, picked: null, problem: picked }, { status: 404 });
  }
  return { templates, picked, problem: null };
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
        ticked: form.getAll('carry').map(String),
      },
      { status: 400 },
    );
  }
  const { carried, left } = readCarried(
    String(form.get('carried') ?? ''),
    form.getAll('carry').map(String),
    parsed.value,
  );
  const ref = form.get('template');
  const project = await createProject(membership.orgId, parsed.value, user.id, {
    // for the audit trail only: what the project gets is what was posted
    template: ref ? await templateName(membership.orgId, String(ref)) : null,
    carried,
  });
  if (left.length > 0) {
    return redirectWithFlash(
      request,
      `/projects/${project.id}`,
      `Project created. Left out, because the task page or the time limit was changed: ${left.join(' and ')}.`,
    );
  }
  return redirect(`/projects/${project.id}`);
}

export default function NewProject({ loaderData, actionData }: Route.ComponentProps) {
  const { templates, picked, problem } = loaderData;
  const page = useRef<HTMLDivElement>(null);
  const filled = picked?.ref ?? 'empty';
  const changed = useFormChanged(page, filled);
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
    : picked
      ? formDefaults(picked)
      : EMPTY_PROJECT;

  return (
    <div>
      <PageHeader
        title="New project"
        subtitle="Pick a kind of task, build the page annotators work on and write instructions for them."
      />
      {problem && (
        <div className="mb-4">
          <Alert>
            {problem === 'missing'
              ? 'That template is not there. It may have been removed. You can pick another one or start empty.'
              : 'That template cannot be read by this version of the app any more. You can pick another one or start empty.'}
          </Alert>
        </div>
      )}
      <TemplateGallery
        templates={templates}
        picked={picked}
        mayLeave={() =>
          !changed() || confirm('What you entered on this page has not been saved. Drop it?')
        }
      />
      <div ref={page}>
        <ProjectForm
          key={filled}
          defaults={defaults}
          errors={actionData?.errors}
          submitLabel="Create project"
          allowTemplates
          tasks={picked?.examples.map((data, i) => ({
            id: `example-${i}`,
            name: `example ${i + 1}`,
            data,
          }))}
          extras={
            picked && (
              <TemplateExtras
                template={picked.ref}
                setup={picked.setup}
                ticked={actionData?.ticked}
              />
            )
          }
        />
      </div>
    </div>
  );
}
