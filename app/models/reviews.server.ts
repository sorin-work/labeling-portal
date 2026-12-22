import {
  Prisma,
  type Assignment,
  type PrismaClient,
  type Review,
  type ReviewDecision,
  type ReviewStatus,
} from '@prisma/client';

import type { PickedCategory } from '~/domain/error-categories';
import { isWaitingForReview, standingFix } from '~/domain/outcome';
import { payableSince } from '~/domain/payouts';
import type { ReviewChoice } from '~/domain/review-form';
import { holdCutoff } from '~/domain/review-hold';
import { isFiltered, type ReviewFilter } from '~/domain/review-queue';
import { sendBackTarget, stageAt, type SendBackTo } from '~/domain/review-stages';
import { spotCheckRefusal, type SpotCheckForm, type SpotCheckRefusal } from '~/domain/spot-check';
import { lockTaskOfAssignment, prisma, retryOnLockConflict, utc } from '~/lib/db.server';

import { logActivity } from './activity.server';
import { submissionSentBack } from './automation-events.server';
import { notify } from './notifications.server';
import { payForDecision } from './review-pay.server';
import {
  lockStages,
  stageAccess,
  stageAfter,
  stageRefusal,
  takeableSql,
  takeableWhere,
  type StageAccess,
  type StageRefusal,
} from './review-stages.server';
import { WAITING, WAITING_SQL } from './review-state.server';
import { refreshTaskStatus } from './tasks.server';

const STATUS_AFTER: Record<ReviewChoice, ReviewStatus> = {
  APPROVE: 'APPROVED',
  SEND_BACK: 'SENT_BACK',
  FIX: 'FIXED',
};

export type ReviewInput = {
  decision: ReviewChoice;
  qaScore: number | null;
  feedback: string;
  /** what was wrong; an approval has none */
  categories?: PickedCategory[];
  correctedAnswer?: Prisma.InputJsonValue;
  /** with review stages: what the reviewer's page showed, so a change since is noticed */
  shown?: { stage: string; sendBack: SendBackTo };
};

type Db = PrismaClient | Prisma.TransactionClient;

/** Why a reservation or a decision was refused. */
export type ReviewRefusal = 'not_pending' | 'held' | 'stages_changed' | StageRefusal;

/** Filter: no other reviewer has a live hold on the submission. */
function freeFor(reviewerId: string, now: Date): Prisma.AssignmentWhereInput {
  return {
    OR: [
      { reviewHeldById: null },
      { reviewHeldById: reviewerId },
      { reviewHeldAt: { lte: holdCutoff(now) } },
    ],
  };
}

/**
 * Tells a refused reviewer whether the submission is decided, in a stage they
 * may not decide in, or just taken.
 */
async function refusal(
  db: Prisma.TransactionClient,
  assignmentId: string,
  access: StageAccess | null,
): Promise<ReviewRefusal> {
  const current = await db.assignment.findUnique({
    where: { id: assignmentId },
    select: { status: true, reviewStatus: true },
  });
  const pending = current?.status === 'SUBMITTED' && isWaitingForReview(current.reviewStatus);
  if (!pending) return 'not_pending';
  return (await stageRefusal(access, assignmentId, db)) ?? 'held';
}

/**
 * The waiting submissions a filter leaves; with `notBy`, without that
 * person's own work. With `access`, only those a reviewer may take where the
 * project has review stages; it is null where it has none.
 */
export function pendingWhere(
  projectId: string,
  filter: ReviewFilter = {},
  notBy?: string,
  access: StageAccess | null = null,
): Prisma.AssignmentWhereInput {
  return {
    projectId,
    ...WAITING,
    ...(filter.annotator ? { userId: filter.annotator } : {}),
    ...(filter.batch ? { task: { batchId: filter.batch } } : {}),
    ...(filter.sample ? { reviewSample: filter.sample === 'ALL' ? null : filter.sample } : {}),
    ...(filter.stage ? { reviewStage: filter.stage } : {}),
    ...(notBy ? { NOT: { userId: notBy } } : {}),
    ...takeableWhere(access),
  };
}

/** Submissions waiting for review in a project, oldest first, with who holds each. */
export function listPendingReviews(
  projectId: string,
  opts: {
    filter?: ReviewFilter;
    notBy?: string;
    access?: StageAccess | null;
    take?: number;
    skip?: number;
  } = {},
) {
  return prisma.assignment.findMany({
    where: pendingWhere(projectId, opts.filter, opts.notBy, opts.access),
    orderBy: [{ submittedAt: 'asc' }, { id: 'asc' }],
    take: opts.take ?? 50,
    skip: opts.skip ?? 0,
    select: {
      id: true,
      submittedAt: true,
      activeSeconds: true,
      reviewSample: true,
      _count: { select: { reviews: true } },
      reviewStage: true,
      // the latest decision: which stage it came from, and whether it was sent back
      reviews: {
        where: { spotCheck: false },
        orderBy: { createdAt: 'desc' },
        select: { decision: true },
      },
      reviewHeldById: true,
      reviewHeldAt: true,
      reviewHeldBy: { select: { name: true } },
      user: { select: { id: true, name: true } },
      task: { select: { id: true, externalId: true, position: true, data: true } },
    },
  });
}

export function countPendingReviews(
  projectId: string,
  filter: ReviewFilter = {},
  notBy?: string,
  access: StageAccess | null = null,
) {
  return prisma.assignment.count({ where: pendingWhere(projectId, filter, notBy, access) });
}

/** Annotators with work waiting for review, with how much each has waiting. */
export async function pendingByAnnotator(projectId: string) {
  const groups = await prisma.assignment.groupBy({
    by: ['userId'],
    where: { projectId, ...WAITING },
    _count: { _all: true },
  });
  const users = await prisma.user.findMany({
    where: { id: { in: groups.map((g) => g.userId) } },
    select: { id: true, name: true },
  });
  return users
    .map((u) => ({ ...u, count: groups.find((g) => g.userId === u.id)?._count._all ?? 0 }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Reserves the next submission for the reviewer and returns its id: the one
 * they already hold, otherwise the oldest pending one that is not their own
 * work and that nobody else holds. Picking and marking are one statement, and
 * a row another reviewer is taking at the same moment is skipped instead of
 * waited for, so two reviewers never get the same submission.
 *
 * A filter narrows all of that, the submission they hold included. When it
 * leads to another one, the one they held is let go, as in `holdReview`: a
 * reviewer keeps one reservation per project.
 *
 * With review stages it only looks at the ones they may decide on
 * (`takeableSql`): in a stage they work on, and not decided on by them in
 * another one.
 */
export async function reserveNextReview(
  projectId: string,
  reviewerId: string,
  now = new Date(),
  db: Db = prisma,
  filter: ReviewFilter = {},
) {
  const cutoff = utc(holdCutoff(now));
  const access = await stageAccess(projectId, reviewerId, db);
  const only = [
    access ? Prisma.sql`AND ${takeableSql(access)}` : Prisma.empty,
    filter.stage ? Prisma.sql`AND a."reviewStage" = ${filter.stage}` : Prisma.empty,
    filter.annotator ? Prisma.sql`AND a."userId" = ${filter.annotator}` : Prisma.empty,
    filter.batch
      ? Prisma.sql`AND EXISTS (
          SELECT 1 FROM "Task" t WHERE t.id = a."taskId" AND t."batchId" = ${filter.batch}
        )`
      : Prisma.empty,
    filter.sample === undefined
      ? Prisma.empty
      : filter.sample === 'ALL'
        ? Prisma.sql`AND a."reviewSample" IS NULL`
        : Prisma.sql`AND a."reviewSample" = ${filter.sample}::"ReviewSample"`,
  ];
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    UPDATE "Assignment"
    SET "reviewHeldById" = ${reviewerId}, "reviewHeldAt" = ${utc(now)}
    WHERE id = (
      SELECT a.id
      FROM "Assignment" a
      WHERE a."projectId" = ${projectId}
        AND ${WAITING_SQL}
        AND a."userId" <> ${reviewerId}
        AND (
          a."reviewHeldById" IS NULL
          OR a."reviewHeldById" = ${reviewerId}
          OR a."reviewHeldAt" <= ${cutoff}
        )
        ${Prisma.join(only, ' ')}
      ORDER BY
        CASE
          WHEN a."reviewHeldById" = ${reviewerId} AND a."reviewHeldAt" > ${cutoff} THEN 0
          ELSE 1
        END,
        a."submittedAt",
        a.id
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id`;
  const next = rows[0] ?? null;
  if (next && isFiltered(filter)) {
    await db.assignment.updateMany({
      where: { projectId, reviewHeldById: reviewerId, id: { not: next.id } },
      data: { reviewHeldById: null, reviewHeldAt: null },
    });
  }
  return next;
}

/** The reviewer's stages in the project of a submission; null when it has none. */
async function accessTo(db: Db, assignmentId: string, reviewerId: string) {
  const row = await db.assignment.findUnique({
    where: { id: assignmentId },
    select: { projectId: true },
  });
  return row ? stageAccess(row.projectId, reviewerId, db) : null;
}

/**
 * Reserves one particular submission, for a reviewer who opened it from the
 * list. Refused when it is decided already or another reviewer holds it. A
 * reviewer keeps one reservation per project, so any other one is let go.
 */
export async function holdReview(
  assignmentId: string,
  reviewerId: string,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; error: ReviewRefusal }> {
  return retryOnLockConflict(() =>
    prisma.$transaction(async (tx) => {
      // Every row this touches, locked in one statement in id order: the one
      // to reserve and the reviewer's other reservations in its project. Two
      // reviewers taking over each other's lapsed reservations then queue
      // instead of each holding one row and waiting for the other.
      await tx.$queryRaw`
      SELECT a.id FROM "Assignment" a
      WHERE a.id = ${assignmentId}
         OR (
           a."reviewHeldById" = ${reviewerId}
           AND a."projectId" = (SELECT t."projectId" FROM "Assignment" t WHERE t.id = ${assignmentId})
         )
      ORDER BY a.id
      FOR UPDATE`;
      const access = await accessTo(tx, assignmentId, reviewerId);
      const [held] = await tx.assignment.updateManyAndReturn({
        where: {
          id: assignmentId,
          ...WAITING,
          userId: { not: reviewerId },
          ...freeFor(reviewerId, now),
          ...takeableWhere(access),
        },
        data: { reviewHeldById: reviewerId, reviewHeldAt: now },
        select: { projectId: true },
      });
      if (!held) return { ok: false, error: await refusal(tx, assignmentId, access) };
      await tx.assignment.updateMany({
        where: { projectId: held.projectId, reviewHeldById: reviewerId, id: { not: assignmentId } },
        data: { reviewHeldById: null, reviewHeldAt: null },
      });
      return { ok: true };
    }),
  );
}

/**
 * Gives the reviewer who holds a submission another full period. The review
 * page asks for this while the reviewer is working, and a posted decision
 * that does not validate does the same. One conditional write: it only
 * touches a waiting submission whose hold is still theirs, so it cannot take
 * a submission back from a reviewer who reserved it in the meantime.
 */
export async function renewReviewHold(
  assignmentId: string,
  reviewerId: string,
  now = new Date(),
): Promise<boolean> {
  const renewed = await prisma.assignment.updateMany({
    where: {
      id: assignmentId,
      ...WAITING,
      reviewHeldById: reviewerId,
    },
    data: { reviewHeldAt: now },
  });
  return renewed.count > 0;
}

export type RecordedReview =
  { ok: true; review: Review; assignment: Assignment } | { ok: false; error: ReviewRefusal };

/**
 * The audit entry of a review decision: whose work, which task, the decision
 * and the QA score, and with review stages the stage. The review row holds
 * the rest; the feedback and a corrected answer are not copied here.
 */
async function logDecision(
  tx: Prisma.TransactionClient,
  assignment: { id: string; projectId: string; taskId: string; userId: string },
  review: Review,
  now: Date,
) {
  const [task, annotator] = await Promise.all([
    tx.task.findUniqueOrThrow({ where: { id: assignment.taskId }, select: { position: true } }),
    tx.user.findUniqueOrThrow({ where: { id: assignment.userId }, select: { name: true } }),
  ]);
  await logActivity(tx, {
    projectId: assignment.projectId,
    actorId: review.reviewerId,
    action: 'review.decided',
    detail: {
      assignmentId: assignment.id,
      taskId: assignment.taskId,
      position: task.position,
      userId: assignment.userId,
      userName: annotator.name,
      decision: review.decision,
      qaScore: review.qaScore,
      ...(review.stageName ? { stage: review.stageName } : {}),
    },
    createdAt: now,
  });
}

/** What a decision does to the submission it is about. */
type Step = {
  /** what is stored: a send-back that leads to the stage before is a `RETURN` */
  decision: ReviewDecision;
  /** the review status the decision leaves the work with */
  status: ReviewStatus;
  /** the stage it is in after the decision; null once it is accepted, or without stages */
  goesTo: string | null;
  /** the stage it was decided in; null for a project without stages */
  at: { key: string; name: string; stored: string | null } | null;
  /** the correction the annotator hears of when the work is accepted as corrected */
  fixedBy: string | null;
};

/**
 * Works out where a decision takes a submission. In a project without stages
 * that is what the decision says. With stages an approval or a correction
 * passes it on to the next stage that looks at it, and it is accepted only
 * when there is none; a send-back leads where the stage says. The stages are
 * locked until the transaction ends, and so is the task row, so the
 * submission is where this reads it when the decision is written.
 */
async function stepFrom(
  tx: Prisma.TransactionClient,
  assignmentId: string,
  reviewerId: string,
  input: ReviewInput,
  random: () => number,
): Promise<{ ok: true; step: Step } | { ok: false; error: ReviewRefusal }> {
  const { decision } = input;
  const stages = await lockStages(tx, assignmentId);
  if (!stages) {
    // the stages were taken away since the reviewer opened the page
    if (input.shown) return { ok: false, error: 'stages_changed' };
    const status = STATUS_AFTER[decision];
    const fixedBy = decision === 'FIX' ? reviewerId : null;
    return { ok: true, step: { decision, status, goesTo: null, at: null, fixedBy } };
  }
  const access = await accessTo(tx, assignmentId, reviewerId);
  const current = await tx.assignment.findUniqueOrThrow({
    where: { id: assignmentId },
    select: { status: true, reviewStatus: true, reviewStage: true, reviews: true },
  });
  if (current.status !== 'SUBMITTED' || !isWaitingForReview(current.reviewStatus)) {
    return { ok: false, error: 'not_pending' };
  }
  const here = stageAt(stages, current.reviewStage);
  const refused = await stageRefusal(access, assignmentId, tx);
  if (refused) return { ok: false, error: refused };
  // the page said where the work is and where a send-back goes; a note meant
  // for a colleague must not reach the annotator because that changed
  if (
    input.shown &&
    (input.shown.stage !== here.key ||
      (decision === 'SEND_BACK' && input.shown.sendBack !== here.sendBack))
  ) {
    return { ok: false, error: 'stages_changed' };
  }
  const at = { key: here.key, name: here.name, stored: current.reviewStage };

  if (decision === 'SEND_BACK') {
    const back = sendBackTarget(stages, here);
    return {
      ok: true,
      step: back
        ? { decision: 'RETURN', status: 'PENDING', goesTo: back.key, at, fixedBy: null }
        : // it comes back to the stage that sent it
          { decision: 'SEND_BACK', status: 'SENT_BACK', goesTo: here.key, at, fixedBy: null },
    };
  }
  const next = await stageAfter(tx, assignmentId, stages, here, random);
  if (next) {
    return {
      ok: true,
      step: { decision, status: 'PENDING', goesTo: next.key, at, fixedBy: null },
    };
  }
  // it leaves the last stage: corrected if any stage corrected this version
  const fixedBy =
    decision === 'FIX' ? reviewerId : (standingFix(current.reviews)?.reviewerId ?? null);
  return {
    ok: true,
    step: { decision, status: fixedBy ? 'FIXED' : 'APPROVED', goesTo: null, at, fixedBy },
  };
}

/**
 * When the decision was made, for the review row: never before the decision
 * it follows. The order of the decisions says which score and which
 * correction stand, while a clock can be set back and the clocks of two
 * servers may disagree.
 */
async function decidedAt(tx: Prisma.TransactionClient, assignmentId: string, now: Date) {
  const last = await tx.review.aggregate({ where: { assignmentId }, _max: { createdAt: true } });
  const after = last._max.createdAt ? last._max.createdAt.getTime() + 1 : 0;
  return new Date(Math.max(now.getTime(), after));
}

/**
 * Stores a review decision and updates the submission's review status. The
 * submission is taken with one conditional write: it must still be pending
 * and not held by another reviewer. Of two reviewers who decide at the same
 * moment the second finds it gone and nothing of theirs is stored.
 *
 * In a project with review stages the decision is about the stage the work is
 * in (`stepFrom`). Only the decision that takes it out of the last stage
 * accepts it and gives it its payable date; until then it stays pending, and
 * its annotator hears nothing. `random` is the source for the share a later
 * stage looks at; tests pass a fixed one.
 */
export async function recordReview(
  assignmentId: string,
  reviewerId: string,
  input: ReviewInput,
  now = new Date(),
  random: () => number = Math.random,
): Promise<RecordedReview> {
  return prisma.$transaction(async (tx) => {
    // the task row before the assignment row, as everywhere (lockTaskOfAssignment)
    await lockTaskOfAssignment(tx, assignmentId);
    const found = await stepFrom(tx, assignmentId, reviewerId, input, random);
    if (!found.ok) return found;
    const { step } = found;
    const moves = step.at !== null && step.status === 'PENDING';
    const [assignment] = await tx.assignment.updateManyAndReturn({
      where: {
        id: assignmentId,
        ...WAITING,
        ...(step.at ? { reviewStage: step.at.stored } : {}),
        ...freeFor(reviewerId, now),
      },
      data: {
        reviewStatus: step.status,
        reviewStage: step.goesTo,
        // the review is over when the work leaves the stages, either way
        reviewedAt: moves ? null : now,
        // approved or fixed work is payable from the review, sent-back work is not
        payableAt: payableSince(step.status, now),
        reviewHeldById: null,
        reviewHeldAt: null,
      },
    });
    if (!assignment) return { ok: false, error: await refusal(tx, assignmentId, null) };
    const review = await tx.review.create({
      data: {
        assignmentId,
        reviewerId,
        decision: step.decision,
        qaScore: input.qaScore,
        feedback: input.feedback,
        categories: input.decision === 'APPROVE' ? [] : input.categories,
        correctedAnswer: input.decision === 'FIX' ? input.correctedAnswer : undefined,
        // what was decided on: a resubmission replaces the answer on the submission
        answer: assignment.answer ?? undefined,
        ...(step.at ? { stage: step.at.key, stageName: step.at.name } : {}),
        createdAt: await decidedAt(tx, assignmentId, now),
      },
    });
    await payForDecision(tx, review, assignment.projectId, now);
    await refreshTaskStatus(assignment.taskId, tx, now);
    await logDecision(tx, assignment, review, now);
    if (step.status === 'SENT_BACK') await submissionSentBack(tx, assignment, review, now);
    // the annotator hears of work that came back or was corrected; an
    // approval needs nothing from them, and neither does work that goes on
    // to another stage
    const tell = step.status === 'SENT_BACK' ? reviewerId : step.fixedBy;
    if (tell) {
      const [project, task, reviewer] = await Promise.all([
        tx.project.findUniqueOrThrow({
          where: { id: assignment.projectId },
          select: { orgId: true, name: true },
        }),
        tx.task.findUniqueOrThrow({ where: { id: assignment.taskId }, select: { position: true } }),
        tx.user.findUniqueOrThrow({ where: { id: tell }, select: { name: true } }),
      ]);
      await notify(
        tx,
        [
          {
            userId: assignment.userId,
            orgId: project.orgId,
            projectId: assignment.projectId,
            kind: step.status === 'SENT_BACK' ? 'review.sent_back' : 'review.fixed',
            link: `/my-work/${assignment.id}`,
            detail: {
              projectName: project.name,
              position: task.position,
              actorName: reviewer.name,
            },
            createdAt: now,
          },
        ],
        reviewerId,
      );
    }
    return { ok: true, review, assignment };
  });
}

export type SpotCheckResult =
  { ok: true; review: Review } | { ok: false; error: SpotCheckRefusal | 'not_found' };

/**
 * Records a spot check on accepted work that no reviewer has seen. Nothing
 * about the submission changes: not its status, its payable date, its task
 * or the consensus. The decision is a review row with `spotCheck` set, and
 * an audit entry.
 *
 * It changes no assignment's state and locks no task or clock, so it takes
 * only the submission's row (docs/architecture.md, "Lock order"), and checks
 * under that lock that no review exists yet: of two reviewers spot checking
 * at once, the second is refused.
 */
export async function recordSpotCheck(
  assignmentId: string,
  reviewerId: string,
  input: SpotCheckForm & { categories?: PickedCategory[] },
  now = new Date(),
): Promise<SpotCheckResult> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Assignment" WHERE id = ${assignmentId} FOR UPDATE`;
    const assignment = await tx.assignment.findUnique({
      where: { id: assignmentId },
      include: {
        task: { select: { isGold: true, isQualification: true } },
        _count: { select: { reviews: true } },
      },
    });
    if (!assignment) return { ok: false, error: 'not_found' };
    const refused = spotCheckRefusal({
      status: assignment.status,
      reviewStatus: assignment.reviewStatus,
      isGold: assignment.task.isGold,
      isQualification: assignment.task.isQualification,
      reviews: assignment._count.reviews,
      ownWork: assignment.userId === reviewerId,
    });
    if (refused) return { ok: false, error: refused };
    const review = await tx.review.create({
      data: {
        assignmentId,
        reviewerId,
        decision: input.verdict,
        qaScore: input.qaScore,
        feedback: input.feedback,
        categories: input.verdict === 'APPROVE' ? [] : input.categories,
        spotCheck: true,
        answer: assignment.answer ?? undefined,
        createdAt: now,
      },
    });
    const [task, annotator] = await Promise.all([
      tx.task.findUniqueOrThrow({ where: { id: assignment.taskId }, select: { position: true } }),
      tx.user.findUniqueOrThrow({ where: { id: assignment.userId }, select: { name: true } }),
    ]);
    await logActivity(tx, {
      projectId: assignment.projectId,
      actorId: reviewerId,
      action: 'review.spot_checked',
      detail: {
        assignmentId,
        taskId: assignment.taskId,
        position: task.position,
        userId: assignment.userId,
        userName: annotator.name,
        decision: input.verdict,
        qaScore: input.qaScore,
      },
      createdAt: now,
    });
    return { ok: true, review };
  });
}

/**
 * The reviewer who holds a submission lets go of it before the hold runs
 * out, so another reviewer can take it at once. One conditional write on the
 * hold being theirs, so it cannot free a submission someone else took over.
 */
export async function letGoOfReviewHold(
  assignmentId: string,
  reviewerId: string,
): Promise<boolean> {
  const freed = await prisma.assignment.updateMany({
    where: {
      id: assignmentId,
      ...WAITING,
      reviewHeldById: reviewerId,
    },
    data: { reviewHeldById: null, reviewHeldAt: null },
  });
  return freed.count > 0;
}

/**
 * A manager frees a live hold from the review queue, with an audit entry.
 * `holderId` is the reviewer the queue showed: the write only goes through
 * while that reviewer still holds it, so a hold that changed hands since the
 * page loaded is left alone. Only the submission's row is written.
 */
export async function releaseReviewHold(
  project: { id: string; orgId: string },
  assignmentId: string,
  holderId: string,
  actorId: string,
  now = new Date(),
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const [freed] = await tx.assignment.updateManyAndReturn({
      where: {
        id: assignmentId,
        projectId: project.id,
        ...WAITING,
        reviewHeldById: holderId,
        reviewHeldAt: { gt: holdCutoff(now) },
      },
      data: { reviewHeldById: null, reviewHeldAt: null },
      select: { taskId: true, userId: true },
    });
    if (!freed) return false;
    const [task, holder, annotator] = await Promise.all([
      tx.task.findUniqueOrThrow({ where: { id: freed.taskId }, select: { position: true } }),
      tx.user.findUniqueOrThrow({ where: { id: holderId }, select: { name: true } }),
      tx.user.findUniqueOrThrow({ where: { id: freed.userId }, select: { name: true } }),
    ]);
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'review.hold_released',
      detail: {
        assignmentId,
        taskId: freed.taskId,
        position: task.position,
        holderId,
        holderName: holder.name,
        userName: annotator.name,
      },
      createdAt: now,
    });
    return true;
  });
}
