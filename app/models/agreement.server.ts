import type { Project } from '@prisma/client';

import {
  categoricalField,
  categoricalValue,
  fleissKappa,
  isCategorical,
  likenessFor,
} from '~/domain/agreement';
import type { Answer } from '~/domain/answers';
import { round } from '~/domain/geometry';
import type { TaskSchema } from '~/domain/task-schema';
import { prisma } from '~/lib/db.server';

import { projectSchema } from './projects.server';

/**
 * How well the people of a project agree, and how often they are right on gold
 * tasks, as one number each. The quality page and the page over all projects
 * both read them here, for one project or for many in the same statements.
 */

export type AgreementNumbers = {
  /** the project has kappa; without it the mean of its tasks is what there is */
  categorical: boolean;
  fleiss: number | null;
  /** labels in a tree: the kappa for which only the same answer counts */
  exactFleiss?: number | null;
  /** across the completed tasks */
  meanTaskAgreement: number | null;
  completedTasks: number;
};

/** A task's answers, as JSON texts, and how many tasks of the project have the same ones. */
type SameAnswers = { projectId: string; answers: string[]; tasks: number };

/**
 * The answers to the ordinary tasks that have two or more, counted by the
 * database, so that a project with 40,000 tasks and three labels comes back as
 * a handful of rows. An answer is the one that counts: the correction of a
 * reviewer that stands, or what was handed in. That is `finalAnswer` of
 * domain/outcome.ts, and all-projects.test.ts compares the two.
 */
async function answersByTask(
  asked: ReadonlyArray<{ id: string; field: string }>,
): Promise<SameAnswers[]> {
  if (asked.length === 0) return [];
  return prisma.$queryRaw<SameAnswers[]>`
    WITH asked AS (
      SELECT * FROM unnest(${asked.map((p) => p.id)}::text[], ${asked.map((p) => p.field)}::text[])
        AS p(id, field)
    ),
    fixes AS (
      SELECT DISTINCT ON (r."assignmentId") r."assignmentId", r."correctedAnswer", r."createdAt"
      FROM "Review" r
      JOIN "Assignment" a ON a.id = r."assignmentId"
      JOIN asked p ON p.id = a."projectId"
      WHERE r.decision = 'FIX' AND r."overturnedAt" IS NULL
        AND jsonb_typeof(r."correctedAnswer") <> 'null'
      ORDER BY r."assignmentId", r."createdAt" DESC
    ),
    standing AS (
      SELECT f."assignmentId", f."correctedAnswer" FROM fixes f
      WHERE NOT EXISTS (
        SELECT 1 FROM "Review" r
        WHERE r."assignmentId" = f."assignmentId" AND r.decision = 'SEND_BACK'
          AND r."overturnedAt" IS NULL AND r."createdAt" > f."createdAt")
    ),
    given AS (
      SELECT a."projectId", a."taskId",
             (COALESCE(s."correctedAnswer", a.answer) -> p.field)::text AS answer
      FROM asked p
      JOIN "Assignment" a ON a."projectId" = p.id
      JOIN "Task" t ON t.id = a."taskId"
      LEFT JOIN standing s ON s."assignmentId" = a.id
      WHERE a.status = 'SUBMITTED' AND a.answer IS NOT NULL AND NOT t."isGold"
    ),
    per_task AS (
      SELECT "projectId", array_agg(answer ORDER BY answer) AS answers
      FROM given WHERE answer IS NOT NULL
      GROUP BY "projectId", "taskId" HAVING count(*) >= 2
    )
    SELECT "projectId", answers, count(*)::int AS tasks
    FROM per_task GROUP BY "projectId", answers
    ORDER BY "projectId", answers`;
}

/** What kappa needs of the counted answers: the categories of a task, and how often. */
function categories(schema: TaskSchema, field: string, rows: readonly SameAnswers[]) {
  const known = new Map<string, string | null>();
  const categoryOf = (text: string) => {
    let value = known.get(text);
    if (value === undefined) {
      value = categoricalValue(schema, { [field]: JSON.parse(text) } as unknown as Answer);
      known.set(text, value);
    }
    return value;
  };
  return {
    items: rows.map((row) => row.answers.map(categoryOf).filter((v) => v !== null)),
    times: rows.map((row) => row.tasks),
  };
}

const rounded = (value: number | null) => (value === null ? null : round(value, 3));

/**
 * `loaded` has the categories per task of projects whose answers the caller
 * has read already (the quality page needs them for its pairs), so that they
 * are not read again. all-projects.test.ts holds both ways against each other.
 */
export async function projectAgreements(
  projects: ReadonlyArray<Pick<Project, 'id' | 'schema'>>,
  loaded: ReadonlyMap<string, string[][]> = new Map(),
): Promise<Map<string, AgreementNumbers>> {
  const known = projects.map((project) => {
    const schema = projectSchema(project);
    return { id: project.id, schema, field: categoricalField(schema) };
  });
  const [rows, completed] = await Promise.all([
    answersByTask(
      known.flatMap(({ id, field }) => (field === null || loaded.has(id) ? [] : [{ id, field }])),
    ),
    prisma.task.groupBy({
      by: ['projectId'],
      where: { projectId: { in: known.map((p) => p.id) }, status: 'COMPLETE' },
      _avg: { agreement: true },
      _count: { _all: true },
    }),
  ]);
  const answers = new Map<string, SameAnswers[]>();
  for (const row of rows) {
    const list = answers.get(row.projectId);
    if (list) list.push(row);
    else answers.set(row.projectId, [row]);
  }
  const done = new Map(completed.map((row) => [row.projectId, row]));
  return new Map(
    known.map(({ id, schema, field }) => {
      const likeness = likenessFor(schema);
      const own = loaded.get(id);
      const { items, times } = own
        ? { items: own, times: undefined }
        : field === null
          ? { items: [], times: [] }
          : categories(schema, field, answers.get(id) ?? []);
      return [
        id,
        {
          categorical: isCategorical(schema),
          fleiss: rounded(fleissKappa(items, likeness, times)),
          ...(likeness ? { exactFleiss: rounded(fleissKappa(items, null, times)) } : {}),
          meanTaskAgreement: rounded(done.get(id)?._avg.agreement ?? null),
          completedTasks: done.get(id)?._count._all ?? 0,
        },
      ];
    }),
  );
}

export type GoldNumbers = {
  /** the mean score of the answers below, 0 to 1 */
  accuracy: number | null;
  /** scored answers to gold tasks that are not retired */
  answers: number;
};

/** The gold accuracy of everybody together: each answer counts once, whoever gave it. */
export async function projectGold(projectIds: string[]): Promise<Map<string, GoldNumbers>> {
  const rows = await prisma.assignment.groupBy({
    by: ['projectId'],
    where: {
      projectId: { in: projectIds },
      status: 'SUBMITTED',
      goldScore: { not: null },
      task: { isGold: true, goldRetiredAt: null },
    },
    _avg: { goldScore: true },
    _count: { _all: true },
  });
  const found = new Map(rows.map((row) => [row.projectId, row]));
  return new Map(
    projectIds.map((id) => {
      const row = found.get(id);
      const mean = row?._avg.goldScore ?? null;
      return [
        id,
        { accuracy: mean === null ? null : round(mean, 4), answers: row?._count._all ?? 0 },
      ];
    }),
  );
}
