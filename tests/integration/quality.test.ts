import { beforeEach, describe, expect, it } from 'vitest';

import { prisma } from '~/lib/db.server';
import { attributeQuality } from '~/models/attribute-quality.server';
import { claimNextTask, submitAssignment } from '~/models/queue.server';
import { recordReview } from '~/models/reviews.server';
import { loader as qualityLoader } from '~/routes/project-quality';

import {
  addToProject,
  cookieFor,
  createMember,
  createOrg,
  createTasks,
  createTestProject,
  makeRequest,
  payload,
  resetDb,
  run,
  statusOf,
  submitWork,
} from './helpers';

type Quality = {
  annotators: Array<{
    name: string;
    submitted: number;
    reviewedShare: number | null;
    approvalRate: number | null;
    avgQaScore: number | null;
    tasksPerHour: number | null;
  }>;
  agreement: { fleiss: number | null; pairs: Array<{ shared: number; kappa: number | null }> };
};

describe('quality stats', () => {
  beforeEach(resetDb);

  it('summarises annotators and their agreement', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id, {
      overlap: 2,
      schema: { kind: 'text_classification', textField: 'text', labels: ['a', 'b', 'c'] },
    });
    await createTasks(project.id, [{ text: '1' }, { text: '2' }, { text: '3' }, { text: '4' }]);
    const ann = await createMember(org.id, 'ANNOTATOR', { name: 'Ann' });
    const ben = await createMember(org.id, 'ANNOTATOR', { name: 'Ben' });
    const reviewer = await createMember(org.id, 'REVIEWER');
    await addToProject(project.id, ann, ben, reviewer);

    const annLabels = ['a', 'b', 'c', 'a'];
    const benLabels = ['a', 'b', 'c', 'b'];
    const annWork = [];
    // one claim after another: a person's time is credited once, so four
    // claims made at the same moment could not each get two minutes
    const start = Date.now() - 60 * 60_000;
    for (let i = 0; i < 4; i++) {
      const now = new Date(start + i * 10 * 60_000);
      annWork.push(
        await submitWork(project, ann.id, { labels: [annLabels[i]] }, { activeSeconds: 60, now }),
      );
      await submitWork(project, ben.id, { labels: [benLabels[i]] }, { activeSeconds: 120, now });
    }
    await recordReview(annWork[0].id, reviewer.id, {
      decision: 'APPROVE',
      qaScore: 5,
      feedback: '',
    });
    await recordReview(annWork[1].id, reviewer.id, {
      decision: 'SEND_BACK',
      qaScore: 2,
      feedback: 'no',
    });

    const result = await run(
      qualityLoader,
      makeRequest(`/projects/${project.id}/quality`, { cookie: await cookieFor(reviewer, org.id) }),
      { projectId: project.id },
    );
    const quality = payload<Quality>(result);

    expect(quality.annotators.map((a) => a.name)).toEqual(['Ann', 'Ben']);
    expect(quality.annotators[0]).toMatchObject({
      submitted: 4,
      reviewedShare: 0.5,
      approvalRate: 0.5,
      avgQaScore: 3.5,
      tasksPerHour: 60,
    });
    // nobody has looked at Ben's work, so he has no approval rate to read
    expect(quality.annotators[1]).toMatchObject({
      tasksPerHour: 30,
      reviewedShare: 0,
      approvalRate: null,
    });
    expect(quality.agreement.pairs).toHaveLength(1);
    expect(quality.agreement.pairs[0].shared).toBe(4);
    expect(quality.agreement.pairs[0].kappa).toBeCloseTo(0.636, 2);
    expect(quality.agreement.fleiss).not.toBeNull();
  });

  it('reports full agreement for a pair that always chose the same label', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id, { overlap: 2, reviewRequired: false });
    await createTasks(project.id, [{ text: '1' }, { text: '2' }, { text: '3' }]);
    const a = await createMember(org.id, 'ANNOTATOR');
    const b = await createMember(org.id, 'ANNOTATOR');
    for (let i = 0; i < 3; i++) {
      await submitWork(project, a.id, { labels: ['positive'] });
      await submitWork(project, b.id, { labels: ['positive'] });
    }
    const { projectQuality } = await import('~/models/quality.server');
    const quality = await projectQuality(project);
    expect(quality.agreement.pairs[0].kappa).toBe(1);
    expect(quality.agreement.fleiss).toBe(1);
  });

  it('counts attributes apart from the places', async () => {
    const org = await createOrg();
    const plain = await createTestProject(org.id);
    expect(await attributeQuality(plain)).toBeNull();

    const project = await createTestProject(org.id, {
      overlap: 2,
      reviewRequired: false,
      schema: {
        kind: 'bbox',
        imageField: 'image',
        labels: ['car', 'person'],
        attributes: {
          car: [
            { key: 'paint', label: 'Paint', type: 'single_choice', choices: ['red', 'blue'] },
            { key: 'plate', label: 'Plate', type: 'short_text' },
          ],
        },
      },
    });
    const [ordinary, gold] = await createTasks(project.id, [{ image: '1' }, { image: '2' }]);
    const at = { y: 10, w: 100, h: 100 };
    const answer = (...paints: Array<string | null>) => ({
      imageWidth: 1000,
      imageHeight: 400,
      boxes: paints.map((paint, i) => ({
        ...at,
        x: i * 200,
        label: 'car',
        ...(paint ? { attributes: { paint } } : {}),
      })),
    });
    await prisma.task.update({
      where: { id: gold.id },
      data: { isGold: true, goldAnswer: answer('red', null) },
    });
    const a = await createMember(org.id, 'ANNOTATOR');
    const b = await createMember(org.id, 'ANNOTATOR');
    // the third box of the first person has no counterpart, so its paint is not a mistake too
    const work = {
      [ordinary.id]: [answer('red', 'blue', 'red'), answer('red', 'red')],
      [gold.id]: [answer('red', 'blue'), answer('blue', 'red')],
    };
    for (const [who, user] of [a, b].entries()) {
      for (let i = 0; i < 2; i++) {
        const claim = await claimNextTask(project, user.id);
        if (!claim.ok) throw new Error('nothing to claim');
        await submitAssignment(claim.assignment.id, user.id, {
          answer: work[claim.assignment.taskId][who],
          activeSeconds: 10,
          reviewRequired: false,
        });
      }
    }
    // the places of the gold task are right, whatever the paint is
    const scores = await prisma.assignment.findMany({ where: { taskId: gold.id } });
    expect(scores.map((s) => s.goldScore)).toEqual([1, 1]);
    expect(await attributeQuality(project)).toEqual({
      capped: false,
      rows: [
        {
          label: 'car',
          key: 'paint',
          name: 'Paint',
          agreement: { same: 1, total: 2 },
          // the second box is left open in the gold answer, so only the first one counts
          gold: { same: 1, total: 2 },
        },
        { label: 'car', key: 'plate', name: 'Plate', agreement: null, gold: null },
      ],
    });
  });

  it('groups skip reasons', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id);
    await createTasks(project.id, [{ text: '1' }, { text: '2' }, { text: '3' }]);
    const { skipAssignment } = await import('~/models/queue.server');
    for (const reason of [
      'Other: blank page',
      'Other: in French',
      'Content is broken or unreadable',
    ]) {
      const user = await createMember(org.id, 'ANNOTATOR');
      const claim = await claimNextTask(project, user.id);
      if (claim.ok) await skipAssignment(claim.assignment.id, user.id, reason);
    }
    const { projectQuality } = await import('~/models/quality.server');
    const quality = await projectQuality(project);
    expect(quality.skipReasons).toEqual([
      { reason: 'Other', count: 2 },
      { reason: 'Content is broken or unreadable', count: 1 },
    ]);
  });

  it('exports the annotator table as csv', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id, { reviewRequired: false });
    await createTasks(project.id, [{ text: '1' }]);
    const ann = await createMember(org.id, 'ANNOTATOR', { name: 'Zoe' });
    await submitWork(project, ann.id, { labels: ['positive'] });
    const pm = await createMember(org.id, 'PROJECT_MANAGER');
    const { loader } = await import('~/routes/project-quality-export');
    const response = (await run(
      loader,
      makeRequest(`/projects/${project.id}/quality.csv`, { cookie: await cookieFor(pm, org.id) }),
      { projectId: project.id },
    )) as Response;
    const lines = (await response.text()).trimEnd().split('\r\n');
    expect(lines[0]).toMatch(/^annotator,submitted,skipped/);
    expect(lines[1]).toMatch(/^Zoe,1,0,/);
  });

  it('is not available to annotators', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id);
    const ann = await createMember(org.id, 'ANNOTATOR');
    await addToProject(project.id, ann);
    const result = await run(
      qualityLoader,
      makeRequest(`/projects/${project.id}/quality`, { cookie: await cookieFor(ann, org.id) }),
      { projectId: project.id },
    );
    expect(statusOf(result)).toBe(403);
  });
});

describe('daily throughput', () => {
  beforeEach(resetDb);

  it('counts submissions per day including empty days', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id, { reviewRequired: false });
    await createTasks(project.id, [{ text: '1' }, { text: '2' }, { text: '3' }]);
    const ann = await createMember(org.id, 'ANNOTATOR');
    await submitWork(project, ann.id, { labels: ['a'] }, { now: new Date('2026-06-01T10:00:00Z') });
    await submitWork(project, ann.id, { labels: ['b'] }, { now: new Date('2026-06-01T20:00:00Z') });
    await submitWork(project, ann.id, { labels: ['a'] }, { now: new Date('2026-06-03T08:00:00Z') });

    const { dailyThroughput } = await import('~/models/quality.server');
    const days = await dailyThroughput(project.id, 4, new Date('2026-06-03T12:00:00Z'));
    expect(days).toEqual([
      { day: '2026-05-31', submitted: 0, accepted: 0 },
      { day: '2026-06-01', submitted: 2, accepted: 2 },
      { day: '2026-06-02', submitted: 0, accepted: 0 },
      { day: '2026-06-03', submitted: 1, accepted: 1 },
    ]);
  });
});

describe('annotator page', () => {
  beforeEach(resetDb);

  it('shows an annotator’s work to reviewers but not to other annotators', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id);
    await createTasks(project.id, [{ text: 'one' }]);
    const ann = await createMember(org.id, 'ANNOTATOR', { name: 'Ann' });
    const reviewer = await createMember(org.id, 'REVIEWER');
    await addToProject(project.id, ann, reviewer);
    await submitWork(project, ann.id, { labels: ['positive'] });
    const { loader } = await import('~/routes/project-annotator');
    const path = `/projects/${project.id}/annotators/${ann.id}`;
    const params = { projectId: project.id, userId: ann.id };

    const seen = await run(
      loader,
      makeRequest(path, { cookie: await cookieFor(reviewer, org.id) }),
      params,
    );
    expect(payload<{ work: Array<{ reviewStatus: string }> }>(seen).work).toEqual([
      expect.objectContaining({ reviewStatus: 'PENDING' }),
    ]);

    const other = await createMember(org.id, 'ANNOTATOR');
    await addToProject(project.id, other);
    const denied = await run(
      loader,
      makeRequest(path, { cookie: await cookieFor(other, org.id) }),
      params,
    );
    expect(statusOf(denied)).toBe(403);
  });

  it('does not show people from another organisation', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id);
    const pm = await createMember(org.id, 'PROJECT_MANAGER');
    const elsewhere = await createOrg('Elsewhere');
    const stranger = await createMember(elsewhere.id, 'ANNOTATOR');
    const { loader } = await import('~/routes/project-annotator');
    const result = await run(
      loader,
      makeRequest(`/projects/${project.id}/annotators/${stranger.id}`, {
        cookie: await cookieFor(pm, org.id),
      }),
      { projectId: project.id, userId: stranger.id },
    );
    expect(statusOf(result)).toBe(404);
  });
});
