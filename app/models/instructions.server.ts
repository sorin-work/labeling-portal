import { countedDecisions } from '~/domain/outcome';
import { Prisma, type Project } from '@prisma/client';

import {
  describeOlderWork,
  hasNews,
  madeUnder,
  mustReadFirst,
  type InstructionChange,
  type Standing,
  type VersionMarks,
} from '~/domain/instructions';
import { round } from '~/domain/geometry';
import { compareTexts, describeTextDiff, type TextDiff } from '~/domain/text-diff';
import { prisma } from '~/lib/db.server';
import { can, ROLES } from '~/lib/permissions';

import { logActivity } from './activity.server';

type Db = typeof prisma | Prisma.TransactionClient;

const NO_STANDING: Standing = { current: null, required: null, confirmed: null };

// ---------- writing versions ----------

/** Version 1, in the transaction that makes the project. */
export async function firstInstructions(
  tx: Prisma.TransactionClient,
  project: Pick<Project, 'id' | 'instructions' | 'createdAt'>,
  createdById: string | null,
) {
  await tx.instructionVersion.create({
    data: {
      projectId: project.id,
      number: 1,
      text: project.instructions,
      createdById,
      createdAt: project.createdAt,
    },
  });
}

/**
 * The next version, in the transaction of the settings save. It holds the
 * project row, so two saves cannot take the same number. A project that was
 * made without a first version gets it now, from the text it had.
 */
export async function nextInstructions(
  tx: Prisma.TransactionClient,
  before: Pick<Project, 'id' | 'instructions' | 'instructionsUpdatedAt' | 'createdAt'>,
  text: string,
  change: InstructionChange,
  actorId: string,
  now: Date,
): Promise<number> {
  let last = await newestVersion(tx, before.id);
  if (last === null) {
    await firstInstructions(
      tx,
      { ...before, createdAt: before.instructionsUpdatedAt ?? before.createdAt },
      null,
    );
    last = 1;
  }
  await tx.instructionVersion.create({
    data: {
      projectId: before.id,
      number: last + 1,
      text,
      ...change,
      createdById: actorId,
      createdAt: now,
    },
  });
  return last + 1;
}

/** Takes back every "annotators have to confirm" of the project, so nobody waits any more. */
export async function stopAskingToConfirm(
  project: Pick<Project, 'id' | 'orgId'>,
  actorId: string,
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const lifted = await tx.instructionVersion.updateMany({
      where: { projectId: project.id, mustConfirm: true },
      data: { mustConfirm: false },
    });
    if (lifted.count === 0) return false;
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: 'project.instructions_lifted',
      detail: {},
    });
    return true;
  });
}

// ---------- who has read what ----------

/** The number of the newest version, which is the text the project shows. */
export async function newestVersion(db: Db, projectId: string): Promise<number | null> {
  const row = await db.instructionVersion.aggregate({
    where: { projectId },
    _max: { number: true },
  });
  return row._max.number;
}

/** Where one person stands in each of these projects. */
export async function standings(
  db: Db,
  projectIds: string[],
  userId: string,
): Promise<Map<string, Standing>> {
  if (projectIds.length === 0) return new Map();
  const rows = await db.$queryRaw<Array<Standing & { projectId: string }>>`
    SELECT v."projectId",
           max(v.number) AS current,
           max(v.number) FILTER (WHERE v."mustConfirm") AS required,
           max(v.number) FILTER (WHERE r.id IS NOT NULL) AS confirmed
    FROM "InstructionVersion" v
    LEFT JOIN "InstructionRead" r ON r."versionId" = v.id AND r."userId" = ${userId}
    WHERE v."projectId" IN (${Prisma.join(projectIds)})
    GROUP BY v."projectId"`;
  return new Map(rows.map(({ projectId, ...standing }) => [projectId, standing]));
}

export async function standingOf(db: Db, projectId: string, userId: string): Promise<Standing> {
  return (await standings(db, [projectId], userId)).get(projectId) ?? NO_STANDING;
}

/** The projects among these where the person gets no new task before they have read a change. */
export async function waitingToRead(projectIds: string[], userId: string): Promise<Set<string>> {
  const all = await standings(prisma, projectIds, userId);
  return new Set([...all].filter(([, standing]) => mustReadFirst(standing)).map(([id]) => id));
}

/**
 * "I have read this", for the version the page showed. A version that came in
 * the meantime is not covered: `newer` says so, and the page is shown again.
 * The notices in the header about these instructions are read with it.
 */
export async function confirmInstructions(
  projectId: string,
  userId: string,
  number: number,
  now = new Date(),
): Promise<{ ok: true; newer: boolean } | { ok: false }> {
  return prisma.$transaction(async (tx) => {
    const version = await tx.instructionVersion.findUnique({
      where: { projectId_number: { projectId, number } },
      select: { id: true },
    });
    if (!version) return { ok: false };
    // pressed twice: the first time stays
    await tx.instructionRead.createMany({
      data: [{ versionId: version.id, userId, readAt: now }],
      skipDuplicates: true,
    });
    const newer = (await newestVersion(tx, projectId)) !== number;
    if (!newer) {
      await tx.notification.updateMany({
        where: { projectId, userId, kind: 'project.instructions', readAt: null },
        data: { readAt: now },
      });
    }
    return { ok: true, newer };
  });
}

export type Confirmations = {
  current: number;
  required: number | null;
  /** the newest version each person has confirmed, and when */
  byUser: Map<string, { number: number; readAt: Date }>;
};

/**
 * Who has confirmed what in a project, for its managers. Null when nobody was
 * ever asked and nobody has confirmed anything: then there is nothing to say.
 */
export async function confirmations(projectId: string): Promise<Confirmations | null> {
  const [reads, asked, current] = await Promise.all([
    prisma.instructionRead.findMany({
      where: { version: { projectId } },
      orderBy: { version: { number: 'asc' } },
      select: { userId: true, readAt: true, version: { select: { number: true } } },
    }),
    prisma.instructionVersion.aggregate({
      where: { projectId, mustConfirm: true },
      _max: { number: true },
    }),
    newestVersion(prisma, projectId),
  ]);
  const required = asked._max.number;
  if (current === null || (required === null && reads.length === 0)) return null;
  // in the order of the versions, so the last one of a person stays
  const byUser = new Map(
    reads.map((r) => [r.userId, { number: r.version.number, readAt: r.readAt }]),
  );
  return { current, required, byUser };
}

/** How many of the project's annotators have confirmed the current version. */
export async function confirmationCount(project: Pick<Project, 'id' | 'orgId'>) {
  const state = await confirmations(project.id);
  if (!state) return null;
  const annotators = await prisma.projectMember.findMany({
    where: {
      projectId: project.id,
      user: {
        memberships: {
          some: { orgId: project.orgId, role: { in: ROLES.filter((r) => can(r, 'annotate')) } },
        },
      },
    },
    select: { userId: true },
  });
  return {
    confirmed: annotators.filter((m) => state.byUser.get(m.userId)?.number === state.current)
      .length,
    annotators: annotators.length,
    asking: state.required !== null,
  };
}

// ---------- which version work was made under ----------

/** What `versionMarks` reads of an assignment. */
export const VERSION_MARKS = {
  instructionsAtClaim: true,
  instructionsAtHandIn: true,
  reviewStatus: true,
  takenBackAt: true,
  reviews: {
    where: { decision: 'SEND_BACK', spotCheck: false, overturnedAt: null },
    select: { id: true },
    take: 2,
  },
} satisfies Prisma.AssignmentSelect;

export function versionMarks(
  work: Prisma.AssignmentGetPayload<{ select: typeof VERSION_MARKS }>,
): VersionMarks {
  // how often it came back to the annotator: a send-back, or their own take-back
  const returned = work.reviews.length + (work.takenBackAt ? 1 : 0);
  return {
    atClaim: work.instructionsAtClaim,
    atHandIn: work.instructionsAtHandIn,
    // while it is with them, the last return has not been answered yet
    revised: returned > (work.reviewStatus === 'SENT_BACK' ? 1 : 0),
  };
}

/**
 * Whether the instructions changed since the person last worked under them:
 * since `work`, or since they took `claim` when they have handed in nothing yet.
 */
export async function instructionsNews(
  project: Pick<Project, 'id' | 'instructionsUpdatedAt'>,
  userId: string,
  work: { id: string; submittedAt: Date | null } | null,
  claim: { instructionsAtClaim: number | null } | null = null,
): Promise<boolean> {
  const [standing, marks] = await Promise.all([
    standingOf(prisma, project.id, userId),
    work && prisma.assignment.findUnique({ where: { id: work.id }, select: VERSION_MARKS }),
  ]);
  const known = marks ? madeUnder(versionMarks(marks)) : (claim?.instructionsAtClaim ?? null);
  return hasNews(standing, known, {
    changedAt: project.instructionsUpdatedAt,
    handedInAt: work?.submittedAt ?? null,
  });
}

// ---------- showing versions ----------

export type VersionInfo = {
  number: number;
  note: string;
  mustConfirm: boolean;
  /** null for a version from before the names were kept */
  by: string | null;
  createdAt: Date;
};

export type VersionComparison = {
  from: number;
  to: number;
  diff: TextDiff;
  summary: string;
};

/** Every version without its text, the newest first. */
export async function listVersions(projectId: string): Promise<VersionInfo[]> {
  const rows = await prisma.instructionVersion.findMany({
    where: { projectId },
    orderBy: { number: 'desc' },
    select: {
      number: true,
      note: true,
      mustConfirm: true,
      createdAt: true,
      createdBy: { select: { name: true } },
    },
  });
  return rows.map(({ createdBy, ...v }) => ({ ...v, by: createdBy?.name ?? null }));
}

/** Two versions of one project compared, or null when one of them does not exist. */
export async function compareVersions(
  projectId: string,
  from: number,
  to: number,
): Promise<VersionComparison | null> {
  const rows = await prisma.instructionVersion.findMany({
    where: { projectId, number: { in: [from, to] } },
    select: { number: true, text: true },
  });
  const before = rows.find((row) => row.number === from);
  const after = rows.find((row) => row.number === to);
  if (!before || !after) return null;
  const diff = compareTexts(before.text, after.text);
  return { from, to, diff, summary: describeTextDiff(diff) };
}

/** For the review page: what is older about this submission, with what changed since. */
export async function olderInstructions(
  projectId: string,
  assignmentId: string,
): Promise<{ text: string; comparison: VersionComparison | null } | null> {
  const [current, work] = await Promise.all([
    newestVersion(prisma, projectId),
    prisma.assignment.findUniqueOrThrow({ where: { id: assignmentId }, select: VERSION_MARKS }),
  ]);
  const marks = versionMarks(work);
  const text = describeOlderWork(marks, current);
  const version = madeUnder(marks);
  if (text === null || version === null || current === null) return null;
  return { text, comparison: await compareVersions(projectId, version, current) };
}

/**
 * What the reading page shows: the current text, and what changed since the
 * version this person knows. That is the one the work they came from was
 * made under (`forId`, only their own), or else the newest of what they
 * confirmed and what their last work was made under. A newcomer gets the text
 * alone.
 */
export async function readingPage(project: Project, userId: string, forId: string | null) {
  const own = { projectId: project.id, userId };
  const [standing, versions, named, held, last, read] = await Promise.all([
    standingOf(prisma, project.id, userId),
    listVersions(project.id),
    forId
      ? prisma.assignment.findFirst({
          where: { ...own, id: forId },
          select: { id: true, status: true, ...VERSION_MARKS },
        })
      : null,
    prisma.assignment.findFirst({
      where: { ...own, status: 'ACTIVE', expiresAt: { gt: new Date() } },
      orderBy: { claimedAt: 'desc' },
      select: { id: true, instructionsAtClaim: true },
    }),
    prisma.assignment.findFirst({
      where: { ...own, status: 'SUBMITTED' },
      orderBy: { submittedAt: 'desc' },
      select: VERSION_MARKS,
    }),
    prisma.instructionRead.findFirst({
      where: { userId, version: { projectId: project.id } },
      orderBy: { version: { number: 'desc' } },
      select: { readAt: true },
    }),
  ]);
  const { current } = standing;
  const revising = named?.status === 'SUBMITTED' && named.reviewStatus === 'SENT_BACK';
  const known =
    (revising ? madeUnder(versionMarks(named)) : null) ??
    (Math.max(
      standing.confirmed ?? 0,
      (last ? madeUnder(versionMarks(last)) : (held?.instructionsAtClaim ?? null)) ?? 0,
    ) ||
      null);
  const behind = known !== null && current !== null && known < current;
  // Someone who has worked here gets the latest change even when they know it,
  // or when their work is too old to say which version they know.
  const from = behind
    ? known
    : current !== null && current > 1 && (known !== null || last !== null)
      ? current - 1
      : null;
  return {
    current,
    /** the version they know, when it is not the current one */
    known: behind ? known : null,
    mustRead: mustReadFirst(standing),
    confirmedAt: standing.confirmed === current && current !== null ? (read?.readAt ?? null) : null,
    comparison:
      from !== null && current !== null ? await compareVersions(project.id, from, current) : null,
    /** what the managers said about each version since */
    notes: versions.filter((v) => v.number > (from ?? (current ?? 1) - 1)),
    back: revising
      ? { to: `/my-work/${named.id}`, label: 'Back to the work you are revising' }
      : held
        ? { to: `/work/${held.id}`, label: 'Back to your task' }
        : null,
  };
}

// ---------- quality by version ----------

export type VersionQuality = {
  /** the version when the work was last handed in; null from before versions were kept */
  version: number | null;
  submitted: number;
  decisions: number;
  approvalRate: number | null;
  avgQaScore: number | null;
  goldAttempts: number;
  goldAccuracy: number | null;
};

/**
 * The numbers of the quality page per version of the instructions, by the
 * same rules: gold tasks are scored and not reviewed, retired ones count for
 * nobody, and spot checks and overturned decisions are left out. Counted
 * only when the project has more than one version.
 */
export async function qualityByVersion(projectId: string): Promise<VersionQuality[]> {
  if (((await newestVersion(prisma, projectId)) ?? 0) < 2) return [];
  const [work, reviews] = await Promise.all([
    prisma.$queryRaw<
      Array<{ version: number | null; submitted: number; attempts: number; gold: number | null }>
    >`
      SELECT a."instructionsAtHandIn" AS version, count(*)::int AS submitted,
             count(a."goldScore") FILTER (WHERE t."goldRetiredAt" IS NULL)::int AS attempts,
             avg(a."goldScore") FILTER (WHERE t."goldRetiredAt" IS NULL) AS gold
      FROM "Assignment" a
      LEFT JOIN "Task" t ON t.id = a."taskId" AND a."goldScore" IS NOT NULL
      WHERE a."projectId" = ${projectId} AND a.status = 'SUBMITTED'
      GROUP BY 1`,
    prisma.review.findMany({
      where: {
        assignment: { projectId, status: 'SUBMITTED', goldScore: null },
        spotCheck: false,
        overturnedAt: null,
      },
      select: {
        assignmentId: true,
        decision: true,
        qaScore: true,
        stage: true,
        createdAt: true,
        assignment: { select: { instructionsAtHandIn: true } },
      },
    }),
  ]);
  const byWork = new Map<string, typeof reviews>();
  for (const review of reviews) {
    const own = byWork.get(review.assignmentId);
    if (own) own.push(review);
    else byWork.set(review.assignmentId, [review]);
  }
  const byVersion = new Map<
    number | null,
    { decisions: number; approved: number; scores: number[] }
  >();
  for (const own of byWork.values()) {
    const version = own[0].assignment.instructionsAtHandIn;
    const sum = byVersion.get(version) ?? { decisions: 0, approved: 0, scores: [] };
    byVersion.set(version, sum);
    // what several review stages decided on one answer is one outcome
    const counted = countedDecisions(own);
    sum.decisions += counted.length;
    sum.approved += counted.filter((r) => r.decision === 'APPROVE').length;
    for (const { qaScore } of own) if (qaScore !== null) sum.scores.push(qaScore);
  }
  return work
    .map((row) => {
      const review = byVersion.get(row.version);
      const scores = review?.scores ?? [];
      return {
        version: row.version,
        submitted: row.submitted,
        decisions: review?.decisions ?? 0,
        approvalRate: review?.decisions ? round(review.approved / review.decisions, 4) : null,
        avgQaScore:
          scores.length > 0 ? round(scores.reduce((a, b) => a + b, 0) / scores.length, 2) : null,
        goldAttempts: row.attempts,
        goldAccuracy: row.gold === null ? null : round(row.gold, 4),
      };
    })
    .sort((a, b) => (b.version ?? 0) - (a.version ?? 0));
}
