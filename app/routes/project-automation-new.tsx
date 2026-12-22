import { randomUUID } from 'node:crypto';

import { data, Link, useNavigation } from 'react-router';

import { AutomationForm } from '~/components/automation-form';
import { Card } from '~/components/ui';
import { emptyDraft, EXAMPLES, parseAutomationForm } from '~/domain/automations';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { badRequest } from '~/lib/http';
import { projectTitle } from '~/lib/meta';
import {
  automationChoices,
  createAutomation,
  knownFrom,
  presentText,
  ruleNames,
} from '~/models/automations.server';
import { requireProject } from '~/models/projects.server';

import type { Route } from './+types/project-automation-new';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'New automation');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const example = new URL(request.url).searchParams.get('example') ?? '';
  return {
    projectId: project.id,
    choices: await automationChoices(project),
    names: await ruleNames(project),
    example: Object.hasOwn(EXAMPLES, example) ? example : null,
    // the same form posted twice makes one automation
    requestKey: randomUUID(),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const form = await request.formData();
  const requestKey = String(form.get('requestKey') ?? '');
  if (requestKey === '' || requestKey.length > 100) throw badRequest('The form is not complete');
  const parsed = parseAutomationForm(form, knownFrom(await automationChoices(project)));
  if (!parsed.ok) return data({ errors: parsed.errors }, { status: 400 });
  const { present } = await createAutomation(
    project,
    { ...parsed.value, requestKey },
    current.user.id,
  );
  return redirectWithFlash(
    request,
    `/projects/${project.id}/automations`,
    `The automation was made.${presentText(present)}`,
  );
}

export default function ProjectAutomationNew({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, choices, names, example, requestKey } = loaderData;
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
        <h2 className="mt-1 text-lg font-semibold">New automation</h2>
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="min-w-0 lg:col-span-2">
          <AutomationForm
            // an example fills the form anew
            key={example ?? ''}
            initial={{
              name: '',
              enabled: true,
              draft: example ? EXAMPLES[example].draft() : emptyDraft(),
            }}
            choices={choices}
            names={names}
            requestKey={requestKey}
            errors={actionData?.errors ?? null}
            busy={busy}
          />
        </Card>
        <Card className="h-fit min-w-0 space-y-3">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
            Start from an example
          </h3>
          <ul className="space-y-3 text-sm">
            {Object.entries(EXAMPLES).map(([key, { title }]) => (
              <li key={key}>
                <Link
                  to={`?example=${key}`}
                  preventScrollReset
                  aria-current={key === example ? 'true' : undefined}
                  className="text-indigo-700 hover:underline aria-[current]:font-semibold"
                >
                  {title}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}
