import { data, Form, Link, useNavigation } from 'react-router';

import { AutomationForm } from '~/components/automation-form';
import { AutomationRunItem } from '~/components/automation-runs';
import { Pagination } from '~/components/pagination';
import { Alert, Badge, Button, Card, EmptyState } from '~/components/ui';
import { emptyDraft, parseAutomationForm, toRuleDraft } from '~/domain/automations';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { formatDateTime } from '~/lib/format';
import { badRequest, notFound } from '~/lib/http';
import { projectTitle } from '~/lib/meta';
import { paginate, readPage } from '~/lib/pagination';
import {
  automationChoices,
  countRuns,
  findAutomation,
  knownFrom,
  listRuns,
  presentText,
  removeAutomation,
  ruleNames,
  updateAutomation,
} from '~/models/automations.server';
import { requireProject } from '~/models/projects.server';

import type { Route } from './+types/project-automation';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Automation');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const automation = await findAutomation(project, params.automationId);
  if (!automation) throw notFound('Automation not found');
  const page = paginate(await countRuns(automation.id), readPage(new URL(request.url)));
  const { rule, ...shown } = automation;
  return {
    projectId: project.id,
    automation: shown,
    readable: rule !== null,
    draft: rule ? toRuleDraft(rule) : emptyDraft(),
    choices: await automationChoices(project),
    names: await ruleNames(project),
    page,
    runs: await listRuns(automation.id, { skip: page.skip, take: page.take }),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const form = await request.formData();
  const intent = form.get('intent');
  const list = `/projects/${project.id}/automations`;

  if (intent === 'remove') {
    const removed = await removeAutomation(project, params.automationId, current.user.id);
    if (!removed) throw notFound('Automation not found');
    return redirectWithFlash(request, list, 'The automation was removed.');
  }
  if (intent !== 'save') throw badRequest('Unknown action');
  const parsed = parseAutomationForm(form, knownFrom(await automationChoices(project)));
  if (!parsed.ok) return data({ errors: parsed.errors }, { status: 400 });
  const saved = await updateAutomation(project, params.automationId, parsed.value, current.user.id);
  if (!saved.ok) throw notFound('Automation not found');
  return redirectWithFlash(
    request,
    list,
    saved.changed ? `Saved.${presentText(saved.present)}` : 'Nothing was changed.',
  );
}

export default function ProjectAutomation({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, automation, readable, draft, choices, names, page, runs } = loaderData;
  const busy = useNavigation().state !== 'idle';
  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/projects/${projectId}/automations`}
          className="text-sm text-indigo-700 hover:underline"
        >
          Back to the automations
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <h2 className="min-w-0 break-words text-lg font-semibold">{automation.name}</h2>
          <Badge tone={automation.enabled ? 'emerald' : 'slate'}>
            {automation.enabled ? 'On' : 'Off'}
          </Badge>
        </div>
        <p className="text-sm text-slate-600">
          Made by {automation.createdByName} on {formatDateTime(automation.createdAt)}
        </p>
      </div>
      {automation.turnedOffAt && (
        <Alert>
          It turned itself off on {formatDateTime(automation.turnedOffAt)}:{' '}
          {automation.turnedOffWhy}. Correct what is wrong and turn it on again.
        </Alert>
      )}
      {!readable && <Alert>{automation.sentence}</Alert>}
      <div className="grid gap-6 xl:grid-cols-2">
        <Card className="h-fit min-w-0">
          <AutomationForm
            key={automation.id}
            initial={{ name: automation.name, enabled: automation.enabled, draft }}
            choices={choices}
            names={names}
            errors={actionData?.errors ?? null}
            busy={busy}
          />
          <Form
            method="post"
            className="mt-6 border-t border-slate-100 pt-4"
            onSubmit={(event) => {
              if (!confirm('Remove this automation and its history?')) event.preventDefault();
            }}
          >
            <Button name="intent" value="remove" variant="danger" disabled={busy}>
              Remove the automation
            </Button>
          </Form>
        </Card>
        <section aria-labelledby="runs" className="min-w-0 space-y-3">
          <h3 id="runs" className="font-semibold">
            History
          </h3>
          {runs.length === 0 ? (
            <EmptyState title="Has not run yet">
              What starts it, and what it did, is listed here.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-slate-200 rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
              {runs.map((run) => (
                <AutomationRunItem key={run.id} run={run} />
              ))}
            </ul>
          )}
          <Pagination info={page} />
        </section>
      </div>
    </div>
  );
}
