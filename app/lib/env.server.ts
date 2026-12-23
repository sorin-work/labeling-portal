const DEV_SECRET = 'dev-only-session-secret-change-me-0123456789';

/** Reads the session secret, refusing to start in production with the default. */
export function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (secret && secret.length >= 16) {
    // a published sample is no secret: anyone who read the repository could
    // sign cookies with it
    if (process.env.NODE_ENV === 'production' && /change-me/.test(secret)) {
      throw new Error(
        'SESSION_SECRET is a published sample value. Leave it unset in docker compose (a random one is made on first start) or set 16 or more random characters of your own.',
      );
    }
    return secret;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SESSION_SECRET must be set to at least 16 characters in production');
  }
  return DEV_SECRET;
}

export function cookieSecure(): boolean {
  const flag = process.env.COOKIE_SECURE;
  if (flag === 'true') return true;
  if (flag === 'false') return false;
  return process.env.NODE_ENV === 'production';
}

/**
 * Hosts inside the network that box projects may load images from, from
 * `INTERNAL_IMAGE_HOSTS` (comma separated, for example
 * `images.internal,10.0.0.5`). Empty by default: an image address on a
 * loopback, private or link-local address or a local name is refused.
 */
export function internalImageHosts(): string[] {
  return hostList(process.env.INTERNAL_IMAGE_HOSTS);
}

/**
 * Hosts that webhooks may reach although they are inside the network, and
 * without https, from `WEBHOOK_INTERNAL_HOSTS` (comma separated, without a
 * port). Empty by default: this server then only sends to public addresses.
 */
export function webhookInternalHosts(): string[] {
  return hostList(process.env.WEBHOOK_INTERNAL_HOSTS);
}

function hostList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((host) =>
      host
        .trim()
        .toLowerCase()
        .replace(/^\[|\]$/g, '')
        .replace(/\.$/, ''),
    )
    .filter(Boolean);
}

/**
 * Where people reach this portal (`PUBLIC_URL`, for example
 * `https://labels.example.com`), for links in what is sent out. A job has no
 * request to read it from. Without it, or with something that is no web
 * address, links are paths.
 */
export function publicUrl(): string {
  const value = process.env.PUBLIC_URL?.trim() ?? '';
  return /^https?:\/\/[^\s]+$/i.test(value) ? value.replace(/\/+$/, '') : '';
}

const DEV_TOTP_KEY = 'dev-only-totp-key-change-me-0123456789';

/**
 * The key the two-step secrets are encrypted with, from `TOTP_KEY` (16 or
 * more characters). It is its own variable so that rotating the session
 * secret does not make every second step unreadable. Production asks for it
 * only when someone sets up or uses a second step, so an install that does
 * not use the feature needs nothing new.
 */
export function totpKey(): string {
  const key = process.env.TOTP_KEY;
  const production = process.env.NODE_ENV === 'production';
  // a published sample value is no key: everyone who read the repository has it
  const sample = !!key && /change-me/.test(key);
  if (key && key.length >= 16 && !(production && sample)) return key;
  if (production) throw new TotpKeyMissing();
  return DEV_TOTP_KEY;
}

export class TotpKeyMissing extends Error {
  constructor() {
    super(
      'TOTP_KEY must be set to at least 16 characters of your own (not a sample value) to use two-step sign-in',
    );
  }
}

/**
 * Whether the app sits behind a proxy that says who the client is
 * (`TRUST_PROXY=true`). Only then is `X-Forwarded-For` believed.
 */
export function trustProxy(): boolean {
  return process.env.TRUST_PROXY === 'true';
}

/**
 * Whether this installation is a demo for strangers (`PUBLIC_DEMO=true`, see
 * docs/public-demo.md). It then holds nothing else: nobody gets into an
 * organisation that the demo did not make.
 */
export function publicDemo(): boolean {
  return process.env.PUBLIC_DEMO === 'true';
}

/**
 * The key of the language model service (`ANTHROPIC_API_KEY`), or null. With
 * no key nothing is ever sent there. It is read when it is needed and passed
 * to the client only: never stored, logged or shown.
 */
export function anthropicKey(): string | null {
  return process.env.ANTHROPIC_API_KEY?.trim() || null;
}

export type MetricsSetting =
  | { on: true; token: string }
  /** why, when a token is set that cannot be used; null without one */
  | { on: false; reason: string | null };

/**
 * The token `/metrics` asks for (`METRICS_TOKEN`, 16 or more characters).
 * Without one the address does not exist.
 */
export function metricsSetting(): MetricsSetting {
  const token = process.env.METRICS_TOKEN?.trim() ?? '';
  if (!token) return { on: false, reason: null };
  if (token.length < 16 || /change-me/.test(token)) {
    return {
      on: false,
      reason: 'METRICS_TOKEN needs 16 or more characters of your own, so the numbers stay off.',
    };
  }
  return { on: true, token };
}

/** Where the `worker` service answers `/metrics` (`METRICS_PORT`, 9464 unless set). */
export function workerMetricsPort(): number {
  const port = Number(process.env.METRICS_PORT || 9464);
  return Number.isInteger(port) && port > 0 && port < 65_536 ? port : 9464;
}
