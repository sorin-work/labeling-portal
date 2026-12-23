import { Prisma, type Project } from '@prisma/client';

import type { PairwiseAnswer, RankingAnswer } from '~/domain/answers';
import {
  modelsOf,
  parseColumnsForm,
  savedColumns,
  withoutModels,
  type ColumnErrors,
  type ModelColumns,
} from '~/domain/model-columns';
import { modelResults, type ModelResults, type ResultTable } from '~/domain/model-results';
import { finalAnswer } from '~/domain/outcome';
import { rankingResults, type RankingResults } from '~/domain/ranking-results';
import { shownFields } from '~/domain/task-schema';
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
    if (sameColumns(before, columns)) {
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

/** The database gives the sides back in an order of its own. */
const sameColumns = (one: ModelColumns | null, other: ModelColumns | null) =>
  one === null || other === null
    ? one === other
    : Object.keys(one).length === Object.keys(other).length &&
      Object.entries(one).every(([side, column]) => other[side] === column);

/** The fields of the imported rows that are neither shown to annotators nor name a model. */
export async function otherFields(project: Project): Promise<string[]> {
  const fields = Object.keys(
    withoutModels(project, Object.fromEntries((await taskFields(project)).map((f) => [f, null]))),
  );
  const shown = shownFields(projectSchema(project));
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

/** What of an answer says which model is better. */
type Verdict = Partial<PairwiseAnswer> & Partial<Pick<RankingAnswer, 'ranking'>>;

/**
 * The accepted answers to the project's regular tasks as they count in the
 * end (`finalAnswer`), with the models behind what was compared. Gold tasks and
 * test questions stay out: their answers check people. How a task was settled
 * in adjudication is no further answer. Read in two statements, like the
 * quality page: the answers, then the reviews of those that were corrected,
 * since nothing else changes what an answer says.
 */
async function acceptedVerdicts(
  project: Pick<Project, 'id'>,
  columns: ModelColumns,
  filter: FieldFilter | null,
): Promise<Array<{ taskId: string; models: Record<string, string | null>; final: Verdict }>> {
  const where = Prisma.sql`a."projectId" = ${project.id} AND ${ACCEPTED_SQL}
    AND NOT t."isGold" AND NOT t."isQualification"
    AND ${filter ? fieldCondition(filter) : Prisma.sql`TRUE`}`;
  // the rationale is the bulk of an answer and says nothing here
  const verdict = (answer: Prisma.Sql) =>
    Prisma.sql`jsonb_build_object('preference', ${answer} -> 'preference',
      'ranking', ${answer} -> 'ranking', 'scores', ${answer} -> 'scores')`;
  const names = Prisma.join(
    Object.entries(columns).map(
      ([side, column]) => Prisma.sql`${side}::text, left(t.data ->> ${column}::text, 200)`,
    ),
  );
  const [rows, reviews] = await Promise.all([
    prisma.$queryRaw<
      Array<{ id: string; taskId: string; models: Record<string, unknown>; answer: unknown }>
    >`
      SELECT a.id, a."taskId", ${verdict(Prisma.sql`a.answer`)} AS answer,
        jsonb_build_object(${names}) AS models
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
  const sides = Object.fromEntries(Object.keys(columns).map((side) => [side, side]));
  return rows.map((row) => ({
    taskId: row.taskId,
    models: modelsOf(sides, row.models),
    final: finalAnswer<Verdict>(row.answer, byAnswer.get(row.id) ?? []),
  }));
}

export type ProjectResults = {
  columns: ModelColumns;
  dimensions: Array<{ key: string; label: string }>;
} & ({ kind: 'pairwise'; results: ModelResults } | { kind: 'ranking'; results: RankingResults });

/** The results of a project that compares answers, or null when it does not or names no columns. */
export async function projectResults(
  project: Project,
  filter: FieldFilter | null,
): Promise<ProjectResults | null> {
  const schema = projectSchema(project);
  const columns = savedColumns(project);
  if ((schema.kind !== 'pairwise' && schema.kind !== 'ranking') || !columns) return null;
  const answers = await acceptedVerdicts(project, columns, filter);
  const dimensions = schema.dimensions.map(({ key, label }) => ({ key, label }));
  const keys = dimensions.map((d) => d.key);
  if (schema.kind === 'ranking') {
    const ranked = answers.flatMap(({ taskId, models, final: { ranking, scores } }) =>
      ranking ? [{ taskId, models, ranking, scores }] : [],
    );
    return { kind: 'ranking', columns, dimensions, results: rankingResults(ranked, keys) };
  }
  const compared = answers.flatMap(({ taskId, models, final: { preference, scores } }) =>
    preference ? [{ taskId, a: models.a, b: models.b, preference, scores }] : [],
  );
  return { kind: 'pairwise', columns, dimensions, results: modelResults(compared, keys) };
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
