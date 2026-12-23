import { createHash } from 'node:crypto';

import { Prisma, type Project } from '@prisma/client';

import type { Answer } from '~/domain/answers';
import { goldFromConsensus } from '~/domain/gold';
import { MAX_REPORTED_ERRORS, readImportFile, type ImportError } from '~/domain/import';
import { MAX_PRACTICE_TASKS } from '~/domain/practice';
import { contentKey } from '~/domain/practice-content';
import { diffSchema } from '~/domain/schema-diff';
import type { TaskSelection } from '~/domain/task-filters';
import type { TaskSchema } from '~/domain/task-schema';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma, retryOnLockConflict } from '~/lib/db.server';
import { internalImageHosts } from '~/lib/env.server';
import { offInDemo } from '~/lib/public-demo.server';

import { logActivity } from './activity.server';
import { claimFiles, FilesChanged, importFiles } from './files.server';
import { demoImportProblem, FILES_CHANGED, SCHEMA_CHANGED, undoFiles } from './import.server';
import { lockPracticeLine, practiceContent, testContent } from './practice-content.server';
import { projectSchema } from './projects.server';
import { selectionWhere } from './task-query.server';

/** Making practice tasks: from a file, by hand, or as copies of finished tasks. */

type Tx = Prisma.TransactionClient;
type Db = typeof prisma | Tx;

const json = (value: unknown) => value as Prisma.InputJsonValue;

const ARCHIVED = 'Archived projects take no new practice tasks.';

type NewTask = { line: number; data: unknown; answer: Answer; explanation: string };

type Made = {
  created: Array<{ id: string; position: number }>;
  /** rows that were left out, and why */
  problems: ImportError[];
};

/** Thrown inside a transaction so that nothing of it stays. */
class Refused extends Error {
  constructor(readonly refusal: { status: 400 | 409; error: string; errors?: ImportError[] }) {
    super(refusal.error);
  }
}

/**
 * Writes practice tasks in a transaction that holds `lockPracticeLine`. A row
 * whose content is gold, a test question or a practice task already is left
 * out and named; the caller decides whether that stops everything.
 */
async function addTasks(
  tx: Tx,
  project: Pick<Project, 'id' | 'orgId'>,
  schema: TaskSchema,
  rows: NewTask[],
  actorId: string,
  now: Date,
): Promise<Made> {
  const [isTest, isPractice] = [
    await testContent(tx, project.id, schema),
    await practiceContent(tx, project.id, schema),
  ];
  const key = contentKey(schema);
  const seen = new Set<string>();
  const problems: ImportError[] = [];
  const fresh = rows.filter(({ line, data }) => {
    const known = isPractice(data);
    const message = isTest(data)
      ? 'This is a gold task or a test question, so it cannot be practice'
      : known !== undefined
        ? `This is practice task ${known} already`
        : seen.has(key(data))
          ? 'This is in the file twice'
          : null;
    seen.add(key(data));
    if (message) problems.push({ line, message });
    return message === null;
  });
  const [last, there] = await Promise.all([
    tx.practiceTask.aggregate({ where: { projectId: project.id }, _max: { position: true } }),
    tx.practiceTask.count({ where: { projectId: project.id, removedAt: null } }),
  ]);
  if (there + fresh.length > MAX_PRACTICE_TASKS) {
    throw new Refused({
      status: 409,
      error: `A project can have ${MAX_PRACTICE_TASKS} practice tasks, and there are ${there}. Nobody goes through more.`,
    });
  }
  const start = (last._max.position ?? 0) + 1;
  const created = await tx.practiceTask.createManyAndReturn({
    data: fresh.map(({ data, answer, explanation }, i) => ({
      projectId: project.id,
      position: start + i,
      data: json(data),
      answer: json(answer),
      explanation,
      createdAt: now,
    })),
    select: { id: true, position: true },
  });
  if (created.length > 0) {
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'practice.added',
      detail: { tasks: created.length },
      createdAt: now,
    });
  }
  return { created, problems };
}

/** Runs `write` under the lock, with the schema as it is saved now. */
async function making<T>(
  project: Pick<Project, 'id'>,
  write: (tx: Tx, schema: TaskSchema) => Promise<T>,
): Promise<T> {
  return retryOnLockConflict(() =>
    prisma.$transaction(
      async (tx) => {
        await lockPracticeLine(tx, project.id);
        await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${project.id} FOR SHARE`;
        const saved = await tx.project.findUniqueOrThrow({
          where: { id: project.id },
          select: { schema: true, status: true },
        });
        if (saved.status === 'ARCHIVED') {
          throw new Refused({ status: 400, error: ARCHIVED });
        }
        return write(tx, projectSchema(saved));
      },
      { maxWait: 10_000, timeout: 30_000 },
    ),
  );
}

export type PracticeImport =
  | { ok: true; tasks: number }
  | {
      ok: false;
      status: 400 | 409;
      error: string;
      errors?: ImportError[];
      more?: number;
      unit?: 'line' | 'item';
      validRows?: number;
    };

/**
 * Practice tasks from a file with `_answer` and `_explanation` columns, read and
 * checked like any import. All of the file or nothing.
 */
export async function importPractice(
  current: CurrentUser,
  project: Project,
  input: { bytes: Uint8Array; filename: string; uploads?: string[] },
  now = new Date(),
): Promise<PracticeImport> {
  const tooLarge = await demoImportProblem(project.orgId, { bytes: input.bytes.length });
  if (tooLarge) return { ok: false, status: 400, error: tooLarge };
  const schema = projectSchema(project);
  const pictures = await importFiles(current.user.id, project, schema, input.uploads ?? []);
  if (!pictures.ok) return { ok: false, status: 400, error: pictures.error };
  const { files } = pictures;
  const read = (fileProblem?: (name: string) => string | null) =>
    readImportFile(input.bytes, input.filename, schema, {
      practice: true,
      internalImageHosts: internalImageHosts(),
      fileProblem,
      ownPicturesOnly: offInDemo('outside_pictures'),
    });
  let problemOf: ((name: string) => string | null) | undefined;
  if (files) {
    // where rows can name files, a first reading only collects the names
    const named = new Set<string>();
    read((name) => {
      named.add(name);
      return null;
    });
    problemOf = await files.check([...named]);
  }
  const outcome = read(problemOf);
  if (!outcome.ok) {
    const { message, errors, more, unit, validRows } = outcome;
    return { ok: false, status: 400, error: message, errors, more, unit, validRows };
  }
  const unit = outcome.format === 'JSON' ? 'item' : 'line';
  const kept = await files?.keep(outcome.rows);
  if (kept && !kept.ok) {
    const error = 'Nothing was imported: some of the pictures cannot be used.';
    return { ok: false, status: 400, error, errors: kept.errors, more: kept.more, unit };
  }
  const rows = outcome.rows.map(({ line, data, gold, explanation }) => ({
    line,
    data,
    answer: gold as Answer,
    explanation: explanation ?? '',
  }));
  try {
    const made = await making(project, async (tx, saved) => {
      if (diffSchema(saved, schema).length > 0) {
        throw new Refused({ status: 409, error: SCHEMA_CHANGED });
      }
      const added = await addTasks(tx, project, saved, rows, current.user.id, now);
      if (added.problems.length > 0) {
        throw new Refused({
          status: 409,
          error: 'Nothing was imported: some rows cannot be practice tasks.',
          errors: added.problems,
        });
      }
      if (kept?.files.length) await claimFiles(tx, project.id, kept.files);
      return added;
    });
    await undoFiles(files?.done);
    return { ok: true, tasks: made.created.length };
  } catch (error) {
    await undoFiles(kept?.undo);
    if (error instanceof FilesChanged) return { ok: false, status: 409, error: FILES_CHANGED };
    if (!(error instanceof Refused)) throw error;
    const { errors = [], ...refusal } = error.refusal;
    return {
      ok: false,
      ...refusal,
      errors: errors.slice(0, MAX_REPORTED_ERRORS),
      more: Math.max(0, errors.length - MAX_REPORTED_ERRORS),
      unit,
    };
  }
}

export type PracticeSaved =
  { ok: true; id: string } | { ok: false; status: 400 | 404 | 409; error: string };

/**
 * One practice task written by hand, checked by the reader of the import. Its
 * pictures are addresses; a file comes with an import.
 */
export async function writePractice(
  current: CurrentUser,
  project: Project,
  input: { data: Record<string, unknown>; answer: unknown; explanation: string },
  now = new Date(),
): Promise<PracticeSaved> {
  const schema = projectSchema(project);
  const row = { ...input.data, _answer: input.answer, _explanation: input.explanation };
  const outcome = readImportFile(
    new TextEncoder().encode(JSON.stringify(row)),
    'task.jsonl',
    schema,
    {
      practice: true,
      internalImageHosts: internalImageHosts(),
      ownPicturesOnly: offInDemo('outside_pictures'),
    },
  );
  if (!outcome.ok) {
    return {
      ok: false,
      status: 400,
      error: `${outcome.errors.at(0)?.message ?? outcome.message}.`,
    };
  }
  const [{ data, gold, explanation = '' }] = outcome.rows;
  try {
    const made = await making(project, async (tx, saved) => {
      if (diffSchema(saved, schema).length > 0) {
        throw new Refused({
          status: 409,
          error: 'The schema of the project was changed meanwhile. Look at the task again.',
        });
      }
      const task = { line: 0, data, answer: gold as Answer, explanation };
      return addTasks(tx, project, saved, [task], current.user.id, now);
    });
    const [problem] = made.problems;
    if (problem) return { ok: false, status: 409, error: `${problem.message}.` };
    return { ok: true, id: made.created[0].id };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, ...error.refusal };
    throw error;
  }
}

// Copies of finished tasks --------------------------------------------------------------

export type PracticePlan = {
  /** the tasks that would be copied */
  ids: string[];
  leftOut: Array<{ tasks: number; why: string }>;
  notes: string[];
  /** stands for exactly this plan, as for the other actions of the task table */
  digest: string;
};

/** What a selection of tasks gives, and why the rest of it does not become practice. */
async function copyable(db: Db, project: Project, schema: TaskSchema, where: Prisma.Sql) {
  const found = await db.$queryRaw<
    Array<{ id: string; regular: boolean; data: Record<string, unknown>; result: unknown }>
  >`
    SELECT t.id, (NOT t."isGold" AND NOT t."isQualification") AS regular, t.data,
           CASE WHEN t.status = 'COMPLETE' THEN t.consensus END AS result
    FROM "Task" t WHERE ${where}
    ORDER BY t.position, t.id
    LIMIT ${MAX_PRACTICE_TASKS + 1}`;
  if (found.length > MAX_PRACTICE_TASKS) return null;
  const isTest = await testContent(db, project.id, schema);
  const isPractice = await practiceContent(db, project.id, schema);
  const key = contentKey(schema);
  const seen = new Set<string>();
  const skipped = new Map<string, number>();
  const skip = (why: string) => skipped.set(why, (skipped.get(why) ?? 0) + 1);
  const rows: Array<NewTask & { id: string }> = [];
  for (const { id, regular, data, result } of found) {
    if (!regular) skip('gold, or questions of the test');
    else if (!result) skip('not complete, or without a result');
    else if (isTest(data)) skip('with the content of a gold task or a question of the test');
    else if (isPractice(data) !== undefined) skip('practice already');
    else if (seen.has(key(data))) skip('the same as another one of these');
    else {
      const right = goldFromConsensus(schema, data, result);
      if (right?.ok) {
        seen.add(key(data));
        rows.push({ id, line: 0, data, answer: right.answer, explanation: '' });
      } else skip('with a result that cannot be right or wrong, or that the schema does not allow');
    }
  }
  return { rows, leftOut: [...skipped].map(([why, tasks]) => ({ tasks, why })) };
}

/** What making practice tasks out of a selection would do. */
export async function planPractice(
  project: Project,
  selection: TaskSelection,
  now = new Date(),
): Promise<{ ok: true; plan: PracticePlan } | { ok: false; message: string }> {
  if (project.status === 'ARCHIVED') return { ok: false, message: ARCHIVED };
  const where = selectionWhere(project, selection, now);
  const found = await copyable(prisma, project, projectSchema(project), where);
  if (!found) {
    return {
      ok: false,
      message: `At most ${MAX_PRACTICE_TASKS} tasks can be looked at for practice at once. Narrow the filter or pick them.`,
    };
  }
  const ids = found.rows.map((row) => row.id);
  const hash = createHash('sha256').update('practice');
  for (const id of [...ids].sort()) hash.update(`\n${id}`);
  return {
    ok: true,
    plan: {
      ids,
      leftOut: found.leftOut,
      notes:
        ids.length > 0 ? ['People get a copy once you have written why its answer is right.'] : [],
      digest: hash.digest('hex').slice(0, 32),
    },
  };
}

export type PracticeCopies =
  { ok: true; created: string[]; leftOut: PracticePlan['leftOut'] } | { ok: false; error: string };

/**
 * Makes practice tasks out of finished ones: a copy of what the task shows, with
 * the result as the right answer. The tasks stay as they are, in the queue, in
 * the export and in every number. The copies wait for their explanation.
 */
export async function copyToPractice(
  project: Project,
  taskIds: string[],
  actorId: string,
  now = new Date(),
): Promise<PracticeCopies> {
  try {
    return await making(project, async (tx, schema) => {
      const where = Prisma.sql`t."projectId" = ${project.id} AND t.id = ANY(${taskIds}::text[])`;
      const found = await copyable(tx, project, schema, where);
      if (!found) throw new Refused({ status: 400, error: 'Too many tasks at once.' });
      const { created } = await addTasks(tx, project, schema, found.rows, actorId, now);
      return { ok: true as const, created: created.map((task) => task.id), leftOut: found.leftOut };
    });
  } catch (error) {
    if (error instanceof Refused) return { ok: false, error: error.refusal.error };
    throw error;
  }
}

export type PracticeBulkResult =
  | { ok: true; created: number; leftOut: PracticePlan['leftOut'] }
  | { ok: false; error: 'changed'; plan: PracticePlan }
  | { ok: false; error: 'refused'; message: string };

/** Makes the copies of a confirmed plan, or nothing when it would be another one now. */
export async function makePracticeCopies(
  project: Project,
  selection: TaskSelection,
  confirmed: string,
  actorId: string,
  now = new Date(),
): Promise<PracticeBulkResult> {
  const planned = await planPractice(project, selection, now);
  if (!planned.ok) return { ok: false, error: 'refused', message: planned.message };
  const { plan } = planned;
  if (plan.digest !== confirmed) return { ok: false, error: 'changed', plan };
  if (plan.ids.length === 0) {
    return { ok: false, error: 'refused', message: 'None of these tasks can become practice.' };
  }
  const made = await copyToPractice(project, plan.ids, actorId, now);
  if (!made.ok) return { ok: false, error: 'refused', message: made.error };
  return { ok: true, created: made.created.length, leftOut: made.leftOut };
}
