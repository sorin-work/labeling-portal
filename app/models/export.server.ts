import { createHash } from 'node:crypto';

import { Prisma, type Project } from '@prisma/client';

import { consensusSource } from '~/domain/adjudication';
import type { Answer } from '~/domain/answers';
import type { ExportTask } from '~/domain/export';
import { finalAnswer, standingReviews } from '~/domain/outcome';
import type { TaskCursor, TaskSelection } from '~/domain/task-filters';
import { prisma } from '~/lib/db.server';

import { ACCEPTED } from './review-state.server';
import { countTasks, selectionWhere, taskPage, type TaskPage } from './task-query.server';

type Db = typeof prisma | Prisma.TransactionClient;

export type ExportScope = 'complete' | 'all';

export type ExportOptions = {
  scope: ExportScope;
  batchId?: string | null;
  /**
   * How an annotation names its annotator: a pseudonym that is stable within
   * the project, or the email address. A pseudonym does not need the address,
   * so it is not read at all. `id` is for a version of the dataset, which keeps
   * the id and names people when it is downloaded.
   */
  annotators: 'pseudonym' | 'email' | 'id';
  /** "labels" formats only use the answers; the rest is not read for them */
  needs: 'annotations' | 'labels';
  /** with the versions of the instructions each annotation was made under */
  versions?: boolean;
  /** only these tasks of the project (the task table); gold and qualification tasks still stay out */
  selection?: TaskSelection | null;
};

/** Tasks are read this many at a time, so memory does not grow with the project. */
const PAGE = 200;

/**
 * A name for an annotator that says nothing about the person and is the same
 * in every export of the project: exports get passed around. It differs from
 * project to project, so two exports cannot be joined on it.
 */
export function pseudonym(projectId: string, userId: string): string {
  const hash = createHash('sha256').update(`${projectId}:${userId}`).digest('hex');
  return `ann_${hash.slice(0, 8)}`;
}

/** Which tasks an export holds: never gold or qualification tasks, never another project's. */
export function exportWhere(
  projectId: string,
  scope: ExportScope,
  batchId?: string | null,
): Prisma.TaskWhereInput {
  return {
    projectId,
    ...(batchId ? { batchId } : {}),
    isQualification: false,
    isGold: false,
    ...(scope === 'complete' ? { status: 'COMPLETE' } : {}),
  };
}

export function countExportTasks(
  project: Project,
  scope: ExportScope,
  batchId?: string | null,
  db: Db = prisma,
) {
  return db.task.count({ where: exportWhere(project.id, scope, batchId) });
}

/** The tasks of a selection that an export holds, by the rule of `exportWhere`. */
function exportable(project: Project, selection: TaskSelection): Prisma.Sql {
  return Prisma.sql`${selectionWhere(project, selection)}
    AND NOT t."isGold" AND NOT t."isQualification"`;
}

export async function countExportSelection(
  project: Project,
  selection: TaskSelection,
  db: Db = prisma,
): Promise<number> {
  const all = 2 ** 31 - 2;
  return (await countTasks(exportable(project, selection), all, db)).count;
}

type Cursor = { position: number; id: string };

/** One page of tasks after `cursor`, with only the columns an export uses. */
function exportPage(
  db: Db,
  where: Prisma.TaskWhereInput,
  cursor: Cursor | null,
  detailed: boolean,
  withEmail: boolean,
  withVersions: boolean,
) {
  return db.task.findMany({
    where: cursor
      ? {
          AND: [
            where,
            {
              OR: [
                { position: { gt: cursor.position } },
                { position: cursor.position, id: { gt: cursor.id } },
              ],
            },
          ],
        }
      : where,
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
    take: PAGE,
    select: {
      id: true,
      externalId: true,
      position: true,
      data: true,
      status: true,
      consensus: true,
      adjudicatedAt: true,
      importedFrom: true,
      agreement: true,
      suggestion: true,
      suggestionSource: true,
      batch: { select: { name: true } },
      assignments: {
        where: ACCEPTED,
        orderBy: [{ submittedAt: 'asc' }, { id: 'asc' }],
        select: {
          answer: true,
          userId: true,
          reviewStatus: detailed,
          activeSeconds: detailed,
          submittedAt: detailed,
          fromSuggestion: detailed,
          suggestionUnchanged: detailed,
          instructionsAtClaim: withVersions,
          instructionsAtHandIn: withVersions,
          user: withEmail ? { select: { email: true } } : false,
          reviews: {
            // a spot check is picked, not drawn, and never corrects: its
            // score is not the work's review score
            where: { spotCheck: false },
            orderBy: { createdAt: 'asc' },
            select: {
              decision: true,
              correctedAnswer: true,
              createdAt: true,
              overturnedAt: true,
              qaScore: detailed,
            },
          },
        },
      },
    },
  });
}

/**
 * The tasks of an export with their accepted annotations, one at a time, in
 * import order. They are read in pages by position, and only the columns an
 * export uses are selected: an assignment's draft, its frozen rate and its
 * pay dates are never read here. The pages are statements of their own: pass a
 * transaction that reads one snapshot (`db`) when they must show one moment.
 */
export async function* exportTasks(
  project: Project,
  options: ExportOptions,
  db: Db = prisma,
): AsyncGenerator<ExportTask> {
  const detailed = options.needs === 'annotations';
  const withEmail = detailed && options.annotators === 'email';
  const withVersions = detailed && options.versions === true;
  const where = exportWhere(project.id, options.scope, options.batchId);
  const { selection } = options;
  let cursor: Cursor | null = null;
  let after: TaskCursor | null = null;
  for (;;) {
    const chosen: TaskPage | null = selection
      ? await taskPage(
          exportable(project, selection),
          { key: 'position', desc: false },
          { after },
          PAGE,
          db,
        )
      : null;
    const tasks: Awaited<ReturnType<typeof exportPage>> = await exportPage(
      db,
      chosen ? { AND: [where, { id: { in: chosen.ids } }] } : where,
      chosen ? null : cursor,
      detailed,
      withEmail,
      withVersions,
    );
    for (const task of tasks) {
      yield {
        id: task.id,
        position: task.position,
        externalId: task.externalId,
        batch: task.batch.name,
        data: task.data as Record<string, unknown>,
        status: task.status,
        consensus: task.consensus as Answer | null,
        consensusSource: consensusSource(task),
        agreement: task.agreement,
        suggestion:
          task.suggestion === null
            ? null
            : { answer: task.suggestion as Answer, source: task.suggestionSource ?? 'file' },
        annotations: task.assignments.map((a) => {
          // the score of the last review that gave one and was not overturned
          const scored = standingReviews(a.reviews).filter((r) => r.qaScore != null);
          return {
            annotator:
              options.annotators === 'id'
                ? a.userId
                : (a.user?.email ?? pseudonym(project.id, a.userId)),
            answer: finalAnswer<Answer>(a.answer, a.reviews),
            reviewStatus: a.reviewStatus ?? null,
            qaScore: scored.length ? (scored[scored.length - 1].qaScore ?? null) : null,
            activeSeconds: a.activeSeconds ?? 0,
            submittedAt: a.submittedAt?.toISOString() ?? null,
            fromSuggestion: a.fromSuggestion ?? false,
            suggestionUnchanged: a.suggestionUnchanged ?? null,
            ...(withVersions
              ? {
                  versions: {
                    claimed: a.instructionsAtClaim ?? null,
                    handedIn: a.instructionsAtHandIn ?? null,
                  },
                }
              : {}),
          };
        }),
      };
    }
    if (chosen) {
      if (!chosen.next) return;
      after = chosen.next;
      continue;
    }
    if (tasks.length < PAGE) return;
    const last: Cursor = tasks[tasks.length - 1];
    cursor = { position: last.position, id: last.id };
  }
}
