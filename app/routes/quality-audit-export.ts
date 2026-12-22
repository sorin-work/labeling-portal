import { toCsv } from '~/domain/csv';
import { labelsIn, readCategories } from '~/domain/error-categories';
import { auditFileName, findingsText, worstSeverity } from '~/domain/quality-audit';
import { requireUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { logActivity } from '~/models/activity.server';
import { projectSchema, requireProject } from '~/models/projects.server';
import { auditItems, requireQualityAudit } from '~/models/quality-audits.server';

import type { Route } from './+types/quality-audit-export';

const COLUMNS = [
  'item',
  'task',
  'external_id',
  'batch',
  'annotator',
  'accepted_by',
  'review_status',
  'submitted_at',
  'verdict',
  'worst_severity',
  'categories',
  'findings',
  'note',
  'audited_by',
  'audited_at',
];

/**
 * The items of an audit as CSV, one row each, in the drawn order. What is
 * about the work is as it stood at the draw, so the file of a closed audit is
 * the same whenever it is downloaded. Notes are what people wrote, so cells
 * are guarded against being run as formulas, like every CSV of the app.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const audit = await requireQualityAudit(current, project.id, params.auditId);
  const items = await auditItems(audit.id);
  const labelOf = labelsIn(readCategories(audit.categories, projectSchema(audit).kind));
  await logActivity(prisma, {
    orgId: project.orgId,
    projectId: project.id,
    actorId: current.user.id,
    action: 'export.quality_audit',
    detail: { auditId: audit.id, name: audit.name, open: audit.closedAt === null },
  });
  const csv = toCsv(
    COLUMNS,
    items.map((i) => [
      i.position,
      i.task.position,
      i.task.externalId,
      i.task.batch.name,
      i.annotator.name,
      i.reviewer?.name,
      i.reviewStatus.toLowerCase(),
      i.submittedAt?.toISOString(),
      i.verdict?.toLowerCase(),
      worstSeverity(i.findings)?.toLowerCase(),
      [...new Set(i.findings.map((f) => f.category))].join(' '),
      findingsText(i.findings, labelOf),
      i.note,
      i.auditedBy?.name,
      i.auditedAt?.toISOString(),
    ]),
  );
  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${auditFileName(audit.name)}"`,
      'Cache-Control': 'no-store',
    },
  });
}
