import { templateFileName, writeTemplateFile } from '~/domain/template-file';
import { requireRole } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { notFound } from '~/lib/http';
import { logActivity } from '~/models/activity.server';
import { findTemplate } from '~/models/templates.server';

import type { Route } from './+types/template-export';

/** A template of the organisation as a file. The rate it was saved with is not in it. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const { membership, user } = await requireRole(request, ['ADMIN', 'PROJECT_MANAGER']);
  const template = await findTemplate(membership.orgId, params.templateId);
  if (typeof template === 'string') throw notFound('Template not found');
  // recorded before the file is sent, like every download
  await logActivity(prisma, {
    orgId: membership.orgId,
    actorId: user.id,
    action: 'export.template',
    detail: { templateId: template.ref, name: template.name },
  });
  return new Response(writeTemplateFile(template), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${templateFileName(template.name)}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  });
}
