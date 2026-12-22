import { randomBytes } from 'node:crypto';

import { Prisma, type Project, type QualityAudit } from '@prisma/client';

import { validateAnswer, type Answer } from '~/domain/answers';
import { activeCategories } from '~/domain/error-categories';
import { finalAnswer } from '~/domain/outcome';
import {
  changesSinceDraw,
  drawSample,
  readFindings,
  type AuditedItem,
  type AuditEntry,
  type AuditForm,
  type AuditScope,
  type AuditSlot,
  type Hand,
  type Hands,
  type StoredScope,
} from '~/domain/quality-audit';
import { submissionTimeline } from '~/domain/quality-audit-timeline';
import { sameAnswer } from '~/domain/gold';
import type { TaskSchema } from '~/domain/task-schema';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma, retryOnLockConflict, utc } from '~/lib/db.server';
import { forbidden, notFound } from '~/lib/http';
import { can, ROLES } from '~/lib/permissions';

import { logActivity } from './activity.server';
import { projectCategories } from './error-categories.server';
import { notify } from './notifications.server';
import { ACCEPTED_SQL } from './review-state.server';

/**
 * Quality audits: random samples of accepted work, looked at by people who
 * had no hand in it. Nothing in this file writes to a submission, a review, a
 * task or anything about pay; it only reads them.
 *
 * The one lock is the audit's row. Everything that writes into an audit takes
 * it shared and checks that the audit is open; closing takes it exclusively.
 * So a close waits for the saves that are under way, and a save that comes
 * after it is refused.
 */

type Db = typeof prisma | Prisma.TransactionClient;
type ProjectRef = Pick<Project, 'id' | 'orgId' | 'name' | 'schema' | 'errorCategories'>;

const REVIEWING = ROLES.filter((role) => can(role, 'review'));
const MANAGING = REVIEWING.filter((role) => can(role, 'manageProjects'));
const ASKABLE = REVIEWING.filter((role) => !can(role, 'manageProjects'));

// ---------- the pool ----------

/**
 * The decision that accepted a submission: the latest one of a reviewer that
 * still stands. Work accepted without a review, or because a dispute overturned
 * the decision, has none.
 */
const ACCEPTED_BY = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT r."reviewerId" FROM "Review" r
    WHERE r."assignmentId" = a.id AND NOT r."spotCheck" AND r."overturnedAt" IS NULL
      AND r.decision IN ('APPROVE', 'FIX')
    ORDER BY r."createdAt" DESC, r.id DESC
    LIMIT 1
  ) accepted ON true`;

/**
 * Everything an audit with this scope can draw: accepted work on ordinary
 * tasks. Gold and qualification tasks have a known answer and are scored
 * against it. Work with an open dispute is not finished: someone is about to
 * decide on it.
 */
function poolSql(projectId: string, scope: AuditScope): Prisma.Sql {
  const day = 24 * 60 * 60_000;
  return Prisma.sql`
    FROM "Assignment" a
    JOIN "Task" t ON t.id = a."taskId"
    ${ACCEPTED_BY}
    WHERE a."projectId" = ${projectId}
      AND ${ACCEPTED_SQL}
      AND a.answer IS NOT NULL
      AND NOT t."isGold" AND NOT t."isQualification"
      AND NOT EXISTS (
        SELECT 1 FROM "Dispute" d WHERE d."assignmentId" = a.id AND d.status = 'OPEN'
      )
      ${scope.batchId ? Prisma.sql`AND t."batchId" = ${scope.batchId}` : Prisma.empty}
      ${scope.annotatorId ? Prisma.sql`AND a."userId" = ${scope.annotatorId}` : Prisma.empty}
      ${scope.reviewerId ? Prisma.sql`AND accepted."reviewerId" = ${scope.reviewerId}` : Prisma.empty}
      ${
        scope.from
          ? Prisma.sql`AND a."payableAt" >= ${utc(new Date(`${scope.from}T00:00:00Z`))}`
          : Prisma.empty
      }
      ${
        scope.to
          ? Prisma.sql`AND a."payableAt" < ${utc(new Date(Date.parse(`${scope.to}T00:00:00Z`) + day))}`
          : Prisma.empty
      }`;
}

export async function countPool(projectId: string, scope: AuditScope, db: Db = prisma) {
  const [row] = await db.$queryRaw<Array<{ count: number }>>`
    SELECT count(*)::int AS count ${poolSql(projectId, scope)}`;
  return row.count;
}

/** What the form offers: the project's batches, annotators with work, reviewers with decisions. */
export async function auditFormOptions(project: ProjectRef) {
  const [batches, annotators, reviewers, askable] = await Promise.all([
    prisma.batch.findMany({
      where: { projectId: project.id },
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true },
    }),
    prisma.user.findMany({
      where: { assignments: { some: { projectId: project.id, status: 'SUBMITTED' } } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }),
    prisma.user.findMany({
      where: { reviews: { some: { spotCheck: false, assignment: { projectId: project.id } } } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }),
    askableReviewers(project),
  ]);
  return { batches, annotators, reviewers, askable };
}

/** Reviewers on the project. Managers can audit without being asked. */
export async function askableReviewers(project: Pick<Project, 'id' | 'orgId'>, db: Db = prisma) {
  const rows = await db.membership.findMany({
    where: {
      orgId: project.orgId,
      role: { in: ASKABLE },
      user: { projects: { some: { projectId: project.id } } },
    },
    orderBy: { user: { name: 'asc' } },
    select: { user: { select: { id: true, name: true } } },
  });
  return rows.map((r) => r.user);
}

// ---------- making one ----------

export type CreateAuditResult =
  | { ok: true; auditId: string; repeated: boolean }
  | { ok: false; error: string; status: 400 | 409 };

/** The names of what the scope points at; false when it is not of this project. */
async function nameScope(
  db: Db,
  projectId: string,
  scope: AuditScope,
): Promise<StoredScope | false> {
  const [batch, annotator, reviewer] = await Promise.all([
    scope.batchId
      ? db.batch.findFirst({ where: { id: scope.batchId, projectId }, select: { name: true } })
      : null,
    scope.annotatorId
      ? db.user.findFirst({
          where: { id: scope.annotatorId, assignments: { some: { projectId } } },
          select: { name: true },
        })
      : null,
    scope.reviewerId
      ? db.user.findFirst({
          where: { id: scope.reviewerId, reviews: { some: { assignment: { projectId } } } },
          select: { name: true },
        })
      : null,
  ]);
  if ((scope.batchId && !batch) || (scope.annotatorId && !annotator)) return false;
  if (scope.reviewerId && !reviewer) return false;
  return {
    ...scope,
    batchName: batch?.name ?? null,
    annotatorName: annotator?.name ?? null,
    reviewerName: reviewer?.name ?? null,
  };
}

const partOfScope = (scope: AuditScope) => [
  scope.batchId,
  scope.annotatorId,
  scope.reviewerId,
  scope.from,
  scope.to,
];

/**
 * Makes an audit: draws the sample and copies what each item was at that
 * moment. One snapshot of the database is read for all of it (repeatable
 * read), so an item is never drawn as accepted and copied as something else.
 *
 * A form posted twice makes one audit: its key is unique in the project, and
 * the second post is answered with the audit the first one made.
 */
export async function createQualityAudit(
  project: ProjectRef,
  actorId: string,
  input: AuditForm,
  now = new Date(),
  seed = randomBytes(16).toString('hex'),
): Promise<CreateAuditResult> {
  const earlier = () =>
    prisma.qualityAudit.findUnique({
      where: { projectId_requestKey: { projectId: project.id, requestKey: input.requestKey } },
    });
  const repeat = (audit: QualityAudit): CreateAuditResult => {
    const same =
      audit.name === input.name &&
      audit.requestedSize === input.size &&
      sameAnswer(partOfScope(audit.scope as StoredScope), partOfScope(input.scope));
    return same
      ? { ok: true, auditId: audit.id, repeated: true }
      : {
          ok: false,
          status: 409,
          error: `This form has already made the audit “${audit.name}”. Reload the page to make another one.`,
        };
  };

  const made = await earlier();
  if (made) return repeat(made);
  try {
    return await retryOnLockConflict(() =>
      prisma.$transaction((tx) => drawInto(tx, project, actorId, input, now, seed), {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        timeout: 30_000,
      }),
    );
  } catch (error) {
    // the same form at the same moment: the other post won
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const other = await earlier();
      if (other) return repeat(other);
    }
    throw error;
  }
}

async function drawInto(
  tx: Prisma.TransactionClient,
  project: ProjectRef,
  actorId: string,
  input: AuditForm,
  now: Date,
  seed: string,
): Promise<CreateAuditResult> {
  const scope = await nameScope(tx, project.id, input.scope);
  if (!scope) {
    return {
      ok: false,
      status: 400,
      error: 'That batch, annotator or reviewer is not in this project.',
    };
  }
  const askable = new Map((await askableReviewers(project, tx)).map((r) => [r.id, r.name]));
  if (input.auditorIds.some((id) => !askable.has(id))) {
    return { ok: false, status: 400, error: 'Only reviewers on this project can be asked.' };
  }
  const pool = await tx.$queryRaw<Array<{ id: string; reviewerId: string | null }>>`
    SELECT a.id, accepted."reviewerId" ${poolSql(project.id, input.scope)}`;
  if (pool.length === 0) {
    return {
      ok: false,
      status: 400,
      error: 'No accepted work matches, so there is nothing to draw from.',
    };
  }
  const drawn = drawSample(
    pool.map((p) => p.id),
    input.size,
    seed,
  );
  const acceptedBy = new Map(pool.map((p) => [p.id, p.reviewerId]));
  const rows = await tx.assignment.findMany({
    where: { id: { in: drawn } },
    select: { id: true, answer: true, reviewStatus: true, submittedAt: true, reviews: true },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const actor = await tx.user.findUniqueOrThrow({
    where: { id: actorId },
    select: { name: true },
  });
  // a finding needs a category: a project that took all of its own off the list
  // gets the standard ones, which is what an audit without a list reads
  const categories = activeCategories(projectCategories(project));
  const audit = await tx.qualityAudit.create({
    data: {
      projectId: project.id,
      name: input.name,
      scope,
      schema: project.schema as Prisma.InputJsonValue,
      // the audit keeps its list, so a later edit of the project's changes nothing in it
      categories: categories.length > 0 ? categories : undefined,
      seed,
      population: pool.length,
      requestedSize: input.size,
      requestKey: input.requestKey,
      createdById: actorId,
      createdByName: actor.name,
      createdAt: now,
    },
  });
  await tx.qualityAuditItem.createMany({
    data: drawn.map((assignmentId, i) => {
      const row = byId.get(assignmentId);
      if (!row?.reviewStatus) throw new Error(`Submission ${assignmentId} went away in the draw`);
      return {
        auditId: audit.id,
        position: i + 1,
        assignmentId,
        answer: finalAnswer<Prisma.InputJsonValue>(row.answer, row.reviews),
        reviewStatus: row.reviewStatus,
        submittedAt: row.submittedAt,
        reviewerId: acceptedBy.get(assignmentId) ?? null,
      };
    }),
  });
  await logActivity(tx, {
    orgId: project.orgId,
    projectId: project.id,
    actorId,
    action: 'quality_audit.created',
    detail: {
      auditId: audit.id,
      name: audit.name,
      items: drawn.length,
      population: pool.length,
      seed,
    },
    createdAt: now,
  });
  for (const userId of input.auditorIds) {
    await addAuditor(tx, project, audit, actorId, { id: userId, name: askable.get(userId) }, now);
  }
  return { ok: true, auditId: audit.id, repeated: false };
}

// ---------- who works on it ----------

async function addAuditor(
  tx: Prisma.TransactionClient,
  project: ProjectRef,
  audit: { id: string; name: string },
  actorId: string,
  person: { id: string; name?: string },
  now: Date,
) {
  const added = await tx.qualityAuditor.createMany({
    data: [{ auditId: audit.id, userId: person.id, createdAt: now }],
    skipDuplicates: true,
  });
  // asked already: nothing changed, so nothing is recorded or sent
  if (added.count === 0) return;
  const actor = await tx.user.findUniqueOrThrow({
    where: { id: actorId },
    select: { name: true },
  });
  await logActivity(tx, {
    orgId: project.orgId,
    projectId: project.id,
    actorId,
    action: 'quality_audit.asked',
    detail: { auditId: audit.id, name: audit.name, userId: person.id, userName: person.name ?? '' },
    createdAt: now,
  });
  await notify(
    tx,
    [
      {
        userId: person.id,
        orgId: project.orgId,
        projectId: project.id,
        kind: 'quality_audit.asked',
        link: `/projects/${project.id}/audits/${audit.id}`,
        detail: { projectName: project.name, name: audit.name, actorName: actor.name },
        createdAt: now,
      },
    ],
    actorId,
  );
}

type AuditRefusal = 'not_found' | 'closed';

/** Takes the audit's row, shared to write into it or exclusively to close it. */
async function lockAudit(
  tx: Prisma.TransactionClient,
  projectId: string,
  auditId: string,
  how: 'write' | 'close',
): Promise<{ id: string; name: string } | AuditRefusal> {
  const strength = how === 'close' ? Prisma.sql`FOR NO KEY UPDATE` : Prisma.sql`FOR SHARE`;
  const [audit] = await tx.$queryRaw<Array<{ id: string; name: string; closed: boolean }>>`
    SELECT id, name, "closedAt" IS NOT NULL AS closed FROM "QualityAudit"
    WHERE id = ${auditId} AND "projectId" = ${projectId} ${strength}`;
  if (!audit) return 'not_found';
  return audit.closed ? 'closed' : { id: audit.id, name: audit.name };
}

export async function askToAudit(
  project: ProjectRef,
  auditId: string,
  actorId: string,
  userId: string,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; error: AuditRefusal | 'not_askable' }> {
  return prisma.$transaction(async (tx) => {
    const audit = await lockAudit(tx, project.id, auditId, 'write');
    if (typeof audit === 'string') return { ok: false, error: audit };
    const person = (await askableReviewers(project, tx)).find((r) => r.id === userId);
    if (!person) return { ok: false, error: 'not_askable' };
    await addAuditor(tx, project, audit, actorId, person, now);
    return { ok: true };
  });
}

/** What the person recorded so far stays. */
export async function takeOffAudit(
  project: ProjectRef,
  auditId: string,
  actorId: string,
  userId: string,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; error: AuditRefusal }> {
  return prisma.$transaction(async (tx) => {
    const audit = await lockAudit(tx, project.id, auditId, 'write');
    if (typeof audit === 'string') return { ok: false, error: audit };
    const removed = await tx.qualityAuditor.deleteMany({ where: { auditId, userId } });
    if (removed.count === 0) return { ok: true };
    const person = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { name: true },
    });
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'quality_audit.unasked',
      detail: { auditId, name: audit.name, userId, userName: person.name },
      createdAt: now,
    });
    return { ok: true };
  });
}

/**
 * The audit, for someone who may work on it: a manager, or a reviewer who was
 * asked. Results are for managers only, since they rate the reviewers too.
 */
export async function requireQualityAudit(
  current: CurrentUser,
  projectId: string,
  auditId: string,
): Promise<QualityAudit> {
  const audit = await prisma.qualityAudit.findFirst({ where: { id: auditId, projectId } });
  if (!audit) throw notFound('Audit not found');
  if (!(await maySee(prisma, current, auditId))) {
    throw forbidden('Only managers and the reviewers they asked can open this audit.');
  }
  return audit;
}

async function maySee(db: Db, current: CurrentUser, auditId: string): Promise<boolean> {
  if (can(current.membership.role, 'manageProjects')) return true;
  if (!can(current.membership.role, 'review')) return false;
  const asked = await db.qualityAuditor.count({ where: { auditId, userId: current.user.id } });
  return asked > 0;
}

function visibleTo(current: CurrentUser, projectId: string): Prisma.QualityAuditWhereInput {
  return can(current.membership.role, 'manageProjects')
    ? { projectId }
    : { projectId, auditors: { some: { userId: current.user.id } } };
}

/** For the project's tab: whether there is anything behind it, and how many are open. */
export async function qualityAuditTab(current: CurrentUser, projectId: string) {
  if (!can(current.membership.role, 'review')) return { show: false, open: 0 };
  const where = visibleTo(current, projectId);
  const [all, open] = await Promise.all([
    prisma.qualityAudit.count({ where }),
    prisma.qualityAudit.count({ where: { ...where, closedAt: null } }),
  ]);
  return { show: all > 0 || can(current.membership.role, 'manageProjects'), open };
}

export async function listQualityAudits(current: CurrentUser, projectId: string) {
  const audits = await prisma.qualityAudit.findMany({
    where: visibleTo(current, projectId),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const counts = await prisma.qualityAuditItem.groupBy({
    by: ['auditId', 'verdict'],
    where: { auditId: { in: audits.map((a) => a.id) } },
    _count: { _all: true },
  });
  const sum = (auditId: string, verdicts: Array<string | null>) =>
    counts
      .filter((c) => c.auditId === auditId && verdicts.includes(c.verdict))
      .reduce((total, c) => total + c._count._all, 0);
  return audits.map((a) => ({
    id: a.id,
    name: a.name,
    scope: a.scope as StoredScope,
    population: a.population,
    createdAt: a.createdAt,
    createdBy: a.createdByName,
    closedAt: a.closedAt,
    items: sum(a.id, [null, 'RIGHT', 'WRONG']),
    audited: sum(a.id, ['RIGHT', 'WRONG']),
    wrong: sum(a.id, ['WRONG']),
  }));
}

/**
 * For each item, who had a hand in the work, read as it is now: someone who
 * settled a dispute after the draw is out from then on. The one place this
 * rule is written; the pages and the save both ask here.
 *
 * - answered the task, whichever answer was drawn: judging another answer to
 *   it would be judging one's own. A correction is an answer too.
 * - reviewed or spot checked the submission, whether or not it still stands
 * - settled the task in adjudication, or a dispute on the submission
 */
export async function handsOn(
  auditId: string,
  opts: { itemId?: string; userId?: string } = {},
  db: Db = prisma,
): Promise<Hands> {
  const rows = await db.$queryRaw<Array<{ itemId: string; userId: string; hand: Hand }>>`
    WITH item AS (
      SELECT i.id, i."assignmentId", a."taskId"
      FROM "QualityAuditItem" i JOIN "Assignment" a ON a.id = i."assignmentId"
      WHERE i."auditId" = ${auditId}
        ${opts.itemId ? Prisma.sql`AND i.id = ${opts.itemId}` : Prisma.empty}
    ), hands AS (
      SELECT item.id AS "itemId", a."userId", 'annotated' AS hand, 1 AS rank
      FROM item JOIN "Assignment" a ON a."taskId" = item."taskId"
      WHERE a.status IN ('SUBMITTED', 'ACTIVE')
      UNION ALL
      SELECT item.id, r."reviewerId", 'annotated', 2
      FROM item
      JOIN "Assignment" a ON a."taskId" = item."taskId" AND a.id <> item."assignmentId"
      JOIN "Review" r ON r."assignmentId" = a.id AND r.decision = 'FIX'
      UNION ALL
      SELECT item.id, r."reviewerId", 'reviewed', 3
      FROM item JOIN "Review" r ON r."assignmentId" = item."assignmentId"
      UNION ALL
      SELECT item.id, d."resolvedById", 'settled', 4
      FROM item JOIN "Dispute" d ON d."assignmentId" = item."assignmentId"
      WHERE d."resolvedById" IS NOT NULL
      UNION ALL
      SELECT item.id, t."adjudicatedById", 'adjudicated', 5
      FROM item JOIN "Task" t ON t.id = item."taskId"
      WHERE t."adjudicatedById" IS NOT NULL
    )
    SELECT DISTINCT ON ("itemId", "userId") "itemId", "userId", hand FROM hands
    ${opts.userId ? Prisma.sql`WHERE "userId" = ${opts.userId}` : Prisma.empty}
    ORDER BY "itemId", "userId", rank`;
  const hands = new Map<string, Map<string, Hand>>();
  for (const row of rows) {
    const people = hands.get(row.itemId) ?? new Map<string, Hand>();
    people.set(row.userId, row.hand);
    hands.set(row.itemId, people);
  }
  return hands;
}

// ---------- reading one ----------

const PERSON = { select: { id: true, name: true } } as const;

/** Every item in the drawn order, without the answers and the task's data. */
export async function auditItems(auditId: string) {
  const rows = await prisma.qualityAuditItem.findMany({
    where: { auditId },
    orderBy: { position: 'asc' },
    select: {
      id: true,
      position: true,
      reviewStatus: true,
      submittedAt: true,
      verdict: true,
      findings: true,
      note: true,
      auditedAt: true,
      auditedById: true,
      auditedBy: PERSON,
      reviewer: PERSON,
      assignment: {
        select: {
          user: PERSON,
          task: {
            select: {
              id: true,
              position: true,
              externalId: true,
              batch: { select: { name: true } },
            },
          },
        },
      },
    },
  });
  return rows.map(({ assignment, findings, ...row }) => ({
    ...row,
    findings: readFindings(findings),
    annotator: assignment.user,
    task: assignment.task,
  }));
}

export type AuditItemRow = Awaited<ReturnType<typeof auditItems>>[number];

export const asAudited = (item: AuditItemRow): AuditedItem => ({
  annotator: item.annotator,
  reviewer: item.reviewer,
  verdict: item.verdict,
  findings: item.findings,
});

/** The rows of the tasks behind some items, for the preview line in the list. */
export async function taskData(taskIds: string[]): Promise<Map<string, unknown>> {
  const rows = await prisma.task.findMany({
    where: { id: { in: taskIds } },
    select: { id: true, data: true },
  });
  return new Map(rows.map((r) => [r.id, r.data]));
}

/**
 * Everyone who may work on the audit now: the managers of the organisation
 * and the reviewers who were asked and are still reviewers on the project.
 */
export async function auditorsOf(project: Pick<Project, 'id' | 'orgId'>, auditId: string) {
  const [managers, asked, askable] = await Promise.all([
    prisma.membership.findMany({
      where: { orgId: project.orgId, role: { in: MANAGING } },
      orderBy: { user: { name: 'asc' } },
      select: { user: PERSON },
    }),
    prisma.qualityAuditor.findMany({
      where: { auditId },
      orderBy: { user: { name: 'asc' } },
      select: { user: PERSON },
    }),
    askableReviewers(project),
  ]);
  const able = new Set(askable.map((r) => r.id));
  const askedIds = new Set(asked.map((a) => a.user.id));
  return {
    managers: managers.map((m) => m.user),
    /** `able` is false for someone who has left the project or changed role since */
    asked: asked.map((a) => ({ ...a.user, able: able.has(a.user.id) })),
    notAsked: askable.filter((r) => !askedIds.has(r.id)),
  };
}

/** The items as one person has to walk through them. */
export async function auditSlots(auditId: string, userId: string) {
  const [items, hands] = await Promise.all([
    prisma.qualityAuditItem.findMany({
      where: { auditId },
      orderBy: { position: 'asc' },
      select: { id: true, position: true, auditedAt: true, auditedById: true },
    }),
    handsOn(auditId, { userId }),
  ]);
  const slots: Array<AuditSlot & { position: number }> = items.map((i) => ({
    id: i.id,
    position: i.position,
    audited: i.auditedAt !== null,
    barred: hands.get(i.id)?.has(userId) ?? false,
  }));
  /** where this person audited last, to go on from there */
  const mine = items
    .map((i, index) => ({ index, at: i.auditedAt, by: i.auditedById }))
    .filter((i) => i.by === userId && i.at !== null)
    .sort((a, b) => b.at!.getTime() - a.at!.getTime());
  return { slots, last: mine[0]?.index ?? null };
}

/** One item with everything the audit view shows. */
export async function auditItemView(audit: QualityAudit, itemId: string, schema: TaskSchema) {
  const item = await prisma.qualityAuditItem.findFirst({
    where: { id: itemId, auditId: audit.id },
    include: {
      auditedBy: PERSON,
      assignment: {
        include: {
          user: PERSON,
          reviews: {
            orderBy: { createdAt: 'asc' },
            include: { reviewer: { select: { name: true } } },
          },
          disputes: {
            orderBy: { createdAt: 'asc' },
            include: {
              openedBy: { select: { name: true } },
              resolvedBy: { select: { name: true } },
            },
          },
          task: {
            include: {
              batch: { select: { name: true } },
              adjudicatedBy: { select: { name: true } },
            },
          },
        },
      },
    },
  });
  if (!item) return null;
  const { assignment } = item;
  const { task, reviews, disputes } = assignment;
  // the version a review was about does not hold up a schema edit, so it may
  // name labels that are gone; then it cannot be shown
  const reviewed = new Map<string, Answer>();
  for (const r of reviews) {
    if (r.answer === null) continue;
    const checked = validateAnswer(schema, task.data, r.answer);
    if (checked.ok) reviewed.set(r.id, checked.answer);
  }
  const timeline = submissionTimeline({
    annotator: assignment.user.name,
    claimedAt: assignment.claimedAt,
    submittedAt: assignment.submittedAt,
    takenBackAt: assignment.takenBackAt,
    reviews: reviews.map((r) => ({
      id: r.id,
      reviewer: r.reviewer.name,
      decision: r.decision,
      stage: r.stageName,
      qaScore: r.qaScore,
      feedback: r.feedback,
      createdAt: r.createdAt,
      overturnedAt: r.overturnedAt,
      spotCheck: r.spotCheck,
      hasCorrection: r.correctedAnswer !== null,
      hasAnswer: reviewed.has(r.id),
    })),
    disputes: disputes.map((d) => ({
      id: d.id,
      openedBy: d.openedBy.name,
      reason: d.reason,
      createdAt: d.createdAt,
      status: d.status,
      resolvedBy: d.resolvedBy?.name ?? null,
      resolution: d.resolution,
      resolvedAt: d.resolvedAt,
    })),
    adjudication: task.adjudicatedAt
      ? {
          by: task.adjudicatedBy?.name ?? 'Someone',
          at: task.adjudicatedAt,
          note: task.adjudicatedNote ?? '',
        }
      : null,
    drawnAt: audit.createdAt,
  });
  // the answers the timeline can show; "drawn" is what the audit is about
  const answers: Record<string, Answer> = { drawn: item.answer as Answer };
  if (assignment.answer !== null) answers.submitted = assignment.answer as Answer;
  for (const r of reviews) {
    const left = (r.correctedAnswer as Answer | null) ?? reviewed.get(r.id);
    if (left) answers[`review:${r.id}`] = left;
  }
  for (const d of disputes) {
    if (d.answer !== null) answers[`dispute:${d.id}`] = d.answer as Answer;
  }
  if (task.adjudicatedAt && task.consensus !== null) {
    answers.adjudicated = task.consensus as Answer;
  }
  return {
    item,
    task,
    assignment,
    timeline: timeline.map((e) => ({
      ...e,
      answer: e.answer !== null && answers[e.answer] ? e.answer : null,
    })),
    answers,
    changes: changesSinceDraw(
      { answer: item.answer, drawnAt: audit.createdAt },
      {
        answer: finalAnswer(assignment.answer, reviews),
        reviewStatus: assignment.status === 'SUBMITTED' ? assignment.reviewStatus : null,
        openDispute: disputes.some((d) => d.status === 'OPEN'),
        adjudicatedAt: task.adjudicatedAt,
      },
    ),
  };
}

// ---------- writing into one ----------

export type SaveRefusal =
  | { error: AuditRefusal | 'not_asked' | 'changed' }
  | { error: 'barred'; hand: Hand }
  | { error: 'taken'; by: string };

/**
 * Stores what an auditor recorded about one item. The write names what the
 * form saw: the revision it started from, and an item that is nobody's yet or
 * the auditor's own. Of two auditors on one item the first one's record
 * stays and the second is told; the same form posted twice is one save.
 *
 * Only the item's row is written.
 */
export async function saveAuditItem(
  current: CurrentUser,
  projectId: string,
  auditId: string,
  itemId: string,
  entry: AuditEntry,
  now = new Date(),
): Promise<{ ok: true } | ({ ok: false } & SaveRefusal)> {
  const userId = current.user.id;
  return prisma.$transaction(async (tx) => {
    const audit = await lockAudit(tx, projectId, auditId, 'write');
    if (typeof audit === 'string') return { ok: false, error: audit };
    if (!(await maySee(tx, current, auditId))) return { ok: false, error: 'not_asked' };
    const hand = (await handsOn(auditId, { itemId, userId }, tx)).get(itemId)?.get(userId);
    if (hand) return { ok: false, error: 'barred', hand };

    const saved = await tx.qualityAuditItem.updateMany({
      where: {
        id: itemId,
        auditId,
        revision: entry.revision,
        OR: [{ auditedAt: null }, { auditedById: userId }],
      },
      data: {
        verdict: entry.verdict,
        findings: entry.findings,
        note: entry.note,
        auditedById: userId,
        auditedAt: now,
        revision: { increment: 1 },
      },
    });
    if (saved.count > 0) return { ok: true };

    const item = await tx.qualityAuditItem.findFirst({
      where: { id: itemId, auditId },
      include: { auditedBy: { select: { name: true } } },
    });
    if (!item) return { ok: false, error: 'not_found' };
    if (item.auditedById !== userId) {
      return { ok: false, error: 'taken', by: item.auditedBy?.name ?? 'Someone else' };
    }
    const repeated =
      item.revision === entry.revision + 1 &&
      item.verdict === entry.verdict &&
      item.note === entry.note &&
      sameAnswer(readFindings(item.findings), entry.findings);
    return repeated ? { ok: true } : { ok: false, error: 'changed' };
  });
}

/**
 * Closes an audit. From here on nothing in it changes: every write into it
 * checks under the audit's lock that it is open. Items nobody audited stay
 * that way and are left out of the rate, which the manager has to agree to
 * (`partial`).
 */
export async function closeQualityAudit(
  project: ProjectRef,
  auditId: string,
  actorId: string,
  opts: { partial: boolean },
  now = new Date(),
): Promise<{ ok: true } | { ok: false; error: AuditRefusal } | { ok: false; open: number }> {
  return prisma.$transaction(async (tx) => {
    const audit = await lockAudit(tx, project.id, auditId, 'close');
    if (typeof audit === 'string') return { ok: false, error: audit };
    const [items, audited, wrong] = await Promise.all([
      tx.qualityAuditItem.count({ where: { auditId } }),
      tx.qualityAuditItem.count({ where: { auditId, auditedAt: { not: null } } }),
      tx.qualityAuditItem.count({ where: { auditId, verdict: 'WRONG' } }),
    ]);
    if (audited < items && !opts.partial) return { ok: false, open: items - audited };
    const actor = await tx.user.findUniqueOrThrow({
      where: { id: actorId },
      select: { name: true },
    });
    const closed = await tx.qualityAudit.updateMany({
      where: { id: auditId, closedAt: null },
      data: { closedAt: now, closedByName: actor.name },
    });
    if (closed.count === 0) return { ok: false, error: 'closed' };
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'quality_audit.closed',
      detail: { auditId, name: audit.name, items, audited, wrong },
      createdAt: now,
    });
    return { ok: true };
  });
}
