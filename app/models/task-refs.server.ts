import { Prisma, type Task } from '@prisma/client';

/** A problem with one item of a list, by where the item is, such as `answers.3`. */
export type ItemError = { path: string; message: string };

export type TaskRef = { id?: string; externalId?: string };
type FoundTask = Task & { handedOut: boolean };

/**
 * The tasks a list names by id or external id, each locked for the rest of
 * the transaction, in id order as every writer of tasks takes them, and read
 * after the locks. `handedOut` says that somebody was ever given the task,
 * whatever became of it. An item that names nothing, several tasks or a task
 * that came before in the list is an error.
 */
export async function lockNamedTasks(
  tx: Prisma.TransactionClient,
  where: { projectId: string; batchId?: string },
  list: string,
  refs: TaskRef[],
): Promise<{ tasks: Array<FoundTask | null>; errors: ItemError[] }> {
  const given = <K extends keyof TaskRef>(key: K) =>
    refs.flatMap((ref) => (ref[key] === undefined ? [] : [ref[key]]));
  const named = await tx.task.findMany({
    where: {
      ...where,
      OR: [{ id: { in: given('id') } }, { externalId: { in: given('externalId') } }],
    },
    select: { id: true, externalId: true },
  });
  const ids = new Set(named.map((t) => t.id));
  const byExternalId = new Map<string, string[]>();
  for (const { id, externalId } of named) {
    if (externalId === null) continue;
    byExternalId.set(externalId, [...(byExternalId.get(externalId) ?? []), id]);
  }

  const place = where.batchId ? 'batch' : 'project';
  const errors: ItemError[] = [];
  const seen = new Set<string>();
  const chosen = refs.map((ref, i) => {
    const matches =
      ref.id === undefined
        ? (byExternalId.get(ref.externalId ?? '') ?? [])
        : ids.has(ref.id)
          ? [ref.id]
          : [];
    const wrong =
      matches.length === 0
        ? `No task of this ${place} has that ${ref.id === undefined ? 'external id' : 'id'}`
        : matches.length > 1
          ? `${matches.length} tasks of this ${place} have that external id: name it by its id`
          : seen.has(matches[0])
            ? 'This task is in the list already'
            : null;
    if (wrong) {
      errors.push({ path: `${list}.${i}`, message: wrong });
      return null;
    }
    seen.add(matches[0]);
    return matches[0];
  });
  if (errors.length > 0) return { tasks: [], errors };

  const locked = [...seen];
  await tx.$queryRaw`
    SELECT id FROM "Task" WHERE id = ANY(${locked}::text[]) ORDER BY id FOR NO KEY UPDATE`;
  // statements of their own after the lock, so they see what it waited for
  const rows = await tx.task.findMany({ where: { ...where, id: { in: locked } } });
  const worked = await tx.assignment.findMany({
    where: { taskId: { in: locked } },
    distinct: ['taskId'],
    select: { taskId: true },
  });
  const handedOut = new Set(worked.map((a) => a.taskId));
  const byId = new Map(rows.map((t) => [t.id, { ...t, handedOut: handedOut.has(t.id) }]));
  const tasks = chosen.map((id, i) => {
    const task = id === null ? undefined : byId.get(id);
    // deleted, or moved to another batch, while this waited
    if (!task) errors.push({ path: `${list}.${i}`, message: `Not in this ${place} any more` });
    return task ?? null;
  });
  return { tasks, errors };
}

/** Thrown inside a transaction to undo all of it, and caught by the function that began it. */
export class Refused extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    readonly errors: ItemError[],
  ) {
    super(errors[0]?.message);
  }
}
