import { createHmac, timingSafeEqual } from 'node:crypto';

import { sessionSecret } from './env.server';

/**
 * When somebody opened a practice task, signed, for projects that pay practice
 * by the hour: there is no claim that would say since when they worked on it.
 * The page sends it back with the answer.
 */
type Opened = { userId: string; practiceTaskId: string };

const sign = ({ userId, practiceTaskId }: Opened, at: string) =>
  createHmac('sha256', `labeling-portal practice ${sessionSecret()}`)
    .update(`${userId} ${practiceTaskId} ${at}`)
    .digest('base64url')
    .slice(0, 32);

export function markOpened(opened: Opened, now: Date): string {
  const at = String(now.getTime());
  return `${at}.${sign(opened, at)}`;
}

/** The moment, or null for a mark this server did not make for this person and task. */
export function readOpened(mark: string, opened: Opened): Date | null {
  const [at, signature = ''] = mark.split('.');
  if (!/^\d{1,15}$/.test(at)) return null;
  const [given, right] = [Buffer.from(signature), Buffer.from(sign(opened, at))];
  if (given.length !== right.length || !timingSafeEqual(given, right)) return null;
  return new Date(Number(at));
}
