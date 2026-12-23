import { randomBytes } from 'node:crypto';

import type { Prisma } from '@prisma/client';

import { slugOf } from '~/domain/setup';

import { logActivity } from './activity.server';

/**
 * Makes an organisation with its first admin, whose account is new. Whether
 * one may be made is for the caller to decide, in the same transaction. The
 * email must have no account yet: that is a unique constraint, not a check here.
 */
export async function createOrganization(
  tx: Prisma.TransactionClient,
  input: {
    name: string;
    admin: { name: string; email: string; passwordHash: string };
    /** show its admins what to do first, on the dashboard */
    startList?: boolean;
  },
) {
  const base = slugOf(input.name);
  const taken = await tx.organization.findUnique({ where: { slug: base }, select: { id: true } });
  const org = await tx.organization.create({
    data: {
      name: input.name,
      slug: taken ? `${base}-${randomBytes(4).toString('hex')}` : base,
      startList: input.startList ?? false,
    },
  });
  const admin = await tx.user.create({
    data: { ...input.admin, memberships: { create: { orgId: org.id, role: 'ADMIN' } } },
  });
  await logActivity(tx, {
    orgId: org.id,
    actorId: admin.id,
    action: 'org.created',
    detail: { name: org.name },
  });
  return { org, admin };
}
