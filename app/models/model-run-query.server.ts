import { Prisma } from '@prisma/client';

import type { RunFilter, RunSlice } from '~/domain/model-run-slices';

import { ACCEPTED_SQL } from './review-state.server';

/**
 * The tasks behind the numbers of a model run, as conditions on the task `t`.
 * They read the comparison as it was stored last (`catchUp` in
 * `model-runs.server.ts`), so a list, what is done with it and the number it
 * came from are about the same tasks. A run of another project finds nothing:
 * its answers are to other tasks than the ones the caller's `t` is about.
 *
 * It is a file of its own so that `task-query.server.ts` can use it.
 */

/** An answer that was compared with something: only those count anywhere. */
const JUDGED = Prisma.sql`m.score IS NOT NULL`;

/** The answers `m` of a slice of one run. `missing` is not about answers. */
function answersWhere(slice: Exclude<RunSlice, { of: 'missing' }>): Prisma.Sql {
  const holds = (cell: object) => Prisma.sql`m.cells @> ${JSON.stringify([cell])}::jsonb`;
  const some = (condition: Prisma.Sql) =>
    Prisma.sql`EXISTS (SELECT 1 FROM jsonb_array_elements(m.cells) c WHERE ${condition})`;
  switch (slice.of) {
    case 'right':
      return Prisma.sql`m.score = 1`;
    case 'wrong':
      return Prisma.sql`m.score < 1`;
    case 'agreed':
      return Prisma.sql`m.score < 1 AND m.agreed`;
    case 'open':
      return Prisma.sql`m.score IS NULL`;
    case 'cell':
      return some(Prisma.sql`c ->> 'p' = ${slice.part}
        AND c ->> 't' IS NOT DISTINCT FROM ${slice.truth}::text
        AND c ->> 'm' IS NOT DISTINCT FROM ${slice.model}::text AND NOT c ? 'off'`);
    case 'off':
      return holds({ p: slice.part, t: slice.value, off: true });
    case 'found':
      return some(Prisma.sql`c ->> 'p' = ${slice.part} AND c ->> 't' = ${slice.value}
        AND c ->> 'm' = ${slice.value} AND NOT c ? 'off'`);
    case 'missed':
      return some(Prisma.sql`c ->> 'p' = ${slice.part} AND c ->> 't' = ${slice.value}
        AND (c ->> 'm' IS DISTINCT FROM ${slice.value}::text OR c ? 'off')`);
    case 'extra':
      return some(Prisma.sql`c ->> 'p' = ${slice.part} AND c ->> 'm' = ${slice.value}
        AND (c ->> 't' IS DISTINCT FROM ${slice.value}::text OR c ? 'off')`);
    case 'than':
      return Prisma.sql`m.score = 1 AND m."taskId" IN (${sharedTasks(slice.among)})
        AND EXISTS (SELECT 1 FROM "ModelAnswer" o
                    WHERE o."runId" = ${slice.other} AND o."taskId" = m."taskId" AND o.score < 1)`;
    case 'all':
      return Prisma.sql`m."taskId" IN (${sharedTasks(
        slice.among,
        slice.right ? Prisma.sql`bool_and(m.score = 1)` : Prisma.sql`bool_and(m.score < 1)`,
      )})`;
  }
}

/**
 * The ids of the tasks that all of these runs answered and that had the same
 * result for all of them. Runs of different scopes can meet different ones: a
 * version holds a label that was corrected in the project since.
 */
export function sharedTasks(runs: readonly string[], besides = Prisma.sql`TRUE`): Prisma.Sql {
  const ids = [...new Set(runs)];
  return Prisma.sql`
    SELECT m."taskId" FROM "ModelAnswer" m
    WHERE m."runId" = ANY(${ids}::text[]) AND ${JUDGED}
    GROUP BY m."taskId"
    HAVING count(*) = ${ids.length}::int AND count(DISTINCT m.truth) = 1 AND ${besides}`;
}

/** People agreed on none of several labels, which `compareAnswer` takes for no result either. */
const NO_LABELS = '{"labels": []}';

/**
 * Tasks among those the run is about that have a result and no answer of the
 * model. For a version that is what it holds and for the others the finished
 * tasks as they are now, without gold and test questions like in an export.
 */
function missingWhere(run: string): Prisma.Sql {
  return Prisma.sql`(
    NOT EXISTS (SELECT 1 FROM "ModelAnswer" m WHERE m."runId" = ${run} AND m."taskId" = t.id)
    AND EXISTS (
      SELECT 1 FROM "ModelRun" r
      WHERE r.id = ${run} AND r."projectId" = t."projectId" AND CASE
        WHEN r.scope = 'VERSION' THEN EXISTS (
          SELECT 1 FROM "DatasetItem" i JOIN "DatasetResult" k ON k.id = i."resultId"
          JOIN "DatasetAnswer" x ON x."projectId" = r."projectId" AND x.key = k."labelKey"
          WHERE i."versionId" = r."versionId" AND i.position = t.position AND i."taskId" = t.id
            AND x.answer <> ${NO_LABELS}::jsonb)
        ELSE t.status = 'COMPLETE' AND NOT t."isGold" AND NOT t."isQualification"
          AND CASE WHEN t.consensus IS NOT NULL THEN t.consensus <> ${NO_LABELS}::jsonb
              ELSE (SELECT count(*) FROM "Assignment" a
                    WHERE a."taskId" = t.id AND ${ACCEPTED_SQL}) = 1 END
          AND (r.scope = 'PROJECT' OR r."batchId" = t."batchId")
      END))`;
}

/** The condition of `TaskFilter.run`. */
export function runWhere({ run, slice }: RunFilter): Prisma.Sql {
  if (slice.of === 'missing') return missingWhere(run);
  return Prisma.sql`t.id IN (
    SELECT m."taskId" FROM "ModelAnswer" m
    WHERE m."runId" = ${run} AND ${answersWhere(slice)})`;
}
