import { createHmac, randomBytes } from 'node:crypto';
import { lookup as systemLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';

import {
  checkWebhookUrl,
  isPublicAddress,
  plainHost,
  WEBHOOK_MAX_RESPONSE,
  WEBHOOK_TIMEOUT_MS,
  type WebhookError,
} from '~/domain/webhooks';

import { webhookInternalHosts } from './env.server';
import { offInDemo } from './public-demo.server';

/**
 * Sends one request to an address a manager typed. This is the only place
 * where the server requests such an address, so it is careful about where the
 * request can end up:
 *
 * - the stored address is checked again, by today's rules;
 * - its name is looked up here, once, and one address that is not public
 *   refuses all of them;
 * - the connection is made to the addresses that were checked: the client is
 *   given them and never looks the name up itself, so a second answer of the
 *   name server cannot lead elsewhere. The certificate is still checked for
 *   the name;
 * - a redirect is a failure and is not followed;
 * - the whole exchange has one time limit, and what comes back is read up to
 *   a limit and thrown away: only the status is kept.
 *
 * A host in `WEBHOOK_INTERNAL_HOSTS` is trusted by whoever runs the server:
 * it may be inside the network and may use http.
 */

export type Resolved = { address: string; family: number };
export type Resolver = (hostname: string) => Promise<Resolved[]>;

const resolveName: Resolver = (hostname) => systemLookup(hostname, { all: true, verbatim: true });

export type Sent =
  | { ok: true; statusCode: number; ms: number }
  | { ok: false; statusCode: number | null; error: WebhookError; ms: number };

/** Where a request to `url` may connect to, or why it may not go out. */
export async function checkedAddresses(
  url: URL,
  internal: boolean,
  resolve: Resolver = resolveName,
): Promise<{ ok: true; addresses: Resolved[] } | { ok: false; error: WebhookError }> {
  const host = plainHost(url.hostname);
  const literal = isIP(host);
  let addresses: Resolved[];
  try {
    addresses = literal ? [{ address: host, family: literal }] : await resolve(host);
  } catch {
    return { ok: false, error: 'dns' };
  }
  if (addresses.length === 0) return { ok: false, error: 'dns' };
  if (!internal && !addresses.every((a) => isPublicAddress(a.address))) {
    return { ok: false, error: 'address' };
  }
  return { ok: true, addresses };
}

/** A lookup for the socket that only ever answers with the addresses given. */
function pinned(addresses: Resolved[]): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  };
}

function failureOf(error: NodeJS.ErrnoException): WebhookError {
  const code = error.code ?? '';
  if (code === 'ECONNREFUSED') return 'refused';
  if (/CERT|^ERR_TLS|SELF_SIGNED|UNABLE_TO_|^ERR_SSL/.test(code)) return 'tls';
  return 'connection';
}

export async function sendWebhook(
  input: { url: string; headers: Record<string, string>; body: string },
  options: { resolve?: Resolver; timeoutMs?: number } = {},
): Promise<Sent> {
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);
  const failed = (error: WebhookError, statusCode: number | null = null): Sent => ({
    ok: false,
    statusCode,
    error,
    ms: ms(),
  });

  if (offInDemo('webhooks')) return failed('url');
  const checked = checkWebhookUrl(input.url, webhookInternalHosts());
  if (!checked.ok) return failed('url');
  const { url, internal } = checked;

  // one deadline for the lookup, the connection and the answer
  const timeoutMs = options.timeoutMs ?? WEBHOOK_TIMEOUT_MS;
  let expire!: () => void;
  const deadline = new Promise<'timeout'>((resolve) => (expire = () => resolve('timeout')));
  const timer = setTimeout(expire, timeoutMs);
  try {
    const target = await Promise.race([checkedAddresses(url, internal, options.resolve), deadline]);
    if (target === 'timeout') return failed('timeout');
    if (!target.ok) return failed(target.error);

    const client = url.protocol === 'https:' ? https : http;
    const request = client.request(url, {
      method: 'POST',
      // a connection of its own: one that was kept open may belong to another address
      agent: false,
      lookup: pinned(target.addresses),
      headers: {
        ...input.headers,
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(input.body)),
        Connection: 'close',
      },
    });
    const answer = new Promise<Sent>((resolve) => {
      request.on('error', (error) => resolve(failed(failureOf(error))));
      request.on('response', (response) => {
        const status = response.statusCode ?? 0;
        // the status is the answer; the rest is read a little, so the other
        // side can finish, and dropped
        let size = 0;
        const close = setTimeout(() => response.destroy(), timeoutMs);
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > WEBHOOK_MAX_RESPONSE) response.destroy();
        });
        response.on('error', () => {});
        response.on('close', () => clearTimeout(close));
        if (status >= 200 && status < 300) resolve({ ok: true, statusCode: status, ms: ms() });
        else resolve(failed(status >= 300 && status < 400 ? 'redirect' : 'status', status));
      });
    });
    request.end(input.body);
    const result = await Promise.race([answer, deadline]);
    if (result === 'timeout') {
      request.destroy();
      return failed('timeout');
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}

// Signature -------------------------------------------------------------------

/** 32 random bytes behind a prefix that makes a leaked secret easy to spot. */
export function newWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString('base64url')}`;
}

/**
 * The value of the signature header: the time of the request and the
 * HMAC-SHA256, under the whole secret, of that time, a dot and the body. With
 * the time in it, a request that was recorded cannot be played back later.
 */
export function signWebhook(secret: string, body: string, at: Date): string {
  const time = Math.floor(at.getTime() / 1000);
  const mac = createHmac('sha256', secret).update(`${time}.${body}`, 'utf8').digest('hex');
  return `t=${time},v1=${mac}`;
}
