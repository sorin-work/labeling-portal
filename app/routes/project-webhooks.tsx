import { data, Form, Link, useNavigation } from 'react-router';

import { OffInDemo, useInDemo } from '~/components/demo';
import { NoWebhookKey, SecretOnce, WebhookBadge, WebhookFields } from '~/components/webhooks';
import { Alert, Button, Card, EmptyState } from '~/components/ui';
import {
  eventLabel,
  MAX_WEBHOOKS,
  parseWebhookForm,
  type WebhookFormErrors,
} from '~/domain/webhooks';
import { requireUser } from '~/lib/auth.server';
import { TotpKeyMissing, webhookInternalHosts } from '~/lib/env.server';
import { formatDateTime } from '~/lib/format';
import { projectTitle } from '~/lib/meta';
import { hasSecretKey } from '~/lib/secret-box.server';
import { requireProject } from '~/models/projects.server';
import { createWebhook, listWebhooks } from '~/models/webhooks.server';

import type { Route } from './+types/project-webhooks';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Webhooks');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  return {
    projectId: project.id,
    hasKey: hasSecretKey(),
    webhooks: await listWebhooks(project.id),
  };
}

type Result = {
  errors?: WebhookFormErrors;
  problem?: string;
  /** what was typed, so that nothing is lost when it was not saved */
  values?: { url: string; events: string[] };
  /** the webhook that was just made, with its secret, shown this once */
  made?: { id: string; secret: string };
};

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const form = await request.formData();
  const values = {
    url: String(form.get('url') ?? ''),
    events: form.getAll('events').map(String),
  };
  const parsed = parseWebhookForm(form, webhookInternalHosts());
  if (!parsed.ok) return data<Result>({ errors: parsed.errors, values }, { status: 400 });
  try {
    const made = await createWebhook(project, parsed.value, current.user.id);
    if (!made.ok) {
      return data<Result>(
        { problem: `A project has at most ${MAX_WEBHOOKS} webhooks. Delete one first.`, values },
        { status: 409 },
      );
    }
    return data<Result>(
      { made: { id: made.id, secret: made.secret } },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    if (!(error instanceof TotpKeyMissing)) throw error;
    return data<Result>(
      {
        problem: 'Nothing was made: the server has no TOTP_KEY to encrypt the secret with.',
        values,
      },
      { status: 503 },
    );
  }
}

export default function ProjectWebhooks({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, hasKey, webhooks } = loaderData;
  const result = actionData as Result | undefined;
  const busy = useNavigation().state !== 'idle';
  if (useInDemo()) {
    return (
      <div className="space-y-4">
        <Link
          to={`/projects/${projectId}/settings`}
          className="text-sm text-indigo-700 hover:underline"
        >
          Back to the settings
        </Link>
        <h2 className="text-lg font-semibold">Webhooks</h2>
        <OffInDemo what="webhooks" />
      </div>
    );
  }
  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/projects/${projectId}/settings`}
          className="text-sm text-indigo-700 hover:underline"
        >
          Back to the settings
        </Link>
        <h2 className="mt-1 text-lg font-semibold">Webhooks</h2>
        <p className="mt-1 max-w-prose text-sm text-slate-600">
          A webhook posts JSON to an address of yours when something happens in this project: the
          ids, the answer and links to the JSON API, never who labeled it. See{' '}
          <code>docs/api.md</code>.
        </p>
      </div>
      {!hasKey && <NoWebhookKey />}
      {result?.made && (
        <div className="space-y-2">
          <SecretOnce secret={result.made.secret} />
          <Link
            to={`/projects/${projectId}/webhooks/${result.made.id}`}
            className="text-sm font-medium text-indigo-700 hover:underline"
          >
            Open the new webhook to send a test
          </Link>
        </div>
      )}
      {result?.problem && <Alert>{result.problem}</Alert>}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2">
          {webhooks.length === 0 ? (
            <EmptyState title="No webhooks yet">
              Add the first one with the form. Until then nothing leaves this server.
            </EmptyState>
          ) : (
            <ul className="space-y-3">
              {webhooks.map((webhook) => (
                <li key={webhook.id}>
                  <Card className="space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <Link
                        to={`/projects/${projectId}/webhooks/${webhook.id}`}
                        className="min-w-0 font-medium break-all text-indigo-700 hover:underline"
                      >
                        {webhook.url}
                      </Link>
                      <WebhookBadge webhook={webhook} />
                    </div>
                    <p className="text-sm text-slate-600">
                      {webhook.events.map(eventLabel).join(' · ')}
                    </p>
                    <p className="text-sm text-slate-600">
                      {webhook.lastDeliveredAt
                        ? `Last arrived ${formatDateTime(webhook.lastDeliveredAt)}`
                        : 'Nothing has arrived yet'}
                      {webhook.waiting > 0 && ` · ${webhook.waiting} waiting`}
                      {webhook.createdBy && ` · made by ${webhook.createdBy.name}`}
                    </p>
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </div>
        <Card className="h-fit min-w-0">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">
            Add a webhook
          </h2>
          {/* a new key empties the form once one was made */}
          <Form method="post" className="space-y-4" key={result?.made?.id ?? 'new'}>
            <WebhookFields
              defaults={result?.values ?? { url: '', events: ['task.completed', 'task.reopened'] }}
              errors={result?.errors}
            />
            <Button disabled={busy || !hasKey}>Add the webhook</Button>
          </Form>
        </Card>
      </div>
    </div>
  );
}
