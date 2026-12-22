import { isInternalHost } from './import';

/**
 * Webhooks: the events, what an address must look like, which IP addresses a
 * request may go to, and when a failed request is tried again. The sending is
 * in lib/webhook-sender.server.ts, the rest in models/webhooks.server.ts.
 */

/**
 * Every event a webhook can carry. `subscribe` marks the ones a manager can
 * tick; the others are sent to one webhook on purpose. A new event is a line
 * here plus the call that queues it (`queueWebhook`, or `tellWebhooks` for an
 * event that can be ticked).
 */
export const WEBHOOK_EVENTS = {
  'task.completed': {
    label: 'A task is complete',
    hint: 'With the answer and how it was reached. Sent again when that answer changes later.',
    subscribe: true,
  },
  'task.reopened': {
    label: 'A complete task was opened again',
    hint: 'The answer sent before no longer holds. The task completes again later.',
    subscribe: true,
  },
  'batch.completed': {
    label: 'A batch is done',
    hint: 'Every task of it is complete.',
    subscribe: true,
  },
  automation: {
    label: 'An automation',
    hint: 'What an automation of the project sends to the webhook it names.',
    subscribe: false,
  },
  test: {
    label: 'Test',
    hint: 'What “Send a test” sends.',
    subscribe: false,
  },
} as const satisfies Record<string, { label: string; hint: string; subscribe: boolean }>;

export type WebhookEvent = keyof typeof WEBHOOK_EVENTS;

/** The events a manager can tick, in the order the form shows them. */
export const SUBSCRIBABLE_EVENTS = (Object.keys(WEBHOOK_EVENTS) as WebhookEvent[]).filter(
  (event) => WEBHOOK_EVENTS[event].subscribe,
);

/** An event by name; a name from a newer version reads as itself. */
export function eventLabel(event: string): string {
  return Object.hasOwn(WEBHOOK_EVENTS, event) ? WEBHOOK_EVENTS[event as WebhookEvent].label : event;
}

export const MAX_WEBHOOKS = 10;
export const MAX_WEBHOOK_URL = 500;

/** How long a request may take in all, from the name lookup to the status. */
export const WEBHOOK_TIMEOUT_MS = 10_000;
/** How much of a response is read before the connection is closed. None of it is kept. */
export const WEBHOOK_MAX_RESPONSE = 16 * 1024;
/** A message is tried for this long, and a webhook that fails for this long is turned off. */
export const WEBHOOK_GIVE_UP_MS = 24 * 3600_000;
/** Finished messages and their attempts are removed after this. */
export const WEBHOOK_KEPT_DAYS = 30;

// Failures --------------------------------------------------------------------

/** Why a request did not arrive, in words. Nothing the other side sent is in them. */
export const WEBHOOK_ERRORS = {
  status: 'The address did not answer with a 2xx status.',
  redirect: 'The address answered with a redirect, and redirects are not followed.',
  timeout: `No answer within ${WEBHOOK_TIMEOUT_MS / 1000} seconds.`,
  dns: 'The host name was not found.',
  address: 'The host is not at a public address, so nothing was sent.',
  url: 'This address is not allowed any more, so nothing was sent.',
  refused: 'The host refused the connection.',
  tls: 'The certificate of the host is not valid for it.',
  connection: 'The connection failed.',
  secret:
    'The secret cannot be read: TOTP_KEY is missing or was changed. Nothing was sent. Make a new secret.',
} as const;

export type WebhookError = keyof typeof WEBHOOK_ERRORS;

export function webhookErrorText(error: string | null): string {
  if (error === null) return '';
  return Object.hasOwn(WEBHOOK_ERRORS, error) ? WEBHOOK_ERRORS[error as WebhookError] : 'Failed.';
}

// Addresses -------------------------------------------------------------------

const V4 = /^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/;

/**
 * Whether an IP address, as a name lookup returns it, is one on the public
 * internet. Anything else is refused: loopback, private, shared (CGNAT),
 * link-local (cloud metadata services among them), multicast, reserved and
 * documentation ranges, and every IPv6 address that carries an IPv4 one
 * (mapped, NAT64, 6to4, Teredo), since that may be a private one. It fails
 * closed: text that is not an IP address is not public.
 */
export function isPublicAddress(ip: string): boolean {
  if (V4.test(ip)) {
    const [a, b, c, d] = ip.split('.').map(Number);
    if ([a, b, c, d].some((n) => n > 255)) return false;
    // the 6to4 relays (192.88.99.0/24) on top of what an import refuses
    return !isInternalHost(ip) && !(a === 192 && b === 88 && c === 99);
  }
  if (!/^[0-9a-f:]*:[0-9a-f:]*$/i.test(ip) || isInternalHost(ip)) return false;
  const [first, second = ''] = ip.toLowerCase().split(':');
  const block = parseInt(first, 16);
  const next = parseInt(second || '0', 16);
  // 2001::/23 is for protocols (Teredo, ORCHID), 3fff::/20 for documentation
  return !(block === 0x2001 && next < 0x0200) && !(block === 0x3fff && next < 0x1000);
}

/** A host name as the allow list writes it: lower case, no brackets, no final dot. */
export function plainHost(hostname: string): string {
  return hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
}

export type CheckedUrl = { ok: true; url: URL; internal: boolean } | { ok: false; error: string };

/**
 * The address of a webhook as it was typed. It must be https and must not
 * name a host inside a network. A host on the installation's list
 * (`WEBHOOK_INTERNAL_HOSTS`) may be inside and may use plain http; `internal`
 * says that it is one. Names are not looked up here: that is done for every
 * request, right before it.
 */
export function checkWebhookUrl(raw: string, allowedHosts: readonly string[] = []): CheckedUrl {
  const text = raw.trim();
  const refuse = (error: string): CheckedUrl => ({ ok: false, error });
  if (!text) return refuse('Give the address requests are sent to.');
  if (text.length > MAX_WEBHOOK_URL) {
    return refuse(`Keep the address under ${MAX_WEBHOOK_URL} characters.`);
  }
  let url: URL;
  try {
    if (/[\s\\]/.test(text)) throw new Error('spaces');
    url = new URL(text);
  } catch {
    return refuse('This is not a web address. Give a full one, starting with https://.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return refuse('The address must start with https://.');
  }
  if (url.username || url.password) {
    return refuse('Leave the name and password out of the address: requests are signed instead.');
  }
  // the part behind a # is never sent
  url.hash = '';
  const internal = allowedHosts.includes(plainHost(url.hostname));
  if (internal) return { ok: true, url, internal };
  if (url.protocol !== 'https:') return refuse('The address must start with https://.');
  if (isInternalHost(url.hostname)) {
    return refuse(
      'This host is inside a network. Whoever runs the server can allow it with WEBHOOK_INTERNAL_HOSTS.',
    );
  }
  return { ok: true, url, internal };
}

export type WebhookFormErrors = { url?: string; events?: string };

/** The form of a webhook: its address and the events it is told about. */
export function parseWebhookForm(
  form: FormData,
  allowedHosts: readonly string[],
):
  | { ok: true; value: { url: string; events: WebhookEvent[] } }
  | { ok: false; errors: WebhookFormErrors } {
  const checked = checkWebhookUrl(String(form.get('url') ?? ''), allowedHosts);
  const ticked = form.getAll('events').map(String);
  const events = SUBSCRIBABLE_EVENTS.filter((event) => ticked.includes(event));
  if (checked.ok && events.length > 0) {
    return { ok: true, value: { url: checked.url.href, events } };
  }
  return {
    ok: false,
    errors: {
      ...(checked.ok ? {} : { url: checked.error }),
      ...(events.length > 0 ? {} : { events: 'Choose at least one event.' }),
    },
  };
}

/** The host of a stored address, for the audit trail: a path or a query can hold a key. */
export function webhookHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'an address';
  }
}

/** What a message was about, for the list of deliveries. */
export function messageSubject(payload: unknown): string {
  const body = (typeof payload === 'object' && payload !== null ? payload : {}) as {
    task?: { id?: unknown; externalId?: unknown };
    batch?: { name?: unknown };
  };
  if (typeof body.task?.externalId === 'string') return `task ${body.task.externalId}`;
  if (typeof body.task?.id === 'string') return `task ${body.task.id}`;
  if (typeof body.batch?.name === 'string') return `“${body.batch.name}”`;
  return '';
}
