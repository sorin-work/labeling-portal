import { Prisma, type Project } from '@prisma/client';

import {
  activeCategories,
  categoriesText,
  categoryChanges,
  labelsIn,
  parseCategories,
  readCategories,
  type CategoryCount,
  type CategoryErrors,
  type ErrorCategory,
} from '~/domain/error-categories';
import { prisma, utc } from '~/lib/db.server';

import { logActivity } from './activity.server';
import { projectSchema } from './projects.server';

type WithCategories = Pick<Project, 'schema' | 'errorCategories'>;

/** The project's list, removed ones included. */
export function projectCategories(project: WithCategories): ErrorCategory[] {
  return readCategories(project.errorCategories, projectSchema(project).kind);
}

export type SetCategoriesResult =
  { ok: true; changed: boolean } | { ok: false; status: 400 | 409; errors: CategoryErrors };

/**
 * Saves the project's list and whether one is required. `seen` is the list the
 * page showed (`categoriesText`): the save is of the whole list, so one that
 * started from another list would undo what somebody else saved in between.
 * The same form posted twice is one save. A save that changes nothing is no
 * event in the audit trail.
 */
export async function setErrorCategories(
  projectId: string,
  input: { rows: string; seen: string; required: boolean },
  actorId: string,
): Promise<SetCategoriesResult> {
  return prisma.$transaction(async (tx) => {
    // one save at a time, as for the project's other lists
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR NO KEY UPDATE`;
    const project = await tx.project.findUniqueOrThrow({ where: { id: projectId } });
    const before = projectCategories(project);
    const parsed = parseCategories(input.rows, before);
    if (!parsed.ok) return { ok: false, status: 400, errors: parsed.errors };
    const listChanged = categoriesText(before) !== categoriesText(parsed.list);
    if (listChanged && input.seen !== categoriesText(before)) {
      return {
        ok: false,
        status: 409,
        errors: {
          list: 'Someone else changed this list in the meantime, so nothing was saved. Reload the page to see it.',
          rows: {},
        },
      };
    }
    const requiredChanged = project.errorCategoryRequired !== input.required;
    if (!listChanged && !requiredChanged) return { ok: true, changed: false };
    await tx.project.update({
      where: { id: projectId },
      data: {
        ...(listChanged ? { errorCategories: parsed.list } : {}),
        errorCategoryRequired: input.required,
      },
    });
    await logActivity(tx, {
      orgId: project.orgId,
      projectId,
      actorId,
      action: 'project.error_categories',
      detail: {
        ...categoryChanges(before, parsed.list),
        ...(requiredChanged ? { required: input.required } : {}),
      },
    });
    return { ok: true, changed: true };
  });
}

/** A copy of a project starts with what can be picked; it has no records that need the rest. */
export function copiedCategories(project: WithCategories) {
  return project.errorCategories === null
    ? Prisma.DbNull
    : activeCategories(projectCategories(project));
}

/**
 * The reviews that count: decisions that found something wrong, spot checks
 * among them. One that a dispute overturned does not count, and gold is scored
 * and not reviewed, as everywhere on the quality page.
 */
const COUNTED = Prisma.sql`
  FROM "Review" r
  JOIN "Assignment" a ON a.id = r."assignmentId"
  JOIN "Task" t ON t.id = a."taskId"
  JOIN "User" u ON u.id = a."userId"`;
const STANDING = Prisma.sql`
  r."overturnedAt" IS NULL AND r.decision IN ('SEND_BACK', 'FIX')
  AND NOT t."isGold" AND NOT t."isQualification"`;

/** What was picked in a project, by annotator and week of the decision (Monday, UTC). */
export async function categoryCounts(projectId: string): Promise<{
  counts: CategoryCount[];
  /** decisions that found something wrong */
  decisions: number;
  /** of those, how many name a category */
  named: number;
  /** of the ones with a category, how many are spot checks */
  spotChecks: number;
}> {
  const [counts, [totals]] = await Promise.all([
    prisma.$queryRaw<CategoryCount[]>`
      SELECT a."userId", u.name, to_char(date_trunc('week', r."createdAt"), 'YYYY-MM-DD') AS week,
             picked.value->>'category' AS category, count(DISTINCT r.id)::int AS count
      ${COUNTED}
      CROSS JOIN LATERAL jsonb_array_elements(r.categories) picked
      WHERE a."projectId" = ${projectId} AND ${STANDING}
      GROUP BY 1, 2, 3, 4`,
    prisma.$queryRaw<Array<{ decisions: number; named: number; spotChecks: number }>>`
      SELECT count(*)::int AS decisions,
             (count(*) FILTER (WHERE r.categories <> '[]'::jsonb))::int AS named,
             (count(*) FILTER (WHERE r.categories <> '[]'::jsonb AND r."spotCheck"))::int
               AS "spotChecks"
      ${COUNTED}
      WHERE a."projectId" = ${projectId} AND ${STANDING}`,
  ]);
  return { counts, ...totals };
}

/** How many days back "My work" adds up what reviewers found. */
export const MY_CATEGORY_DAYS = 90;

export type MyCategories = Array<{
  projectId: string;
  projectName: string;
  categories: Array<{ key: string; label: string; count: number }>;
}>;

/**
 * What reviewers found in a person's own work lately, by project, the most
 * frequent first. Decisions that a dispute overturned are left out, and so are
 * corrections that are still between review stages or were sent back after,
 * which the annotator is not shown (`decidingReview`). Nothing else is: a count
 * that skips a task would hint that it is gold.
 */
export async function myCategories(userId: string, now = new Date()): Promise<MyCategories> {
  const since = new Date(now.getTime() - MY_CATEGORY_DAYS * 24 * 60 * 60_000);
  const rows = await prisma.$queryRaw<
    Array<{ projectId: string; category: string; count: number }>
  >`
    SELECT a."projectId", picked.value->>'category' AS category,
           count(DISTINCT r.id)::int AS count
    FROM "Review" r
    JOIN "Assignment" a ON a.id = r."assignmentId"
    CROSS JOIN LATERAL jsonb_array_elements(r.categories) picked
    WHERE a."userId" = ${userId} AND a.status = 'SUBMITTED'
      AND r."overturnedAt" IS NULL AND r.decision IN ('SEND_BACK', 'FIX')
      AND NOT (r.decision = 'FIX' AND a."reviewStatus" IN ('PENDING', 'SENT_BACK'))
      AND r."createdAt" >= ${utc(since)}
    GROUP BY 1, 2`;
  if (rows.length === 0) return [];
  const projects = await prisma.project.findMany({
    where: { id: { in: [...new Set(rows.map((r) => r.projectId))] } },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, schema: true, errorCategories: true },
  });
  return projects.map((project) => {
    const labelOf = labelsIn(projectCategories(project));
    return {
      projectId: project.id,
      projectName: project.name,
      categories: rows
        .filter((r) => r.projectId === project.id)
        .map((r) => ({ key: r.category, label: labelOf(r.category), count: r.count }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    };
  });
}
