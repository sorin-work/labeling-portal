import type { Role } from '@prisma/client';

/**
 * The public demo (`PUBLIC_DEMO=true`): everybody who presses "Try it" gets an
 * organisation of their own with the demo data, for a day. They are strangers
 * from the internet, so whatever reaches out of the app, lets somebody else in
 * or grows without an end is off. This is the list; the server asks
 * `offInDemo` or `refuseInDemo` (lib/public-demo.server.ts) and nothing else.
 */
export const DEMO_OFF = {
  webhooks: 'Webhooks are off in this demo.',
  mail: 'Mail is off in this demo.',
  tokens: 'API tokens are off in this demo.',
  model: 'The language model is off in this demo.',
  outside_pictures: 'Pictures from other sites are off in this demo.',
  files: 'Pictures of your own are off in this demo.',
  large_imports: 'Large imports are off in this demo.',
  people: 'Adding, changing and removing people is off in this demo.',
  passwords: 'Passwords are off in this demo.',
  two_step: 'Two-step sign-in is off in this demo.',
  sessions: 'Signing out everywhere is off in this demo.',
} as const satisfies Record<string, string>;

export type DemoOff = keyof typeof DEMO_OFF;

/** How long a visitor has their organisation. */
export const DEMO_HOURS = 24;
/** Organisations that wait for a visitor. Making one takes seconds. */
export const DEMO_READY = 3;
/** The most that visitors have at the same time. */
export const DEMO_AT_ONCE = 100;
/** Demos one client address can start in an hour. */
export const DEMO_STARTS_PER_HOUR = 5;
/** What one organisation may post in a minute, and in its whole life. */
export const DEMO_POSTS_PER_MINUTE = 120;
export const DEMO_POSTS = 2000;
/** The largest form, apart from an import. */
export const DEMO_FORM_BYTES = 128 * 1024;

/** An import in the demo, and the tasks that imports fill an organisation up to. */
export const DEMO_IMPORT_ROWS = 200;
export const DEMO_IMPORT_BYTES = 256 * 1024;
export const DEMO_TASKS = 3000;
export const DEMO_IMPORTS_ARE_SMALL = `An import in this demo has at most ${DEMO_IMPORT_ROWS} rows and ${DEMO_IMPORT_BYTES / 1024} KB. Nothing was imported.`;
export const DEMO_IS_FULL = `This demo holds at most ${DEMO_TASKS.toLocaleString('en-GB')} tasks. Nothing was imported.`;

/**
 * Whose place a visitor takes in each role, by the start of the address
 * (`PEOPLE` in prisma/seed.ts). Nobody becomes the admin: what only admins do
 * is about people, passwords and closing the pay.
 */
export const DEMO_PEOPLE: Record<Role, string | null> = {
  ADMIN: null,
  PROJECT_MANAGER: 'pm',
  ANNOTATOR: 'annotator',
  REVIEWER: 'reviewer',
  CLIENT: 'client',
};

/** The roles of the bar on top, in its order. */
export const DEMO_ROLES = ['PROJECT_MANAGER', 'ANNOTATOR', 'REVIEWER', 'CLIENT'] as const;
export type DemoRole = (typeof DEMO_ROLES)[number];

export function readDemoRole(value: unknown): DemoRole | null {
  return DEMO_ROLES.find((role) => role === value) ?? null;
}

/** "about 23 hours", "12 minutes": how long until the demo goes away. */
export function timeLeft(endsAt: Date, now: Date): string {
  const minutes = Math.max(1, Math.ceil((endsAt.getTime() - now.getTime()) / 60_000));
  if (minutes < 90) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  return `about ${Math.round(minutes / 60)} hours`;
}

/**
 * What the starts of one visitor are counted under. An IPv6 connection comes
 * with a whole /64 of addresses, any of which its owner can use, so those
 * count as one; an IPv4 address written as IPv6 is the IPv4 address.
 */
export function addressBlock(address: string): string {
  const plain = address.trim().toLowerCase().split('%')[0];
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(plain);
  if (mapped) return mapped[1];
  if (!/^[0-9a-f:.]+$/.test(plain) || !plain.includes(':')) return plain;
  const [head, tail] = plain.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const zeros = plain.includes('::') ? Math.max(0, 8 - left.length - right.length) : 0;
  const groups = [...left, ...Array<string>(zeros).fill('0'), ...right];
  const block = groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, ''));
  return `${block.join(':')}::/64`;
}
