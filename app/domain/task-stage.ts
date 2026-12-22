import type { AssignmentStatus, ReviewStatus, TaskStatus } from '@prisma/client';

import { isAccepted } from './outcome';

/**
 * The stage of a task: what it is waiting for. A task with three annotators
 * can wait for several things at once. It is then at the stage that holds it
 * up the most, the one of its answers that is least far, and `restOf` names
 * the others.
 *
 * Nothing stores a stage. `taskStage` works it out from the status of the
 * task and its answers, and `stageSql` in `models/task-stage.server.ts` says
 * the same in SQL; an integration test holds the two together.
 */

export type StageInfo = {
  label: string;
  /** what a task of this stage waits for, for the head of a column */
  waitsFor: string;
  /** the status every task of this stage has, which the database has an index on */
  status: TaskStatus;
  /** what happened when the wait began: "handed in 3 days ago" */
  since: string;
  /** what is said of one or more answers that are here while the task is not */
  rest: string;
};

/**
 * Every stage, in the order of the work. This is the one list of them: the
 * board's columns, the filter, its words and the SQL are all made from it.
 */
export const TASK_STAGES = {
  open: {
    label: 'Open',
    waitsFor: 'An answer nobody is working on yet',
    status: 'OPEN',
    since: 'imported',
    rest: 'not started',
  },
  in_progress: {
    label: 'In progress',
    waitsFor: 'Somebody is working on it',
    status: 'OPEN',
    since: 'started',
    rest: 'being worked on',
  },
  in_review: {
    label: 'In review',
    waitsFor: 'A reviewer has to decide',
    status: 'OPEN',
    since: 'handed in',
    rest: 'waiting for review',
  },
  sent_back: {
    label: 'Sent back',
    waitsFor: 'The annotator has to change the answer',
    status: 'OPEN',
    since: 'sent back',
    rest: 'sent back',
  },
  adjudication: {
    label: 'Adjudication',
    waitsFor: 'Somebody has to settle it',
    status: 'ADJUDICATION',
    since: 'sent to adjudication',
    rest: 'to settle',
  },
  complete: {
    label: 'Complete',
    waitsFor: 'Nothing, it is done',
    status: 'COMPLETE',
    since: 'completed',
    rest: 'accepted',
  },
} as const satisfies Record<string, StageInfo>;

export type TaskStage = keyof typeof TASK_STAGES;
export const STAGE_KEYS = Object.keys(TASK_STAGES) as [TaskStage, ...TaskStage[]];

/**
 * The stages of an open task, the one that holds it up the most first. An
 * answer nobody has started is the furthest from done. Work that was sent
 * back comes next: it has to be handed in and reviewed again, and nobody has
 * it open. Then work in progress, then work that only needs a reviewer.
 */
export const HOLDS_UP = ['open', 'sent_back', 'in_progress', 'in_review'] as const;
type OpenStage = (typeof HOLDS_UP)[number];

export type StageAnswer = {
  /** claims that ran out are to be left out, or passed as what they are: EXPIRED */
  status: AssignmentStatus;
  reviewStatus: ReviewStatus | null;
};

export type StageInput = {
  status: TaskStatus;
  /** answers the task needs; null for gold tasks and test questions, which are never full */
  needed: number | null;
  answers: StageAnswer[];
};

/** How many answers are at each stage; accepted ones count as complete. */
export type StageCounts = Record<OpenStage | 'complete', number>;

export function stageCounts({ needed, answers }: StageInput): StageCounts {
  const submitted = answers.filter((a) => a.status === 'SUBMITTED');
  const working = answers.filter((a) => a.status === 'ACTIVE').length;
  const inState = (state: ReviewStatus) => submitted.filter((a) => a.reviewStatus === state).length;
  return {
    open: Math.max(0, (needed ?? 0) - submitted.length - working),
    in_progress: working,
    in_review: inState('PENDING'),
    sent_back: inState('SENT_BACK'),
    complete: submitted.filter((a) => isAccepted(a.reviewStatus)).length,
  };
}

/**
 * The stage of a task. Null for gold tasks and test questions: they are never
 * done, so they are at no stage. An open task that waits for nothing (the
 * overlap was lowered after its last answer was accepted) is called open, as
 * its status says.
 */
export function taskStage(task: StageInput): TaskStage | null {
  if (task.needed === null) return null;
  switch (task.status) {
    case 'COMPLETE':
      return 'complete';
    case 'ADJUDICATION':
      return 'adjudication';
    case 'OPEN': {
      const counts = stageCounts(task);
      return HOLDS_UP.find((stage) => counts[stage] > 0) ?? 'open';
    }
  }
}

export type StageRest = { stage: TaskStage; count: number };

/** The answers of a task that are at another stage than the task is, in the order of the work. */
export function restOf(task: StageInput): StageRest[] {
  const at = taskStage(task);
  if (at === null) return [];
  const counts = stageCounts(task);
  return STAGE_KEYS.flatMap((stage) => {
    if (stage === at || stage === 'adjudication') return [];
    // a finished task is not missing anything, whatever the overlap is by now
    if (stage === 'open' && task.status !== 'OPEN') return [];
    return counts[stage] > 0 ? [{ stage, count: counts[stage] }] : [];
  });
}

/** "2 waiting for review, 1 accepted" */
export function restInWords(rest: StageRest[]): string {
  return rest.map(({ stage, count }) => `${count} ${TASK_STAGES[stage].rest}`).join(', ');
}

/** How long something has waited, in the largest unit that says enough: "5 hours", "412 days". */
export function waited(since: Date | string, now: Date | string): string {
  const minutes = Math.floor((new Date(now).getTime() - new Date(since).getTime()) / 60_000);
  const unit = (n: number, name: string) => `${n} ${name}${n === 1 ? '' : 's'}`;
  if (minutes < 1) return 'less than a minute';
  if (minutes < 60) return unit(minutes, 'minute');
  if (minutes < 48 * 60) return unit(Math.floor(minutes / 60), 'hour');
  return unit(Math.floor(minutes / 1440), 'day');
}
