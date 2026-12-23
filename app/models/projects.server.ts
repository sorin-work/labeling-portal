import { Prisma, type PrismaClient, type Project, type ProjectStatus } from '@prisma/client';

import { settingsChanges } from '~/domain/activity';
import { labelsWithAttributes } from '~/domain/attributes';
import { columnsProblem, listColumns, savedColumns } from '~/domain/model-columns';
import { parsePrelabel } from '~/domain/prelabel';
import { PLAIN_CHANGE, type InstructionChange } from '~/domain/instructions';
import type { ProjectInput } from '~/domain/project-form';
import {
  copiedColumns,
  type CarriedSetup,
  type CopiedTable,
  carriedValues,
  USUAL_SETUP,
} from '~/domain/project-setup';
import {
  attributeUse,
  breakingChanges,
  diffSchema,
  type AnswerCounts,
  type AnswerSource,
  type SchemaChange,
  type SchemaUsage,
} from '~/domain/schema-diff';
import { KIND_TO_ENUM, parseTaskSchema, type TaskSchema } from '~/domain/task-schema';
import { sameText } from '~/domain/text-diff';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { forbidden, notFound } from '~/lib/http';
import { can, type Capability } from '~/lib/permissions';

import { logActivity } from './activity.server';
import type { ApiCall } from './api-answers.server';
import { startTaskHashes } from './duplicates.server';
import { copiedCategories } from './error-categories.server';
import { firstInstructions, nextInstructions } from './instructions.server';
import { addCheckSettings, copyCheckSettings } from './llm-check.server';
import { addSuggestSettings, copySuggestSettings } from './llm-suggest.server';
import { notify } from './notifications.server';
import { settingsVersion } from './project-settings.server';

type Db = PrismaClient | Prisma.TransactionClient;

/** Admins and project managers see every project in the org; others only their own; clients none. */
export function visibleProjectsWhere(current: CurrentUser): Prisma.ProjectWhereInput {
  const base: Prisma.ProjectWhereInput = { orgId: current.membership.orgId };
  // clients have pages and queries of their own (client-access.server.ts)
  if (current.membership.role === 'CLIENT') return { ...base, id: { in: [] } };
  if (can(current.membership.role, 'manageProjects')) return base;
  return {
    ...base,
    status: { in: ['ACTIVE', 'PAUSED'] },
    members: { some: { userId: current.user.id } },
  };
}

export async function listProjects(current: CurrentUser) {
  return prisma.project.findMany({
    where: visibleProjectsWhere(current),
    orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    select: {
      id: true,
      name: true,
      description: true,
      kind: true,
      status: true,
      overlap: true,
      createdAt: true,
      _count: { select: { members: true } },
    },
  });
}

/**
 * Loads a project the current user may see, optionally requiring a capability.
 * Projects from other organisations are reported as missing, not forbidden.
 */
export async function requireProject(
  current: CurrentUser,
  projectId: string,
  capability?: Capability,
): Promise<Project> {
  const project = await prisma.project.findFirst({
    where: { id: projectId, ...visibleProjectsWhere(current) },
  });
  if (!project) throw notFound('Project not found');
  if (capability && !can(current.membership.role, capability)) throw forbidden();
  return project;
}

/** Whether the current user may open a project's pages, for a link to one. */
export async function mayOpenProject(current: CurrentUser, projectId: string): Promise<boolean> {
  const found = await prisma.project.count({
    where: { id: projectId, ...visibleProjectsWhere(current) },
  });
  return found > 0;
}

/**
 * A project whose tasks the current user may look at one by one, with every
 * answer: managers and reviewers. The task page and the API's task lookup
 * both ask here.
 */
export async function requireTaskViewer(current: CurrentUser, projectId: string): Promise<Project> {
  const project = await requireProject(current, projectId);
  const role = current.membership.role;
  if (!can(role, 'manageProjects') && !can(role, 'review')) throw forbidden();
  return project;
}

export function projectSchema(project: Pick<Project, 'schema'>): TaskSchema {
  const parsed = parseTaskSchema(project.schema);
  if (!parsed.ok) throw new Error(`Stored project schema is invalid: ${parsed.errors.join(', ')}`);
  return parsed.schema;
}

/**
 * Creates a project as a draft, with its entry in the audit trail. `start`
 * is what came from a template: its name, and the settings that the project
 * form has no field for (`readCarried`).
 */
export async function createProject(
  orgId: string,
  input: ProjectInput,
  actorId: string,
  start?: { template: string | null; carried: CarriedSetup },
  api?: ApiCall<Project>,
  /** a transaction to write in, when more is made together with the project */
  outer?: Prisma.TransactionClient,
) {
  const write = async (tx: Prisma.TransactionClient) => {
    const {
      prelabel,
      checks,
      errorCategories,
      errorCategoryRequired,
      modelColumns,
      reviewStages,
      llmCheck,
      llmSuggester,
      ...rest
    } = start?.carried ?? NOTHING_CARRIED;
    // a carried setting that is not written here would be lost without a word
    rest satisfies Record<string, never>;
    const project = await tx.project.create({
      data: {
        ...projectData(orgId, input),
        prelabel: prelabel ?? Prisma.DbNull,
        checks: checks as Prisma.InputJsonValue,
        errorCategories: errorCategories ?? Prisma.DbNull,
        errorCategoryRequired,
        modelColumns: modelColumns ?? Prisma.DbNull,
        reviewStages: reviewStages ?? Prisma.DbNull,
      },
    });
    if (llmCheck) await addCheckSettings(tx, project.id, llmCheck);
    if (llmSuggester) await addSuggestSettings(tx, project.id, llmSuggester);
    await firstInstructions(tx, project, actorId);
    await logActivity(tx, {
      orgId,
      projectId: project.id,
      actorId,
      token: api?.token,
      action: 'project.created',
      detail: {
        projectName: project.name,
        ...(start?.template ? { template: start.template } : {}),
      },
    });
    await api?.keep(tx, project);
    return project;
  };
  return outer ? write(outer) : prisma.$transaction(write);
}

const NOTHING_CARRIED: CarriedSetup = carriedValues(USUAL_SETUP);

function projectData(orgId: string, input: ProjectInput) {
  return {
    orgId,
    name: input.name,
    description: input.description,
    instructions: input.instructions,
    overlap: input.overlap,
    timeLimitMinutes: input.timeLimitMinutes,
    reviewRequired: input.reviewRequired,
    reviewSamplePercent: input.reviewSamplePercent,
    disputeWindowDays: input.disputeWindowDays,
    goldFeedback: input.goldFeedback,
    queueOrder: input.queueOrder,
    goldEvery: input.goldEvery,
    agreementThreshold: input.agreementThreshold,
    maxExtraAnnotators: input.maxExtraAnnotators,
    dailyTaskLimit: input.dailyTaskLimit,
    qualificationRequired: input.qualificationRequired,
    qualificationPassPercent: input.qualificationPassPercent,
    payMode: input.payMode,
    rateCents: input.rateCents,
    reviewRateCents: input.reviewRateCents,
    workLayout: input.workLayout,
    workLayoutLocked: input.workLayoutLocked,
    kind: KIND_TO_ENUM[input.schema.kind],
    schema: input.schema as Prisma.InputJsonValue,
  } satisfies Prisma.ProjectUncheckedCreateInput;
}

/** A JSON array, or an empty one when the value is anything else. */
function arrayAt(value: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`CASE WHEN jsonb_typeof(${value}) = 'array' THEN ${value} ELSE '[]'::jsonb END`;
}

/** A JSON object, or an empty one when the value is anything else. */
function objectAt(value: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`CASE WHEN jsonb_typeof(${value}) = 'object' THEN ${value} ELSE '{}'::jsonb END`;
}

/**
 * Counts what the stored work of a project uses from its schema, in one
 * statement so every number comes from the same snapshot. Every count is
 * split by where the answers are stored. It reads every column that holds
 * answers: `Assignment.answer`, `Review.correctedAnswer`, `Task.goldAnswer`,
 * `GoldRevision.previousAnswer` (the expected answers a gold task had before,
 * which its history still shows; the current one is `Task.goldAnswer`, and no
 * answer is counted twice), `Task.consensus`, `Dispute.answer` (the answer as
 * it stood when it was disputed, counted only once the submission has been
 * revised and says something else) and `QualificationAttempt.answers` (a map
 * from task id to answer). Attempt answers are kept as they were posted. Only
 * the entries of the project's test questions were validated, so only those
 * count: anything else in the map is whatever the browser sent, and would
 * otherwise block an edit for good. For the same reason nothing here trusts
 * the shape of a value before it is taken apart.
 */
export async function schemaUsage(projectId: string, db: Db = prisma): Promise<SchemaUsage> {
  type Row = { metric: string; name: string | null; source: AnswerSource | null; count: number };
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: { schema: true },
  });
  const saved = parseTaskSchema(project?.schema);
  const rows = await db.$queryRaw<Row[]>(
    schemaUsageSql(projectId, saved.ok ? saved.schema : undefined),
  );

  const counts = (metric: string): AnswerCounts => {
    const result: AnswerCounts = {};
    for (const row of rows) {
      if (row.metric === metric && row.source) result[row.source] = row.count;
    }
    return result;
  };
  const byName = (metric: string) => {
    const result = new Map<string, AnswerCounts>();
    for (const row of rows) {
      if (row.metric !== metric || row.name === null || !row.source) continue;
      result.set(row.name, { ...result.get(row.name), [row.source]: row.count });
    }
    return result;
  };
  // The database writes the parts of the name as a JSON list of its own layout.
  const byAttribute = (metric: string) =>
    new Map(
      [...byName(metric)].map(([name, where]) => {
        const [label, key, value] = JSON.parse(name) as [string, string, string?];
        return [attributeUse(label, key, value), where];
      }),
    );
  return {
    tasks: rows.find((row) => row.metric === 'tasks')?.count ?? 0,
    answers: counts('answers'),
    names: byName('name'),
    multiLabel: counts('multiLabel'),
    ties: counts('ties'),
    scored: counts('scored'),
    dimensions: byName('dimension'),
    inputs: byName('input'),
    options: byName('option'),
    attributes: byAttribute('attribute'),
    attributeGaps: byAttribute('attributeGap'),
  };
}

/**
 * The statement behind `schemaUsage`, on its own so a test can look at its
 * plan: it should take apart each different answer once, not every answer.
 * What it counts for attributes is only in it when the saved `schema` has some.
 */
export function schemaUsageSql(projectId: string, schema?: TaskSchema): Prisma.Sql {
  const asks = schema ? attributeAsks(schema) : null;
  return Prisma.sql`
    WITH stored AS (
      SELECT 'submission' AS source, a.answer AS answer
      FROM "Assignment" a WHERE a."projectId" = ${projectId}
      UNION ALL
      SELECT 'correction', r."correctedAnswer"
      FROM "Review" r JOIN "Assignment" a ON a.id = r."assignmentId"
      WHERE a."projectId" = ${projectId}
      UNION ALL
      SELECT 'gold', t."goldAnswer" FROM "Task" t WHERE t."projectId" = ${projectId}
      UNION ALL
      SELECT 'goldHistory', earlier."previousAnswer"
      FROM (
        SELECT DISTINCT g."taskId", g."previousAnswer"
        FROM "GoldRevision" g JOIN "Task" t ON t.id = g."taskId"
        WHERE t."projectId" = ${projectId}
          AND g."previousAnswer" IS DISTINCT FROM t."goldAnswer"
      ) earlier
      UNION ALL
      SELECT 'consensus', t.consensus FROM "Task" t WHERE t."projectId" = ${projectId}
      UNION ALL
      -- an answer from another tool that waits for a reviewer is nowhere else
      SELECT 'consensus', t.majority FROM "Task" t
      WHERE t."projectId" = ${projectId} AND t."importedFrom" IS NOT NULL
      UNION ALL
      SELECT 'dispute', d.answer
      FROM "Dispute" d JOIN "Assignment" a ON a.id = d."assignmentId"
      WHERE a."projectId" = ${projectId} AND d.answer IS DISTINCT FROM a.answer
      UNION ALL
      SELECT 'qualification', e.value
      FROM "QualificationAttempt" q
      CROSS JOIN LATERAL jsonb_each(${objectAt(Prisma.sql`q.answers`)}) e
      JOIN "Task" t ON t.id = e.key AND t."projectId" = q."projectId" AND t."isQualification"
      WHERE q."projectId" = ${projectId}
    ),
    -- the same value from the same place is taken apart once and counted n
    -- times: a project has hundreds of thousands of answers but, for
    -- classification and pairwise preferences, only a handful of different ones
    answers AS (
      SELECT row_number() OVER () AS id, source, answer, n
      FROM (
        SELECT source, answer, count(*) AS n
        FROM stored WHERE jsonb_typeof(answer) = 'object'
        GROUP BY source, answer
      ) different
    ),
    -- the turns of a rated conversation; no rows for other kinds
    turns AS (
      SELECT a.id, a.source, a.n, e.value AS turn
      FROM answers a
      CROSS JOIN LATERAL jsonb_array_elements(${arrayAt(Prisma.sql`a.answer->'turns'`)}) e
      WHERE jsonb_typeof(e.value) = 'object'
    ),
    ratings AS (
      SELECT t.id, t.source, t.n, 'turn:' || r.key AS part, r.value AS rating
      FROM turns t
      CROSS JOIN LATERAL jsonb_each(${objectAt(Prisma.sql`t.turn->'ratings'`)}) r
      UNION
      SELECT a.id, a.source, a.n, 'overall:' || r.key, r.value
      FROM answers a
      CROSS JOIN LATERAL jsonb_each(${objectAt(Prisma.sql`a.answer->'overall'`)}) r
    ),
    -- what an answer has something for, as the counts of a conversation name it
    parts AS (
      SELECT id, source, n, part FROM ratings
      UNION
      SELECT id, source, n, 'rewrite' FROM turns WHERE turn->'rewrite' IS NOT NULL
      UNION
      SELECT id, source, n, 'wrongTurn' FROM answers WHERE answer->'wrongTurn' IS NOT NULL
    ),
    names AS (
      SELECT a.id, a.source, a.n, 'labels' AS shape, e.value #>> '{}' AS name
      FROM answers a
      CROSS JOIN LATERAL jsonb_array_elements(${arrayAt(Prisma.sql`a.answer->'labels'`)}) e
      WHERE jsonb_typeof(e.value) = 'string'
      UNION
      SELECT a.id, a.source, a.n, 'spans', e.value->>'label'
      FROM answers a
      CROSS JOIN LATERAL jsonb_array_elements(${arrayAt(Prisma.sql`a.answer->'spans'`)}) e
      WHERE jsonb_typeof(e.value->'label') = 'string'
      UNION
      SELECT a.id, a.source, a.n, 'boxes', e.value->>'label'
      FROM answers a
      CROSS JOIN LATERAL jsonb_array_elements(${arrayAt(Prisma.sql`a.answer->'boxes'`)}) e
      WHERE jsonb_typeof(e.value->'label') = 'string'
      UNION
      SELECT t.id, t.source, t.n, 'tags', e.value #>> '{}'
      FROM turns t
      CROSS JOIN LATERAL jsonb_array_elements(${arrayAt(Prisma.sql`t.turn->'tags'`)}) e
      WHERE jsonb_typeof(e.value) = 'string'
    ),
    -- each answer once per name, whichever field the name came from
    named AS (SELECT DISTINCT id, source, n, name FROM names),
    scores AS (
      SELECT s.id, s.source, s.n,
        ${objectAt(Prisma.sql`s.answer->'scores'->'a'`)} AS a,
        ${objectAt(Prisma.sql`s.answer->'scores'->'b'`)} AS b
      FROM answers s WHERE s.answer->'ranking' IS NULL
      UNION ALL
      -- a ranking has every response scored on the same rubric: the first will do
      SELECT s.id, s.source, s.n, r.scores, r.scores
      FROM answers s
      CROSS JOIN LATERAL (
        SELECT ${objectAt(Prisma.sql`e.value`)} AS scores
        FROM jsonb_each(${objectAt(Prisma.sql`s.answer->'scores'`)}) e LIMIT 1
      ) r
      WHERE s.answer->'ranking' IS NOT NULL
    ),
    scored AS (
      SELECT id, source, n, a, b FROM scores WHERE a <> '{}'::jsonb OR b <> '{}'::jsonb
    ),
    -- the inputs of a custom form as it is saved now; no rows for other kinds
    inputs AS (
      SELECT c.value->>'id' AS input, c.value->>'type' AS type
      FROM "Project" p
      CROSS JOIN LATERAL jsonb_array_elements(${arrayAt(Prisma.sql`p.schema->'components'`)}) c
      WHERE p.id = ${projectId}
    ),
    entered AS (
      SELECT a.id, a.source, a.n, i.input, i.type, a.answer->'values'->i.input AS value
      FROM inputs i JOIN answers a ON a.answer->'values'->i.input IS NOT NULL
    ),
    -- free text and numbers are left out: they can all be different
    options AS (
      SELECT id, source, n, input, value #>> '{}' AS option
      FROM entered WHERE type IN ('single_choice', 'rating', 'yes_no')
      UNION
      SELECT v.id, v.source, v.n, v.input, e.value #>> '{}'
      FROM entered v
      CROSS JOIN LATERAL jsonb_array_elements(${arrayAt(Prisma.sql`v.value`)}) e
      WHERE v.type = 'multi_choice'
    )${asks ? attributeTables(asks) : Prisma.empty}
    SELECT 'tasks' AS metric, NULL::text AS name, NULL::text AS source, count(*)::int AS count
    FROM "Task" WHERE "projectId" = ${projectId}
    UNION ALL
    SELECT 'answers', NULL, source, sum(n)::int FROM answers GROUP BY source
    UNION ALL
    SELECT 'name', name, source, sum(n)::int FROM named GROUP BY name, source
    UNION ALL
    SELECT 'multiLabel', NULL, source, sum(n)::int
    FROM (
      SELECT id, source, n FROM names WHERE shape = 'labels'
      GROUP BY id, source, n HAVING count(*) > 1
    ) multi
    GROUP BY source
    UNION ALL
    SELECT 'ties', NULL, source, sum(n)::int
    FROM answers a
    WHERE answer->>'preference' = 'tie' OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(${arrayAt(Prisma.sql`a.answer->'ranking'`)}) place
      WHERE jsonb_array_length(${arrayAt(Prisma.sql`place.value`)}) > 1
    )
    GROUP BY source
    UNION ALL
    SELECT 'scored', NULL, source, sum(n)::int FROM scored GROUP BY source
    UNION ALL
    SELECT 'dimension', k.key, s.source, sum(s.n)::int
    FROM scored s CROSS JOIN LATERAL jsonb_object_keys(s.a) AS k(key)
    WHERE s.b -> k.key IS NOT NULL
    GROUP BY k.key, s.source
    UNION ALL
    SELECT 'input', input, source, sum(n)::int FROM entered GROUP BY input, source
    UNION ALL
    -- named as optionKey does it
    SELECT 'option', input || ':' || option, source, sum(n)::int
    FROM options GROUP BY input, option, source
    UNION ALL
    SELECT 'input', part, source, sum(n)::int FROM parts GROUP BY part, source
    UNION ALL
    SELECT 'option', 'rating:' || rating, source, sum(n)::int
    FROM (SELECT DISTINCT id, source, n, rating #>> '{}' AS rating FROM ratings) given
    GROUP BY rating, source
    ${asks ? ATTRIBUTE_COUNTS : Prisma.empty}`;
}

/**
 * What is asked about a box or an entity, as values and not read out of the
 * stored schema in here: the planner takes every list in a JSON value for a
 * long one, and three of them in each other made it compile the statement for
 * seconds.
 */
const attributeTables = (asks: AttributeAsks) => Prisma.sql`,
    asked (label, key, type) AS (
      VALUES ${Prisma.join(
        asks.list.map((a) => Prisma.sql`(${a.label}::text, ${a.key}::text, ${a.type}::text)`),
      )}
    ),
    said AS (
      SELECT DISTINCT a.id, a.source, a.n, k.label, k.key, k.type,
        o.value->'attributes'->>k.key AS value
      FROM answers a
      CROSS JOIN LATERAL jsonb_array_elements(
        ${arrayAt(Prisma.sql`a.answer->${asks.objects}::text`)}
      ) o
      JOIN asked k ON k.label = o.value->>'label'
    )`;

const ATTRIBUTE_COUNTS = Prisma.sql`
    UNION ALL
    -- the parts of a name as a list, since a label can hold any character
    SELECT 'attribute', jsonb_build_array(label, key)::text, source, sum(n)::int
    FROM (SELECT DISTINCT id, source, n, label, key FROM said WHERE value IS NOT NULL) used
    GROUP BY label, key, source
    UNION ALL
    SELECT 'attribute', jsonb_build_array(label, key, value)::text, source, sum(n)::int
    FROM said WHERE value IS NOT NULL AND type <> 'short_text'
    GROUP BY label, key, value, source
    UNION ALL
    SELECT 'attributeGap', jsonb_build_array(label, key)::text, source, sum(n)::int
    FROM said WHERE value IS NULL
    GROUP BY label, key, source`;

/** The attributes a schema asks for and where its answers keep the objects; null without any. */
type AttributeAsks = {
  objects: 'spans' | 'boxes';
  list: Array<{ label: string; key: string; type: string }>;
};

function attributeAsks(schema: TaskSchema): AttributeAsks | null {
  const list = labelsWithAttributes(schema).flatMap(({ label, attributes }) =>
    attributes.map(({ key, type }) => ({ label, key, type })),
  );
  return list.length > 0 ? { objects: schema.kind === 'ner' ? 'spans' : 'boxes', list } : null;
}

export type UpdateProjectResult =
  | {
      ok: true;
      project: Project;
      /** What the save changed in the schema, with warnings; empty when it was not edited. */
      changes: SchemaChange[];
      /** The schema before and after, when it was edited. */
      schemaChange: [TaskSchema, TaskSchema] | null;
    }
  | {
      ok: false;
      breaking: SchemaChange[];
      /** why, when it is not about stored work */
      reason?: string;
      /** the settings are not the ones the save went out from; this is their version now */
      changedTo?: string;
    };

type SavedProject = Extract<UpdateProjectResult, { ok: true }>;

/**
 * Saves the settings form. A schema edit that would orphan or corrupt stored
 * work is refused here, whatever sent the form: the edit is compared with the
 * saved schema and with what the project's tasks and answers use.
 *
 * New instructions become their next version. `change` is what the manager
 * says about it; it counts for nothing when the text stayed the same.
 *
 * `from` is the version of the settings the save went out from
 * (`settingsVersion`). When somebody has changed them since, nothing is saved.
 */
export async function updateProject(
  projectId: string,
  input: ProjectInput,
  actorId: string,
  now = new Date(),
  change: InstructionChange = PLAIN_CHANGE,
  { from, api }: { from?: string; api?: ApiCall<SavedProject> } = {},
): Promise<UpdateProjectResult> {
  let tellMembers: { orgId: string; name: string } | null = null;
  const result: UpdateProjectResult = await prisma.$transaction(async (tx) => {
    // One save at a time per project, so the check and the write below see
    // the same saved schema. This is the lock an UPDATE of the row takes
    // anyway. FOR UPDATE would also keep back everything that inserts a row
    // pointing at the project (claims, imports, activity entries) for as long
    // as the usage count runs.
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR NO KEY UPDATE`;
    const before = await tx.project.findUniqueOrThrow({ where: { id: projectId } });
    if (from !== undefined && from !== settingsVersion(before)) {
      return { ok: false, breaking: [], changedTo: settingsVersion(before) };
    }

    // a stored schema that no longer parses cannot be compared; saving a
    // valid one is the only way to repair it
    const saved = parseTaskSchema(before.schema);
    let changes: SchemaChange[] = [];
    if (saved.ok && diffSchema(saved.schema, input.schema).length > 0) {
      changes = diffSchema(saved.schema, input.schema, await schemaUsage(projectId, tx));
      const breaking = breakingChanges(changes);
      if (breaking.length > 0) return { ok: false, breaking };
    }
    // who judges the work must not see them, so the task page cannot show them
    const columns = savedColumns(before);
    const clash = columns && columnsProblem(columns, input.schema);
    if (clash) {
      return {
        ok: false,
        breaking: [],
        reason: `Not saved. ${listColumns(columns)} are the columns that say which model wrote each side, and ${clash}. Change them under “Results by model” first.`,
      };
    }

    const instructionsChanged = !sameText(before.instructions, input.instructions);
    const version = instructionsChanged
      ? await nextInstructions(tx, before, input.instructions, change, actorId, now)
      : null;
    const project = await tx.project.update({
      where: { id: projectId },
      data: {
        name: input.name,
        description: input.description,
        instructions: input.instructions,
        ...(instructionsChanged ? { instructionsUpdatedAt: now } : {}),
        overlap: input.overlap,
        timeLimitMinutes: input.timeLimitMinutes,
        reviewRequired: input.reviewRequired,
        reviewSamplePercent: input.reviewSamplePercent,
        disputeWindowDays: input.disputeWindowDays,
        goldFeedback: input.goldFeedback,
        queueOrder: input.queueOrder,
        goldEvery: input.goldEvery,
        agreementThreshold: input.agreementThreshold,
        maxExtraAnnotators: input.maxExtraAnnotators,
        dailyTaskLimit: input.dailyTaskLimit,
        qualificationRequired: input.qualificationRequired,
        qualificationPassPercent: input.qualificationPassPercent,
        payMode: input.payMode,
        rateCents: input.rateCents,
        reviewRateCents: input.reviewRateCents,
        workLayout: input.workLayout,
        workLayoutLocked: input.workLayoutLocked,
        kind: KIND_TO_ENUM[input.schema.kind],
        schema: input.schema as Prisma.InputJsonValue,
      },
    });
    const schemaChange: [TaskSchema, TaskSchema] | null =
      saved.ok && changes.length > 0 ? [saved.schema, input.schema] : null;
    // what changed, field by field, in the same transaction as the save; a
    // save that changes nothing is not an event
    const fieldChanges = {
      ...settingsChanges(before, input),
      ...(schemaChange ? { schema: schemaChange } : {}),
    };
    if (Object.keys(fieldChanges).length > 0) {
      await logActivity(tx, {
        orgId: before.orgId,
        projectId,
        actorId,
        token: api?.token,
        action: 'project.settings',
        detail: {
          changes: fieldChanges,
          ...(version === null
            ? {}
            : { instructionsVersion: version, mustConfirm: change.mustConfirm }),
        } as Prisma.InputJsonValue,
        createdAt: now,
      });
    }
    if (instructionsChanged) tellMembers = { orgId: before.orgId, name: project.name };
    // a schema that shows other fields: what the import compares is made again
    if (changes.length > 0 || !saved.ok) await startTaskHashes(tx, projectId, input.schema);
    const done: SavedProject = { ok: true, project, changes, schemaChange };
    await api?.keep(tx, done);
    return done;
  });
  // The people who work on the project hear that the instructions changed,
  // as the work page's banner tells them when they next open a task. Written
  // after the save has committed, so a long member list does not keep the
  // project row (and the submissions that read it) waiting. A failure here
  // leaves the save in place and only the notices missing.
  if (result.ok && tellMembers) {
    const { orgId, name } = tellMembers;
    const [members, actor] = await Promise.all([
      prisma.projectMember.findMany({
        where: { projectId },
        select: {
          userId: true,
          user: { select: { memberships: { where: { orgId }, select: { role: true } } } },
        },
      }),
      prisma.user.findUniqueOrThrow({ where: { id: actorId }, select: { name: true } }),
    ]);
    await notify(
      prisma,
      members.map((m) => ({
        userId: m.userId,
        orgId,
        projectId,
        kind: 'project.instructions' as const,
        link: `/projects/${projectId}/instructions`,
        detail: {
          projectName: name,
          actorName: actor.name,
          // only for those who claim tasks: nobody else has to confirm
          mustConfirm:
            change.mustConfirm &&
            m.user.memberships.some((membership) => can(membership.role, 'annotate')),
        },
        createdAt: now,
      })),
      actorId,
    );
  }
  return result;
}

/**
 * Moves a project to another status, if it is still in one of `from`. The
 * write names the status it expects, so two managers pressing the button at
 * once leave one change and one entry.
 */
export async function setProjectStatus(
  project: Pick<Project, 'id' | 'orgId'>,
  actorId: string,
  change: { from: readonly ProjectStatus[]; to: ProjectStatus },
  api?: ApiCall<{ status: ProjectStatus; changed: boolean }>,
): Promise<{ ok: true; from: ProjectStatus } | { ok: false }> {
  return prisma.$transaction(async (tx) => {
    const current = await tx.project.findUniqueOrThrow({
      where: { id: project.id },
      select: { status: true },
    });
    if (!change.from.includes(current.status)) return { ok: false };
    const updated = await tx.project.updateMany({
      where: { id: project.id, status: current.status },
      data: { status: change.to },
    });
    if (updated.count === 0) return { ok: false };
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      token: api?.token,
      action: 'project.status',
      detail: { from: current.status, to: change.to },
    });
    await api?.keep(tx, { status: change.to, changed: true });
    return { ok: true, from: current.status };
  });
}

/** How a duplicate gets its own rows of each table that `PROJECT_PARTS` copies. */
const COPY_TABLE: Record<
  CopiedTable,
  (tx: Prisma.TransactionClient, fromId: string, toId: string) => Promise<void>
> = {
  members: async (tx, fromId, toId) => {
    const members = await tx.projectMember.findMany({
      where: { projectId: fromId },
      // the tags go along: they say what someone can do, not what they did here
      select: { userId: true, tags: true },
    });
    await tx.projectMember.createMany({
      data: members.map((member) => ({ projectId: toId, ...member })),
    });
  },
  llmCheck: copyCheckSettings,
  llmSuggester: copySuggestSettings,
};

/**
 * Copies a project's setup (schema, instructions, rates, members) into a new
 * draft. What is copied is decided in `PROJECT_PARTS`, which the templates
 * use too. Tasks, submissions and qualification results are not copied.
 */
export async function duplicateProject(project: Project, actorId: string) {
  return prisma.$transaction(async (tx) => {
    const {
      schema,
      prelabel,
      checks,
      errorCategories: _,
      modelColumns,
      reviewStages,
      ...columns
    } = copiedColumns(project);
    const copy = await tx.project.create({
      data: {
        ...columns,
        orgId: project.orgId,
        name: `${project.name} (copy)`.slice(0, 120),
        description: project.description,
        schema: schema as Prisma.InputJsonValue,
        prelabel: prelabel === null ? Prisma.DbNull : (prelabel as Prisma.InputJsonValue),
        checks: checks as Prisma.InputJsonValue,
        errorCategories: copiedCategories(project),
        modelColumns: savedColumns({ modelColumns }) ?? Prisma.DbNull,
        reviewStages:
          reviewStages === null ? Prisma.DbNull : (reviewStages as Prisma.InputJsonValue),
      },
    });
    await firstInstructions(tx, copy, actorId);
    for (const copyTable of Object.values(COPY_TABLE)) await copyTable(tx, project.id, copy.id);
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'project.duplicated',
      detail: { copyId: copy.id, copyName: copy.name },
    });
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: copy.id,
      actorId,
      action: 'project.created',
      detail: { projectName: copy.name, copiedFrom: project.id },
    });
    return copy;
  });
}

export type SetPrelabelResult = { ok: true } | { ok: false; errors: string[] };

/**
 * Saves the project's suggestion rule, checked against its schema as it is
 * now; empty text turns it off. It applies to batches imported from then on;
 * "Run again" on a batch page applies it to that batch.
 */
export async function setProjectPrelabel(
  project: Project,
  text: string,
  actorId: string,
): Promise<SetPrelabelResult> {
  const schema = projectSchema(project);
  const parsed = parsePrelabel(text, schema);
  if (!parsed.ok) return parsed;
  const config = parsed.config;
  await prisma.$transaction(async (tx) => {
    await tx.project.update({
      where: { id: project.id },
      data: { prelabel: config === null ? Prisma.DbNull : (config as Prisma.InputJsonValue) },
    });
    await logActivity(tx, {
      projectId: project.id,
      actorId,
      action: 'project.prelabel',
      detail:
        config === null
          ? { rule: null }
          : {
              rule: config.rule,
              terms: Object.values(
                config.rule === 'keywords' ? config.labels : config.entities,
              ).flat().length,
            },
    });
  });
  return { ok: true };
}
