import type { ProjectStatus } from '@prisma/client';
import { data, Form, useNavigation } from 'react-router';

import { CheckEditor } from '~/components/check-editor';
import { AutomationsLink } from '~/components/automation-form';
import { ErrorCategoryEditor } from '~/components/error-category-editor';
import { LlmCheckLink } from '~/components/llm-check-form';
import { LlmSuggestLink } from '~/components/llm-suggest-form';
import { ModelColumnsForm } from '~/components/model-columns-form';
import { ProjectForm } from '~/components/project-form';
import { ProjectLimitsForm } from '~/components/project-limits-form';
import { PracticeTasksLink } from '~/components/practice/links';
import { ProjectSortingForm } from '~/components/project-sorting-form';
import { ReviewStagesForm } from '~/components/review-stages-form';
import { SaveTemplateForm } from '~/components/templates/save-template-form';
import { Alert, Button, Card } from '~/components/ui';
import { WebhooksLink } from '~/components/webhooks';
import { readChecks } from '~/domain/checks';
import { parseInstructionChange } from '~/domain/instructions';
import { comparedSides, savedColumns } from '~/domain/model-columns';
import { centsToDecimal } from '~/domain/payouts';
import { rulesFor } from '~/domain/prelabel';
import { parseProjectForm } from '~/domain/project-form';
import { parseProjectSorting } from '~/domain/project-labels';
import { parseProjectLimits } from '~/domain/project-limits';
import { STATUS_FROM } from '~/domain/project-status';
import { readStages } from '~/domain/review-stages';
import { refusalMessage } from '~/domain/schema-diff';
import { requireUser } from '~/lib/auth.server';
import { projectTitle } from '~/lib/meta';
import { redirectWithFlash } from '~/lib/flash.server';
import { toDay } from '~/lib/dates';
import { badRequest } from '~/lib/http';
import { knownSorting, setProjectSorting } from '~/models/all-projects.server';
import { setProjectChecks } from '~/models/checks.server';
import { projectCategories, setErrorCategories } from '~/models/error-categories.server';
import { setProjectLimits } from '~/models/forecast.server';
import { otherFields, setModelColumns } from '~/models/model-results.server';
import { previewTasks } from '~/models/preview-tasks.server';
import { settingsVersion } from '~/models/project-settings.server';
import {
  duplicateProject,
  projectSchema,
  requireProject,
  schemaUsage,
  setProjectPrelabel,
  setProjectStatus,
  updateProject,
} from '~/models/projects.server';
import { saveStages, stageReviewers, stagesBase } from '~/models/review-stages.server';
import { saveAsTemplate } from '~/models/templates.server';

import type { Route } from './+types/project-settings';

const STATUS_ACTIONS: Record<string, { to: ProjectStatus; from: ProjectStatus[] }> = {
  activate: { to: 'ACTIVE', from: STATUS_FROM.ACTIVE },
  pause: { to: 'PAUSED', from: STATUS_FROM.PAUSED },
  archive: { to: 'ARCHIVED', from: STATUS_FROM.ARCHIVED },
};

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Settings');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const schema = projectSchema(project);
  const { all, idle } = readChecks(project.checks, schema);
  return {
    project: {
      id: project.id,
      status: project.status,
      name: project.name,
      description: project.description,
      instructions: project.instructions,
      schema: JSON.stringify(project.schema, null, 2),
      overlap: project.overlap,
      timeLimitMinutes: project.timeLimitMinutes,
      reviewRequired: project.reviewRequired,
      reviewSamplePercent: project.reviewSamplePercent,
      disputeWindowDays: project.disputeWindowDays,
      goldFeedback: project.goldFeedback,
      queueOrder: project.queueOrder,
      goldEvery: project.goldEvery,
      agreementThreshold:
        project.agreementThreshold === null ? null : Math.round(project.agreementThreshold * 100),
      maxExtraAnnotators: project.maxExtraAnnotators,
      dailyTaskLimit: project.dailyTaskLimit,
      qualificationRequired: project.qualificationRequired,
      qualificationPassPercent: project.qualificationPassPercent,
      payMode: project.payMode,
      rate: centsToDecimal(project.rateCents),
      reviewRate: project.reviewRateCents === null ? '' : centsToDecimal(project.reviewRateCents),
      workLayout: project.workLayout,
      workLayoutLocked: project.workLayoutLocked,
    },
    // which settings the form shows, so that a save does not undo somebody else's
    version: settingsVersion(project),
    limits: {
      dueDate: project.dueDate ? toDay(project.dueDate) : '',
      budget: project.budgetCents === null ? '' : centsToDecimal(project.budgetCents),
    },
    sorting: {
      clientName: project.clientName,
      ownLabels: project.ownLabels.join(', '),
      known: await knownSorting(project),
    },
    stages: {
      saved: readStages(project.reviewStages),
      base: stagesBase(readStages(project.reviewStages)),
      people: await stageReviewers(project),
    },
    // lets the form show what a schema edit would break before it is saved
    usage: await schemaUsage(project.id),
    checks: {
      schema,
      list: all,
      idle: Object.fromEntries(idle.map(({ check, reason }) => [check.id, reason])),
    },
    errorCategories: { list: projectCategories(project), required: project.errorCategoryRequired },
    modelColumns: comparedSides(schema)
      ? { saved: savedColumns(project), fields: await otherFields(project) }
      : null,
    // rows for the preview of the task builder
    previewTasks: await previewTasks(current.user.id, project),
    prelabel: {
      text: project.prelabel === null ? '' : JSON.stringify(project.prelabel, null, 2),
      rules: rulesFor(projectSchema(project).kind).map((r) => ({
        name: r.name,
        title: r.title,
        example: JSON.stringify(PRELABEL_EXAMPLES[r.name as keyof typeof PRELABEL_EXAMPLES]),
      })),
    },
  };
}

/** What the settings page offers as a start for each rule. */
const PRELABEL_EXAMPLES = {
  keywords: { rule: 'keywords', labels: { positive: ['great', 'love it'] } },
  phrases: { rule: 'phrases', entities: { PERSON: ['Ada Lovelace'] } },
};

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const form = await request.formData();
  const intent = String(form.get('intent') ?? 'save');

  if (intent === 'duplicate') {
    const copy = await duplicateProject(project, current.user.id);
    return redirectWithFlash(
      request,
      `/projects/${copy.id}/settings`,
      'Created a copy as a draft.',
    );
  }

  if (intent === 'template') {
    const saved = await saveAsTemplate(
      project,
      { name: form.get('name'), description: form.get('description') },
      current.user.id,
    );
    if (!saved.ok) {
      return data(
        {
          errors: undefined,
          saved: false,
          warnings: [],
          prelabelErrors: undefined,
          templateErrors: saved.errors,
        },
        { status: 400 },
      );
    }
    return redirectWithFlash(
      request,
      `/projects/${project.id}/settings`,
      `Saved as the template “${saved.name}”. It is offered for every new project.${
        saved.left.length > 0
          ? ` Left out, because it does not run in this project: ${saved.left.join(' and ')}.`
          : ''
      }`,
    );
  }

  if (intent === 'prelabel') {
    const result = await setProjectPrelabel(
      project,
      String(form.get('prelabel') ?? ''),
      current.user.id,
    );
    if (!result.ok) {
      return data(
        {
          errors: undefined,
          saved: false,
          warnings: [],
          prelabelErrors: result.errors,
        },
        { status: 400 },
      );
    }
    return redirectWithFlash(
      request,
      `/projects/${project.id}/settings`,
      'Suggestion rule saved. It applies to batches imported from now on.',
    );
  }
  if (intent === 'checks') {
    const result = await setProjectChecks(
      project.id,
      String(form.get('checks') ?? ''),
      current.user.id,
    );
    if (!result.ok) {
      return data(
        {
          errors: undefined,
          saved: false,
          warnings: [],
          prelabelErrors: undefined,
          checkErrors: result.errors,
        },
        { status: 400 },
      );
    }
    return redirectWithFlash(
      request,
      `/projects/${project.id}/settings`,
      'Checks saved. They apply to everything handed in from now on.',
    );
  }
  if (intent === 'error-categories') {
    const result = await setErrorCategories(
      project.id,
      {
        rows: String(form.get('categories') ?? ''),
        seen: String(form.get('seen') ?? ''),
        required: form.get('categoryRequired') === 'on',
      },
      current.user.id,
    );
    if (!result.ok) {
      return data(
        {
          errors: undefined,
          saved: false,
          warnings: [],
          prelabelErrors: undefined,
          categoryErrors: result.errors,
        },
        { status: result.status },
      );
    }
    return redirectWithFlash(
      request,
      `/projects/${project.id}/settings`,
      result.changed ? 'Categories saved.' : 'The categories are as they were.',
    );
  }
  if (intent === 'limits') {
    const limits = parseProjectLimits(form);
    if (!limits.ok) {
      return data(
        {
          errors: undefined,
          saved: false,
          warnings: [],
          prelabelErrors: undefined,
          limitErrors: limits.errors,
        },
        { status: 400 },
      );
    }
    const { changed } = await setProjectLimits(project.id, limits.value, current.user.id);
    return redirectWithFlash(
      request,
      `/projects/${project.id}/settings`,
      changed ? 'Due date and budget saved.' : 'The due date and budget are as they were.',
    );
  }
  if (intent === 'sorting') {
    const sorting = parseProjectSorting(form);
    if (!sorting.ok) {
      return data(
        {
          errors: undefined,
          saved: false,
          warnings: [],
          prelabelErrors: undefined,
          sortingErrors: sorting.errors,
        },
        { status: 400 },
      );
    }
    const { changed } = await setProjectSorting(project.id, sorting.value, current.user.id);
    return redirectWithFlash(
      request,
      `/projects/${project.id}/settings`,
      changed ? 'Client and labels saved.' : 'The client and the labels are as they were.',
    );
  }
  if (intent === 'model-columns') {
    const result = await setModelColumns(project.id, form, current.user.id);
    if (!result.ok) {
      return data(
        {
          errors: undefined,
          saved: false,
          warnings: [],
          prelabelErrors: undefined,
          columnErrors: result.errors,
        },
        { status: 400 },
      );
    }
    return redirectWithFlash(
      request,
      `/projects/${project.id}/settings`,
      !result.changed
        ? 'The columns are as they were.'
        : result.columns
          ? 'Columns saved. Annotators and reviewers do not see them from now on.'
          : 'Columns saved. None is hidden now.',
    );
  }
  if (intent === 'stages') {
    const result = await saveStages(project, form, current.user.id);
    if (!result.ok) {
      return data(
        {
          errors: undefined,
          saved: false,
          warnings: [],
          prelabelErrors: undefined,
          stages: result,
        },
        { status: 'errors' in result ? 400 : 409 },
      );
    }
    return redirectWithFlash(
      request,
      `/projects/${project.id}/settings`,
      !result.changed
        ? 'The review stages are as they were.'
        : result.moved > 0
          ? `Review stages saved. ${result.moved} unfinished submission${result.moved === 1 ? '' : 's'} moved.`
          : 'Review stages saved.',
    );
  }
  if (intent in STATUS_ACTIONS) {
    const change = STATUS_ACTIONS[intent];
    const changed = await setProjectStatus(project, current.user.id, change);
    if (!changed.ok) {
      throw badRequest(`A ${project.status.toLowerCase()} project cannot be changed that way`);
    }
    return redirectWithFlash(
      request,
      `/projects/${project.id}/settings`,
      `Project is now ${change.to.toLowerCase()}.`,
    );
  }

  const parsed = parseProjectForm(form);
  if (!parsed.ok) {
    return data(
      { errors: parsed.errors, saved: false, warnings: [], prelabelErrors: undefined },
      { status: 400 },
    );
  }
  const version = form.get('version');
  // the save writes its entry in the audit trail itself, with what changed
  const result = await updateProject(
    project.id,
    parsed.value,
    current.user.id,
    new Date(),
    parseInstructionChange(form),
    { from: version === null ? undefined : String(version) },
  );
  if (!result.ok && result.changedTo !== undefined) {
    return data(
      {
        errors: undefined,
        saved: false,
        warnings: [],
        prelabelErrors: undefined,
        changedTo: result.changedTo,
      },
      { status: 409 },
    );
  }
  if (!result.ok) {
    return data(
      {
        errors: { schema: result.reason ?? refusalMessage(result.breaking) },
        saved: false,
        warnings: [],
        prelabelErrors: undefined,
      },
      { status: 400 },
    );
  }
  const warnings = result.changes.filter((c) => c.impact === 'warning').map((c) => c.reason);
  return { errors: undefined, saved: true, warnings, prelabelErrors: undefined };
}

export default function ProjectSettings({ loaderData, actionData }: Route.ComponentProps) {
  const { project, usage, previewTasks, prelabel, checks, limits, errorCategories, stages } =
    loaderData;
  const { modelColumns } = loaderData;
  const navigation = useNavigation();
  // somebody saved between the opening of this page and its save: said once,
  // and the next save goes out from what they saved
  const changedTo = actionData && 'changedTo' in actionData ? actionData.changedTo : undefined;
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-4 lg:col-span-2">
        {changedTo !== undefined && (
          <Alert>
            Nothing was saved: somebody changed these settings after you opened this page, here or
            through the API. Open the page again to see them; the Activity tab says who changed
            what. If you save again now, everything in this form replaces what they saved.
          </Alert>
        )}
        {actionData?.saved && <Alert tone="success">Settings saved.</Alert>}
        {actionData?.warnings.map((warning) => (
          <Alert key={warning} tone="info">
            Keep in mind: {warning}.
          </Alert>
        ))}
        <ProjectForm
          key={project.schema}
          defaults={project}
          usage={usage}
          tasks={previewTasks}
          errors={actionData?.errors}
          submitLabel="Save changes"
          allowTemplates={false}
          extras={
            <input type="hidden" name="version" value={changedTo ?? loaderData.version} readOnly />
          }
        />
        <CheckEditor
          checks={checks.list}
          idle={checks.idle}
          schema={checks.schema}
          result={actionData}
          busy={navigation.state !== 'idle'}
        />
        <ErrorCategoryEditor
          categories={errorCategories.list}
          required={errorCategories.required}
          result={actionData}
          busy={navigation.state !== 'idle'}
        />
        <ReviewStagesForm
          {...stages}
          reviewRequired={project.reviewRequired}
          samplePercent={project.reviewSamplePercent}
          result={actionData && 'stages' in actionData ? actionData.stages : undefined}
          busy={navigation.state !== 'idle'}
        />
        {modelColumns && (
          <ModelColumnsForm
            key={`${modelColumns.saved?.a} ${modelColumns.saved?.b}`}
            {...modelColumns}
            projectId={project.id}
            errors={
              actionData && 'columnErrors' in actionData ? actionData.columnErrors : undefined
            }
          />
        )}
      </div>
      <Card className="h-fit space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Status</h2>
        <p className="text-sm text-slate-600">
          {project.status === 'DRAFT' && 'Draft projects are only visible to managers.'}
          {project.status === 'ACTIVE' && 'Annotators can claim tasks from this project.'}
          {project.status === 'PAUSED' && 'Paused: nobody can claim new tasks.'}
          {project.status === 'ARCHIVED' && 'Archived projects are read-only.'}
        </p>
        <Form method="post" className="flex flex-wrap gap-2">
          {project.status !== 'ACTIVE' && (
            <Button name="intent" value="activate">
              {project.status === 'DRAFT' ? 'Launch project' : 'Reactivate'}
            </Button>
          )}
          {project.status === 'ACTIVE' && (
            <Button name="intent" value="pause" variant="secondary">
              Pause
            </Button>
          )}
          {project.status !== 'ARCHIVED' && (
            <Button name="intent" value="archive" variant="danger">
              Archive
            </Button>
          )}
        </Form>
        <ProjectLimitsForm
          key={`${limits.dueDate} ${limits.budget}`}
          defaults={limits}
          errors={actionData && 'limitErrors' in actionData ? actionData.limitErrors : undefined}
        />
        <ProjectSortingForm
          key={`${loaderData.sorting.clientName} ${loaderData.sorting.ownLabels}`}
          {...loaderData.sorting}
          errors={
            actionData && 'sortingErrors' in actionData ? actionData.sortingErrors : undefined
          }
        />
        <Form method="post" className="space-y-2 border-t border-slate-100 pt-3">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
            Suggested answers
          </h2>
          {prelabel.rules.length === 0 ? (
            <p className="text-sm text-slate-600">
              No rule suggests answers for this kind of project. A <code>_prediction</code> column
              in an import file still can.
            </p>
          ) : (
            <>
              <p className="text-sm text-slate-600">
                A rule that suggests an answer for each task of a batch imported from now on.
                Annotators see the suggestion as a suggestion and take it or not. Leave the box
                empty for no rule. Rules for this kind:
              </p>
              <ul className="text-xs text-slate-600">
                {prelabel.rules.map((rule) => (
                  <li key={rule.name}>
                    <span className="font-medium">{rule.title}</span>, for example{' '}
                    <code className="break-all">{rule.example}</code>
                  </li>
                ))}
              </ul>
              <label htmlFor="prelabel" className="sr-only">
                Suggestion rule (JSON)
              </label>
              <textarea
                id="prelabel"
                name="prelabel"
                rows={6}
                defaultValue={prelabel.text}
                spellCheck={false}
                className="block w-full rounded-md px-3 py-2 font-mono text-xs ring-1 ring-slate-300"
              />
              {actionData?.prelabelErrors && (
                <p className="text-xs text-rose-700" role="alert">
                  {actionData.prelabelErrors.join('; ')}
                </p>
              )}
              <Button name="intent" value="prelabel" variant="secondary">
                Save the rule
              </Button>
            </>
          )}
        </Form>
        <LlmSuggestLink projectId={project.id} />
        <LlmCheckLink projectId={project.id} />
        <AutomationsLink projectId={project.id} />
        <WebhooksLink projectId={project.id} />
        <PracticeTasksLink projectId={project.id} />
        <Form method="post" className="border-t border-slate-100 pt-3">
          <p className="mb-2 text-sm text-slate-600">
            Start a new project with the same schema, instructions, rates and members.
          </p>
          <Button name="intent" value="duplicate" variant="secondary">
            Duplicate project
          </Button>
        </Form>
        <SaveTemplateForm
          project={project}
          errors={
            actionData && 'templateErrors' in actionData ? actionData.templateErrors : undefined
          }
        />
      </Card>
    </div>
  );
}
