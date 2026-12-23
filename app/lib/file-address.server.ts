import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  timingSafeEqual,
} from 'node:crypto';

import { sessionSecret } from './env.server';

/**
 * The address a page gives the browser for a picture of a task:
 *
 *   /files/<sealed>?until=<seconds>&sig=<signature>
 *
 * The sealed part says which file, for which task and for whom. It is encrypted
 * and not just signed, because an annotator is told nothing that identifies a
 * task: ids are made in the order of time, so the older id of a gold copy's
 * picture would give it away. It is the same every time for the same three, so
 * a page that is loaded again can tell that a picture is still the same one.
 *
 * `until` is on a grid of five minutes, so within one step the whole address
 * stays the same and the browser can use what it has.
 */

const GRID_SECONDS = 5 * 60;
/** An address works for at least this long, and for one step of the grid more at most. */
export const ADDRESS_SECONDS = 10 * 60;

type FileGrant = { fileId: string; taskId: string; userId: string };

const key = (use: string) =>
  createHash('sha256').update(`labeling-portal ${use} ${sessionSecret()}`).digest();

const mac = (use: string, text: string) =>
  createHmac('sha256', key(use)).update(text).digest('base64url').slice(0, 32);

function same(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
}

function seal(grant: FileGrant): string {
  const plain = [grant.fileId, grant.taskId, grant.userId].join(' ');
  // made from what is encrypted, so it repeats only when all of it does
  const iv = createHmac('sha256', key('file-iv')).update(plain).digest().subarray(0, 12);
  const cipher = createCipheriv('aes-256-gcm', key('file-seal'), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

/** What a sealed part says, or null when this server did not make it. */
export function openSealed(sealed: string): FileGrant | null {
  const bytes = Buffer.from(sealed, 'base64url');
  if (bytes.length < 29) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key('file-seal'), bytes.subarray(0, 12), {
      authTagLength: 16,
    });
    decipher.setAuthTag(bytes.subarray(12, 28));
    const plain = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    const [fileId, taskId, userId] = plain.toString('utf8').split(' ');
    return { fileId, taskId, userId };
  } catch {
    return null;
  }
}

export function fileAddress(grant: FileGrant, now: Date): string {
  const sealed = seal(grant);
  const seconds = Math.floor(now.getTime() / 1000);
  const until = (Math.floor(seconds / GRID_SECONDS) + 1) * GRID_SECONDS + ADDRESS_SECONDS;
  return `/files/${sealed}?until=${until}&sig=${mac('file-until', `${sealed} ${until}`)}`;
}

/** How long an address still works, or why it does not. */
export function checkAddress(
  sealed: string,
  query: URLSearchParams,
  now: Date,
): { ok: true; secondsLeft: number } | { ok: false; why: 'forged' | 'over' } {
  return checkUntil(query, now, (until) => mac('file-until', `${sealed} ${until}`));
}

/** The signature of the address an upload is sent to when the app itself takes it in. */
export function uploadSignature(uploadId: string, until: number): string {
  return mac('file-upload', `${uploadId} ${until}`);
}

export function checkUploadAddress(uploadId: string, query: URLSearchParams, now: Date) {
  return checkUntil(query, now, (until) => uploadSignature(uploadId, until));
}

function checkUntil(query: URLSearchParams, now: Date, expected: (until: number) => string) {
  const text = query.get('until') ?? '';
  const until = /^\d{1,12}$/.test(text) ? Number(text) : 0;
  if (!same(query.get('sig') ?? '', expected(until))) {
    return { ok: false, why: 'forged' } as const;
  }
  const secondsLeft = until - Math.floor(now.getTime() / 1000);
  if (secondsLeft <= 0) return { ok: false, why: 'over' } as const;
  return { ok: true, secondsLeft } as const;
}
