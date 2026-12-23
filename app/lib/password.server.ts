import bcrypt from 'bcryptjs';

const ROUNDS = process.env.NODE_ENV === 'test' ? 4 : 10;

export const MIN_PASSWORD_LENGTH = 8;

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, ROUNDS);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

let decoy: Promise<string> | null = null;

/**
 * For the sign-in: takes as long when there is no account or no password yet,
 * so that the time of an answer does not say which emails have one.
 */
export async function verifySignIn(password: string, hash: string | undefined): Promise<boolean> {
  if (hash?.startsWith('$2')) return verifyPassword(password, hash);
  decoy ??= hashPassword('nobody has this password');
  await verifyPassword(password, await decoy);
  return false;
}
