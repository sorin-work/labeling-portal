import { Prisma, type Project } from '@prisma/client';

import { parsePrediction } from '~/domain/prelabel';
import { prisma, retryOnLockConflict } from '~/lib/db.server';

import { logActivity } from './activity.server';
import type { ApiCall } from './api-answers.server';
import { goldLeftOut, RUN_REFUSED } from './llm-suggest.server';
import { projectSchema } from './projects.server';
import { lockNamedTasks, Refused, type ItemError, type TaskRef } from './task-refs.server';

/**
 * Suggested answers from a model that runs somewhere else, for tasks that
 * exist. They are stored like a `_prediction` of an import file, source
 * `file` included, so everything that is said about those holds for them.
 *
 * What an annotator sees never changes under them: only tasks that nobody was
 * ever given are written. And a missing suggestion must not say anything:
 *
 *   - A batch a language model of the portal has worked on is refused. A share
 *     of it has no suggestion on purpose, and filling up the rest would leave
 *     exactly those without one, and mix two models in the comparison.
 *   - Gold tasks are taken like any other and `listUnsuggested` has them
 *     among the others, unmarked. As with the portal's own model, a wrong
 *     suggestion for one is kept. While some gold tasks of the batch still
 *     have none, the batch must not be handing out tasks.
 *   - Gold that was handed out without one can never get one, so then the
 *     batch is refused, by the rule and in the words of the portal's own runs.
 */

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

/** Live gold tasks without a suggestion: what gives them away once their neighbours have one. */
const goldWithout = (batchId: string) =>
  ({
    batchId,
    isGold: true,
    goldRetiredAt: null,
    suggestion: { equals: Prisma.DbNull },
  }) satisfies Prisma.TaskWhereInput;

/** Why the batch takes no suggestions from outside, or null. */
async function batchRefusal(
  db: Db,
  project: Pick<Project, 'status'>,
  batchId: string,
): Promise<string | null> {
  if (project.status === 'ARCHIVED') return 'The project is archived.';
  const [question, asked, runs, leftOut] = await Promise.all([
    db.task.count({ where: { batchId, isQualification: true } }),
    db.task.count({ where: { batchId, suggestionHeldOut: { not: null } } }),
    db.llmSuggestionRun.count({ where: { batchId } }),
    db.task.count({ where: goldLeftOut(batchId) }),
  ]);
  if (question > 0) return RUN_REFUSED.qualification;
  if (asked > 0 || runs > 0) {
    return 'A language model has suggested answers for this batch and left some tasks without one on purpose. More suggestions would show which.';
  }
  return leftOut > 0 ? RUN_REFUSED.gold : null;
}

export type UnsuggestedTask = {
  id: string;
  externalId: string | null;
  data: Record<string, unknown>;
};

/**
 * The tasks of a batch that wait for a suggestion: open, without one, and
 * never given to anybody. In id order, from the one after `after`.
 */
export async function listUnsuggested(
  project: Project,
  batchId: string,
  { after, limit }: { after?: string; limit: number },
): Promise<
  | { ok: true; tasks: UnsuggestedTask[]; next: string | null }
  | { ok: false; status: 404 | 409; error: string }
> {
  const batch = await prisma.batch.count({ where: { id: batchId, projectId: project.id } });
  if (batch === 0) return { ok: false, status: 404, error: 'Batch not found' };
  const refused = await batchRefusal(prisma, project, batchId);
  if (refused) return { ok: false, status: 409, error: refused };
  const rows = await prisma.task.findMany({
    where: {
      batchId,
      status: 'OPEN',
      goldRetiredAt: null,
      suggestion: { equals: Prisma.DbNull },
      assignments: { none: {} },
      ...(after ? { id: { gt: after } } : {}),
    },
    orderBy: { id: 'asc' },
    take: limit + 1,
    select: { id: true, externalId: true, data: true },
  });
  const page = rows.slice(0, limit);
  return {
    ok: true,
    tasks: page.map((t) => ({ ...t, data: t.data as Record<string, unknown> })),
    next: rows.length > limit ? page[page.length - 1].id : null,
  };
}

export type SuggestionsTaken = {
  written: number;
  skipped: Array<{ id: string; externalId: string | null; why: string }>;
  goldWithout: number;
};

/**
 * Stores suggestions for tasks of a batch. One that is not valid refuses them
 * all; a task somebody was given is passed over and said so, since that can
 * happen at any moment. A suggestion nobody has seen is replaced.
 *
 * Locks: the batch, so that no run of the portal's model starts and nobody
 * resumes the batch meanwhile; the tasks in id order; the project shared.
 */
export async function handInSuggestions(
  projectId: string,
  batchId: string,
  items: Array<TaskRef & { answer: unknown }>,
  actorId: string,
  api: ApiCall<SuggestionsTaken>,
  now = new Date(),
): Promise<({ ok: true } & SuggestionsTaken) | { ok: false; status: number; errors: ItemError[] }> {
  try {
    const taken = await retryOnLockConflict(() =>
      prisma.$transaction(
        async (tx) => {
          const result = await writeIn(tx, projectId, batchId, items, actorId, api, now);
          if (result.written > 0) await api.keep(tx, result);
          return result;
        },
        { timeout: 30_000 },
      ),
    );
    return { ok: true, ...taken };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, status: error.status, errors: error.errors };
    throw error;
  }
}

async function writeIn(
  tx: Tx,
  projectId: string,
  batchId: string,
  items: Array<TaskRef & { answer: unknown }>,
  actorId: string,
  api: ApiCall<SuggestionsTaken>,
  now: Date,
): Promise<SuggestionsTaken> {
  const no = (status: 404 | 409, message: string) => new Refused(status, [{ path: '', message }]);
  await tx.$queryRaw`
    SELECT id FROM "Batch" WHERE id = ${batchId} AND "projectId" = ${projectId} FOR UPDATE`;
  const batch = await tx.batch.findFirst({ where: { id: batchId, projectId } });
  if (!batch) throw no(404, 'Batch not found');
  const { tasks, errors } = await lockNamedTasks(tx, { projectId, batchId }, 'suggestions', items);
  await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR SHARE`;
  const project = await tx.project.findUniqueOrThrow({ where: { id: projectId } });
  const refused = await batchRefusal(tx, project, batchId);
  if (refused) throw no(409, refused);
  if (errors.length > 0) throw new Refused(400, errors);

  const schema = projectSchema(project);
  const wrong: ItemError[] = [];
  const skipped: SuggestionsTaken['skipped'] = [];
  const write: Array<{ id: string; answer: string }> = [];
  for (const [i, task] of tasks.entries()) {
    if (!task) continue;
    const parsed = parsePrediction(schema, task.data as Record<string, unknown>, items[i].answer);
    if (!parsed.ok) {
      wrong.push({ path: `suggestions.${i}.answer`, message: parsed.error });
      continue;
    }
    if (task.handedOut || task.status !== 'OPEN') {
      const why = 'Somebody was given this task already';
      skipped.push({ id: task.id, externalId: task.externalId, why });
      continue;
    }
    write.push({ id: task.id, answer: JSON.stringify(parsed.answer) });
  }
  if (wrong.length > 0) throw new Refused(400, wrong);

  if (write.length > 0) {
    await tx.$executeRaw`
      UPDATE "Task" t SET suggestion = given.answer::jsonb, "suggestionSource" = 'file'
      FROM unnest(${write.map((w) => w.id)}::text[], ${write.map((w) => w.answer)}::text[])
        AS given(id, answer)
      WHERE t.id = given.id`;
  }
  const without = await tx.task.count({ where: goldWithout(batchId) });
  if (write.length > 0 && without > 0 && batch.pausedAt === null && project.status === 'ACTIVE') {
    throw no(
      409,
      `The batch has ${without} gold task${without === 1 ? '' : 's'} without a suggestion, which annotators could tell apart from the others. Pause the batch, hand in suggestions for every task that “unsuggested” lists, and resume it.`,
    );
  }
  if (write.length > 0) {
    await logActivity(tx, {
      orgId: project.orgId,
      projectId,
      actorId,
      token: api.token,
      action: 'batch.suggestions',
      detail: { batchId, name: batch.name, tasks: write.length },
      createdAt: now,
    });
  }
  return { written: write.length, skipped, goldWithout: without };
}
