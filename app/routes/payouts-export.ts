import { payCsv, type PayRow } from '~/domain/pay-csv';
import { requireRole } from '~/lib/auth.server';
import { readRange } from '~/lib/dates';
import { prisma } from '~/lib/db.server';
import { logActivity } from '~/models/activity.server';
import { payReport } from '~/models/pay-report.server';

import type { Route } from './+types/payouts-export';

/**
 * CSV with one row per annotator, project and rate, ready for a payroll
 * import. A project whose rate changed within the range has one row per rate.
 * Pay for reviews and practice, bonuses and corrections are rows of their own.
 */
export async function loader({ request }: Route.LoaderArgs) {
  const { membership, user } = await requireRole(request, ['ADMIN', 'PROJECT_MANAGER']);
  const range = readRange(new URL(request.url));
  const projectId = new URL(request.url).searchParams.get('project') || null;
  const { statements } = await payReport(membership.orgId, range, projectId);
  // a project of another organisation is not linked: the report showed none of it
  const project = projectId
    ? await prisma.project.findFirst({
        where: { id: projectId, orgId: membership.orgId },
        select: { id: true, name: true },
      })
    : null;
  await logActivity(prisma, {
    orgId: membership.orgId,
    projectId: project?.id ?? null,
    actorId: user.id,
    action: 'export.payouts',
    detail: { from: range.from, to: range.to, ...(project ? { projectName: project.name } : {}) },
  });

  const csv = payCsv(
    statements.flatMap((line): PayRow[] => {
      const { name, email } = line;
      return [
        ...line.projects.map((block) => ({ name, email, type: 'work' as const, ...block })),
        ...line.reviews.map((block) => ({ name, email, type: 'review' as const, ...block })),
        ...line.practice.map((block) => ({ name, email, type: 'practice' as const, ...block })),
        ...line.entries.map((entry) => ({ ...entry, name, email, type: 'entry' as const })),
      ];
    }),
  );
  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="payouts-${range.from}-to-${range.to}.csv"`,
    },
  });
}
