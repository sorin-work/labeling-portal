import { Link } from 'react-router';

import {
  MAX_WEBHOOK_URL,
  SUBSCRIBABLE_EVENTS,
  WEBHOOK_EVENTS,
  type WebhookFormErrors,
} from '~/domain/webhooks';
import { formatDateTime } from '~/lib/format';

import { CopyButton } from './copy-button';
import { Alert, Badge, Field, Input } from './ui';

/** The way in from the project settings. */
export function WebhooksLink({ projectId }: { projectId: string }) {
  return (
    <div className="space-y-2 border-t border-slate-100 pt-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Webhooks</h2>
      <p className="text-sm text-slate-600">
        Tell another system when a task is complete or a batch is done, so it need not keep asking.
      </p>
      <Link
        to={`/projects/${projectId}/webhooks`}
        className="text-sm font-medium text-indigo-700 hover:underline"
      >
        Open the webhooks
      </Link>
    </div>
  );
}

/** The fields of a webhook, for a new one and for one that exists. */
export function WebhookFields({
  defaults,
  errors = {},
}: {
  defaults: { url: string; events: readonly string[] };
  errors?: WebhookFormErrors;
}) {
  return (
    <>
      <Field
        label="Address"
        htmlFor="webhook-url"
        error={errors.url}
        hint="Starts with https://. Requests are signed, so leave passwords out of it."
      >
        <Input
          id="webhook-url"
          name="url"
          type="url"
          inputMode="url"
          required
          maxLength={MAX_WEBHOOK_URL}
          autoComplete="off"
          spellCheck={false}
          placeholder="https://example.com/labels"
          defaultValue={defaults.url}
          aria-invalid={errors.url ? true : undefined}
        />
      </Field>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-slate-700">Send when</legend>
        {SUBSCRIBABLE_EVENTS.map((event) => (
          <div key={event} className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              id={`event-${event}`}
              name="events"
              value={event}
              className="mt-1"
              defaultChecked={defaults.events.includes(event)}
              aria-describedby={`event-${event}-hint`}
            />
            <div className="min-w-0">
              <label htmlFor={`event-${event}`} className="font-medium text-slate-800">
                {WEBHOOK_EVENTS[event].label}
              </label>{' '}
              <code className="text-xs text-slate-600">{event}</code>
              <p id={`event-${event}-hint`} className="text-slate-600">
                {WEBHOOK_EVENTS[event].hint}
              </p>
            </div>
          </div>
        ))}
        {errors.events && (
          <p className="text-xs text-rose-700" role="alert">
            {errors.events}
          </p>
        )}
      </fieldset>
    </>
  );
}

/** A secret right after it was made: this page is the only one that ever shows it. */
export function SecretOnce({ secret }: { secret: string }) {
  return (
    <Alert tone="success">
      <p>
        The secret that signs the requests. Copy it now into the system that receives them: it is
        not shown again.
      </p>
      <code className="my-2 block break-all rounded bg-white px-2 py-1 text-slate-900">
        {secret}
      </code>
      <CopyButton value={secret} label="Copy the secret" />
    </Alert>
  );
}

export function NoWebhookKey() {
  return (
    <Alert tone="info">
      This server has no key to encrypt secrets with, so no webhook can be made or sent. Whoever
      runs the server sets <code>TOTP_KEY</code>.
    </Alert>
  );
}

/** On, off, or on but not getting through. */
export function WebhookBadge({
  webhook,
}: {
  webhook: { enabled: boolean; gaveUpAt: Date | null; failingSince: Date | null };
}) {
  if (!webhook.enabled) {
    return webhook.gaveUpAt ? (
      <Badge tone="rose">Turned off after failures</Badge>
    ) : (
      <Badge tone="slate">Off</Badge>
    );
  }
  return webhook.failingSince ? (
    <Badge tone="amber">Failing since {formatDateTime(webhook.failingSince)}</Badge>
  ) : (
    <Badge tone="emerald">On</Badge>
  );
}
