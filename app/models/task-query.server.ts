import { Prisma, type Project } from '@prisma/client';

import { WENT_WELL, WENT_WRONG } from '~/domain/conversation';
import { formInputs } from '~/domain/form-answer';
import type { FormSchema } from '~/domain/form-schema';
import type { Answer } from '~/domain/answers';
import { describeGoldAnswer } from '~/domain/gold';
import { isTree, labelIds, labelText, withUnder } from '~/domain/label-tree';
import { standingReviews } from '~/domain/outcome';
import { taskPreview } from '~/domain/preview';
import { refSuffix } from '~/domain/reference';
import {
  taskNumber,
  type FieldFilter,
  type SortKey,
  type TaskCursor,
  type TaskFilter,
  type TaskSelection,
  type TaskSort,
} from '~/domain/task-filters';
import { mainField, requiredFields, type TaskSchema } from '~/domain/task-schema';
import { restOf, taskStage } from '~/domain/task-stage';
import { prisma, utc } from '~/lib/db.server';

import { runWhere } from './model-run-query.server';
import { projectSchema } from './projects.server';
import { atStage } from './task-stage.server';

/**
 * The tasks of a project by the filters of `domain/task-filters.ts`: which
 * ones, in what order, how many, and what a list shows of them. It knows
 * nothing about the table that draws them, so another view of the same tasks
 * can use the same functions.
 *
 * Every value is bound as a parameter, field names of the imported rows
 * included: `data ->> $1` takes the name as a value, so there is nothing to
 * quote. Every statement names the project, which the caller got from
 * `requireTaskViewer` or `requireProject`.
 */

type Db = typeof prisma | Prisma.TransactionClient;

const DAY_MS = 24 * 60 * 60_000;

/**
 * `column IN (...)` for an enum. One parameter per value: a list sent as one
 * text array is cast row by row where the planner cannot see it, and it then
 * takes "sent back" for as common as everything else.
 */
function isOneOf(column: Prisma.Sql, values: string[], type: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`${column} IN (${Prisma.join(values.map((v) => Prisma.sql`${v}::${type}`))})`;
}

/** `value` between two UTC days, both included. */
function inDays(value: Prisma.Sql, from: string | null, to: string | null): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  if (from) parts.push(Prisma.sql`${value} >= ${utc(new Date(`${from}T00:00:00Z`))}`);
  if (to) {
    const after = new Date(new Date(`${to}T00:00:00Z`).getTime() + DAY_MS);
    parts.push(Prisma.sql`${value} < ${utc(after)}`);
  }
  return Prisma.join(parts, ' AND ');
}

/**
 * When something last happened to a task: its import, a claim, an answer, a
 * review, and going to adjudication, being settled, completed or retired as
 * gold. It is worked out from those dates and stored nowhere.
 */
const lastChange = Prisma.sql`GREATEST(
  t."createdAt", t."completedAt", t."escalatedAt", t."adjudicatedAt", t."goldRetiredAt",
  (SELECT max(GREATEST(c."claimedAt", c."submittedAt", c."reviewedAt", c."takenBackAt"))
   FROM "Assignment" c WHERE c."taskId" = t.id))`;

/** The consensus names this label, whatever kind of answer the project takes. */
function hasLabel(schema: TaskSchema, label: string): Prisma.Sql {
  const answer = (() => {
    switch (schema.kind) {
      case 'text_classification':
      case 'image_classification':
        return { labels: [label] };
      case 'ner':
        return { spans: [{ label }] };
      case 'bbox':
        return { boxes: [{ label }] };
      case 'pairwise':
        return { preference: label };
      // an order is no label: `resultLabels` names none
      case 'ranking':
        return null;
      case 'conversation':
        if (schema.tags.includes(label)) return { turns: [{ tags: [label] }] };
        return schema.markWrongTurn && label === WENT_WELL ? { wrongTurn: null } : null;
      case 'form': {
        const main = mainChoices(schema);
        const choice = main?.choices.find((c) => c.label === label);
        return main && choice ? { values: { [main.id]: choice.value } } : null;
      }
    }
  })();
  // a branch stands for everything in it, and the result has only the deepest label
  if ('labels' in schema && isTree(schema.labels)) {
    const ids = withUnder(schema.labels, label);
    return Prisma.sql`COALESCE(jsonb_exists_any(t.consensus -> 'labels', ${ids}::text[]), FALSE)`;
  }
  // any turn at all: the one result that is not a part of the answer to look for
  if (schema.kind === 'conversation' && schema.markWrongTurn && label === WENT_WRONG) {
    if (!schema.tags.includes(label)) {
      return Prisma.sql`COALESCE(jsonb_typeof(t.consensus -> 'wrongTurn') = 'number', FALSE)`;
    }
  }
  // a view that was saved before the form's main question changed
  if (answer === null) return Prisma.sql`FALSE`;
  return Prisma.sql`t.consensus @> ${JSON.stringify(answer)}::jsonb`;
}

/**
 * Text that holds other text, whatever the case. `***=` tells the matcher
 * that all that follows is plain text, so no character of it is a pattern.
 * On long texts this takes about half the time of ILIKE.
 */
function contains(value: Prisma.Sql, part: string): Prisma.Sql {
  return Prisma.sql`${value} ~* ${`***=${part}`}::text`;
}

/** The text a search looks in: the main field, and for a conversation what is said in its turns. */
export function searchedText(schema: TaskSchema): Prisma.Sql {
  const field = mainField(schema);
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification':
    case 'ner':
    case 'pairwise':
    case 'bbox':
    case 'form':
    case 'ranking':
      return Prisma.sql`(t.data ->> ${field}::text)`;
    case 'conversation': {
      const turns = Prisma.sql`t.data -> ${field}::text`;
      return Prisma.sql`(
        SELECT string_agg(COALESCE(turn.value ->> 'text', turn.value ->> 'content'), chr(10))
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(${turns}) = 'array' THEN ${turns} ELSE '[]'::jsonb END
        ) AS turn(value)
      )`;
    }
  }
}

/** The tasks of a batch that a text is found in, in the same way as the task table does it. */
export async function tasksWithText(
  schema: TaskSchema,
  batchId: string,
  text: string,
): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT t.id FROM "Task" t
    WHERE t."batchId" = ${batchId} AND ${contains(searchedText(schema), text)}`;
  return rows.map((row) => row.id);
}

/** A condition on a field of the row of task `t`. */
export function fieldCondition({ field, op, value }: FieldFilter): Prisma.Sql {
  const stored = Prisma.sql`(t.data ->> ${field}::text)`;
  switch (op) {
    case 'contains':
      return contains(stored, value);
    case 'is':
      return Prisma.sql`${stored} = ${value}::text`;
    case 'not':
      return Prisma.sql`${stored} IS DISTINCT FROM ${value}::text`;
    case 'empty':
      return Prisma.sql`COALESCE(${stored}, '') = ''`;
    case 'filled':
      return Prisma.sql`${stored} <> ''`;
  }
}

const PURPOSES: Record<TaskFilter['purpose'][number], Prisma.Sql> = {
  regular: Prisma.sql`(NOT t."isGold" AND NOT t."isQualification")`,
  gold: Prisma.sql`(t."isGold" AND t."goldRetiredAt" IS NULL)`,
  retired: Prisma.sql`(t."isGold" AND t."goldRetiredAt" IS NOT NULL)`,
  qualification: Prisma.sql`t."isQualification"`,
};

/**
 * The conditions of a filter on task `t`, joined with AND. The ones about
 * answers (review state, annotator, day it was answered) have to hold for one
 * and the same answer: "sent back" with "Ana" is Ana's work that was sent
 * back, not any task of Ana's where somebody's work was.
 */
export function taskWhere(
  project: Pick<Project, 'id' | 'schema' | 'overlap'>,
  filter: TaskFilter,
  now = new Date(),
): Prisma.Sql {
  const schema = projectSchema(project);
  const all: Prisma.Sql[] = [Prisma.sql`t."projectId" = ${project.id}`];

  if (filter.q) {
    const number = taskNumber(filter.q);
    // a reference an annotator quoted from the work page finds the task they had
    const ref = refSuffix(filter.q);
    const any = [
      contains(Prisma.sql`t."externalId"`, filter.q),
      contains(searchedText(schema), filter.q),
    ];
    if (number !== null) any.push(Prisma.sql`t.position = ${number}::int`);
    if (ref) {
      any.push(Prisma.sql`t.id IN (
        SELECT r."taskId" FROM "Assignment" r
        WHERE r."projectId" = ${project.id} AND right(r.id, ${ref.length}::int) = ${ref})`);
    }
    all.push(Prisma.sql`(${Prisma.join(any, ' OR ')})`);
  }
  if (filter.batches.length) all.push(Prisma.sql`t."batchId" = ANY(${filter.batches}::text[])`);
  if (filter.status.length) {
    all.push(isOneOf(Prisma.sql`t.status`, filter.status, Prisma.sql`"TaskStatus"`));
  }
  if (filter.stages.length) all.push(atStage(project, filter.stages, now));
  if (filter.purpose.length) {
    all.push(
      Prisma.sql`(${Prisma.join(
        filter.purpose.map((p) => PURPOSES[p]),
        ' OR ',
      )})`,
    );
  }
  if (filter.labels.length) {
    all.push(
      Prisma.sql`(${Prisma.join(
        filter.labels.map((l) => hasLabel(schema, l)),
        ' OR ',
      )})`,
    );
  }
  // compared as the whole percent the page shows, so 67% finds two in three
  const shown = Prisma.sql`round((t.agreement * 100)::numeric)`;
  if (filter.agreementMin !== null) all.push(Prisma.sql`${shown} >= ${filter.agreementMin}::int`);
  if (filter.agreementMax !== null) all.push(Prisma.sql`${shown} <= ${filter.agreementMax}::int`);
  for (const field of filter.fields) all.push(fieldCondition(field));
  if (filter.run) all.push(runWhere(filter.run));

  const dated = filter.from !== null || filter.to !== null;
  if (dated && filter.dateField === 'imported') {
    all.push(inDays(Prisma.sql`t."createdAt"`, filter.from, filter.to));
  }
  if (dated && filter.dateField === 'completed') {
    all.push(inDays(Prisma.sql`t."completedAt"`, filter.from, filter.to));
  }
  if (dated && filter.dateField === 'changed') {
    all.push(inDays(lastChange, filter.from, filter.to));
  }

  const answer: Prisma.Sql[] = [];
  if (filter.review.length) {
    answer.push(isOneOf(Prisma.sql`a."reviewStatus"`, filter.review, Prisma.sql`"ReviewStatus"`));
  }
  if (filter.annotators.length) {
    answer.push(Prisma.sql`a."userId" = ANY(${filter.annotators}::text[])`);
  }
  if (dated && filter.dateField === 'submitted') {
    answer.push(inDays(Prisma.sql`a."submittedAt"`, filter.from, filter.to));
  }
  if (answer.length) {
    // a claim counts for "annotator" alone; it has no review state and no answer yet
    const claims =
      filter.review.length === 0 && !(dated && filter.dateField === 'submitted')
        ? Prisma.sql`OR (a.status = 'ACTIVE' AND a."expiresAt" > ${utc(now)})`
        : Prisma.empty;
    all.push(Prisma.sql`t.id IN (
      SELECT a."taskId" FROM "Assignment" a
      WHERE a."projectId" = ${project.id} AND (a.status = 'SUBMITTED' ${claims})
        AND ${Prisma.join(answer, ' AND ')})`);
  }
  return Prisma.join(all, ' AND ');
}

/** The conditions of a selection. Picked ids of another project match nothing. */
export function selectionWhere(
  project: Pick<Project, 'id' | 'schema' | 'overlap'>,
  selection: TaskSelection,
  now = new Date(),
): Prisma.Sql {
  return selection.kind === 'filter'
    ? taskWhere(project, selection.filter, now)
    : Prisma.sql`t."projectId" = ${project.id} AND t.id = ANY(${selection.ids}::text[])`;
}

// Pages ---------------------------------------------------------------------

const SORT_VALUES: Record<SortKey, { sql: Prisma.Sql; nullable: boolean }> = {
  position: { sql: Prisma.sql`t.position`, nullable: false },
  id: { sql: Prisma.sql`left(t."externalId", 200)`, nullable: true },
  status: { sql: Prisma.sql`t.status`, nullable: false },
  agreement: { sql: Prisma.sql`t.agreement`, nullable: true },
  completed: { sql: Prisma.sql`t."completedAt"`, nullable: true },
  changed: { sql: lastChange, nullable: false },
};

/** A cursor's value as the type of the column it is compared with. */
function bound(sort: SortKey, value: string | number | null): Prisma.Sql {
  switch (sort) {
    case 'position':
      return Prisma.sql`${value}::int`;
    case 'id':
      return Prisma.sql`${value}::text`;
    case 'status':
      return Prisma.sql`${value}::"TaskStatus"`;
    case 'agreement':
      return Prisma.sql`${value}::double precision`;
    case 'completed':
    case 'changed':
      return value === null ? Prisma.sql`NULL::timestamp` : utc(new Date(value));
  }
}

type OrderColumn = { name: Prisma.Sql; value: Prisma.Sql | null; desc: boolean };

/**
 * The columns a sort orders by, ending in the task's number and id so that no
 * two tasks tie. Empty values come last whichever way the sort goes: a list
 * by agreement is not opened to read the tasks that have none.
 */
function orderColumns(sort: TaskSort, cursor: TaskCursor | null): OrderColumn[] {
  const from = (value: Prisma.Sql) => (cursor ? value : null);
  const place: OrderColumn[] = [
    {
      name: Prisma.sql`s.position`,
      value: from(Prisma.sql`${cursor?.position ?? 0}::int`),
      desc: sort.key === 'position' && sort.desc,
    },
    {
      name: Prisma.sql`s.id`,
      value: from(Prisma.sql`${cursor?.id ?? ''}::text`),
      desc: sort.key === 'position' && sort.desc,
    },
  ];
  if (sort.key === 'position') return place;
  const key: OrderColumn = {
    name: Prisma.sql`s.key`,
    value: from(bound(sort.key, cursor?.key ?? null)),
    desc: sort.desc,
  };
  const empty: OrderColumn = {
    name: Prisma.sql`(s.key IS NULL)`,
    value: from(Prisma.sql`${cursor?.key == null}::boolean`),
    desc: false,
  };
  return SORT_VALUES[sort.key].nullable ? [empty, key, ...place] : [key, ...place];
}

/** "Comes after the cursor" for columns that may go different ways. */
function afterCursor(columns: OrderColumn[]): Prisma.Sql {
  if (columns.every((c) => c.desc === columns[0].desc)) {
    // one direction: a row comparison, which an index on these columns can start from
    const names = Prisma.join(columns.map((c) => c.name));
    const values = Prisma.join(columns.map((c) => c.value ?? Prisma.empty));
    if (columns.length === 2) {
      return columns[0].desc
        ? Prisma.sql`(${names}) < (${values})`
        : Prisma.sql`(${names}) > (${values})`;
    }
  }
  const steps = columns.map((column, i) => {
    const same = columns
      .slice(0, i)
      .map((c) => Prisma.sql`${c.name} IS NOT DISTINCT FROM ${c.value ?? Prisma.empty}`);
    const next = column.desc
      ? Prisma.sql`${column.name} < ${column.value ?? Prisma.empty}`
      : Prisma.sql`${column.name} > ${column.value ?? Prisma.empty}`;
    return Prisma.sql`(${Prisma.join([...same, next], ' AND ')})`;
  });
  return Prisma.sql`(${Prisma.join(steps, ' OR ')})`;
}

/** Where a page starts or ends; neither is the first page. */
export type PagePlace = { after?: TaskCursor | null; before?: TaskCursor | null };

type PageRow = { id: string; position: number; key: string | number | Date | null };

/**
 * The statement behind a page: the ids of up to `take` tasks after (or
 * before) a place. `OFFSET 0` keeps PostgreSQL from copying the subquery
 * behind the last change into every comparison and running it each time.
 */
export function taskPageSql(
  where: Prisma.Sql,
  sort: TaskSort,
  place: PagePlace,
  take: number,
): Prisma.Sql {
  const back = !!place.before;
  const cursor = place.before ?? place.after ?? null;
  // a page before a place is read backwards from it, and turned round by the caller
  const columns = orderColumns(sort, cursor).map((c) => ({ ...c, desc: back ? !c.desc : c.desc }));
  const order = columns.map(
    (c) => Prisma.sql`${c.name} ${c.desc ? Prisma.sql`DESC` : Prisma.sql`ASC`}`,
  );
  return Prisma.sql`
    SELECT s.id, s.position, s.key
    FROM (
      SELECT t.id, t.position, ${SORT_VALUES[sort.key].sql} AS key
      FROM "Task" t WHERE ${where}
      ${sort.key === 'changed' ? Prisma.sql`OFFSET 0` : Prisma.empty}
    ) s
    ${cursor ? Prisma.sql`WHERE ${afterCursor(columns)}` : Prisma.empty}
    ORDER BY ${Prisma.join(order)}
    LIMIT ${take}`;
}

export type TaskPage = {
  ids: string[];
  /** where the next and the previous page start, when there are any */
  next: TaskCursor | null;
  previous: TaskCursor | null;
};

const cursorOf = (row: PageRow): TaskCursor => ({
  key: row.key instanceof Date ? row.key.toISOString() : row.key,
  position: row.position,
  id: row.id,
});

/** One page of the tasks a filter finds, by place in the list and not by offset. */
export async function taskPage(
  where: Prisma.Sql,
  sort: TaskSort,
  place: PagePlace,
  pageSize: number,
  db: Db = prisma,
): Promise<TaskPage> {
  // one more than is shown says whether the list goes on
  const rows = await db.$queryRaw<PageRow[]>(taskPageSql(where, sort, place, pageSize + 1));
  const more = rows.length > pageSize;
  const shown = rows.slice(0, pageSize);
  const back = !!place.before;
  if (back) shown.reverse();
  if (shown.length === 0) return { ids: [], next: null, previous: null };
  const first = cursorOf(shown[0]);
  const last = cursorOf(shown[shown.length - 1]);
  return {
    ids: shown.map((r) => r.id),
    next: back || more ? last : null,
    previous: back ? (more ? first : null) : place.after ? first : null,
  };
}

/** The page's count stops here: "more than 10,000" is as good as the number. */
export const COUNT_LIMIT = 10_000;

/** How many tasks match, counting no further than `limit` + 1. */
export async function countTasks(
  where: Prisma.Sql,
  limit = COUNT_LIMIT,
  db: Db = prisma,
): Promise<{ count: number; more: boolean }> {
  const [row] = await db.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM (SELECT 1 FROM "Task" t WHERE ${where} LIMIT ${limit + 1}) found`;
  return { count: Math.min(row.n, limit), more: row.n > limit };
}

// Rows ------------------------------------------------------------------------

/** Longer cells are cut on the server: a page of 50 long texts would be megabytes. */
const CELL_LENGTH = 160;

function cell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  const line = raw
    .slice(0, CELL_LENGTH * 4)
    .replace(/\s+/g, ' ')
    .trim();
  return line.length > CELL_LENGTH ? `${line.slice(0, CELL_LENGTH - 1)}…` : line;
}

const unique = (names: string[]) => [...new Set(names)];

/**
 * What a list shows of these tasks, in the order of `ids`. Whether a task is
 * gold is in it, as on the task page for the same people; the expected answer
 * of a gold task and the scores are not.
 */
export async function taskRows(
  project: Pick<Project, 'id' | 'schema' | 'overlap'>,
  ids: string[],
  fields: string[],
  now = new Date(),
) {
  if (ids.length === 0) return [];
  const schema = projectSchema(project);
  const tasks = await prisma.task.findMany({
    where: { id: { in: ids }, projectId: project.id },
    select: {
      id: true,
      position: true,
      externalId: true,
      data: true,
      status: true,
      consensus: true,
      agreement: true,
      extraSlots: true,
      isGold: true,
      isQualification: true,
      goldRetiredAt: true,
      createdAt: true,
      completedAt: true,
      escalatedAt: true,
      adjudicatedAt: true,
      adjudicatedBy: { select: { name: true } },
      batch: { select: { id: true, name: true, pausedAt: true } },
      assignments: {
        orderBy: { claimedAt: 'asc' },
        select: {
          status: true,
          reviewStatus: true,
          claimedAt: true,
          expiresAt: true,
          submittedAt: true,
          reviewedAt: true,
          takenBackAt: true,
          user: { select: { name: true } },
          reviews: {
            orderBy: { createdAt: 'asc' },
            select: { overturnedAt: true, reviewer: { select: { name: true } } },
          },
        },
      },
    },
  });
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return ids.flatMap((id) => {
    const t = byId.get(id);
    if (!t) return [];
    const data = (t.data ?? {}) as Record<string, unknown>;
    const submitted = t.assignments.filter((a) => a.status === 'SUBMITTED');
    const working = t.assignments.filter((a) => a.status === 'ACTIVE' && a.expiresAt > now);
    const dates = [
      t.createdAt,
      t.completedAt,
      t.escalatedAt,
      t.adjudicatedAt,
      t.goldRetiredAt,
      ...t.assignments.flatMap((a) => [a.claimedAt, a.submittedAt, a.reviewedAt, a.takenBackAt]),
    ];
    const reviews = new Map<NonNullable<(typeof submitted)[number]['reviewStatus']>, number>();
    for (const a of submitted) {
      if (a.reviewStatus) reviews.set(a.reviewStatus, (reviews.get(a.reviewStatus) ?? 0) + 1);
    }
    // gold tasks go to everyone and qualification questions to nobody: neither is ever full
    const needed = t.isGold || t.isQualification ? null : project.overlap + t.extraSlots;
    const staged = { status: t.status, needed, answers: [...submitted, ...working] };
    return [
      {
        id: t.id,
        position: t.position,
        externalId: t.externalId,
        preview: taskPreview(schema, t.data, CELL_LENGTH),
        batch: { id: t.batch.id, name: t.batch.name, paused: t.batch.pausedAt !== null },
        status: t.status,
        stage: taskStage(staged),
        /** its answers that are at another stage */
        rest: restOf(staged),
        isGold: t.isGold,
        goldRetired: t.goldRetiredAt !== null,
        isQualification: t.isQualification,
        submitted: submitted.length,
        needed,
        working: working.length,
        reviews: [...reviews].map(([status, count]) => ({ status, count })),
        annotators: unique([...submitted, ...working].map((a) => a.user.name)),
        reviewers: unique([
          ...t.assignments.flatMap((a) => standingReviews(a.reviews).map((r) => r.reviewer.name)),
          ...(t.adjudicatedBy ? [t.adjudicatedBy.name] : []),
        ]),
        result: t.consensus ? describeGoldAnswer(schema, t.consensus as Answer) : null,
        agreement: t.agreement,
        completedAt: t.completedAt,
        changedAt: new Date(Math.max(...dates.map((d) => d?.getTime() ?? 0))),
        fields: Object.fromEntries(fields.map((name) => [name, cell(data[name])])),
      },
    ];
  });
}

export type TaskRow = Awaited<ReturnType<typeof taskRows>>[number];

const FIELD_SAMPLE = 5;
const MAX_FIELDS = 60;

/**
 * The fields the imported rows have, for the lists of columns and filters.
 * A file gives every row the same fields, more or less, so the first few rows
 * of each batch are looked at and not every row of the project. A field that
 * only later rows have can still be used: the address takes any name.
 */
export async function taskFields(project: Pick<Project, 'id' | 'schema'>): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ name: string }>>`
    SELECT k.name
    FROM (
      SELECT b.id, b."createdAt" FROM "Batch" b
      WHERE b."projectId" = ${project.id} ORDER BY b."createdAt" DESC, b.id LIMIT 100
    ) b
    CROSS JOIN LATERAL (
      SELECT t.data FROM "Task" t WHERE t."batchId" = b.id ORDER BY t.position LIMIT ${FIELD_SAMPLE}
    ) t
    CROSS JOIN LATERAL jsonb_object_keys(
      CASE WHEN jsonb_typeof(t.data) = 'object' THEN t.data ELSE '{}'::jsonb END
    ) AS k(name)
    GROUP BY k.name
    ORDER BY min(k.name)
    LIMIT ${MAX_FIELDS}`;
  return unique([...requiredFields(projectSchema(project)), ...rows.map((r) => r.name)]);
}

/** The main question of a form with its choices, as the annotator reads them. */
function mainChoices(schema: FormSchema) {
  const input = formInputs(schema).find((i) => i.id === schema.mainInput);
  if (input?.type === 'single_choice') return { id: input.id, choices: input.choices };
  if (input?.type !== 'yes_no') return null;
  const choices = [
    { value: true, label: 'yes' },
    { value: false, label: 'no' },
  ];
  return { id: input.id, choices };
}

/**
 * The labels a result can name: labels, entity types, box labels or
 * preferences, for a form the choices of its main question, and for a
 * conversation its tags and whether it went wrong.
 */
export function resultLabels(schema: TaskSchema): string[] {
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification':
      return labelIds(schema.labels);
    case 'bbox':
      return schema.labels;
    case 'ner':
      return schema.entities.map((e) => e.name);
    case 'pairwise':
      return schema.allowTie ? ['A', 'B', 'tie'] : ['A', 'B'];
    case 'form':
      return unique(mainChoices(schema)?.choices.map((c) => c.label) ?? []);
    case 'conversation':
      return unique([...schema.tags, ...(schema.markWrongTurn ? [WENT_WRONG, WENT_WELL] : [])]);
    // columns differ in what they hold from task to task, so none is a label
    case 'ranking':
      return [];
  }
}

/** The paths of the labels above, by id, where they are a tree; null for names that need no other. */
export function resultLabelPaths(schema: TaskSchema): Record<string, string> | null {
  if (!('labels' in schema) || !isTree(schema.labels)) return null;
  const tree = schema.labels;
  return Object.fromEntries(labelIds(tree).map((id) => [id, labelText(tree, id)]));
}

/** The batches of the project, the newest first, for the list of filters. */
export function listTaskBatches(projectId: string) {
  return prisma.batch.findMany({
    where: { projectId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, name: true },
  });
}

/** Everyone who ever claimed a task of the project, also those who have left it since. */
export function listTaskAnnotators(
  projectId: string,
): Promise<Array<{ id: string; name: string }>> {
  return prisma.$queryRaw`
    SELECT u.id, u.name FROM "User" u
    WHERE u.id IN (SELECT a."userId" FROM "Assignment" a WHERE a."projectId" = ${projectId})
    ORDER BY u.name, u.id`;
}
