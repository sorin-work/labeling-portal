import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

import { totpKey, TotpKeyMissing } from './env.server';

/**
 * Encrypts the two-step secrets, and the secrets webhooks are signed with, at
 * rest with AES-256-GCM under a key made from `TOTP_KEY`. A secret has to be
 * read back to check a code or to sign, so it cannot be hashed like a
 * password. Each `use` has a key of its own, so a value stored for one is
 * no secret of the other. Stored as `v1.<iv>.<tag>.<ciphertext>`
 * in base64url; the tag makes a changed or mixed-up value fail instead of
 * decrypting to something else. A database dump alone does not give the
 * secrets away.
 */
export type SecretUse = 'totp' | 'webhook';

function key(use: SecretUse): Buffer {
  return createHash('sha256').update(`labeling-portal ${use} ${totpKey()}`).digest();
}

/** Whether this server has a key, so that a page can say so before anybody types. */
export function hasSecretKey(): boolean {
  try {
    totpKey();
    return true;
  } catch (error) {
    if (error instanceof TotpKeyMissing) return false;
    throw error;
  }
}

export function sealSecret(plain: string, use: SecretUse = 'totp'): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(use), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), body]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

/** The secret, or null when the value was made with another key or changed. */
export function openSecret(sealed: string, use: SecretUse = 'totp'): string | null {
  const [version, iv, tag, body] = sealed.split('.');
  if (version !== 'v1' || !iv || !tag || body === undefined) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key(use), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(body, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}
