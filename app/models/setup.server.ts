import { z } from 'zod';

import { isSetupCode, setupCode } from '~/domain/setup';
import { prisma } from '~/lib/db.server';
import { publicUrl, sessionSecret } from '~/lib/env.server';
import { hashPassword } from '~/lib/password.server';

import { createOrganization } from './organizations.server';
import { newPersonSchema } from './people.server';
import { logError } from '~/lib/log.server';

/**
 * The first organisation and its admin, made at `/setup` by whoever can read
 * the log of the server (docs/architecture.md, "The first organisation").
 */

export const setupSchema = newPersonSchema
  .omit({ role: true })
  .extend({
    organisation: z.string().trim().min(2, 'Enter a name').max(100),
    confirm: z.string(),
  })
  .refine((form) => form.password === form.confirm, {
    path: ['confirm'],
    message: 'The passwords do not match.',
  });

/**
 * Whether the first organisation can still be made: only while there is none.
 * Never on a public demo, which makes its own.
 */
export async function setupOpen(): Promise<boolean> {
  if (process.env.PUBLIC_DEMO === 'true') return false;
  return (await prisma.organization.findFirst({ select: { id: true } })) === null;
}

export function rightSetupCode(typed: string): boolean {
  return isSetupCode(typed, sessionSecret());
}

let announced = false;

/**
 * Writes the code to the log while there is no organisation. Runs at the
 * start of the web server, and again when `/setup` is opened in case the
 * database was not there at the start; once per process.
 */
export async function announceSetup(): Promise<void> {
  try {
    if (announced || !(await setupOpen()) || announced) return;
    announced = true;
    // A person reads this one and copies the code, so it is a plain sentence
    // whatever LOG_FORMAT says.
    // eslint-disable-next-line no-console
    console.log(
      `[setup] There is no organisation yet. Open ${publicUrl()}/setup and enter this code: ${setupCode(sessionSecret())}`,
    );
  } catch (error) {
    logError('could not look for an organisation at the start', error);
  }
}

export type FirstOrganization =
  | { ok: true; userId: string; orgId: string; v: number }
  /** `there`: someone else has made it; `email`: the address has an account */
  | { ok: false; reason: 'there' | 'email' };

/**
 * Makes the first organisation. Two forms sent at once are put in line by an
 * advisory lock, and the second one finds the organisation of the first.
 */
export async function createFirstOrganization(
  input: z.infer<typeof setupSchema>,
): Promise<FirstOrganization> {
  // hashed before the transaction, which should not wait for it
  const passwordHash = await hashPassword(input.password);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('first-organization'))`;
    if (await tx.organization.findFirst({ select: { id: true } })) {
      return { ok: false, reason: 'there' };
    }
    // an account can outlive its organisation; its password is not replaced here
    if (await tx.user.findUnique({ where: { email: input.email }, select: { id: true } })) {
      return { ok: false, reason: 'email' };
    }
    const { org, admin } = await createOrganization(tx, {
      name: input.organisation,
      admin: { name: input.name, email: input.email, passwordHash },
      startList: true,
    });
    return { ok: true, userId: admin.id, orgId: org.id, v: admin.sessionVersion };
  });
}
