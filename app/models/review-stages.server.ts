import { randomUUID } from 'node:crypto';

import { Prisma, type Project, type ReviewDecision, type ReviewStatus } from '@prisma/client';

import { isAccepted, isWaitingForReview } from '~/domain/outcome';
import {
  approvalLeadsTo,
  decidedElsewhere,
  describeStages,
  describeWho,
  nextStage,
  parseStagesForm,
  readStages,
  sameStages,
  sendBackTarget,
  stageAfterChange,
  stageAt,
  stageMoves,
  unstaffedStage,
  worksOn,
  type ReviewStage,
  type SendBackTo,
  type StageErrors,
  type StageHand,
  type StageLoad,
  type StageMove,
  type StagePerson,
} from '~/domain/review-stages';
import { prisma } from '~/lib/db.server';
import { can, ROLES } from '~/lib/permissions';

import { logActivity } from './activity.server';
import { UNDECIDED, UNDECIDED_SQL, WAITING_SQL } from './review-state.server';

/**
 * The review stages of a project in the database: who may take which
 * submission, how work moves from one stage to the next, and changing the
 * list while work is in it. The rules are in `domain/review-stages.ts`.
 *
 * Everything here answers null, or does nothing, for a project without
 * stages, so its reviews run on the code and the data they always had.
 *
 * Locks: a transaction that moves a submission from stage to stage holds the
 * project row `FOR SHARE` (`lockStages`), after the task row and before the
 * assignment row, as a submission does to read the rate. Changing the stages
 * takes the project row first and the assignment rows after it, so a decision
 * is made with the old list and moved, or with the new one, never in between.
 */

type Db = typeof prisma | Prisma.TransactionClient;

export type StageReviewer = StagePerson & { name: string };

/** Who can open a project with the `review` capability: the rule of `requireProject`. */
export function reviewersWhere(
  project: Pick<Project, 'id' | 'orgId' | 'status'>,
): Prisma.MembershipWhereInput {
  const reviewing = ROLES.filter((role) => can(role, 'review'));
  const everywhere = reviewing.filter((role) => can(role, 'manageProjects'));
  const membersOnly = reviewing.filter((role) => !can(role, 'manageProjects'));
  const open = project.status === 'ACTIVE' || project.status === 'PAUSED';
  return {
    orgId: project.orgId,
    OR: [
      { role: { in: everywhere } },
      ...(open
        ? [
            {
              role: { in: membersOnly },
              user: { projects: { some: { projectId: project.id } } },
            },
          ]
        : []),
    ],
  };
}

/** Everyone who can review the project, by name. */
export async function stageReviewers(
  project: Pick<Project, 'id' | 'orgId' | 'status'>,
  db: Db = prisma,
): Promise<StageReviewer[]> {
  const rows = await db.membership.findMany({
    where: reviewersWhere(project),
    orderBy: { user: { name: 'asc' } },
    select: { role: true, userId: true, user: { select: { name: true } } },
  });
  return rows.map((r) => ({ userId: r.userId, role: r.role, name: r.user.name }));
}

// ---------- who may take what ----------

/** What one reviewer may do in the stages of a project. */
export type StageAccess = { reviewerId: string; stages: ReviewStage[]; mine: ReviewStage[] };

/** The reviewer's stages in a project, or null for a project without stages. */
export async function stageAccess(
  projectId: string,
  reviewerId: string,
  db: Db = prisma,
): Promise<StageAccess | null> {
  const project = await db.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { orgId: true, reviewStages: true },
  });
  const stages = readStages(project.reviewStages);
  if (!stages) return null;
  const member = await db.membership.findUnique({
    where: { orgId_userId: { orgId: project.orgId, userId: reviewerId } },
    select: { role: true },
  });
  const person = member && { userId: reviewerId, role: member.role };
  return { reviewerId, stages, mine: person ? stages.filter((s) => worksOn(s, person)) : [] };
}

/** Submissions in this stage. One without a stage is in the first. */
function inStage(stages: ReviewStage[], stage: ReviewStage): Prisma.AssignmentWhereInput {
  return stage === stages[0]
    ? { OR: [{ reviewStage: stage.key }, { reviewStage: null }] }
    : { reviewStage: stage.key };
}

/**
 * The waiting submissions this reviewer may decide on: in a stage they work
 * on, and not one they had a hand in in another stage (`decidedElsewhere`).
 * An empty condition for a project without stages. `takeableSql` is the same.
 */
export function takeableWhere(access: StageAccess | null): Prisma.AssignmentWhereInput {
  if (!access) return {};
  const { stages, mine, reviewerId } = access;
  // nothing, said outright: an empty OR inside an AND is dropped and matches all
  if (mine.length === 0) return { AND: [{ id: { in: [] } }] };
  return {
    AND: [
      {
        OR: mine.map((stage) => ({
          AND: [inStage(stages, stage)],
          reviews: {
            none: {
              AND: [
                // a decision without a stage was made in the first
                stage === stages[0]
                  ? { stage: { not: stage.key } }
                  : { OR: [{ stage: null }, { stage: { not: stage.key } }] },
                {
                  OR: [{ reviewerId, spotCheck: false }, { dispute: { resolvedById: reviewerId } }],
                },
              ],
            },
          },
        })),
      },
    ],
  };
}

/** Whether `person` (SQL) had a hand in assignment `a` in another stage than `stage`. */
function elsewhereSql(stages: ReviewStage[], stage: ReviewStage, person: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`EXISTS (
    SELECT 1 FROM "Review" r LEFT JOIN "Dispute" d ON d."reviewId" = r.id
    WHERE r."assignmentId" = a.id
      AND COALESCE(r.stage, ${stages[0].key}) <> ${stage.key}
      AND ((r."reviewerId" = ${person} AND NOT r."spotCheck") OR d."resolvedById" = ${person})
  )`;
}

const inStageSql = (stages: ReviewStage[], stage: ReviewStage) =>
  Prisma.sql`COALESCE(a."reviewStage", ${stages[0].key}) = ${stage.key}`;

/** `takeableWhere` as a condition on assignment `a`. */
export function takeableSql(access: StageAccess | null): Prisma.Sql {
  if (!access) return Prisma.sql`TRUE`;
  const { stages, mine, reviewerId } = access;
  if (mine.length === 0) return Prisma.sql`FALSE`;
  return Prisma.sql`(${Prisma.join(
    mine.map(
      (stage) => Prisma.sql`(${inStageSql(stages, stage)}
        AND NOT ${elsewhereSql(stages, stage, Prisma.sql`${reviewerId}`)})`,
    ),
    ' OR ',
  )})`;
}

export type StageRefusal = 'other_stage' | 'four_eyes';

/** Who had a hand in a submission, with the stage of each decision. */
const HANDS = {
  where: { spotCheck: false },
  select: {
    reviewerId: true,
    stage: true,
    dispute: { select: { resolvedById: true } },
  },
} satisfies Prisma.Assignment$reviewsArgs;

type HandRow = Prisma.ReviewGetPayload<{ select: (typeof HANDS)['select'] }>;

function handsOf(reviews: readonly HandRow[]): StageHand[] {
  return reviews.flatMap((r) => [
    { userId: r.reviewerId, stage: r.stage },
    ...(r.dispute?.resolvedById ? [{ userId: r.dispute.resolvedById, stage: r.stage }] : []),
  ]);
}

/** Everyone who had a hand in reviewing a submission so far. */
export async function handsOn(assignmentId: string, db: Db = prisma): Promise<StageHand[]> {
  return handsOf(await db.review.findMany({ ...HANDS, where: { ...HANDS.where, assignmentId } }));
}

/** Why the reviewer may not decide on this submission where it is, or null. */
export async function stageRefusal(
  access: StageAccess | null,
  assignmentId: string,
  db: Db = prisma,
): Promise<StageRefusal | null> {
  if (!access) return null;
  const { stages, mine, reviewerId } = access;
  const assignment = await db.assignment.findUniqueOrThrow({
    where: { id: assignmentId },
    select: { reviewStage: true },
  });
  const at = stageAt(stages, assignment.reviewStage);
  if (!mine.includes(at)) return 'other_stage';
  return decidedElsewhere(stages, at, await handsOn(assignmentId, db), reviewerId)
    ? 'four_eyes'
    : null;
}

// ---------- moving on ----------

/** The project's stages, locked until the transaction ends so they cannot change under it. */
export async function lockStages(
  tx: Prisma.TransactionClient,
  assignmentId: string,
): Promise<ReviewStage[] | null> {
  const [project] = await tx.$queryRaw<Array<{ reviewStages: unknown }>>`
    SELECT p."reviewStages" FROM "Project" p
    WHERE p.id = (SELECT a."projectId" FROM "Assignment" a WHERE a.id = ${assignmentId})
    FOR SHARE`;
  return readStages(project?.reviewStages);
}

/** The stage a submission goes to when `from` lets it through, or null when it was the last. */
export async function stageAfter(
  tx: Prisma.TransactionClient,
  assignmentId: string,
  stages: ReviewStage[],
  from: ReviewStage,
  random: () => number,
): Promise<ReviewStage | null> {
  const decided = await tx.review.findMany({
    where: { assignmentId, spotCheck: false },
    select: { stage: true },
  });
  return nextStage(stages, from, new Set(decided.map((r) => r.stage ?? stages[0].key)), random);
}

// ---------- one submission ----------

/** The stages of one submission for the review page: what each said, and what comes next. */
export type StageView = {
  steps: Array<{
    key: string;
    name: string;
    who: string;
    state: 'here' | 'ahead' | 'done' | 'passed';
    /** the share it looks at, when that is not all of what reaches it */
    share: number | null;
    /** the latest decision of the stage */
    decided: { decision: ReviewDecision; reviewer: string; qaScore: number | null } | null;
  }>;
  /** the stage it is in; null once it was accepted */
  here: {
    key: string;
    name: string;
    number: number;
    sendBack: SendBackTo;
    /** the stage a send-back goes to; null for the annotator */
    sendsBackTo: string | null;
    approving: string;
    who: string;
    /** why the viewer may not decide on it here */
    refusal: StageRefusal | null;
  } | null;
};

export async function stageView(
  project: Pick<Project, 'id' | 'orgId' | 'status' | 'reviewStages'>,
  assignment: {
    id: string;
    reviewStatus: ReviewStatus | null;
    reviewStage: string | null;
    /** newest first */
    reviews: Array<{
      decision: ReviewDecision;
      stage: string | null;
      qaScore: number | null;
      spotCheck: boolean;
      reviewer: { name: string };
    }>;
  },
  viewerId: string,
): Promise<StageView | null> {
  const access = await stageAccess(project.id, viewerId);
  if (!access) return null;
  const { stages } = access;
  const people = await stageReviewers(project);
  const whoOn = (stage: ReviewStage) =>
    describeWho(
      stage.who,
      people.filter((p) => worksOn(stage, p)).map((p) => p.name),
    );
  const decisions = assignment.reviews.filter((r) => !r.spotCheck);
  const latest = (stage: ReviewStage) =>
    decisions.find((r) => (r.stage ?? stages[0].key) === stage.key);
  const open = !isAccepted(assignment.reviewStatus);
  const here = open ? stageAt(stages, assignment.reviewStage) : null;
  const at = here ? stages.indexOf(here) : stages.length;
  return {
    steps: stages.map((stage, i) => {
      const review = latest(stage);
      return {
        key: stage.key,
        name: stage.name,
        who: whoOn(stage),
        state: i === at ? 'here' : i > at ? 'ahead' : review ? 'done' : 'passed',
        share: i > 0 && stage.share < 100 ? stage.share : null,
        decided: review
          ? { decision: review.decision, reviewer: review.reviewer.name, qaScore: review.qaScore }
          : null,
      };
    }),
    here: here && {
      key: here.key,
      name: here.name,
      number: at + 1,
      sendBack: here.sendBack,
      sendsBackTo: sendBackTarget(stages, here)?.name ?? null,
      approving: approvalLeadsTo(
        stages,
        here,
        new Set(decisions.map((r) => r.stage ?? stages[0].key)),
      ),
      who: whoOn(here),
      refusal: isWaitingForReview(assignment.reviewStatus)
        ? await stageRefusal(access, assignment.id)
        : null,
    },
  };
}

// ---------- what waits where ----------

export type StageCount = {
  key: string;
  name: string;
  waiting: number;
  /** the viewer works on this stage */
  mine: boolean;
  /** of the waiting ones, how many nobody who can review the project may take */
  stuck: number;
  /** who works on it, by name, for a stage of named people */
  people: string[] | null;
};

/** What waits in each stage of a project, in order; null for one without stages. */
export async function stageCounts(
  project: Pick<Project, 'id' | 'orgId' | 'status' | 'reviewStages'>,
  viewerId: string,
): Promise<StageCount[] | null> {
  const stages = readStages(project.reviewStages);
  if (!stages) return null;
  const people = await stageReviewers(project);
  return Promise.all(
    stages.map(async (stage) => {
      const here = people.filter((p) => worksOn(stage, p));
      const [row] = await prisma.$queryRaw<Array<{ waiting: number; stuck: number }>>`
        SELECT count(*)::int AS waiting,
               count(*) FILTER (WHERE NOT EXISTS (
                 SELECT 1 FROM unnest(${here.map((p) => p.userId)}::text[]) AS person(id)
                 WHERE person.id <> a."userId"
                   AND NOT ${elsewhereSql(stages, stage, Prisma.sql`person.id`)}
               ))::int AS stuck
        FROM "Assignment" a
        WHERE a."projectId" = ${project.id} AND ${WAITING_SQL} AND ${inStageSql(stages, stage)}`;
      return {
        key: stage.key,
        name: stage.name,
        waiting: row.waiting,
        stuck: row.stuck,
        mine: here.some((p) => p.userId === viewerId),
        people: stage.who.kind === 'people' ? here.map((p) => p.name) : null,
      };
    }),
  );
}

// ---------- changing them ----------

/**
 * The unfinished work of a project by stage. Work that needed no review and
 * was taken back is in none: it is accepted again when it is handed in.
 */
async function stageLoads(projectId: string, db: Db = prisma): Promise<StageLoad[]> {
  const groups = await db.assignment.groupBy({
    by: ['reviewStage', 'reviewStatus'],
    where: {
      projectId,
      ...UNDECIDED,
      OR: [{ takenBackFrom: null }, { takenBackFrom: 'PENDING' }],
    },
    _count: { _all: true },
  });
  const loads = new Map<string | null, StageLoad>();
  for (const g of groups) {
    const load = loads.get(g.reviewStage) ?? { stage: g.reviewStage, waiting: 0, sentBack: 0 };
    if (isWaitingForReview(g.reviewStatus)) load.waiting += g._count._all;
    else load.sentBack += g._count._all;
    loads.set(g.reviewStage, load);
  }
  return [...loads.values()];
}

/** What saving new stages would do, shown before it is done. */
export type StagePlan = {
  moves: StageMove[];
  /** a stage nobody would be left for */
  unstaffed: string | null;
  /** what the person agrees to: posted back with the form that saves it */
  agree: string;
};

/** Which stages move where, without the numbers: those change while a team works. */
const planKey = (moves: StageMove[], unstaffed: string | null) =>
  JSON.stringify([moves.map((m) => [m.fromName, m.toName]), unstaffed]);

/** Every unfinished submission of a large project may move in one save. */
const SAVE_TIMEOUT = { timeout: 30_000 };

export type SaveStagesResult =
  | { ok: true; changed: boolean; moved: number }
  | { ok: false; errors: StageErrors }
  | { ok: false; plan: StagePlan }
  | { ok: false; stale: true };

/**
 * Saves the stages from the settings form. When that moves unfinished work or
 * leaves a stage without people, nothing is saved until the form comes back
 * with the plan the person was shown (`agree`), so the outcome is seen before
 * it happens. Work that would move elsewhere than agreed is shown again.
 * `base` is the list the form was opened with: a save by someone else in
 * between is not overwritten.
 *
 * Moving changes the stage of work that is waiting or sent back and nothing
 * else: never its review status, so no save of the settings accepts or pays
 * anything. A reviewer's hold on work that changes stage ends, except when a
 * project gets its first stages, where the review they are in goes on.
 */
export async function saveStages(
  project: Pick<Project, 'id' | 'orgId' | 'status'>,
  form: FormData,
  actorId: string,
  now = new Date(),
): Promise<SaveStagesResult> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${project.id} FOR NO KEY UPDATE`;
    const { reviewStages } = await tx.project.findUniqueOrThrow({
      where: { id: project.id },
      select: { reviewStages: true },
    });
    const before = readStages(reviewStages);
    const reviewers = await stageReviewers(project, tx);
    const parsed = parseStagesForm(form, before, reviewers, () => randomUUID().slice(0, 8));
    if (!parsed.ok) return { ok: false, errors: parsed.errors };
    const after = parsed.stages;
    // also the second post of a form: what it asks for is there
    if (sameStages(before, after)) return { ok: true, changed: false, moved: 0 };
    if (String(form.get('base') ?? '') !== stagesBase(before)) return { ok: false, stale: true };

    const loads = await stageLoads(project.id, tx);
    const moves = stageMoves(before, after, loads);
    const unstaffed = after ? (unstaffedStage(after, reviewers)?.name ?? null) : null;
    const agree = planKey(moves, unstaffed);
    if ((moves.length > 0 || unstaffed) && form.get('agree') !== agree) {
      return { ok: false, plan: { moves, unstaffed, agree } };
    }

    await tx.project.update({
      where: { id: project.id },
      data: { reviewStages: after === null ? Prisma.DbNull : after },
    });
    // read before the first write below, and by row, so nothing moves twice
    const rows = await tx.$queryRaw<Array<{ id: string; reviewStage: string | null }>>`
      SELECT a.id, a."reviewStage" FROM "Assignment" a
      WHERE a."projectId" = ${project.id} AND ${UNDECIDED_SQL}
        AND a."takenBackFrom" IS DISTINCT FROM 'NOT_REQUIRED'
      ORDER BY a.id
      FOR UPDATE`;
    const targets = new Map<string | null, string[]>();
    for (const row of rows) {
      const to = stageAfterChange(before, after, row.reviewStage);
      if (to !== row.reviewStage) targets.set(to, [...(targets.get(to) ?? []), row.id]);
    }
    let moved = 0;
    for (const [to, ids] of targets) {
      // one array parameter, however many there are
      moved += await tx.$executeRaw`
        UPDATE "Assignment" SET "reviewStage" = ${to}
          ${before ? Prisma.sql`, "reviewHeldById" = NULL, "reviewHeldAt" = NULL` : Prisma.empty}
        WHERE id = ANY(${ids}::text[])`;
    }
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'project.stages',
      detail: {
        from: before ? describeStages(before) : null,
        to: after ? describeStages(after) : null,
        moved,
      },
      createdAt: now,
    });
    return { ok: true, changed: true, moved };
  }, SAVE_TIMEOUT);
}

/** The list a settings form starts from, as it posts it back. */
export function stagesBase(stages: ReviewStage[] | null): string {
  return JSON.stringify(stages);
}
