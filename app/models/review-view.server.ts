import type { Prisma } from '@prisma/client';

import { countDifferences, diffAnswers, type AnswerDiff } from '~/domain/answer-diff';
import type { Answer } from '~/domain/answers';
import { finalAnswer, isAccepted, isWaitingForReview } from '~/domain/outcome';
import { activeHold } from '~/domain/review-hold';
import {
  SAMPLE_FILTERS,
  sampleFilterOf,
  type ReviewFilter,
  type SampleFilter,
} from '~/domain/review-queue';
import type { TaskSchema } from '~/domain/task-schema';
import { prisma } from '~/lib/db.server';
import { formatDateTime } from '~/lib/format';

import { WAITING_SQL } from './review-state.server';
import {
  countPendingReviews,
  listPendingReviews,
  pendingByAnnotator,
  pendingWhere,
} from './reviews.server';

/**
 * What the review page shows around a submission: the queue, what it can be
 * compared with and how the annotator has been doing. Everything here only
 * reads.
 */

// ---------- the queue ----------

export type FilterOption = { value: string; label: string; count: number };
export type QueueFacets = {
  annotators: FilterOption[];
  batches: FilterOption[];
  samples: FilterOption[];
};

/**
 * What the queue of a project can be filtered by, with how much waits under
 * each. A filter that is on stays in its list when nothing is left under it,
 * so the page never shows "Everyone" while it filters.
 */
export async function queueFacets(
  projectId: string,
  filter: ReviewFilter = {},
): Promise<QueueFacets> {
  const [people, batches, perSample] = await Promise.all([
    pendingByAnnotator(projectId),
    prisma.$queryRaw<FilterOption[]>`
      SELECT b.id AS value, b.name AS label, count(*)::int AS count
      FROM "Assignment" a
      JOIN "Task" t ON t.id = a."taskId"
      JOIN "Batch" b ON b.id = t."batchId"
      WHERE a."projectId" = ${projectId}
        AND ${WAITING_SQL}
      GROUP BY b.id
      ORDER BY b."createdAt", b.id`,
    prisma.assignment.groupBy({
      by: ['reviewSample'],
      where: pendingWhere(projectId),
      _count: { _all: true },
    }),
  ]);
  const annotators = people.map((p) => ({ value: p.id, label: p.name, count: p.count }));
  const waiting = new Map<SampleFilter, number>();
  for (const group of perSample) {
    const reason = sampleFilterOf(group.reviewSample);
    waiting.set(reason, (waiting.get(reason) ?? 0) + group._count._all);
  }
  const samples = (Object.keys(SAMPLE_FILTERS) as SampleFilter[])
    .filter((value) => waiting.has(value) || filter.sample === value)
    .map((value) => ({ value, label: SAMPLE_FILTERS[value], count: waiting.get(value) ?? 0 }));

  if (filter.annotator && !annotators.some((a) => a.value === filter.annotator)) {
    // only people with work in this project are named, whatever the address says
    const person = await prisma.user.findFirst({
      where: { id: filter.annotator, assignments: { some: { projectId } } },
      select: { name: true },
    });
    annotators.push({ value: filter.annotator, label: person?.name ?? 'Nobody', count: 0 });
  }
  if (filter.batch && !batches.some((b) => b.value === filter.batch)) {
    const batch = await prisma.batch.findFirst({
      where: { id: filter.batch, projectId },
      select: { name: true },
    });
    batches.push({ value: filter.batch, label: batch?.name ?? 'No batch', count: 0 });
  }
  return { annotators, batches, samples };
}

/** How many submissions the strip shows. */
export const STRIP_LENGTH = 10;

export type StripItem = {
  id: string;
  label: string;
  annotator: string;
  submittedAt: Date | null;
  /** it was reviewed before and came back */
  revised: boolean;
  /** another reviewer's live hold, by name */
  heldBy: string | null;
  mine: boolean;
};

/**
 * The start of the queue for one reviewer: the oldest waiting submissions
 * that are not their own work, and how many there are.
 */
export async function reviewStrip(
  projectId: string,
  viewerId: string,
  filter: ReviewFilter,
  now = new Date(),
): Promise<{ total: number; items: StripItem[] }> {
  const [total, rows] = await Promise.all([
    countPendingReviews(projectId, filter, viewerId),
    listPendingReviews(projectId, { filter, notBy: viewerId, take: STRIP_LENGTH }),
  ]);
  return {
    total,
    items: rows.map((row) => {
      const hold = activeHold(row, viewerId, now);
      return {
        id: row.id,
        label: row.task.externalId ?? `Task #${row.task.position}`,
        annotator: row.user.name,
        submittedAt: row.submittedAt,
        revised: row._count.reviews > 0,
        heldBy: hold && !hold.mine ? hold.reviewer : null,
        mine: hold?.mine ?? false,
      };
    }),
  };
}

// ---------- comparing ----------

export type CompareKind = 'round' | 'suggestion' | 'answer';
export type CompareOption = { value: string; kind: CompareKind; label: string };
export type Comparison = {
  value: string;
  kind: CompareKind;
  label: string;
  note: string | null;
  headline: string;
  diff: AnswerDiff;
};

const versionLabel = (at: Date) => `Version sent back on ${formatDateTime(at)}`;

/**
 * What a submission can be compared with, and the one comparison that is
 * open. `requested` is the `compare` parameter of the page's address.
 *
 * Other people's answers steer a reviewer, so the options only name them.
 * Their content leaves the server when the reviewer asks for one of them, and
 * for nobody who labels the task: not to the annotator whose work it is, and
 * not to someone who is working on the same task.
 *
 * Without a request the page opens what the annotator changed: since the
 * version that was sent back, or in the suggestion they started from.
 */
export async function compareWith(
  submission: {
    id: string;
    taskId: string;
    userId: string;
    reviewStatus: string | null;
    answer: Prisma.JsonValue;
    fromSuggestion: boolean;
    suggestionUnchanged: boolean | null;
    /** newest first */
    reviews: Array<{
      id: string;
      decision: string;
      spotCheck: boolean;
      answer: Prisma.JsonValue;
      createdAt: Date;
    }>;
  },
  task: { data: Record<string, unknown>; suggestion: Prisma.JsonValue },
  schema: TaskSchema,
  viewerId: string,
  requested: string | null,
): Promise<{ options: CompareOption[]; open: Comparison | null }> {
  // the latest decision on decided work was about the answer that is shown
  const decisions = submission.reviews.filter((r) => !r.spotCheck);
  const earlier = (
    isWaitingForReview(submission.reviewStatus) ? decisions : decisions.slice(1)
  ).filter((r) => r.decision === 'SEND_BACK' && r.answer !== null);
  const labeling = await prisma.assignment.count({
    where: { taskId: submission.taskId, userId: viewerId, status: { in: ['ACTIVE', 'SUBMITTED'] } },
  });
  const others = labeling
    ? []
    : (
        await prisma.assignment.findMany({
          where: { taskId: submission.taskId, id: { not: submission.id }, status: 'SUBMITTED' },
          orderBy: [{ submittedAt: 'asc' }, { id: 'asc' }],
          select: { id: true, reviewStatus: true, user: { select: { name: true } } },
        })
      ).filter((a) => isAccepted(a.reviewStatus));

  const options: CompareOption[] = [
    ...earlier.map((r) => ({
      value: `round:${r.id}`,
      kind: 'round' as const,
      label: versionLabel(r.createdAt),
    })),
    ...(task.suggestion !== null
      ? [{ value: 'suggestion', kind: 'suggestion' as const, label: 'The suggested answer' }]
      : []),
    ...others.map((a) => ({
      value: `answer:${a.id}`,
      kind: 'answer' as const,
      label: `Answer by ${a.user.name}`,
    })),
  ];

  const changedSuggestion = submission.fromSuggestion && submission.suggestionUnchanged === false;
  const picked =
    requested === null
      ? options.find((o) => o.kind === 'round' || (o.kind === 'suggestion' && changedSuggestion))
      : options.find((o) => o.value === requested);
  if (!picked) return { options, open: null };

  let before: unknown;
  let note: string | null = null;
  if (picked.kind === 'round') {
    before = earlier.find((r) => picked.value === `round:${r.id}`)?.answer;
  } else if (picked.kind === 'suggestion') {
    before = task.suggestion;
  } else {
    const other = await prisma.assignment.findUniqueOrThrow({
      where: { id: picked.value.slice('answer:'.length) },
      select: {
        answer: true,
        reviews: {
          select: { decision: true, correctedAnswer: true, createdAt: true, overturnedAt: true },
        },
      },
    });
    before = finalAnswer(other.answer, other.reviews);
    if (before !== other.answer) note = 'As a reviewer corrected it.';
  }
  const diff = diffAnswers(schema, task.data, before as Answer, submission.answer as Answer);
  return { options, open: { ...picked, note, headline: countDifferences(diff), diff } };
}

// ---------- the annotator ----------

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** How many decisions and submissions "recent" is. */
export const RECORD_LENGTH = 20;

export type AnnotatorRecord = {
  decided: number;
  approved: number;
  sentBack: number;
  fixed: number;
  avgScore: number | null;
  /** the usual (median) time of their latest submissions, without this one */
  usualSeconds: number | null;
};

/**
 * How an annotator's latest reviewed work in the project went, without the
 * submission that is on the page. Spot checks and overturned decisions stay
 * out, as on the quality page. Gold is not mentioned: gold tasks are scored,
 * not reviewed.
 */
export async function annotatorRecord(
  projectId: string,
  userId: string,
  exceptId: string,
): Promise<AnnotatorRecord> {
  const [reviews, work] = await Promise.all([
    prisma.review.findMany({
      where: {
        assignment: { projectId, userId },
        assignmentId: { not: exceptId },
        spotCheck: false,
        overturnedAt: null,
      },
      orderBy: { createdAt: 'desc' },
      take: RECORD_LENGTH,
      select: { decision: true, qaScore: true },
    }),
    prisma.assignment.findMany({
      where: { projectId, userId, status: 'SUBMITTED', id: { not: exceptId } },
      orderBy: { submittedAt: 'desc' },
      take: RECORD_LENGTH,
      select: { activeSeconds: true },
    }),
  ]);
  const count = (decision: string) => reviews.filter((r) => r.decision === decision).length;
  const scores = reviews.flatMap((r) => (r.qaScore === null ? [] : [r.qaScore]));
  return {
    decided: reviews.length,
    approved: count('APPROVE'),
    sentBack: count('SEND_BACK'),
    fixed: count('FIX'),
    avgScore: scores.length ? scores.reduce((s, n) => s + n, 0) / scores.length : null,
    usualSeconds: median(work.map((w) => w.activeSeconds)),
  };
}
