import { Prisma, type Project } from '@prisma/client';

import type { PairwiseAnswer } from '~/domain/answers';
import {
  comparedSides,
  modelsOf,
  parseColumnsForm,
  savedColumns,
  withoutModels,
  type ColumnErrors,
  type ModelColumns,
} from '~/domain/model-columns';
import {
  modelResults,
  type ModelAnswer,
  type ModelResults,
  type ResultTable,
} from '~/domain/model-results';
import { finalAnswer } from '~/domain/outcome';
import { readTaskView, type FieldFilter } from '~/domain/task-filters';
import { prisma } from '~/lib/db.server';

import { logActivity } from './activity.server';
import { projectSchema } from './projects.server';
import { ACCEPTED_SQL } from './review-state.server';
import { fieldCondition, taskFields } from './task-query.server';

/**
 * Names the columns that say which model wrote each side, or takes the names
 * away. The schema is read under the same lock as in `updateProject`, which
 * refuses a schema that shows one of them, so the task page never does.
 */
export async function setModelColumns(
  projectId: string,
  form: FormData,
  actorId: string,
): Promise<
  | { ok: true; changed: boolean; before: ModelColumns | null; columns: ModelColumns | null }
  | { ok: false; errors: ColumnErrors }
> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR NO KEY UPDATE`;
    const project = await tx.project.findUniqueOrThrow({ where: { id: projectId } });
    const parsed = parseColumnsForm(form, projectSchema(project));
    if (!parsed.ok) return parsed;
    const before = savedColumns(project);
    const columns = parsed.value;
    if (before?.a === columns?.a && before?.b === columns?.b) {
      return { ok: true, changed: false, before, columns };
    }
    await tx.project.update({
      where: { id: projectId },
      data: { modelColumns: columns ?? Prisma.DbNull },
    });
    await logActivity(tx, {
      orgId: project.orgId,
      projectId,
      actorId,
      action: 'project.model_columns',
      detail: { from: before, to: columns },
    });
    return { ok: true, changed: true, before, columns };
  });
}

/** The fields of the imported rows that are neither shown to annotators nor name a model. */
export async function otherFields(project: Project): Promise<string[]> {
  const sides = comparedSides(projectSchema(project));
  const fields = Object.keys(
    withoutModels(project, Object.fromEntries((await taskFields(project)).map((f) => [f, null]))),
  );
  const shown = sides ? [sides.promptField, sides.responseAField, sides.responseBField] : [];
  return fields.filter((field) => field !== 'id' && !shown.includes(field));
}

/** The condition in an address, written as the task table writes the first of its own. */
export function readResultsFilter(params: URLSearchParams): FieldFilter | null {
  return readTaskView(params).filter.fields.at(0) ?? null;
}

const VALUES_SHOWN = 30;

/** The values most tasks have in a field, for the list a manager picks from. */
export async function fieldValues(projectId: string, field: string): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ value: string }>>`
    SELECT t.data ->> ${field}::text AS value
    FROM "Task" t
    WHERE t."projectId" = ${projectId} AND NOT t."isGold" AND NOT t."isQualification"
      AND length(t.data ->> ${field}::text) BETWEEN 1 AND 100
    GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT ${VALUES_SHOWN}`;
  return rows.map((row) => row.value);
}

/**
 * The accepted answers to the project's regular tasks as they count in the
 * end (`finalAnswer`), with the models behind the two sides. Gold tasks and
 * test questions stay out: their answers check people. How a task was settled
 * in adjudication is no further answer. Read in two statements, like the
 * quality page: the answers, then the reviews of those that were corrected,
 * since nothing else changes what an answer says.
 */
async function acceptedComparisons(
  project: Pick<Project, 'id'>,
  columns: ModelColumns,
  filter: FieldFilter | null,
): Promise<ModelAnswer[]> {
  const where = Prisma.sql`a."projectId" = ${project.id} AND ${ACCEPTED_SQL}
    AND NOT t."isGold" AND NOT t."isQualification"
    AND ${filter ? fieldCondition(filter) : Prisma.sql`TRUE`}`;
  // the rationale is the bulk of an answer and says nothing here
  const verdict = (answer: Prisma.Sql) =>
    Prisma.sql`jsonb_build_object('preference', ${answer} -> 'preference', 'scores', ${answer} -> 'scores')`;
  const [rows, reviews] = await Promise.all([
    prisma.$queryRaw<
      Array<{ id: string; taskId: string; a: string | null; b: string | null; answer: unknown }>
    >`
      SELECT a.id, a."taskId", ${verdict(Prisma.sql`a.answer`)} AS answer,
        left(t.data ->> ${columns.a}::text, 200) AS a, left(t.data ->> ${columns.b}::text, 200) AS b
      FROM "Assignment" a JOIN "Task" t ON t.id = a."taskId"
      WHERE ${where}`,
    prisma.$queryRaw<
      Array<{
        assignmentId: string;
        decision: string;
        createdAt: Date;
        overturnedAt: Date | null;
        correctedAnswer: unknown;
      }>
    >`
      SELECT r."assignmentId", r.decision::text AS decision, r."createdAt", r."overturnedAt",
        CASE WHEN jsonb_typeof(r."correctedAnswer") = 'object'
          THEN ${verdict(Prisma.sql`r."correctedAnswer"`)} END AS "correctedAnswer"
      FROM "Review" r
      JOIN "Assignment" a ON a.id = r."assignmentId"
      JOIN "Task" t ON t.id = a."taskId"
      WHERE ${where} AND EXISTS (
        SELECT 1 FROM "Review" f WHERE f."assignmentId" = a.id AND f.decision = 'FIX')`,
  ]);
  const byAnswer = new Map<string, typeof reviews>();
  for (const review of reviews) {
    const list = byAnswer.get(review.assignmentId);
    if (list) list.push(review);
    else byAnswer.set(review.assignmentId, [review]);
  }
  return rows.flatMap((row) => {
    const final = finalAnswer<Partial<PairwiseAnswer>>(row.answer, byAnswer.get(row.id) ?? []);
    if (!final.preference) return [];
    return [
      {
        taskId: row.taskId,
        ...modelsOf({ a: 'a', b: 'b' }, { a: row.a, b: row.b }),
        preference: final.preference,
        scores: final.scores,
      },
    ];
  });
}

export type ProjectResults = {
  columns: ModelColumns;
  dimensions: Array<{ key: string; label: string }>;
  results: ModelResults;
};

/** The results of a comparison project, or null when it has no sides or names no columns. */
export async function projectResults(
  project: Project,
  filter: FieldFilter | null,
): Promise<ProjectResults | null> {
  const sides = comparedSides(projectSchema(project));
  const columns = savedColumns(project);
  if (!sides || !columns) return null;
  const answers = await acceptedComparisons(project, columns, filter);
  const dimensions = sides.dimensions.map(({ key, label }) => ({ key, label }));
  return {
    columns,
    dimensions,
    results: modelResults(
      answers,
      dimensions.map((d) => d.key),
    ),
  };
}

/** The download in the audit trail, with what it held. */
export function logResultsExport(
  project: Pick<Project, 'id' | 'orgId' | 'name'>,
  actorId: string,
  table: ResultTable,
  filter: FieldFilter | null,
) {
  return logActivity(prisma, {
    orgId: project.orgId,
    projectId: project.id,
    actorId,
    action: 'export.model_results',
    detail: {
      projectName: project.name,
      table,
      ...(filter ? { field: filter.field } : {}),
    },
  });
}
