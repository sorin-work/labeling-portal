import { describe, expect, it } from 'vitest';

import {
  HOLDS_UP,
  restInWords,
  restOf,
  STAGE_KEYS,
  TASK_STAGES,
  taskStage,
  waited,
  type StageAnswer,
  type StageInput,
} from '~/domain/task-stage';

const answer = (reviewStatus: StageAnswer['reviewStatus']): StageAnswer => ({
  status: 'SUBMITTED',
  reviewStatus,
});
const working: StageAnswer = { status: 'ACTIVE', reviewStatus: null };
const [pending, approved, sentBack] = [answer('PENDING'), answer('APPROVED'), answer('SENT_BACK')];
const open = (needed: number, ...answers: StageAnswer[]): StageInput => ({
  status: 'OPEN',
  needed,
  answers,
});
const rest = (task: StageInput) => restInWords(restOf(task));

describe('the stage of a task', () => {
  it('follows one answer through the work', () => {
    expect(taskStage(open(1))).toBe('open');
    expect(taskStage(open(1, working))).toBe('in_progress');
    expect(taskStage(open(1, pending))).toBe('in_review');
    expect(taskStage(open(1, sentBack))).toBe('sent_back');
    const done = [approved, answer('FIXED'), answer('NOT_REQUIRED')];
    for (const accepted of done) {
      expect(taskStage({ status: 'COMPLETE', needed: 1, answers: [accepted] })).toBe('complete');
    }
    expect(taskStage({ status: 'ADJUDICATION', needed: 2, answers: done })).toBe('adjudication');
  });

  it('is the one that holds the task up the most, with the rest named', () => {
    const all = open(4, pending, working, sentBack);
    expect(taskStage(all)).toBe('open');
    expect(rest(all)).toBe('1 being worked on, 1 waiting for review, 1 sent back');
    const full = open(3, pending, working, sentBack);
    expect(taskStage(full)).toBe('sent_back');
    expect(rest(full)).toBe('1 being worked on, 1 waiting for review');
    expect(taskStage(open(2, pending, working))).toBe('in_progress');
    const waiting = open(3, pending, pending, approved);
    expect(taskStage(waiting)).toBe('in_review');
    expect(rest(waiting)).toBe('1 accepted');
    expect(rest(open(1, pending))).toBe('');
  });

  it('counts no claim that ended without an answer', () => {
    for (const status of ['SKIPPED', 'EXPIRED', 'RELEASED'] as const) {
      expect(taskStage(open(1, { status, reviewStatus: null }))).toBe('open');
    }
  });

  it('is none for gold tasks and test questions, which are never done', () => {
    const gold: StageInput = { status: 'OPEN', needed: null, answers: [answer('NOT_REQUIRED')] };
    expect(taskStage(gold)).toBeNull();
    expect(restOf(gold)).toEqual([]);
  });

  it('copes with an overlap that changed after the answers', () => {
    // lowered: nothing is missing and the status has not caught up
    expect(taskStage(open(1, approved, approved))).toBe('open');
    expect(taskStage(open(1, approved, pending))).toBe('in_review');
    // raised: a finished task is not missing anything
    const done: StageInput = { status: 'COMPLETE', needed: 3, answers: [approved, pending] };
    expect(taskStage(done)).toBe('complete');
    expect(rest(done)).toBe('1 waiting for review');
  });

  it('orders the stages of an open task once each', () => {
    const ofOpen = STAGE_KEYS.filter((stage) => TASK_STAGES[stage].status === 'OPEN');
    expect([...HOLDS_UP].sort()).toEqual([...ofOpen].sort());
  });
});

describe('how long something waited', () => {
  it('uses one unit that says enough', () => {
    const now = new Date('2026-12-22T12:00:00Z');
    const ago = (minutes: number) => waited(new Date(now.getTime() - minutes * 60_000), now);
    // a clock that is a little behind does not make it negative
    expect([-5, 0, 1, 59, 60, 47 * 60, 48 * 60, 412 * 1440].map(ago)).toEqual([
      'less than a minute',
      'less than a minute',
      '1 minute',
      '59 minutes',
      '1 hour',
      '47 hours',
      '2 days',
      '412 days',
    ]);
  });
});
