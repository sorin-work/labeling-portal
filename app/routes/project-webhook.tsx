import type { WebhookState } from '@prisma/client';
import { useEffect } from 'react';
import { data, Form, Link, useNavigation, useRevalidator } from 'react-router';

import { Pagination } from '~/components/pagination';
import { NoWebhookKey, SecretOnce, WebhookBadge, WebhookFields } from '~/components/webhooks';
import { Alert, Badge, Button, Card, EmptyState } from '~/components/ui';
import {
  eventLabel,
  parseWebhookForm,
  WEBHOOK_KEPT_DAYS,
  type WebhookFormErrors,
} from '~/domain/webhooks';
import { requireUser } from '~/lib/auth.server';
import { TotpKeyMissing, webhookInternalHosts } from '~/lib/env.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { formatDateTime } from '~/lib/format';
import { badRequest, notFound } from '~/lib/http';
import { wakeJobs } from '~/lib/jobs.server';
import { projectTitle } from '~/lib/meta';
import { paginate, readPage } from '~/lib/pagination';
import { hasSecretKey } from '~/lib/secret-box.server';
import { requireProject } from '~/models/projects.server';
import {
  countMessages,
  deleteWebhook,
  findWebhook,
  listMessages,
  renewWebhookSecret,
  sendAgain,
  sendTest,
  setWebhookEnabled,
  updateWebhook,
} from '~/models/webhooks.server';

import type { Route } from './+types/project-webhook';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Webhook');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const webhook = await findWebhook(project.id, params.webhookId);
  if (!webhook) throw notFound('Webhook not found');
  const info = paginate(await countMessages(webhook.id), readPage(new URL(request.url)), 20);
  return {
    projectId: project.id,
    hasKey: hasSecretKey(),
    webhook,
    messages: await listMessages(webhook.id, info),
    info,
  };
}

type Result = {
  message?: string;
  problem?: string;
  errors?: WebhookFormErrors;
  values?: { url: string; events: string[] };
  /** the new secret, shown this once */
  secret?: string;
};

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const form = await request.formData();
  const id = params.webhookId;
  const actor = current.user.id;
  const found = (there: boolean) => {
    if (!there) throw notFound('Webhook not found');
  };

  switch (String(form.get('intent') ?? '')) {
    case 'save': {
      const parsed = parseWebhookForm(form, webhookInternalHosts());
      if (!parsed.ok) {
        const values = {
          url: String(form.get('url') ?? ''),
          events: form.getAll('events').map(String),
        };
        return data<Result>({ errors: parsed.errors, values }, { status: 400 });
      }
      found(await updateWebhook(project, id, parsed.value, actor));
      wakeJobs();
      return data<Result>({ message: 'Saved.' });
    }
    case 'on':
      found(await setWebhookEnabled(project, id, true, actor));
      return data<Result>({
        message: 'The webhook is on. It is told about what happens from now on.',
      });
    case 'off':
      found(await setWebhookEnabled(project, id, false, actor));
      return data<Result>({ message: 'The webhook is off. Nothing is sent.' });
    case 'test': {
      const queued = await sendTest(project, id);
      found(queued !== 'not_found');
      wakeJobs();
      return data<Result>({
        message:
          queued === 'waiting'
            ? 'A test is on its way already. See below how it goes.'
            : 'Sending a test. See below how it goes.',
      });
    }
    case 'again': {
      const queued = await sendAgain(project, id, String(form.get('messageId') ?? ''));
      if (queued === 'queued') {
        wakeJobs();
        return data<Result>({ message: 'Sending it again. See below how it goes.' });
      }
      return data<Result>(
        {
          problem:
            queued === 'off'
              ? 'The webhook is off. Turn it on first.'
              : 'That one is on its way already, has arrived, or is gone.',
        },
        { status: 409 },
      );
    }
    case 'secret':
      try {
        const secret = await renewWebhookSecret(project, id, actor);
        if (secret === null) throw notFound('Webhook not found');
        wakeJobs();
        return data<Result>({ secret }, { headers: { 'Cache-Control': 'no-store' } });
      } catch (error) {
        if (!(error instanceof TotpKeyMissing)) throw error;
        return data<Result>(
          { problem: 'The server has no TOTP_KEY to encrypt a secret with.' },
          { status: 503 },
        );
      }
    case 'delete':
      found(await deleteWebhook(project, id, actor));
      return redirectWithFlash(request, `/projects/${project.id}/webhooks`, 'Webhook deleted.');
    default:
      throw badRequest('Unknown action');
  }
}

const STATES: Record<
  WebhookState,
  { label: string; tone: 'slate' | 'emerald' | 'amber' | 'rose' }
> = {
  WAITING: { label: 'Waiting', tone: 'amber' },
  DELIVERED: { label: 'Arrived', tone: 'emerald' },
  FAILED: { label: 'Did not arrive', tone: 'rose' },
  SKIPPED: { label: 'Not sent', tone: 'slate' },
};

const REFRESH_MS = 2000;

export default function ProjectWebhook({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, hasKey, webhook, messages, info } = loaderData;
  const result = actionData as Result | undefined;
  const busy = useNavigation().state !== 'idle';

  // while something is about to go out, the page keeps itself up to date;
  // a message that waits for its next try does not need that
  const sending = messages.some((m) => m.state === 'WAITING' && m.nextAttemptAt === null);
  const { revalidate } = useRevalidator();
  useEffect(() => {
    if (!sending) return;
    const timer = window.setInterval(() => void revalidate(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [sending, revalidate]);
  const lastTest = messages.find((m) => m.event === 'test');

  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/projects/${projectId}/webhooks`}
          className="text-sm text-indigo-700 hover:underline"
        >
          All webhooks
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h2 className="min-w-0 text-lg font-semibold break-all">{webhook.url}</h2>
          <WebhookBadge webhook={webhook} />
        </div>
      </div>
      {!hasKey && <NoWebhookKey />}
      {hasKey && !webhook.secretReadable && (
        <Alert>
          The secret of this webhook cannot be read: the server&apos;s <code>TOTP_KEY</code> is
          another one than when it was made. Nothing is sent until you make a new secret below.
        </Alert>
      )}
      {!webhook.enabled && webhook.gaveUpAt && (
        <Alert>
          Turned off on {formatDateTime(webhook.gaveUpAt)}: for a day no request arrived. Send a
          test, and turn it on again when it arrives. What happened in between is in the export.
        </Alert>
      )}
      {result?.secret && <SecretOnce secret={result.secret} />}
      {result?.message && <Alert tone="success">{result.message}</Alert>}
      {result?.problem && <Alert>{result.problem}</Alert>}
      <div className="grid gap-6 lg:grid-cols-3">
        <section className="min-w-0 lg:col-span-2" aria-labelledby="deliveries">
          <h3
            id="deliveries"
            className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500"
          >
            Deliveries
          </h3>
          {/* a finished test is told to who cannot see the list change */}
          <p className="sr-only" role="status">
            {lastTest && lastTest.state !== 'WAITING'
              ? `Last test: ${STATES[lastTest.state].label.toLowerCase()}. ${lastTest.deliveries[0]?.error ?? ''}`
              : ''}
          </p>
          {messages.length === 0 ? (
            <EmptyState title="Nothing sent yet">
              What is sent from now on is listed here, with every attempt.
            </EmptyState>
          ) : (
            <Card>
              <ul className="divide-y divide-slate-100">
                {messages.map((message) => (
                  <Message key={message.id} message={message} canSend={webhook.enabled && !busy} />
                ))}
              </ul>
              <Pagination info={info} />
            </Card>
          )}
          <p className="mt-2 text-xs text-slate-600">
            Finished deliveries are listed for {WEBHOOK_KEPT_DAYS} days.
          </p>
        </section>
        <div className="min-w-0 space-y-4">
          <Card className="space-y-3">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Test</h3>
            <p className="text-sm text-slate-600">
              Sends one request with the event <code>test</code>, also while the webhook is off.
            </p>
            <Form method="post" className="flex flex-wrap gap-2">
              <Button name="intent" value="test" variant="secondary" disabled={busy}>
                Send a test
              </Button>
              {webhook.enabled ? (
                <Button name="intent" value="off" variant="secondary" disabled={busy}>
                  Turn off
                </Button>
              ) : (
                <Button name="intent" value="on" disabled={busy}>
                  Turn on
                </Button>
              )}
            </Form>
          </Card>
          <Card>
            <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">
              Settings
            </h3>
            <Form method="post" className="space-y-4">
              <WebhookFields defaults={result?.values ?? webhook} errors={result?.errors} />
              <Button name="intent" value="save" disabled={busy}>
                Save
              </Button>
            </Form>
          </Card>
          <Card className="space-y-3">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
              Secret and removal
            </h3>
            <p className="text-sm text-slate-600">
              A new secret signs every request from then on. The old one stops at once.
            </p>
            <Form
              method="post"
              onSubmit={(event) => {
                if (!confirm('Make a new secret? The old one stops working at once.')) {
                  event.preventDefault();
                }
              }}
            >
              <input type="hidden" name="intent" value="secret" />
              <Button variant="secondary" disabled={busy || !hasKey}>
                Make a new secret
              </Button>
            </Form>
            <Form
              method="post"
              onSubmit={(event) => {
                if (!confirm('Delete this webhook and its list of deliveries?')) {
                  event.preventDefault();
                }
              }}
            >
              <input type="hidden" name="intent" value="delete" />
              <Button variant="danger" disabled={busy}>
                Delete the webhook
              </Button>
            </Form>
          </Card>
        </div>
      </div>
    </div>
  );
}

type Shown = Route.ComponentProps['loaderData']['messages'][number];

/** One message: what it was about, how it stands, and every attempt behind a fold. */
function Message({ message, canSend }: { message: Shown; canSend: boolean }) {
  const { deliveries } = message;
  const last = deliveries[0];
  const name = `${eventLabel(message.event)}${message.subject ? `: ${message.subject}` : ''}`;
  const finished = message.state === 'FAILED' || message.state === 'SKIPPED';
  return (
    <li className="space-y-1 py-3 text-sm first:pt-0">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <span className="min-w-0 font-medium break-words text-slate-800">{name}</span>
        <Badge tone={STATES[message.state].tone}>{STATES[message.state].label}</Badge>
      </div>
      <p className="text-slate-600">
        {formatDateTime(message.createdAt)}
        {message.state === 'WAITING' &&
          (message.nextAttemptAt
            ? ` · next try ${formatDateTime(message.nextAttemptAt)}`
            : ' · about to be sent')}
        {message.state === 'SKIPPED' && ' · the webhook was turned off'}
      </p>
      {last?.error && <p className="text-slate-700">{last.error}</p>}
      <div className="flex flex-wrap items-start justify-between gap-2">
        {deliveries.length > 0 && (
          <details>
            <summary className="cursor-pointer text-indigo-700">
              {message.attempts} {message.attempts === 1 ? 'attempt' : 'attempts'}
              <span className="sr-only"> for {name}</span>
            </summary>
            <ol className="mt-1 space-y-1 text-slate-600">
              {deliveries.map((d) => (
                <li key={d.id}>
                  {formatDateTime(d.at)} ·{' '}
                  {d.statusCode === null ? 'no answer' : `status ${d.statusCode}`} · {d.ms} ms
                  {d.error && ` · ${d.error}`}
                </li>
              ))}
            </ol>
          </details>
        )}
        {finished && message.event !== 'test' && (
          <Form method="post">
            <input type="hidden" name="messageId" value={message.id} />
            <Button
              name="intent"
              value="again"
              variant="secondary"
              disabled={!canSend}
              aria-label={`Send again: ${name}`}
            >
              Send again
            </Button>
          </Form>
        )}
      </div>
    </li>
  );
}
