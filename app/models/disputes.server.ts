import { Prisma, type Dispute, type Project } from '@prisma/client';

import {
  disputeRefusal,
  resolverRefusal,
  type DisputeOutcome,
  type DisputeRefusal,
  type ResolverRefusal,
} from '~/domain/disputes';
import { decidingReview, standingFix } from '~/domain/outcome';
import {
  readStages,
  stageAt,
  worksOn,
  type ReviewStage,
  type StageHand,
  type StagePerson,
} from '~/domain/review-stages';
import { lockTaskOfAssignment, prisma } from '~/lib/db.server';

import { logActivity } from './activity.server';
import { managersOf, notify } from './notifications.server';
import {
  handsOn,
  lockStages,
  reviewersWhere,
  stageAfter,
  stageReviewers,
} from './review-stages.server';
import { refreshTaskStatus } from './tasks.server';

type Db = typeof prisma | Prisma.TransactionClient;

/**
 * Locks a submission until the transaction ends. Opening a dispute and
 * revising sent-back work exclude each other, and both start here: whichever
 * comes second waits, and then sees what the first one did.
 */
async function lockSubmission(tx: Prisma.TransactionClient, assignmentId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Assignment" WHERE id = ${assignmentId} FOR UPDATE`;
  return rows.length > 0;
}

/** True while a dispute on the submission is waiting for an outcome. Locks the submission. */
export async function blockedByDispute(tx: Prisma.TransactionClient, assignmentId: string) {
  await lockSubmission(tx, assignmentId);
  const open = await tx.dispute.count({ where: { assignmentId, status: 'OPEN' } });
  return open > 0;
}

/**
 * How many people could settle a dispute in the project, leaving out the ones
 * named: everyone the project's pages would let in with the `review`
 * capability. That is the rule of `requireProject`: managers see every
 * project of the organisation, other reviewers only projects they are a
 * member of, while those are active or paused.
 */
export function countResolvers(
  project: Pick<Project, 'id' | 'orgId' | 'status'>,
  exclude: string[],
  db: Db = prisma,
) {
  return db.membership.count({
    where: { ...reviewersWhere(project), userId: { notIn: exclude } },
  });
}

/** What the stage rules say about someone settling a dispute; undefined without stages. */
function stageTerms(
  stages: ReviewStage[] | null,
  review: { stage: string | null },
  hands: readonly StageHand[],
  person: StagePerson,
) {
  if (!stages) return undefined;
  // a stage that was taken out since has no people of its own any more
  const stage =
    review.stage === null ? stages[0] : (stages.find((s) => s.key === review.stage) ?? null);
  return {
    worksOnIt: !stage || worksOn(stage, person) || worksOn({ who: { kind: 'managers' } }, person),
    decidedBefore: hands.some((h) => h.userId === person.userId),
  };
}

/**
 * What decides whether a decision can be disputed, besides the decision
 * itself: how many people could settle it, and since when the annotator has
 * known of it. A project with review stages asks for someone who works on the
 * stage, or a manager, who has not decided on the submission in any stage;
 * and its annotator hears of a correction when the work leaves the last stage.
 */
export async function disputeTerms(
  project: Pick<Project, 'id' | 'orgId' | 'status' | 'reviewStages'>,
  submission: { id: string; userId: string; reviewedAt: Date | null },
  review: { reviewerId: string; stage: string | null; createdAt: Date },
  db: Db = prisma,
): Promise<{ resolvers: number; staged: boolean; decidedAt: Date }> {
  const stages = readStages(project.reviewStages);
  if (!stages) {
    return {
      resolvers: await countResolvers(project, [review.reviewerId, submission.userId], db),
      staged: false,
      decidedAt: review.createdAt,
    };
  }
  const [people, hands] = await Promise.all([
    stageReviewers(project, db),
    handsOn(submission.id, db),
  ]);
  const able = people.filter(
    (p) =>
      resolverRefusal({
        resolverId: p.userId,
        reviewerId: review.reviewerId,
        annotatorId: submission.userId,
        stage: stageTerms(stages, review, hands, p),
      }) === null,
  );
  const heard = submission.reviewedAt ?? review.createdAt;
  return {
    resolvers: able.length,
    staged: true,
    decidedAt: heard > review.createdAt ? heard : review.createdAt,
  };
}

/** Why this person may not settle the dispute, or null when they may. */
export async function whyNotSettle(
  dispute: {
    assignmentId: string;
    review: { reviewerId: string; stage: string | null };
    assignment: { userId: string; projectId: string };
  },
  resolverId: string,
  db: Db = prisma,
): Promise<ResolverRefusal | null> {
  const project = await db.project.findUniqueOrThrow({
    where: { id: dispute.assignment.projectId },
    select: { orgId: true, reviewStages: true },
  });
  const stages = readStages(project.reviewStages);
  let stage: ReturnType<typeof stageTerms>;
  if (stages) {
    const [member, hands] = await Promise.all([
      db.membership.findUnique({
        where: { orgId_userId: { orgId: project.orgId, userId: resolverId } },
        select: { role: true },
      }),
      handsOn(dispute.assignmentId, db),
    ]);
    const person = { userId: resolverId, role: member?.role ?? '' };
    stage = stageTerms(stages, dispute.review, hands, person);
  }
  return resolverRefusal({
    resolverId,
    reviewerId: dispute.review.reviewerId,
    annotatorId: dispute.assignment.userId,
    stage,
  });
}

/** The decisions on a submission, with what a dispute needs to know about them. */
const decisions = {
  // a spot check moves no money and decides nothing, so it cannot be disputed
  where: { spotCheck: false },
  orderBy: { createdAt: 'desc' },
  include: { dispute: { select: { id: true } } },
} satisfies Prisma.Assignment$reviewsArgs;

/**
 * Opens a dispute on the latest decision on the annotator's own submission.
 * Every rule is checked here, under a lock on the submission, whatever the
 * page showed.
 */
export async function openDispute(
  assignmentId: string,
  openerId: string,
  reason: string,
  now = new Date(),
): Promise<{ ok: true; dispute: Dispute } | { ok: false; error: DisputeRefusal | 'not_found' }> {
  return prisma.$transaction(async (tx) => {
    await lockSubmission(tx, assignmentId);
    const assignment = await tx.assignment.findFirst({
      where: { id: assignmentId, userId: openerId, status: 'SUBMITTED' },
      include: { project: true, reviews: decisions },
    });
    if (!assignment) return { ok: false, error: 'not_found' };

    // the latest one; with review stages the one the annotator was told of
    const review = decidingReview(assignment.reviewStatus, assignment.reviews) ?? null;
    const terms = review ? await disputeTerms(assignment.project, assignment, review, tx) : null;
    const refusal = disputeRefusal(
      {
        reviewStatus: assignment.reviewStatus,
        review: review && {
          ...review,
          createdAt: terms?.decidedAt ?? review.createdAt,
          disputed: review.dispute !== null,
        },
        openerId,
        windowDays: assignment.project.disputeWindowDays,
        // a dispute that nobody may settle would hold the work for good
        resolvers: terms?.resolvers ?? 0,
        staged: terms?.staged,
      },
      now,
    );
    if (refusal || !review) return { ok: false, error: refusal ?? 'not_disputable' };

    const dispute = await tx.dispute.create({
      data: {
        assignmentId,
        reviewId: review.id,
        openedById: openerId,
        reason,
        // kept with the dispute: the submission can be revised after an upheld one
        answer: assignment.answer ?? Prisma.JsonNull,
        createdAt: now,
      },
    });
    // the managers settle it or hand it on; the reviewers see the Disputes tab count
    const [task, opener, managers] = await Promise.all([
      tx.task.findUniqueOrThrow({ where: { id: assignment.taskId }, select: { position: true } }),
      tx.user.findUniqueOrThrow({ where: { id: openerId }, select: { name: true } }),
      managersOf(tx, assignment.project.orgId),
    ]);
    await notify(
      tx,
      managers.map((userId) => ({
        userId,
        orgId: assignment.project.orgId,
        projectId: assignment.projectId,
        kind: 'dispute.opened' as const,
        link: `/projects/${assignment.projectId}/disputes/${dispute.id}`,
        detail: {
          projectName: assignment.project.name,
          position: task.position,
          actorName: opener.name,
        },
        createdAt: now,
      })),
      openerId,
    );
    return { ok: true, dispute };
  });
}

/**
 * The annotator takes back their own open dispute. The decision stands and
 * the work is where it was before: sent back and revisable, or fixed. The
 * dispute is kept as withdrawn, so the decision cannot be disputed again.
 * One conditional write: a resolver settling it at the same moment and this
 * cannot both get through.
 */
export async function withdrawDispute(
  assignmentId: string,
  openerId: string,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; error: 'not_open' }> {
  const withdrawn = await prisma.dispute.updateMany({
    where: { assignmentId, openedById: openerId, status: 'OPEN' },
    data: { status: 'WITHDRAWN', resolvedAt: now },
  });
  return withdrawn.count > 0 ? { ok: true } : { ok: false, error: 'not_open' };
}

export type ResolveRefusal = ResolverRefusal | 'not_found' | 'already_resolved';

/**
 * Settles a dispute. Upholding only records the outcome. Overturning also
 * takes the decision back: the review is stamped as overturned, the
 * submission counts as approved and its task is refreshed. All of it is one
 * transaction, and each write is conditional on the state it expects, so two
 * resolvers cannot both settle a dispute and an overturn is never half done.
 *
 * With review stages an overturned send-back stands for an approval in that
 * stage and no more: the work goes on to the stages after it (`goesTo` names
 * the next one) and is accepted when it leaves the last. An overturn means
 * that the annotator's own answer stands, so it takes back every correction
 * the stages made to it.
 */
export async function resolveDispute(
  disputeId: string,
  resolverId: string,
  input: { outcome: DisputeOutcome; resolution: string },
  now = new Date(),
  random: () => number = Math.random,
): Promise<{ ok: true; goesTo?: string } | { ok: false; error: ResolveRefusal }> {
  return prisma.$transaction(async (tx) => {
    const dispute = await tx.dispute.findUnique({
      where: { id: disputeId },
      include: {
        review: { select: { decision: true, reviewerId: true, stage: true } },
        assignment: { select: { userId: true, taskId: true, projectId: true } },
      },
    });
    if (!dispute) return { ok: false, error: 'not_found' };
    const barred = await whyNotSettle(dispute, resolverId, tx);
    if (barred) return { ok: false, error: barred };

    const settled = await tx.dispute.updateMany({
      where: { id: disputeId, status: 'OPEN' },
      data: {
        status: input.outcome,
        resolvedById: resolverId,
        resolution: input.resolution,
        resolvedAt: now,
      },
    });
    if (settled.count === 0) return { ok: false, error: 'already_resolved' };
    const [task, annotator] = await Promise.all([
      tx.task.findUniqueOrThrow({
        where: { id: dispute.assignment.taskId },
        select: {
          position: true,
          projectId: true,
          project: { select: { orgId: true, name: true } },
        },
      }),
      tx.user.findUniqueOrThrow({
        where: { id: dispute.assignment.userId },
        select: { name: true },
      }),
    ]);
    // the outcome, not the reasons: the dispute row keeps those
    await logActivity(tx, {
      projectId: task.projectId,
      actorId: resolverId,
      action: 'dispute.resolved',
      detail: {
        disputeId,
        assignmentId: dispute.assignmentId,
        position: task.position,
        userId: dispute.assignment.userId,
        userName: annotator.name,
        decision: dispute.review.decision,
        outcome: input.outcome,
      },
      createdAt: now,
    });
    // the annotator who disputed and the reviewer who decided hear the outcome
    const resolver = await tx.user.findUniqueOrThrow({
      where: { id: resolverId },
      select: { name: true },
    });
    const told = {
      orgId: task.project.orgId,
      projectId: task.projectId,
      kind: 'dispute.resolved' as const,
      createdAt: now,
    };
    const about = {
      projectName: task.project.name,
      position: task.position,
      actorName: resolver.name,
      outcome: input.outcome,
    };
    await notify(
      tx,
      [
        {
          ...told,
          userId: dispute.assignment.userId,
          link: `/my-work/${dispute.assignmentId}`,
          detail: { ...about, role: 'annotator' },
        },
        {
          ...told,
          userId: dispute.review.reviewerId,
          link: `/projects/${task.projectId}/disputes/${disputeId}`,
          detail: { ...about, role: 'reviewer' },
        },
      ],
      resolverId,
    );
    if (input.outcome === 'UPHELD') return { ok: true };

    // the task row before the assignment row, as everywhere (lockTaskOfAssignment)
    await lockTaskOfAssignment(tx, dispute.assignmentId);

    await tx.review.update({ where: { id: dispute.reviewId }, data: { overturnedAt: now } });
    // An overturned send-back becomes payable now, so it is dated now and
    // never lands in a period that was already paid. An overturned fix was
    // accepted and payable since the review and keeps its date.
    const sentBack = dispute.review.decision === 'SEND_BACK';
    const stages = await lockStages(tx, dispute.assignmentId);
    const next = stages && sentBack ? await stageAfterOverturn(tx, dispute, stages, random) : null;
    // also without stages: they may have been taken away while the dispute was open
    await takeBackFixes(tx, dispute.assignmentId, now);
    const undone = await tx.assignment.updateMany({
      where: {
        id: dispute.assignmentId,
        status: 'SUBMITTED',
        reviewStatus: sentBack ? 'SENT_BACK' : 'FIXED',
      },
      data: {
        reviewStatus: next ? 'PENDING' : 'APPROVED',
        reviewStage: next?.key ?? null,
        // a revision that was started before the dispute is of no use any
        // more, and neither is the time that was saved with it
        draft: Prisma.DbNull,
        draftSeconds: 0,
        ...(!sentBack
          ? {}
          : next
            ? { reviewedAt: null, payableAt: null }
            : { reviewedAt: now, payableAt: now }),
      },
    });
    // nothing may change a submission while its dispute is open; if something
    // did, throwing rolls the whole overturn back and the dispute stays open
    if (undone.count !== 1) {
      throw new Error(`Dispute ${disputeId}: the submission is not in the state it was decided in`);
    }
    await refreshTaskStatus(dispute.assignment.taskId, tx, now);
    return { ok: true, ...(next ? { goesTo: next.name } : {}) };
  });
}

/**
 * The stage that looks at the work after a send-back was overturned: what an
 * approval in the stage that sent it back would have led to. When that stage
 * was taken out since, the one its work was moved to has not looked at it yet.
 */
async function stageAfterOverturn(
  tx: Prisma.TransactionClient,
  dispute: { assignmentId: string; review: { stage: string | null } },
  stages: ReviewStage[],
  random: () => number,
): Promise<ReviewStage | null> {
  const { stage } = dispute.review;
  const from = stage === null ? stages[0] : stages.find((s) => s.key === stage);
  if (from) return stageAfter(tx, dispute.assignmentId, stages, from, random);
  const { reviewStage } = await tx.assignment.findUniqueOrThrow({
    where: { id: dispute.assignmentId },
    select: { reviewStage: true },
  });
  return stageAt(stages, reviewStage);
}

/**
 * Marks the corrections that stand as overturned, so the annotator's answer is
 * what counts. With one review there is none left here: a corrected
 * submission is reviewed once, and the disputed decision is marked already.
 */
async function takeBackFixes(tx: Prisma.TransactionClient, assignmentId: string, now: Date) {
  const reviews = await tx.review.findMany({ where: { assignmentId } });
  for (let fix = standingFix(reviews); fix; fix = standingFix(reviews)) {
    fix.overturnedAt = now;
    await tx.review.update({ where: { id: fix.id }, data: { overturnedAt: now } });
  }
}

export function countOpenDisputes(projectId: string) {
  return prisma.dispute.count({ where: { status: 'OPEN', assignment: { projectId } } });
}

const listed = {
  id: true,
  status: true,
  reason: true,
  createdAt: true,
  resolvedAt: true,
  openedBy: { select: { name: true } },
  resolvedBy: { select: { name: true } },
  review: {
    select: { decision: true, reviewerId: true, reviewer: { select: { name: true } } },
  },
  assignment: {
    select: { userId: true, task: { select: { externalId: true, data: true } } },
  },
} satisfies Prisma.DisputeSelect;

/** A project's disputes: the open ones, oldest first, and the latest settled ones. */
export async function listDisputes(projectId: string, settledTake = 20) {
  const [open, settled] = await Promise.all([
    prisma.dispute.findMany({
      where: { status: 'OPEN', assignment: { projectId } },
      orderBy: { createdAt: 'asc' },
      select: listed,
    }),
    prisma.dispute.findMany({
      where: { status: { not: 'OPEN' }, assignment: { projectId } },
      orderBy: { resolvedAt: 'desc' },
      take: settledTake,
      select: listed,
    }),
  ]);
  return { open, settled };
}

/** One dispute of a project with everything the decision page shows. */
export function findDispute(projectId: string, disputeId: string) {
  return prisma.dispute.findFirst({
    where: { id: disputeId, assignment: { projectId } },
    include: {
      openedBy: { select: { name: true } },
      resolvedBy: { select: { name: true } },
      review: { include: { reviewer: { select: { name: true } } } },
      assignment: { include: { task: true } },
    },
  });
}
