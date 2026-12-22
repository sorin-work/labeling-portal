import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it } from 'vitest';

import { readStages, type ReviewStage } from '~/domain/review-stages';
import { openDispute, resolveDispute } from '~/models/disputes.server';
import { myCategories } from '~/models/error-categories.server';
import { projectForecast } from '~/models/forecast.server';
import { qualityByVersion } from '~/models/instructions.server';
import { closePayRun } from '~/models/pay-runs.server';
import { payoutReport } from '~/models/payouts.server';
import { duplicateProject } from '~/models/projects.server';
import { projectQuality } from '~/models/quality.server';
import { resubmitAssignment, takeBackSubmission } from '~/models/queue.server';
import { stageAccess, stagesBase } from '~/models/review-stages.server';
import {
  countPendingReviews,
  holdReview,
  recordReview,
  recordSpotCheck,
  reserveNextReview,
  type ReviewInput,
} from '~/models/reviews.server';
import { loader as myWorkLoader } from '~/routes/my-work';
import { loader as layoutLoader } from '~/routes/project-layout';
import { loader as queueLoader } from '~/routes/project-review';
import { action as settingsAction } from '~/routes/project-settings';
import { action as reviewAction, loader as reviewLoader } from '~/routes/review';

import {
  addToProject,
  cookieFor,
  createMember,
  createOrg,
  createTasks,
  createTestProject,
  locationOf,
  makeRequest,
  payload,
  prisma,
  resetDb,
  run,
  statusOf,
  submitWork,
} from './helpers';

const DAY = 24 * 60 * 60_000;
const day = (n: number, hour = 12) => new Date(Date.UTC(2026, 9, n, hour));
const all = { from: '2026-10-01', to: '2026-10-31' };

const stage = (key: string, more: Partial<ReviewStage> = {}): ReviewStage => ({
  key,
  name: key === 'first' ? 'First review' : 'Expert',
  who: { kind: 'reviewers' },
  share: 100,
  sendBack: 'annotator',
  ...more,
});
const TWO = [stage('first'), stage('expert')];

const approve: ReviewInput = { decision: 'APPROVE', qaScore: 4, feedback: '' };
const sendBack = (feedback: string): ReviewInput => ({
  decision: 'SEND_BACK',
  qaScore: 2,
  feedback,
});
const fix: ReviewInput = {
  decision: 'FIX',
  qaScore: 3,
  feedback: 'It is negative.',
  correctedAnswer: { labels: ['negative'] },
};

/** A project with stages, work by Ann in it, and two reviewers and a manager. */
async function setup(
  stages: ReviewStage[] | null = TWO,
  more: { samplePercent?: number; random?: () => number; submit?: boolean } = {},
) {
  const org = await createOrg();
  const created = await createTestProject(org.id, {
    reviewSamplePercent: more.samplePercent ?? 100,
  });
  const project = await prisma.project.update({
    where: { id: created.id },
    data: { rateCents: 10, ...(stages ? { reviewStages: stages } : {}) },
  });
  await createTasks(project.id, [{ text: 'one' }, { text: 'two' }, { text: 'three' }]);
  const ann = await createMember(org.id, 'ANNOTATOR', { name: 'Ann' });
  const rita = await createMember(org.id, 'REVIEWER', { name: 'Rita' });
  const sam = await createMember(org.id, 'REVIEWER', { name: 'Sam' });
  const pm = await createMember(org.id, 'PROJECT_MANAGER', { name: 'Priya' });
  await addToProject(project.id, ann, rita, sam);
  const work =
    more.submit === false
      ? null
      : await submitWork(project, ann.id, { labels: ['positive'] }, { now: day(1), ...more });
  return { org, project, ann, rita, sam, pm, id: work?.id ?? '' };
}

const stored = (id: string) =>
  prisma.assignment.findUniqueOrThrow({
    where: { id },
    include: { task: true, reviews: { orderBy: { createdAt: 'asc' } } },
  });
const paid = async (orgId: string) => {
  const { totalCents, pending } = await payoutReport(orgId, all);
  return { totalCents, pending };
};

describe('work goes through the stages', () => {
  beforeEach(resetDb);

  it('leaves a project without stages as it was, in data as well', async () => {
    const s = await setup(null);
    expect(await stored(s.id)).toMatchObject({ reviewStatus: 'PENDING', reviewStage: null });
    const recorded = await recordReview(s.id, s.rita.id, approve, day(2));
    expect(recorded.ok).toBe(true);
    const done = await stored(s.id);
    expect(done).toMatchObject({
      reviewStatus: 'APPROVED',
      reviewStage: null,
      payableAt: day(2),
      reviewedAt: day(2),
    });
    expect(done.reviews[0]).toMatchObject({ stage: null, stageName: null, createdAt: day(2) });
    const [entry] = await prisma.activity.findMany({ where: { action: 'review.decided' } });
    expect(entry.detail).not.toHaveProperty('stage');
  });

  it('is payable when it leaves the last stage, once, at the rate it was handed in for', async () => {
    const s = await setup();
    await prisma.project.update({ where: { id: s.project.id }, data: { rateCents: 99 } });

    expect((await recordReview(s.id, s.rita.id, approve, day(2))).ok).toBe(true);
    const between = await stored(s.id);
    expect(between).toMatchObject({
      reviewStatus: 'PENDING',
      reviewStage: 'expert',
      payableAt: null,
      reviewedAt: null,
      reviewHeldById: null,
      task: { status: 'OPEN' },
    });
    expect(await paid(s.org.id)).toEqual({ totalCents: 0, pending: 1 });

    // both of the others decide at the same moment: one of them does
    const both = await Promise.all(
      [s.sam, s.pm].map((who) => recordReview(s.id, who.id, approve, day(5))),
    );
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(await stored(s.id)).toMatchObject({
      reviewStatus: 'APPROVED',
      reviewStage: null,
      payableAt: day(5),
      rateCents: 10,
      task: { status: 'COMPLETE' },
    });
    expect(await paid(s.org.id)).toEqual({ totalCents: 10, pending: 0 });
    expect((await recordReview(s.id, s.pm.id, approve, day(6))).ok).toBe(false);

    // a closed pay period has it once, on the day it left the last stage
    const early = { from: '2026-10-01', to: '2026-10-04' };
    const closed = await closePayRun(s.org.id, s.pm.id, all, '', new Date('2026-11-02T12:00:00Z'));
    expect(closed).toMatchObject({ ok: true, totalCents: 10 });
    expect((await payoutReport(s.org.id, early)).totalCents).toBe(0);
    expect(await prisma.review.findMany({ select: { stage: true, stageName: true } })).toEqual([
      { stage: 'first', stageName: 'First review' },
      { stage: 'expert', stageName: 'Expert' },
    ]);
  });

  it('lets nobody review the same work in two stages, nor their own', async () => {
    const s = await setup();
    await recordReview(s.id, s.rita.id, approve, day(2));

    expect(await recordReview(s.id, s.rita.id, approve, day(3))).toEqual({
      ok: false,
      error: 'four_eyes',
    });
    expect(await holdReview(s.id, s.rita.id, day(3))).toEqual({ ok: false, error: 'four_eyes' });
    expect(await reserveNextReview(s.project.id, s.rita.id, day(3))).toBeNull();
    expect((await stored(s.id)).reviews).toHaveLength(1);

    expect(await reserveNextReview(s.project.id, s.sam.id, day(3))).toEqual({ id: s.id });
    // held by Sam now, so Priya hears that and not something about stages
    expect(await holdReview(s.id, s.pm.id, day(3))).toEqual({ ok: false, error: 'held' });

    // an admin who labels may not decide on their own work in any stage
    const admin = await createMember(s.org.id, 'ADMIN');
    const own = await submitWork(s.project, admin.id, { labels: ['positive'] }, { now: day(2) });
    expect((await holdReview(own.id, admin.id, day(3))).ok).toBe(false);
    const post = await run(
      reviewAction,
      makeRequest(`/review/${own.id}`, {
        cookie: await cookieFor(admin, s.org.id),
        form: { intent: 'approve' },
      }),
      { assignmentId: own.id },
    );
    expect(statusOf(post)).toBe(403);
  });

  it('gives a stage of named people, or of managers, to them only', async () => {
    const s = await setup([stage('first', { who: { kind: 'managers' } }), stage('expert')]);
    await prisma.project.update({
      where: { id: s.project.id },
      data: {
        reviewStages: [
          stage('first', { who: { kind: 'managers' } }),
          stage('expert', { who: { kind: 'people', userIds: [s.sam.id] } }),
        ],
      },
    });
    expect(await reserveNextReview(s.project.id, s.rita.id, day(2))).toBeNull();
    const forRita = await stageAccess(s.project.id, s.rita.id);
    expect(await countPendingReviews(s.project.id, {}, s.rita.id, forRita)).toBe(0);
    expect(await holdReview(s.id, s.rita.id, day(2))).toEqual({ ok: false, error: 'other_stage' });
    expect((await stored(s.id)).reviewHeldById).toBeNull();
    expect(await holdReview(s.id, s.sam.id, day(2))).toEqual({ ok: false, error: 'other_stage' });
    expect(await recordReview(s.id, s.sam.id, approve, day(2))).toEqual({
      ok: false,
      error: 'other_stage',
    });
    expect(await reserveNextReview(s.project.id, s.pm.id, day(2))).toEqual({ id: s.id });
    await recordReview(s.id, s.pm.id, approve, day(2));
    expect(await reserveNextReview(s.project.id, s.rita.id, day(2))).toBeNull();
    expect(await reserveNextReview(s.project.id, s.sam.id, day(2))).toEqual({ id: s.id });
  });

  it('gives two reviewers who ask at once different work', async () => {
    const s = await setup();
    const second = await submitWork(s.project, s.ann.id, { labels: ['positive'] }, { now: day(2) });
    const got = await Promise.all(
      [s.rita, s.sam].map((who) => reserveNextReview(s.project.id, who.id, day(3))),
    );
    expect(got.map((g) => g?.id).sort()).toEqual([s.id, second.id].sort());
  });

  it('carries a correction to the next stage and tells the annotator when it is final', async () => {
    const s = await setup();
    await recordReview(s.id, s.rita.id, fix, day(2));
    expect(await stored(s.id)).toMatchObject({ reviewStatus: 'PENDING', payableAt: null });
    expect(await prisma.notification.count()).toBe(0);

    // the next stage decides on the corrected answer, and can see the annotator's
    const page = payload<Awaited<ReturnType<typeof reviewLoader>>>(
      await run(
        reviewLoader,
        makeRequest(`/review/${s.id}`, { cookie: await cookieFor(s.sam, s.org.id) }),
        { assignmentId: s.id },
      ),
    );
    expect(page.assignment).toMatchObject({
      answer: { labels: ['negative'] },
      correctedBy: 'Rita',
    });
    expect(page.compare.open?.kind).toBe('original');
    expect(page.stages).toMatchObject({
      here: { name: 'Expert', number: 2, refusal: null },
      steps: [
        { name: 'First review', state: 'done', decided: { decision: 'FIX', reviewer: 'Rita' } },
        { name: 'Expert', state: 'here', decided: null },
      ],
    });

    await recordReview(s.id, s.sam.id, approve, day(3));
    const done = await stored(s.id);
    expect(done).toMatchObject({ reviewStatus: 'FIXED', payableAt: day(3) });
    expect(done.task.consensus).toEqual({ labels: ['negative'] });
    const [notice] = await prisma.notification.findMany();
    expect(notice).toMatchObject({ userId: s.ann.id, kind: 'review.fixed' });
    expect(notice.detail).toMatchObject({ actorName: 'Rita' });
    const mine = payload<{ items: Array<{ feedback: string }> }>(
      await run(
        myWorkLoader,
        makeRequest('/my-work', { cookie: await cookieFor(s.ann, s.org.id) }),
      ),
    );
    expect(mine.items[0].feedback).toBe('It is negative.');
  });
});

describe('what the numbers and the annotator hear of several stages', () => {
  beforeEach(resetDb);

  it('keeps the categories of a correction from the annotator until it is final', async () => {
    const s = await setup();
    const now = day(4);
    await recordReview(
      s.id,
      s.rita.id,
      { ...fix, categories: [{ category: 'wrong_choice' }] },
      day(2),
    );
    expect(await myCategories(s.ann.id, now)).toEqual([]);
    await recordReview(s.id, s.sam.id, approve, day(3));
    expect(await myCategories(s.ann.id, now)).toMatchObject([
      { categories: [{ key: 'wrong_choice', count: 1 }] },
    ]);
  });

  it('counts the decisions of all stages on one answer as one, per version too', async () => {
    const s = await setup();
    await prisma.instructionVersion.createMany({
      data: [1, 2].map((number) => ({ projectId: s.project.id, number, text: `v${number}` })),
    });
    await prisma.assignment.update({ where: { id: s.id }, data: { instructionsAtHandIn: 2 } });
    await recordReview(s.id, s.rita.id, approve, day(2));
    await recordReview(s.id, s.sam.id, { ...approve, qaScore: 2 }, day(3));
    expect(await qualityByVersion(s.project.id)).toMatchObject([
      { version: 2, submitted: 1, decisions: 1, approvalRate: 1, avgQaScore: 3 },
    ]);
  });
});

describe('sending work back', () => {
  beforeEach(resetDb);

  it('returns it to the stage before, unseen by the annotator, and it comes back undrawn', async () => {
    const s = await setup([stage('first'), stage('expert', { sendBack: 'previous', share: 50 })]);
    await recordReview(s.id, s.rita.id, approve, day(2), () => 0.1);
    const back = await recordReview(s.id, s.sam.id, sendBack('Look at line two.'), day(3));
    expect(back).toMatchObject({ ok: true, review: { decision: 'RETURN', stage: 'expert' } });
    expect(await stored(s.id)).toMatchObject({
      reviewStatus: 'PENDING',
      reviewStage: 'first',
      payableAt: null,
    });

    // the annotator is told nothing, by notice or on their page
    expect(await prisma.notification.count()).toBe(0);
    const mine = await run(
      myWorkLoader,
      makeRequest('/my-work', { cookie: await cookieFor(s.ann, s.org.id) }),
    );
    expect(JSON.stringify(payload(mine))).not.toContain('Look at line two');

    // Rita had it in this stage and gets it again; Sam decided in the other one
    expect(await reserveNextReview(s.project.id, s.sam.id, day(4))).toBeNull();
    expect(await reserveNextReview(s.project.id, s.rita.id, day(4))).toEqual({ id: s.id });
    const queue = payload<{ pending: Array<{ stage?: string; returned?: boolean }> }>(
      await run(queueLoader, makeRequest('/', { cookie: await cookieFor(s.pm, s.org.id) }), {
        projectId: s.project.id,
      }),
    );
    expect(queue.pending[0]).toMatchObject({
      stage: 'First review',
      returned: true,
      revised: false,
    });
    // whatever the draw would say, the stage that returned it looks again
    await recordReview(s.id, s.rita.id, approve, day(4), () => 0.99);
    expect(await stored(s.id)).toMatchObject({ reviewStatus: 'PENDING', reviewStage: 'expert' });
    await recordReview(s.id, s.sam.id, approve, day(5));
    expect(await stored(s.id)).toMatchObject({ reviewStatus: 'APPROVED', payableAt: day(5) });
  });

  it('returns to the annotator, and their new answer to the stage that sent it', async () => {
    const s = await setup();
    await recordReview(s.id, s.rita.id, fix, day(2));
    await recordReview(s.id, s.sam.id, sendBack('Neither is right.'), day(3));
    expect(await stored(s.id)).toMatchObject({
      reviewStatus: 'SENT_BACK',
      reviewStage: 'expert',
      payableAt: null,
    });
    const answer = { labels: ['positive'] };
    const again = await resubmitAssignment(s.id, s.ann.id, { answer, activeSeconds: 5 }, day(4));
    expect(again.ok).toBe(true);
    expect(await stored(s.id)).toMatchObject({ reviewStatus: 'PENDING', reviewStage: 'expert' });
    // the correction was of the version before
    await recordReview(s.id, s.sam.id, approve, day(5));
    const done = await stored(s.id);
    expect(done).toMatchObject({ reviewStatus: 'APPROVED', payableAt: day(5), rateCents: 10 });
    expect(done.task.consensus).toEqual(answer);

    // one version sent back, one approved: two outcomes, though three decided
    const quality = await projectQuality(s.project);
    expect(quality.annotators[0]).toMatchObject({
      reviewed: 2,
      approved: 1,
      sentBack: 1,
      avgQaScore: 3,
    });
  });

  it('refuses a decision when the page showed another stage or send-back', async () => {
    const s = await setup();
    await recordReview(s.id, s.rita.id, approve, day(2));
    const shown = { stage: 'expert', sendBack: 'previous' } as const;
    const refused = await recordReview(s.id, s.sam.id, { ...sendBack('x'), shown }, day(3));
    expect(refused).toEqual({ ok: false, error: 'stages_changed' });
    const old = await recordReview(
      s.id,
      s.sam.id,
      { ...approve, shown: { stage: 'first', sendBack: 'annotator' } },
      day(3),
    );
    expect(old).toEqual({ ok: false, error: 'stages_changed' });
    expect((await stored(s.id)).reviews).toHaveLength(1);
  });
});

describe('the share a stage looks at', () => {
  beforeEach(resetDb);

  it('accepts what the next stage does not draw, when it leaves the stage before', async () => {
    const s = await setup([stage('first'), stage('expert', { share: 20 })]);
    await recordReview(s.id, s.rita.id, approve, day(2), () => 0.2);
    expect(await stored(s.id)).toMatchObject({ reviewStatus: 'APPROVED', payableAt: day(2) });
  });

  it('passes work the project sample leaves out on to the later stages', async () => {
    const s = await setup([stage('first'), stage('expert', { share: 20 })], {
      samplePercent: 50,
      submit: false,
    });
    // past the first ten submissions, which are always reviewed
    await createTasks(
      s.project.id,
      Array.from({ length: 12 }, (_, i) => ({ text: `more ${i}` })),
    );
    for (let i = 0; i < 10; i += 1) {
      const early = await submitWork(
        s.project,
        s.ann.id,
        { labels: ['positive'] },
        { now: new Date(day(1).getTime() + i * 20 * 60_000), random: () => 0.99 },
      );
      expect(early).toMatchObject({ reviewStage: 'first', reviewSample: 'NEW_ANNOTATOR' });
    }
    const draws =
      (...values: number[]) =>
      () =>
        values.shift() ?? 0.99;
    const take = (n: number, ...values: number[]) =>
      submitWork(
        s.project,
        s.ann.id,
        { labels: ['positive'] },
        { now: day(n), random: draws(...values) },
      );
    expect(await take(2, 0.1)).toMatchObject({ reviewStage: 'first', reviewSample: 'DRAWN' });
    expect(await take(3, 0.9, 0.1)).toMatchObject({
      reviewStatus: 'PENDING',
      reviewStage: 'expert',
      reviewSample: 'DRAWN',
      payableAt: null,
    });
    const unseen = await take(4, 0.9, 0.9);
    expect(unseen).toMatchObject({
      reviewStatus: 'NOT_REQUIRED',
      reviewStage: null,
      reviewSample: 'NOT_DRAWN',
    });
    expect(unseen.payableAt).not.toBeNull();

    // a spot check is for what no stage has seen, and changes nothing
    const spot = { verdict: 'APPROVE', qaScore: 5, feedback: '' } as const;
    expect((await recordSpotCheck(unseen.id, s.rita.id, spot, day(5))).ok).toBe(true);
    expect((await stored(unseen.id)).payableAt).toEqual(unseen.payableAt);
  });

  it('spot checks nothing that is between two stages', async () => {
    const s = await setup();
    await recordReview(s.id, s.rita.id, approve, day(2));
    const spot = { verdict: 'APPROVE', qaScore: 5, feedback: '' } as const;
    expect(await recordSpotCheck(s.id, s.sam.id, spot, day(3))).toEqual({
      ok: false,
      error: 'not_unseen',
    });
  });
});

describe('taking back', () => {
  beforeEach(resetDb);

  it('returns work to the stage it waited in, and is refused once a stage decided', async () => {
    const s = await setup();
    const { submittedAt } = await stored(s.id);
    const soon = new Date(submittedAt!.getTime() + 30_000);
    expect(await takeBackSubmission(s.id, s.ann.id, soon)).toEqual({ ok: true });
    await resubmitAssignment(
      s.id,
      s.ann.id,
      { answer: { labels: ['negative'] }, activeSeconds: 1 },
      new Date(soon.getTime() + 30_000),
    );
    expect(await stored(s.id)).toMatchObject({ reviewStatus: 'PENDING', reviewStage: 'first' });

    const next = await submitWork(s.project, s.ann.id, { labels: ['positive'] }, { now: day(2) });
    const at = new Date(next.submittedAt!.getTime() + 20_000);
    await recordReview(next.id, s.rita.id, approve, at);
    // it still waits, but somebody has looked at it
    expect(await takeBackSubmission(next.id, s.ann.id, new Date(at.getTime() + 10_000))).toEqual({
      ok: false,
      error: 'reviewed',
    });
  });
});

describe('disputes', () => {
  beforeEach(resetDb);

  it('sends work on when a send-back of an earlier stage is overturned', async () => {
    const s = await setup();
    await recordReview(s.id, s.rita.id, sendBack('Wrong.'), day(2));
    const opened = await openDispute(s.id, s.ann.id, 'It is right.', day(3));
    if (!opened.ok) throw new Error(opened.error);
    const settled = await resolveDispute(
      opened.dispute.id,
      s.pm.id,
      { outcome: 'OVERTURNED', resolution: 'Right.' },
      day(4),
    );
    expect(settled).toEqual({ ok: true, goesTo: 'Expert' });
    expect(await stored(s.id)).toMatchObject({
      reviewStatus: 'PENDING',
      reviewStage: 'expert',
      payableAt: null,
      reviewedAt: null,
      task: { status: 'OPEN' },
    });
    // who settled it stood in for the first stage, so somebody else is needed
    expect(await recordReview(s.id, s.pm.id, approve, day(5))).toEqual({
      ok: false,
      error: 'four_eyes',
    });
    expect(await reserveNextReview(s.project.id, s.pm.id, day(5))).toBeNull();
    expect(await reserveNextReview(s.project.id, s.rita.id, day(5))).toBeNull();
    await recordReview(s.id, s.sam.id, approve, day(6));
    expect(await stored(s.id)).toMatchObject({ reviewStatus: 'APPROVED', payableAt: day(6) });
    expect(await paid(s.org.id)).toEqual({ totalCents: 10, pending: 0 });
  });

  it('accepts work when a send-back of the last stage is overturned, with its own answer', async () => {
    const s = await setup();
    await recordReview(s.id, s.rita.id, fix, day(2));
    await recordReview(s.id, s.sam.id, sendBack('Neither.'), day(3));
    const opened = await openDispute(s.id, s.ann.id, 'It is right.', day(3));
    if (!opened.ok) throw new Error(opened.error);
    // Rita decided on it too, in the stage before
    expect(
      await resolveDispute(
        opened.dispute.id,
        s.rita.id,
        { outcome: 'OVERTURNED', resolution: 'x' },
        day(4),
      ),
    ).toEqual({ ok: false, error: 'four_eyes' });
    await resolveDispute(
      opened.dispute.id,
      s.pm.id,
      { outcome: 'OVERTURNED', resolution: 'Right.' },
      day(4),
    );
    const done = await stored(s.id);
    expect(done).toMatchObject({
      reviewStatus: 'APPROVED',
      reviewStage: null,
      payableAt: day(4),
    });
    expect(done.task.consensus).toEqual({ labels: ['positive'] });
  });

  it("keeps the annotator's answer when the stages were taken away in the meantime", async () => {
    const s = await setup();
    await recordReview(s.id, s.rita.id, fix, day(2));
    await recordReview(s.id, s.sam.id, sendBack('Neither.'), day(3));
    const opened = await openDispute(s.id, s.ann.id, 'It is right.', day(3));
    if (!opened.ok) throw new Error(opened.error);
    await prisma.project.update({
      where: { id: s.project.id },
      data: { reviewStages: Prisma.DbNull },
    });
    await prisma.assignment.update({ where: { id: s.id }, data: { reviewStage: null } });
    const settled = await resolveDispute(
      opened.dispute.id,
      s.pm.id,
      { outcome: 'OVERTURNED', resolution: 'Right.' },
      day(4),
    );
    expect(settled).toEqual({ ok: true });
    const done = await stored(s.id);
    expect(done).toMatchObject({ reviewStatus: 'APPROVED', payableAt: day(4) });
    expect(done.task.consensus).toEqual({ labels: ['positive'] });
  });

  it('is about the correction a later stage approved, from when the annotator heard of it', async () => {
    const s = await setup();
    await recordReview(s.id, s.rita.id, fix, day(2));
    // not before it is final
    expect(await openDispute(s.id, s.ann.id, 'No.', day(3))).toMatchObject({ ok: false });
    // the window is 14 days, and the correction itself is older than that
    const late = new Date(day(2).getTime() + 15 * DAY);
    await recordReview(s.id, s.sam.id, approve, late);
    const opened = await openDispute(s.id, s.ann.id, 'No.', new Date(late.getTime() + DAY));
    if (!opened.ok) throw new Error(opened.error);
    const { reviews } = await stored(s.id);
    expect(opened.dispute.reviewId).toBe(reviews[0].id);

    await resolveDispute(
      opened.dispute.id,
      s.pm.id,
      { outcome: 'OVERTURNED', resolution: 'Right.' },
      new Date(late.getTime() + 2 * DAY),
    );
    const done = await stored(s.id);
    // it was accepted before, so it keeps the day it became payable
    expect(done).toMatchObject({ reviewStatus: 'APPROVED', payableAt: late });
    expect(done.task.consensus).toEqual({ labels: ['positive'] });
  });

  it('is refused when nobody is left who could settle it', async () => {
    const s = await setup([
      stage('first'),
      stage('expert', { who: { kind: 'people', userIds: ['nobody'] } }),
    ]);
    // the manager decides and Rita and Sam are off the project
    await recordReview(s.id, s.pm.id, sendBack('Wrong.'), day(2));
    await prisma.projectMember.deleteMany({ where: { userId: { in: [s.rita.id, s.sam.id] } } });
    expect(await openDispute(s.id, s.ann.id, 'No.', day(3))).toEqual({
      ok: false,
      error: 'no_stage_resolver',
    });
  });
});

describe('the forecast', () => {
  beforeEach(resetDb);

  it('counts work as accepted when it leaves the last stage', async () => {
    const s = await setup();
    const at = day(6);
    const look = async () => {
      const f = await projectForecast(
        await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } }),
        at,
      );
      return {
        toAccept: f.left.toAccept,
        waiting: f.backlog.pendingReview,
        accepted: f.days.reduce((n, d) => n + d.accepted, 0),
      };
    };
    expect(await look()).toEqual({ toAccept: 3, waiting: 1, accepted: 0 });
    await recordReview(s.id, s.rita.id, approve, day(2));
    expect(await look()).toEqual({ toAccept: 3, waiting: 1, accepted: 0 });
    await recordReview(s.id, s.sam.id, approve, day(3));
    expect(await look()).toEqual({ toAccept: 2, waiting: 0, accepted: 1 });
  });
});

describe('what the pages count', () => {
  beforeEach(resetDb);

  it('counts per stage, and for each reviewer what they can take', async () => {
    const s = await setup();
    await submitWork(s.project, s.ann.id, { labels: ['positive'] }, { now: day(2) });
    await recordReview(s.id, s.rita.id, approve, day(3));
    const open = async (who: { id: string }, search = '') => {
      const cookie = await cookieFor(who, s.org.id);
      const at = { projectId: s.project.id };
      return {
        layout: payload<Awaited<ReturnType<typeof layoutLoader>>>(
          await run(layoutLoader, makeRequest('/', { cookie }), at),
        ),
        queue: payload<Awaited<ReturnType<typeof queueLoader>>>(
          await run(queueLoader, makeRequest(`/${search}`, { cookie }), at),
        ),
      };
    };
    const rita = await open(s.rita);
    expect(rita.layout.pendingReviews).toBe(1);
    expect(rita.layout.reviewStages).toEqual([
      { name: 'First review', waiting: 1 },
      { name: 'Expert', waiting: 1 },
    ]);
    expect((await open(s.sam)).layout.pendingReviews).toBe(2);
    // the page lists everything, and one stage when asked to
    expect(rita.queue.pending.map((p) => p.stage)).toEqual(['Expert', 'First review']);
    const expert = await open(s.rita, '?stage=expert');
    expect(expert.queue.pending.map((p) => p.id)).toEqual([s.id]);

    const strip = payload<Awaited<ReturnType<typeof reviewLoader>>>(
      await run(
        reviewLoader,
        makeRequest(`/review/${s.id}`, { cookie: await cookieFor(s.rita, s.org.id) }),
        { assignmentId: s.id },
      ),
    );
    expect(strip.queue.total).toBe(1);
    expect(strip.queue.items.map((i) => i.stage)).toEqual(['First review']);
    expect(strip.queue.facets.stages?.map((f) => f.count)).toEqual([1, 1]);
    expect(strip.stages?.here?.refusal).toBe('four_eyes');
  });

  it('says when nobody can take something', async () => {
    const s = await setup();
    await recordReview(s.id, s.rita.id, approve, day(3));
    await prisma.project.update({
      where: { id: s.project.id },
      data: {
        reviewStages: [
          stage('first'),
          stage('expert', { who: { kind: 'people', userIds: [s.rita.id] } }),
        ],
      },
    });
    const queue = payload<Awaited<ReturnType<typeof queueLoader>>>(
      await run(queueLoader, makeRequest('/', { cookie: await cookieFor(s.pm, s.org.id) }), {
        projectId: s.project.id,
      }),
    );
    expect(queue.stages).toMatchObject([
      { waiting: 0, stuck: 0, mine: true },
      { waiting: 1, stuck: 1, mine: false, people: ['Rita'] },
    ]);
  });
});

describe('changing the stages', () => {
  beforeEach(resetDb);

  const fields = (stages: Array<Partial<ReviewStage>>, before: ReviewStage[] | null) => {
    const form: Record<string, string | string[]> = {
      intent: 'stages',
      base: stagesBase(before),
      stages: String(stages.length),
    };
    stages.forEach((s, i) => {
      form[`key.${i}`] = s.key ?? '';
      form[`name.${i}`] = s.name ?? '';
      form[`who.${i}`] = s.who?.kind ?? 'reviewers';
      if (s.who?.kind === 'people') form[`people.${i}`] = s.who.userIds;
      form[`share.${i}`] = String(s.share ?? 100);
      form[`sendBack.${i}`] = s.sendBack ?? 'annotator';
    });
    return form;
  };
  type Plan = {
    stages: {
      plan?: {
        moves: Array<{ fromName: string; toName: string }>;
        agree: string;
        unstaffed: unknown;
      };
      errors?: unknown;
      stale?: boolean;
    };
  };
  const save = async (
    s: Awaited<ReturnType<typeof setup>>,
    form: Record<string, string | string[]>,
    who: { id: string } = s.pm,
  ) =>
    run(
      settingsAction,
      makeRequest('/settings', { cookie: await cookieFor(who, s.org.id), form }),
      { projectId: s.project.id },
    );
  const stagesNow = async (s: Awaited<ReturnType<typeof setup>>) =>
    readStages(
      (await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } })).reviewStages,
    );

  it('gives a project its first stages, once the outcome was seen', async () => {
    const s = await setup(null);
    await reserveNextReview(s.project.id, s.rita.id, day(2));
    const form = fields([{ name: 'First review' }, { name: 'Expert' }], null);
    const shown = await save(s, form);
    expect(statusOf(shown)).toBe(409);
    const { plan } = payload<Plan>(shown).stages;
    expect(plan?.moves).toMatchObject([{ fromName: 'Review', toName: 'First review', waiting: 1 }]);
    expect(await stagesNow(s)).toBeNull();
    expect((await stored(s.id)).reviewStage).toBeNull();

    expect(locationOf(await save(s, { ...form, agree: plan!.agree }))).toContain('/settings');
    const now = await stagesNow(s);
    expect(now?.map((x) => x.name)).toEqual(['First review', 'Expert']);
    // Rita goes on with the review she is in, which is the first stage now
    expect(await stored(s.id)).toMatchObject({
      reviewStatus: 'PENDING',
      reviewStage: now![0].key,
      reviewHeldById: s.rita.id,
    });
    expect((await recordReview(s.id, s.rita.id, approve, day(2))).ok).toBe(true);
    expect((await stored(s.id)).reviewStage).toBe(now![1].key);
    const [entry] = await prisma.activity.findMany({ where: { action: 'project.stages' } });
    expect(entry.detail).toEqual({ from: null, to: 'First review, then Expert', moved: 1 });

    // the same form again changes nothing
    expect(locationOf(await save(s, { ...form, agree: plan!.agree }))).toContain('/settings');
    expect(await stagesNow(s)).toEqual(now);
  });

  it('never accepts work by taking its stage out', async () => {
    const s = await setup();
    const back = await submitWork(s.project, s.ann.id, { labels: ['positive'] }, { now: day(2) });
    await recordReview(s.id, s.rita.id, approve, day(3));
    await recordReview(back.id, s.rita.id, approve, day(3));
    await recordReview(back.id, s.sam.id, sendBack('No.'), day(3));
    await holdReview(s.id, s.sam.id, day(3));

    const form = fields([TWO[0]], TWO);
    const { plan } = payload<Plan>(await save(s, form)).stages;
    expect(plan?.moves).toMatchObject([
      { fromName: 'Expert', toName: 'First review', waiting: 1, sentBack: 1 },
    ]);
    await save(s, { ...form, agree: plan!.agree });
    expect(await stored(s.id)).toMatchObject({
      reviewStatus: 'PENDING',
      reviewStage: 'first',
      payableAt: null,
      reviewHeldById: null,
    });
    expect(await stored(back.id)).toMatchObject({
      reviewStatus: 'SENT_BACK',
      reviewStage: 'first',
      payableAt: null,
    });
    expect(await paid(s.org.id)).toEqual({ totalCents: 0, pending: 2 });
    // Rita approved it there before and does so again
    await recordReview(s.id, s.rita.id, approve, day(4));
    expect(await stored(s.id)).toMatchObject({ reviewStatus: 'APPROVED', payableAt: day(4) });

    // and no stages at all: the rest waits for one review
    const none = fields([], [TWO[0]]);
    const last = payload<Plan>(await save(s, none)).stages.plan!;
    await save(s, { ...none, agree: last.agree });
    expect(await stagesNow(s)).toBeNull();
    expect((await stored(back.id)).reviewStage).toBeNull();
  });

  it('shows the outcome again when it is not the one agreed to', async () => {
    const s = await setup();
    const form = fields([{ name: 'Only' }], TWO);
    const { plan } = payload<Plan>(await save(s, form)).stages;
    expect(plan?.moves).toMatchObject([{ fromName: 'First review', toName: 'Only' }]);
    // work reached the other stage since, which nobody was told would move
    const other = await submitWork(s.project, s.ann.id, { labels: ['positive'] }, { now: day(2) });
    await recordReview(other.id, s.rita.id, approve, day(3));
    const again = await save(s, { ...form, agree: plan!.agree });
    expect(statusOf(again)).toBe(409);
    const second = payload<Plan>(again).stages.plan!;
    expect(second.moves.map((m) => m.fromName)).toEqual(['First review', 'Expert']);
    expect(await stagesNow(s)).toHaveLength(2);

    // one more of the same kind is covered by what was agreed to
    await submitWork(s.project, s.ann.id, { labels: ['positive'] }, { now: day(3) });
    expect(locationOf(await save(s, { ...form, agree: second.agree }))).toContain('/settings');
    const [only] = (await stagesNow(s))!;
    const work = await prisma.assignment.findMany({ select: { reviewStage: true } });
    expect(work.map((a) => a.reviewStage)).toEqual([only.key, only.key, only.key]);
  });

  it('saves at once what moves nothing, and warns of a stage without people', async () => {
    const s = await setup();
    const named = [TWO[0], { ...TWO[1], name: 'Second look', share: 30 }];
    expect(locationOf(await save(s, fields(named, TWO)))).toContain('/settings');
    const before = (await stagesNow(s))!;
    expect(before[1]).toMatchObject({ key: 'expert', name: 'Second look', share: 30 });

    await prisma.projectMember.deleteMany({ where: { userId: { in: [s.rita.id, s.sam.id] } } });
    const alone = fields([before[0], { ...before[1], share: 40 }], before);
    const { plan } = payload<Plan>(await save(s, alone)).stages;
    expect(plan).toMatchObject({ moves: [], unstaffed: 'Second look' });
    expect(locationOf(await save(s, { ...alone, agree: plan!.agree }))).toContain('/settings');
  });

  it('is for managers, with people who can review the project, on the list as it is', async () => {
    const s = await setup();
    expect(statusOf(await save(s, fields([], TWO), s.rita))).toBe(403);

    const elsewhere = await createMember((await createOrg('Other')).id, 'REVIEWER');
    for (const stranger of [elsewhere, s.ann]) {
      const picked = [TWO[0], stage('expert', { who: { kind: 'people', userIds: [stranger.id] } })];
      const refused = await save(s, fields(picked, TWO));
      expect(statusOf(refused)).toBe(400);
      expect(JSON.stringify(payload<Plan>(refused).stages.errors)).toMatch(/can no longer review/);
    }
    const stale = await save(s, fields([{ name: 'Only' }], [TWO[0]]));
    expect(payload<Plan>(stale).stages.stale).toBe(true);
    expect(await stagesNow(s)).toHaveLength(2);
  });

  it('and a decision at the same moment come one after the other', async () => {
    const s = await setup();
    await recordReview(s.id, s.rita.id, approve, day(2));
    const form = fields([TWO[0]], TWO);
    const { plan } = payload<Plan>(await save(s, form)).stages;
    const [decided] = await Promise.all([
      recordReview(s.id, s.sam.id, approve, day(3)),
      save(s, { ...form, agree: plan!.agree }),
    ]);
    const after = await stored(s.id);
    if (decided.ok && decided.review.stage === 'expert') {
      expect(after).toMatchObject({ reviewStatus: 'APPROVED', payableAt: day(3) });
    } else {
      // moved first: Sam decided in the stage it was moved to, or not at all
      expect(after.reviewStatus === 'APPROVED' || after.reviewStage === 'first').toBe(true);
    }
  });

  it('copies the stages to a duplicate', async () => {
    const s = await setup();
    const copy = await duplicateProject(s.project, s.pm.id);
    expect(copy.reviewStages).toEqual(TWO);
  });
});
