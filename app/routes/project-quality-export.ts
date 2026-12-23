import { toCsv } from '~/domain/csv';
import { categoryTable, countsText } from '~/domain/error-categories';
import { requireUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { logActivity } from '~/models/activity.server';
import { categoryCounts, projectCategories } from '~/models/error-categories.server';
import { requireProject } from '~/models/projects.server';
import { projectQuality } from '~/models/quality.server';

import type { Route } from './+types/project-quality-export';

/** The annotator table from the quality page as CSV. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'viewQuality');
  const [{ annotators, agreement }, { counts }] = await Promise.all([
    projectQuality(project),
    categoryCounts(project.id),
  ]);
  const wrong = categoryTable(counts, projectCategories(project), new Date());
  await logActivity(prisma, {
    orgId: project.orgId,
    projectId: project.id,
    actorId: current.user.id,
    action: 'export.quality',
    detail: { projectName: project.name },
  });
  // labels in a tree, where an answer can be half right
  const halfRight = 'exactFleiss' in agreement;
  const csv = toCsv(
    [
      'annotator',
      'submitted',
      'skipped',
      'reviewed_share',
      'approval_rate',
      'sent_back',
      'avg_qa_score',
      'gold_attempts',
      'gold_accuracy',
      ...(halfRight ? ['gold_exact'] : []),
      'avg_seconds',
      'tasks_per_hour',
      'flagged',
      'spot_checks',
      'spot_checks_would_send_back',
      'what_was_wrong',
    ],
    annotators.map((a) => [
      a.name,
      a.submitted,
      a.skipped,
      a.reviewedShare,
      a.approvalRate,
      a.sentBack,
      a.avgQaScore,
      a.goldAttempts,
      a.goldAccuracy,
      ...(halfRight ? [a.goldExact ?? null] : []),
      a.avgSeconds,
      a.tasksPerHour,
      a.flagged ? 'yes' : 'no',
      a.spotChecks,
      a.spotCheckSendBacks,
      countsText(wrong, a.userId),
    ]),
  );
  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="annotator-quality.csv"',
    },
  });
}
