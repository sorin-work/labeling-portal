import { Prisma, type Project } from '@prisma/client';

import { HOLDS_UP, STAGE_KEYS, TASK_STAGES, type TaskStage } from '~/domain/task-stage';
import { prisma, utc } from '~/lib/db.server';

/**
 * The stage of a task (`domain/task-stage.ts`) in SQL, and the board that
 * counts them. `stageSql` and `taskStage` have to give the same answer for
 * every task; `tests/integration/task-stage.test.ts` compares them.
 */

type StageProject = Pick<Project, 'id' | 'overlap'>;

/** Gold tasks and test questions are never done, so they have no stage. */
const REGULAR = Prisma.sql`(NOT t."isGold" AND NOT t."isQualification")`;

/** What the answers of the open task `t` add up to: one row, as `p`. */
function answersOf(now: Date): Prisma.Sql {
  return Prisma.sql`
    SELECT count(*) AS taken,
           min(COALESCE(GREATEST(a."reviewedAt", a."takenBackAt"), a."submittedAt"))
             FILTER (WHERE a."reviewStatus" = 'SENT_BACK') AS sent_back,
           min(a."claimedAt") FILTER (WHERE a.status = 'ACTIVE') AS in_progress,
           min(a."submittedAt") FILTER (WHERE a."reviewStatus" = 'PENDING') AS in_review,
           count(*) FILTER (WHERE a."reviewStatus" = 'SENT_BACK') AS n_sent_back,
           count(*) FILTER (WHERE a.status = 'ACTIVE') AS n_in_progress,
           count(*) FILTER (WHERE a."reviewStatus" = 'PENDING') AS n_in_review
    FROM "Assignment" a
    WHERE a."taskId" = t.id AND t.status = 'OPEN'
      AND (a.status = 'SUBMITTED' OR (a.status = 'ACTIVE' AND a."expiresAt" > ${utc(now)}))`;
}

/** The stage of task `t`, given its answers as `p`. */
function stageCase(project: StageProject): Prisma.Sql {
  const holds: Record<(typeof HOLDS_UP)[number], Prisma.Sql> = {
    open: Prisma.sql`p.taken < ${project.overlap}::int + t."extraSlots"`,
    sent_back: Prisma.sql`p.n_sent_back > 0`,
    in_progress: Prisma.sql`p.n_in_progress > 0`,
    in_review: Prisma.sql`p.n_in_review > 0`,
  };
  return Prisma.sql`CASE
    WHEN NOT ${REGULAR} THEN NULL
    WHEN t.status = 'COMPLETE' THEN 'complete'
    WHEN t.status = 'ADJUDICATION' THEN 'adjudication'
    ${Prisma.join(
      HOLDS_UP.map((stage) => Prisma.sql`WHEN ${holds[stage]} THEN ${stage}::text`),
      ' ',
    )}
    ELSE 'open' END`;
}

/** The stage of task `t` as one value, for a condition or a column. */
export function stageSql(project: StageProject, now: Date): Prisma.Sql {
  return Prisma.sql`(SELECT ${stageCase(project)} FROM (${answersOf(now)}) p)`;
}

/**
 * "Task `t` is at one of these stages." The status comes first, although the
 * stage implies it: it has an index, and the answers of a task are then only
 * looked at where they decide something.
 */
export function atStage(project: StageProject, stages: TaskStage[], now: Date): Prisma.Sql {
  const statuses = [...new Set(stages.map((stage) => TASK_STAGES[stage].status))];
  const all = [
    REGULAR,
    Prisma.sql`t.status IN (${Prisma.join(statuses.map((s) => Prisma.sql`${s}::"TaskStatus"`))})`,
  ];
  // the stage says more than the status only where several share one
  const decided = STAGE_KEYS.every(
    (stage) => stages.includes(stage) || !statuses.includes(TASK_STAGES[stage].status),
  );
  if (!decided) all.push(Prisma.sql`${stageSql(project, now)} = ANY(${stages}::text[])`);
  return Prisma.sql`(${Prisma.join(all, ' AND ')})`;
}

/** When the wait of task `t` began, by the stage it is at. */
const SINCE: Record<TaskStage, Prisma.Sql> = {
  open: Prisma.sql`t."createdAt"`,
  in_progress: Prisma.sql`p.in_progress`,
  in_review: Prisma.sql`p.in_review`,
  sent_back: Prisma.sql`p.sent_back`,
  adjudication: Prisma.sql`COALESCE(t."escalatedAt", t."createdAt")`,
  complete: Prisma.sql`COALESCE(t."completedAt", t."createdAt")`,
};

/**
 * One row per stage, and one without a stage for gold tasks and test
 * questions: how many tasks, and the first few with the moment their wait
 * began. The longest wait comes first; what is complete waits for nothing,
 * so there it is the latest one.
 */
export function boardSql(
  project: StageProject,
  where: Prisma.Sql,
  take: number,
  now: Date,
): Prisma.Sql {
  const since = Prisma.join(
    STAGE_KEYS.map((stage) => Prisma.sql`WHEN ${stage}::text THEN ${SINCE[stage]}`),
    ' ',
  );
  return Prisma.sql`
    WITH staged AS MATERIALIZED (
      SELECT t.id, t.position, s.stage, CASE s.stage ${since} END AS since
      FROM "Task" t
      CROSS JOIN LATERAL (${answersOf(now)}) p
      CROSS JOIN LATERAL (SELECT ${stageCase(project)} AS stage) s
      WHERE ${where}
    ), placed AS (
      SELECT id, stage, since, count(*) OVER (PARTITION BY stage)::int AS tasks,
             row_number() OVER (
               PARTITION BY stage
               ORDER BY CASE WHEN stage = 'complete' THEN NULL ELSE since END,
                        since DESC, position, id)::int AS place
      FROM staged
    )
    SELECT stage, tasks, id, since FROM placed WHERE place <= ${take} ORDER BY stage, place`;
}

export type BoardColumn = {
  stage: TaskStage;
  count: number;
  /** the tasks on top, and when the wait of each began */
  first: Array<{ id: string; since: Date }>;
};

export type TaskBoard = {
  /** every stage, in the order of the work */
  columns: BoardColumn[];
  /** all tasks in the columns together */
  count: number;
  /** gold tasks and test questions that the filter finds as well */
  unstaged: number;
};

/** The tasks a filter finds, by stage. One statement, so the numbers belong together. */
export async function taskBoard(
  project: StageProject,
  where: Prisma.Sql,
  take: number,
  now = new Date(),
): Promise<TaskBoard> {
  type Row = { stage: TaskStage | null; tasks: number; id: string; since: Date };
  // compiling the statement takes PostgreSQL longer than running it: 200 of
  // 330 ms on 40,000 tasks
  const [, rows] = await prisma.$transaction([
    prisma.$executeRaw`SET LOCAL jit = off`,
    prisma.$queryRaw<Row[]>(boardSql(project, where, take, now)),
  ]);
  const columns = STAGE_KEYS.map((stage) => {
    const here = rows.filter((row) => row.stage === stage);
    return {
      stage,
      count: here[0]?.tasks ?? 0,
      first: here.map(({ id, since }) => ({ id, since })),
    };
  });
  return {
    columns,
    count: columns.reduce((sum, column) => sum + column.count, 0),
    unstaged: rows.find((row) => row.stage === null)?.tasks ?? 0,
  };
}
