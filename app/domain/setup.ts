/**
 * The code that whoever sets up a new installation reads in the server's log.
 * Pure apart from `node:crypto`.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/** No letters and digits that look alike. */
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/**
 * Twelve characters in groups of four, about 59 bits, worked out from the
 * session secret. So every process and every restart has the same one without
 * keeping it anywhere, and nothing in the database gives it away. It cannot be
 * turned back into the secret.
 */
export function setupCode(secret: string): string {
  const bytes = createHmac('sha256', secret).update('code for the first organisation').digest();
  const chars = Array.from(bytes.subarray(0, 12), (b) => ALPHABET[b % ALPHABET.length]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

/** Whether the typed text is the code, in a time that says nothing about how close it was. */
export function isSetupCode(typed: string, secret: string): boolean {
  const digest = (text: string) =>
    createHash('sha256').update(text.toLowerCase().replace(/[\s-]/g, '')).digest();
  return timingSafeEqual(digest(typed), digest(setupCode(secret)));
}

/** The name of an organisation as its slug: `Müller & Söhne` is `muller-sohne`. */
export function slugOf(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)
    .replace(/-$/, '');
  return slug || 'organisation';
}
