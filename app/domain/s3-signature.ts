import { createHash, createHmac } from 'node:crypto';

/**
 * Signature Version 4, the way every S3-compatible service wants its requests
 * signed: a canonical text of the request, hashed, then signed with a key that
 * is made from the secret for one day, one region and one service. Tested
 * against the examples in the documentation of Amazon S3.
 */

export type S3Key = { accessKeyId: string; secretAccessKey: string; region: string };

const ALGORITHM = 'AWS4-HMAC-SHA256';
/** Stands for the hash of a body that is not part of the signature. */
const UNSIGNED = 'UNSIGNED-PAYLOAD';

export const sha256Hex = (data: string | Uint8Array) =>
  createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, text: string) =>
  createHmac('sha256', key).update(text).digest();

/** RFC 3986: everything but letters, digits and `-._~` as `%XX`. */
const encode = (text: string) =>
  encodeURIComponent(text).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/** `20130524T000000Z` */
const stamp = (now: Date) => now.toISOString().replace(/[-:]|\.\d{3}/g, '');

function sign(
  key: S3Key,
  request: { method: string; url: URL; headers: Record<string, string>; payload: string },
  time: string,
): { scope: string; signedHeaders: string; signature: string } {
  const names = Object.keys(request.headers).sort();
  const signedHeaders = names.join(';');
  const query = [...request.url.searchParams]
    .map(([name, value]) => [encode(name), encode(value)])
    .sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1))
    .map((pair) => pair.join('='))
    .join('&');
  const canonical = [
    request.method,
    // the path of a URL is encoded already; S3 wants it encoded once
    request.url.pathname
      .split('/')
      .map((part) => encode(decodeURIComponent(part)))
      .join('/'),
    query,
    ...names.map((name) => `${name}:${request.headers[name].trim().replace(/ +/g, ' ')}`),
    '',
    signedHeaders,
    request.payload,
  ].join('\n');
  const day = time.slice(0, 8);
  const scope = `${day}/${key.region}/s3/aws4_request`;
  const signingKey = [key.region, 's3', 'aws4_request'].reduce<Buffer>(
    (from, part) => hmac(from, part),
    hmac(`AWS4${key.secretAccessKey}`, day),
  );
  const signature = createHmac('sha256', signingKey)
    .update([ALGORITHM, time, scope, sha256Hex(canonical)].join('\n'))
    .digest('hex');
  return { scope, signedHeaders, signature };
}

/**
 * The headers for a request the server makes itself. `headers` are the ones
 * that go into the signature besides the host, in lower case.
 */
export function signedHeaders(
  key: S3Key,
  request: { method: string; url: URL; headers?: Record<string, string>; body?: Uint8Array },
  now: Date,
): Record<string, string> {
  const time = stamp(now);
  const payload = sha256Hex(request.body ?? '');
  const headers = {
    ...request.headers,
    'x-amz-content-sha256': payload,
    'x-amz-date': time,
  };
  const signed = sign(
    key,
    { ...request, headers: { ...headers, host: request.url.host }, payload },
    time,
  );
  return {
    ...headers,
    authorization: `${ALGORITHM} Credential=${key.accessKeyId}/${signed.scope},SignedHeaders=${signed.signedHeaders},Signature=${signed.signature}`,
  };
}

/**
 * An address that allows one request to whoever has it, for `seconds` from
 * now. `headers` have to be sent exactly as they are here: with the length of
 * the body among them, nothing larger or smaller is taken.
 */
export function signedAddress(
  key: S3Key,
  request: { method: string; url: URL; headers?: Record<string, string>; seconds: number },
  now: Date,
): string {
  const time = stamp(now);
  const url = new URL(request.url);
  const headers = { ...request.headers, host: url.host };
  url.searchParams.set('X-Amz-Algorithm', ALGORITHM);
  url.searchParams.set(
    'X-Amz-Credential',
    `${key.accessKeyId}/${time.slice(0, 8)}/${key.region}/s3/aws4_request`,
  );
  url.searchParams.set('X-Amz-Date', time);
  url.searchParams.set('X-Amz-Expires', String(request.seconds));
  url.searchParams.set('X-Amz-SignedHeaders', Object.keys(headers).sort().join(';'));
  const { signature } = sign(
    key,
    { method: request.method, url, headers, payload: UNSIGNED },
    time,
  );
  url.searchParams.set('X-Amz-Signature', signature);
  return url.toString();
}
