import type { Role } from '@prisma/client';
import { beforeEach, describe, expect, it } from 'vitest';

import type { AuditForm } from '~/domain/quality-audit';
import { adjudicateTask } from '~/models/adjudication.server';
import { openDispute, resolveDispute } from '~/models/disputes.server';
import { exportTasks } from '~/models/export.server';
import { payoutReport } from '~/models/payouts.server';
import { projectQuality } from '~/models/quality.server';
import {
  closeQualityAudit,
  countPool,
  createQualityAudit,
  handsOn,
  saveAuditItem,
} from '~/models/quality-audits.server';
import { takeBackSubmission } from '~/models/queue.server';
import { recordReview, recordSpotCheck } from '~/models/reviews.server';
import { loader as layoutLoader } from '~/routes/project-layout';
import { action as auditAction, loader as auditLoader } from '~/routes/quality-audit';
import { loader as csvLoader } from '~/routes/quality-audit-export';
import { action as itemAction, loader as itemLoader } from '~/routes/quality-audit-item';
import { action as newAction, loader as newLoader } from '~/routes/quality-audit-new';
import { loader as listLoader } from '~/routes/quality-audits';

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

const label = (l: string) => ({ labels: [l] });
const EVERYTHING = { batchId: null, annotatorId: null, reviewerId: null, from: null, to: null };

/** Two annotators, two reviewers, a manager; `tasks` tasks with one answer each. */
async function setup(tasks = 4, overlap = 1) {
  const org = await createOrg();
  const project = await createTestProject(org.id, { overlap });
  const rows = await createTasks(
    project.id,
    Array.from({ length: tasks }, (_, i) => ({ text: `text ${i + 1}` })),
  );
  const [ann, ben, rita, omar, pm] = await Promise.all(
    (
      [
        ['ANNOTATOR', 'Ann'],
        ['ANNOTATOR', 'Ben'],
        ['REVIEWER', 'Rita'],
        ['REVIEWER', 'Omar'],
        ['PROJECT_MANAGER', 'Paula'],
      ] as Array<[Role, string]>
    ).map(([role, name]) => createMember(org.id, role, { name })),
  );
  await addToProject(project.id, ann, ben, rita, omar);
  return { org, project, tasks: rows, ann, ben, rita, omar, pm };
}

type World = Awaited<ReturnType<typeof setup>>;

/** Hands in an answer and lets a reviewer decide on it. */
async function done(
  w: World,
  who: { id: string },
  reviewer: { id: string },
  decision: 'APPROVE' | 'SEND_BACK' | 'FIX' = 'APPROVE',
  answer = label('positive'),
) {
  const work = await submitWork(w.project, who.id, answer);
  const review = await recordReview(work.id, reviewer.id, {
    decision,
    qaScore: 4,
    feedback: '',
    correctedAnswer: decision === 'FIX' ? label('negative') : undefined,
  });
  if (!review.ok) throw new Error(review.error);
  return { ...work, reviewId: review.review.id };
}

let key = 0;
const input = (more: Partial<AuditForm> = {}): AuditForm => ({
  name: 'May',
  size: 50,
  scope: EVERYTHING,
  requestKey: `key-${(key += 1)}`,
  auditorIds: [],
  ...more,
});

async function audit(w: World, more: Partial<AuditForm> = {}, seed?: string) {
  const made = await createQualityAudit(w.project, w.pm.id, input(more), new Date(), seed);
  if (!made.ok) throw new Error(made.error);
  const items = await prisma.qualityAuditItem.findMany({
    where: { auditId: made.auditId },
    orderBy: { position: 'asc' },
  });
  return { id: made.auditId, items };
}

const as = async (w: World, user: { id: string }, role: Role) => ({
  user: { id: user.id, email: 'x@example.test', name: 'x' },
  membership: { id: 'm', orgId: w.org.id, role },
});

const RIGHT = { verdict: 'RIGHT' as const, findings: [], note: '', revision: 0 };
const WRONG = {
  verdict: 'WRONG' as const,
  findings: [{ category: 'wrong_choice', severity: 'MAJOR' as const, note: 'sarcasm' }],
  note: 'see the last line',
  revision: 0,
};
const WRONG_FORM = {
  intent: 'save',
  verdict: 'WRONG',
  findingCategory: 'wrong_choice',
  findingSeverity: 'MAJOR',
  findingNote: 'sarcasm',
  note: 'see the last line',
  revision: '0',
};

type Form = Record<string, string | string[]>;

function pages(w: World, auditId: string) {
  const base = `/projects/${w.project.id}/audits/${auditId}`;
  const params = { projectId: w.project.id, auditId };
  const cookie = (user: { id: string }) => cookieFor(user, w.org.id);
  return {
    base,
    open: async (user: { id: string }, search = '') =>
      run(auditLoader, makeRequest(base + search, { cookie: await cookie(user) }), params),
    post: async (user: { id: string }, form: Form) =>
      run(auditAction, makeRequest(base, { cookie: await cookie(user), form }), params),
    csv: async (user: { id: string }) =>
      run(csvLoader, makeRequest(`${base}/results.csv`, { cookie: await cookie(user) }), params),
    item: async (user: { id: string }, itemId: string) =>
      run(itemLoader, makeRequest(`${base}/items/${itemId}`, { cookie: await cookie(user) }), {
        ...params,
        itemId,
      }),
    save: async (user: { id: string }, itemId: string, form: Form = WRONG_FORM) =>
      run(
        itemAction,
        makeRequest(`${base}/items/${itemId}`, { cookie: await cookie(user), form }),
        {
          ...params,
          itemId,
        },
      ),
  };
}

const trail = (projectId: string) =>
  prisma.activity.findMany({
    where: { projectId, action: { contains: 'quality_audit' } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });

describe('drawing the sample', () => {
  beforeEach(resetDb);

  it('draws accepted ordinary work only, and copies the final answer', async () => {
    const w = await setup(8);
    const approved = await done(w, w.ann, w.rita);
    const fixed = await done(w, w.ann, w.rita, 'FIX');
    await done(w, w.ann, w.rita, 'SEND_BACK');
    await submitWork(w.project, w.ben.id, label('positive')); // waiting for review
    const disputed = await done(w, w.ben, w.rita, 'FIX');
    await openDispute(disputed.id, w.ben.id, 'no');
    // gold and qualification tasks are scored, not audited
    const gold = await done(w, w.ben, w.rita);
    await prisma.task.update({ where: { id: gold.taskId }, data: { isGold: true } });
    const test = await done(w, w.ben, w.rita);
    await prisma.task.update({ where: { id: test.taskId }, data: { isQualification: true } });

    const { id, items } = await audit(w);
    expect(items.map((i) => i.assignmentId).sort()).toEqual([approved.id, fixed.id].sort());
    expect(items.map((i) => i.position)).toEqual([1, 2]);
    const of = (assignmentId: string) => items.find((i) => i.assignmentId === assignmentId)!;
    expect(of(approved.id)).toMatchObject({
      answer: label('positive'),
      reviewStatus: 'APPROVED',
      reviewerId: w.rita.id,
      verdict: null,
    });
    expect(of(fixed.id)).toMatchObject({ answer: label('negative'), reviewStatus: 'FIXED' });
    expect(await prisma.qualityAudit.findUniqueOrThrow({ where: { id } })).toMatchObject({
      population: 2,
      requestedSize: 50,
      createdByName: 'Paula',
      closedAt: null,
    });
  });

  it('draws the same again from the same seed, and stores the seed it drew with', async () => {
    const w = await setup(10);
    for (let i = 0; i < 10; i++) await done(w, w.ann, w.rita);
    const order = async (seed?: string) =>
      (await audit(w, { size: 4 }, seed)).items.map((i) => i.assignmentId);
    const first = await order('seed-1');
    expect(first).toHaveLength(4);
    expect(await order('seed-1')).toEqual(first);
    expect(await order('seed-2')).not.toEqual(first);
    const drawn = await audit(w, { size: 4 });
    const { seed } = await prisma.qualityAudit.findUniqueOrThrow({ where: { id: drawn.id } });
    expect(await order(seed)).toEqual(drawn.items.map((i) => i.assignmentId));
  });

  it('narrows down by batch, annotator, the reviewer who accepted it, and the day', async () => {
    const w = await setup(4);
    const [other] = await createTasks(w.project.id, [{ text: 'in another batch' }]);
    const a = await done(w, w.ann, w.rita);
    const b = await done(w, w.ben, w.omar);
    // Rita sent it back, Omar accepted the next version: it counts as his
    const c = await done(w, w.ben, w.omar);
    await prisma.review.create({
      data: {
        assignmentId: c.id,
        reviewerId: w.rita.id,
        decision: 'SEND_BACK',
        createdAt: new Date(Date.now() - 3600_000),
      },
    });
    // and a look at it afterwards decides nothing
    await prisma.review.create({
      data: { assignmentId: c.id, reviewerId: w.rita.id, decision: 'APPROVE', spotCheck: true },
    });
    await done(w, w.ann, w.rita);
    const e = await done(w, w.ann, w.rita);
    expect(e.taskId).toBe(other.id);
    await prisma.assignment.update({
      where: { id: a.id },
      data: { payableAt: new Date('2026-05-31T23:59:59Z') },
    });

    const count = (scope: Partial<typeof EVERYTHING> | object) =>
      countPool(w.project.id, { ...EVERYTHING, ...scope });
    expect(await count({})).toBe(5);
    expect(await count({ batchId: other.batchId })).toBe(1);
    expect(await count({ annotatorId: w.ben.id })).toBe(2);
    expect(await count({ reviewerId: w.omar.id })).toBe(2);
    expect(await count({ reviewerId: w.rita.id })).toBe(3);
    expect(await count({ from: '2026-05-31', to: '2026-05-31' })).toBe(1);
    expect(await count({ to: '2026-05-30' })).toBe(0);
    expect(await count({ from: '2026-06-01' })).toBe(4);
    expect(await count({ annotatorId: w.ben.id, reviewerId: w.rita.id })).toBe(0);
    const drawn = await audit(w, { scope: { ...EVERYTHING, reviewerId: w.omar.id } });
    expect(drawn.items.map((i) => i.assignmentId).sort()).toEqual([b.id, c.id].sort());
    // the names are kept as they were
    const stored = await prisma.qualityAudit.findUniqueOrThrow({ where: { id: drawn.id } });
    expect(stored.scope).toMatchObject({ reviewerName: 'Omar' });
  });

  it('counts work a dispute turned around as accepted by no reviewer', async () => {
    const w = await setup(1);
    const work = await done(w, w.ann, w.rita, 'SEND_BACK');
    const opened = await openDispute(work.id, w.ann.id, 'it was right');
    if (!opened.ok) throw new Error(opened.error);
    await resolveDispute(opened.dispute.id, w.omar.id, { outcome: 'OVERTURNED', resolution: 'ok' });
    const { items } = await audit(w);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ reviewerId: null, reviewStatus: 'APPROVED' });
  });

  it('makes one audit from a form that is posted twice, also at the same moment', async () => {
    const w = await setup(2);
    await done(w, w.ann, w.rita);
    const cookie = await cookieFor(w.pm, w.org.id);
    const params = { projectId: w.project.id };
    const path = `/projects/${w.project.id}/audits/new`;
    const page = payload<{ requestKey: string; count: number }>(
      await run(newLoader, makeRequest(path, { cookie }), params),
    );
    expect(page.count).toBe(1);
    const form = {
      name: 'Twice',
      size: '10',
      requestKey: page.requestKey,
      auditor: w.omar.id,
    };
    const post = (more: Form = {}) =>
      run(newAction, makeRequest(path, { cookie, form: { ...form, ...more } }), params);
    const results = await Promise.all([post(), post(), post()]);
    results.push(await post());
    expect(results.map(statusOf)).toEqual([302, 302, 302, 302]);
    expect(new Set(results.map(locationOf)).size).toBe(1);
    expect(await prisma.qualityAudit.count()).toBe(1);
    expect((await trail(w.project.id)).map((a) => a.action)).toEqual([
      'quality_audit.created',
      'quality_audit.asked',
    ]);
    expect(await prisma.notification.count({ where: { userId: w.omar.id } })).toBe(1);
    // the same form with something else in it is not the same audit
    const other = await post({ size: '5' });
    expect(statusOf(other)).toBe(409);
    expect(payload<{ error: string }>(other).error).toMatch(/already made the audit “Twice”/);
  });

  it('refuses a scope or an auditor from outside, and an empty pool', async () => {
    const w = await setup(2);
    const elsewhere = await setup(2);
    await done(w, w.ann, w.rita);
    const foreign = await done(elsewhere, elsewhere.ann, elsewhere.rita);
    const { batchId } = await prisma.task.findUniqueOrThrow({ where: { id: foreign.taskId } });
    const make = (more: Partial<AuditForm>) => createQualityAudit(w.project, w.pm.id, input(more));
    for (const scope of [
      { batchId },
      { annotatorId: elsewhere.ann.id },
      { reviewerId: elsewhere.rita.id },
    ]) {
      expect(await make({ scope: { ...EVERYTHING, ...scope } })).toMatchObject({
        ok: false,
        status: 400,
      });
    }
    for (const auditor of [w.ann, w.pm, elsewhere.rita]) {
      const made = await make({ auditorIds: [auditor.id] });
      expect(made).toMatchObject({ ok: false, status: 400 });
    }
    expect(await make({ scope: { ...EVERYTHING, to: '2020-01-01' } })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/nothing to draw/),
    });
    expect(await prisma.qualityAudit.count()).toBe(0);
    expect(await trail(w.project.id)).toEqual([]);
  });
});

describe('who may do what', () => {
  beforeEach(resetDb);

  it('lets managers and the reviewers they asked in, and nobody else', async () => {
    const w = await setup(2);
    await done(w, w.ann, w.rita);
    const a = await audit(w, { auditorIds: [w.omar.id] });
    const page = pages(w, a.id);
    const [item] = a.items;
    const stranger = await setup(1);

    for (const [user, status] of [
      [w.pm, 200],
      [w.omar, 200],
      [w.rita, 403],
      [w.ann, 403],
    ] as const) {
      expect(statusOf(await page.open(user)), user.name).toBe(status);
      expect(statusOf(await page.item(user, item.id)), user.name).toBe(status);
    }
    expect(statusOf(await page.save(w.rita, item.id))).toBe(403);
    expect(statusOf(await page.save(w.ann, item.id))).toBe(403);
    // another organisation's manager learns nothing, not even that it is there
    const cookie = await cookieFor(stranger.pm, stranger.org.id);
    for (const projectId of [w.project.id, stranger.project.id]) {
      const params = { projectId, auditId: a.id, itemId: item.id };
      const request = () => makeRequest('/x', { cookie });
      expect(statusOf(await run(auditLoader, request(), params))).toBe(404);
      expect(statusOf(await run(itemLoader, request(), params))).toBe(404);
      expect(statusOf(await run(csvLoader, request(), params))).toBe(404);
      const post = makeRequest('/x', { cookie, form: WRONG_FORM });
      expect(statusOf(await run(itemAction, post, params))).toBe(404);
      const close = makeRequest('/x', { cookie, form: { intent: 'close', partial: 'yes' } });
      expect(statusOf(await run(auditAction, close, params))).toBe(404);
    }
    // an item of another audit is not found under this one
    const second = await audit(w);
    expect(statusOf(await page.item(w.pm, second.items[0].id))).toBe(404);
    expect(statusOf(await page.save(w.pm, second.items[0].id))).toBe(404);
  });

  it('keeps making, closing, asking and downloading for managers', async () => {
    const w = await setup(2);
    await done(w, w.ann, w.rita);
    const a = await audit(w, { auditorIds: [w.omar.id] });
    const page = pages(w, a.id);
    const params = { projectId: w.project.id };
    for (const user of [w.omar, w.ann]) {
      const cookie = await cookieFor(user, w.org.id);
      const request = (form?: Form) => makeRequest('/x', { cookie, form });
      expect(statusOf(await run(newLoader, request(), params))).toBe(403);
      expect(statusOf(await run(newAction, request({ name: 'x' }), params))).toBe(403);
      expect(statusOf(await page.csv(user))).toBe(403);
      for (const intent of ['close', 'ask', 'take-off']) {
        const form = { intent, partial: 'yes', userId: w.rita.id };
        expect(statusOf(await page.post(user, form)), intent).toBe(403);
      }
    }
    expect(await prisma.qualityAudit.count({ where: { closedAt: null } })).toBe(1);
  });

  it('shows a reviewer who was asked their own findings, not the results', async () => {
    const w = await setup(3);
    await done(w, w.ann, w.rita);
    await done(w, w.ben, w.rita);
    const a = await audit(w, { auditorIds: [w.omar.id] });
    const page = pages(w, a.id);
    await page.save(w.pm, a.items[0].id);
    await page.save(w.omar, a.items[1].id);

    type Data = {
      results: unknown;
      people: unknown;
      items: Array<{ id: string; audited: boolean; verdict: string | null; findings: string[] }>;
    };
    const seen = payload<Data>(await page.open(w.omar, '?show=wrong'));
    expect(seen.results).toBeNull();
    expect(seen.people).toBeNull();
    // the filter for wrong items would give them away too
    expect(seen.items.map((i) => [i.audited, i.verdict, i.findings.length])).toEqual([
      [true, null, 0],
      [true, 'WRONG', 1],
    ]);
    const theirs = payload<{ record: unknown; editable: boolean; refusal: string }>(
      await page.item(w.omar, a.items[0].id),
    );
    expect(theirs).toMatchObject({ record: null, editable: false });
    expect(theirs.refusal).toMatch(/Another auditor/);
    const managed = payload<Data>(await page.open(w.pm, '?show=wrong'));
    expect(managed.items.map((i) => i.verdict)).toEqual(['WRONG', 'WRONG']);
    expect(managed.results).toMatchObject({ audited: 2, wrong: 2 });

    const list = async (user: { id: string }) =>
      payload<{ audits: Array<{ wrong: number | null }> }>(
        await run(listLoader, makeRequest('/x', { cookie: await cookieFor(user, w.org.id) }), {
          projectId: w.project.id,
        }),
      ).audits.map((x) => x.wrong);
    expect(await list(w.pm)).toEqual([2]);
    expect(await list(w.omar)).toEqual([null]);
    expect(await list(w.rita)).toEqual([]);

    const tab = async (user: { id: string }) =>
      payload<{ audits: { show: boolean; open: number } }>(
        await run(layoutLoader, makeRequest('/x', { cookie: await cookieFor(user, w.org.id) }), {
          projectId: w.project.id,
        }),
      ).audits;
    expect(await tab(w.pm)).toEqual({ show: true, open: 1 });
    expect(await tab(w.omar)).toEqual({ show: true, open: 1 });
    expect(await tab(w.rita)).toEqual({ show: false, open: 0 });
    expect(await tab(w.ann)).toEqual({ show: false, open: 0 });
  });

  it('asks a reviewer once, and takes them off again', async () => {
    const w = await setup(2);
    await done(w, w.ann, w.rita);
    const a = await audit(w);
    const page = pages(w, a.id);
    const ask = { intent: 'ask', userId: w.omar.id };
    expect(statusOf(await page.post(w.pm, ask))).toBe(302);
    expect(statusOf(await page.post(w.pm, ask))).toBe(302);
    expect(statusOf(await page.post(w.pm, { intent: 'ask', userId: w.ann.id }))).toBe(400);
    const notes = await prisma.notification.findMany({ where: { userId: w.omar.id } });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ kind: 'quality_audit.asked', link: page.base });
    expect(statusOf(await page.open(w.omar))).toBe(200);

    expect(statusOf(await page.post(w.pm, { intent: 'take-off', userId: w.omar.id }))).toBe(302);
    expect(statusOf(await page.post(w.pm, { intent: 'take-off', userId: w.omar.id }))).toBe(302);
    expect(statusOf(await page.open(w.omar))).toBe(403);
    const omar = await as(w, w.omar, 'REVIEWER');
    expect(await saveAuditItem(omar, w.project.id, a.id, a.items[0].id, RIGHT)).toEqual({
      ok: false,
      error: 'not_asked',
    });
    expect((await trail(w.project.id)).map((t) => t.action)).toEqual([
      'quality_audit.created',
      'quality_audit.asked',
      'quality_audit.unasked',
    ]);
  });
});

describe('nobody audits work they had a hand in', () => {
  beforeEach(resetDb);

  it('bars whoever answered, reviewed, corrected, spot checked, settled or adjudicated', async () => {
    const w = await setup(1, 2);
    const eve = await createMember(w.org.id, 'ADMIN', { name: 'Eve' });
    const max = await createMember(w.org.id, 'ADMIN', { name: 'Max' });
    const spot = await createMember(w.org.id, 'ADMIN', { name: 'Sam' });
    const work = await done(w, w.ann, w.rita, 'FIX');
    const opened = await openDispute(work.id, w.ann.id, 'no');
    if (!opened.ok) throw new Error(opened.error);
    await resolveDispute(opened.dispute.id, eve.id, { outcome: 'UPHELD', resolution: 'stays' });
    // drawn before the task is settled: what happens later bars too
    const a = await audit(w, { auditorIds: [w.rita.id, w.omar.id] });
    const [item] = a.items;
    await prisma.review.create({
      data: { assignmentId: work.id, reviewerId: spot.id, decision: 'APPROVE', spotCheck: true },
    });
    // Omar corrected the other answer to the task, so he has an answer of his own to it
    const other = await done(w, w.ben, w.omar, 'FIX');
    expect(other.taskId).toBe(work.taskId);
    await prisma.task.update({
      where: { id: work.taskId },
      data: { status: 'ADJUDICATION', consensus: undefined, completedAt: null },
    });
    const settled = await adjudicateTask(
      w.project,
      work.taskId,
      max.id,
      { kind: 'submission', assignmentId: work.id },
      'fine',
    );
    expect(settled).toEqual({ ok: true });

    const hands = (await handsOn(a.id)).get(item.id)!;
    expect(Object.fromEntries(hands)).toEqual({
      [w.ann.id]: 'annotated',
      [w.ben.id]: 'annotated',
      [w.omar.id]: 'annotated',
      [w.rita.id]: 'reviewed',
      [spot.id]: 'reviewed',
      [eve.id]: 'settled',
      [max.id]: 'adjudicated',
    });
    const page = pages(w, a.id);
    for (const user of [w.rita, w.omar, eve, max, spot]) {
      expect(statusOf(await page.save(user, item.id)), user.name).toBe(403);
      const view = payload<{ editable: boolean; refusal: string }>(await page.item(user, item.id));
      expect(view.editable, user.name).toBe(false);
      expect(view.refusal).toMatch(/someone else has to audit it/);
    }
    expect(await prisma.qualityAuditItem.findUniqueOrThrow({ where: { id: item.id } })).toEqual(
      item,
    );
    // Paula did none of it
    expect(statusOf(await page.save(w.pm, item.id))).toBe(302);
  });

  it('skips barred and finished items on the way to the next one', async () => {
    const w = await setup(4);
    const mine = await done(w, w.ann, w.omar);
    await done(w, w.ann, w.rita);
    await done(w, w.ben, w.rita);
    await done(w, w.ben, w.rita);
    const a = await audit(w, { auditorIds: [w.omar.id] });
    const page = pages(w, a.id);
    const forOmar = a.items.filter((i) => i.assignmentId !== mine.id).map((i) => i.id);
    const visited = [];
    let { nextId } = payload<{ nextId: string | null }>(await page.open(w.omar));
    while (nextId) {
      visited.push(nextId);
      const saved = await page.save(w.omar, nextId);
      const to = locationOf(saved)!;
      nextId = to.includes('/items/') ? to.split('/items/')[1] : null;
      if (!nextId) expect(to).toBe(page.base);
    }
    expect([...visited].sort()).toEqual([...forOmar].sort());
    const after = payload<{ nextId: null; forMe: number; stuck: number }>(await page.open(w.omar));
    expect(after).toMatchObject({ nextId: null, forMe: 0 });
  });

  it('says which items nobody there may audit, and who could', async () => {
    const w = await setup(2);
    const byPm = await done(w, w.ann, w.pm);
    await done(w, w.ann, w.rita);
    const a = await audit(w, { auditorIds: [w.rita.id] });
    const page = pages(w, a.id);
    type Data = {
      stuck: number;
      people: { notAsked: Array<{ name: string; open: number; stuck: number }> };
    };
    // Rita may take the one Paula reviewed, and Paula Rita's: nothing is stuck
    expect(payload<Data>(await page.open(w.pm)).stuck).toBe(0);
    await prisma.review.create({
      data: { assignmentId: byPm.id, reviewerId: w.rita.id, decision: 'APPROVE', spotCheck: true },
    });
    const stuck = payload<Data>(await page.open(w.pm));
    expect(stuck.stuck).toBe(1);
    expect(stuck.people.notAsked).toEqual([{ id: w.omar.id, name: 'Omar', open: 2, stuck: 1 }]);
    await page.post(w.pm, { intent: 'ask', userId: w.omar.id });
    expect(payload<Data>(await page.open(w.pm)).stuck).toBe(0);
    // a reviewer who left the project cannot audit any more, so it is stuck again
    await prisma.projectMember.deleteMany({ where: { userId: w.omar.id } });
    expect(payload<Data>(await page.open(w.pm)).stuck).toBe(1);

    // closing leaves it out, once the manager says so
    await page.save(w.pm, a.items.find((i) => i.assignmentId !== byPm.id)!.id);
    const refused = await page.post(w.pm, { intent: 'close' });
    expect(statusOf(refused)).toBe(400);
    expect(payload<{ error: string }>(refused).error).toMatch(/^1 item is not audited/);
    expect(statusOf(await page.post(w.pm, { intent: 'close', partial: 'yes' }))).toBe(302);
    const closed = payload<{ results: { drawn: number; audited: number }; stuck: number }>(
      await page.open(w.pm),
    );
    expect(closed.results).toMatchObject({ drawn: 2, audited: 1 });
    expect(closed.stuck).toBe(0);
  });
});

describe('writing into an audit', () => {
  beforeEach(resetDb);

  async function one(auditors: Array<'omar'> = ['omar']) {
    const w = await setup(1);
    await done(w, w.ann, w.rita);
    const a = await audit(w, { auditorIds: auditors.map((n) => w[n].id) });
    return {
      w,
      a,
      item: a.items[0],
      omar: await as(w, w.omar, 'REVIEWER'),
      paula: await as(w, w.pm, 'PROJECT_MANAGER'),
      read: () => prisma.qualityAuditItem.findUniqueOrThrow({ where: { id: a.items[0].id } }),
    };
  }

  it('stores what was found, and lets its auditor change it while the audit is open', async () => {
    const { w, a, item, read } = await one();
    const page = pages(w, a.id);
    expect(locationOf(await page.save(w.omar, item.id))).toBe(page.base);
    expect(await read()).toMatchObject({
      verdict: 'WRONG',
      findings: [{ category: 'wrong_choice', severity: 'MAJOR', note: 'sarcasm' }],
      note: 'see the last line',
      auditedById: w.omar.id,
      revision: 1,
    });
    const view = payload<{ item: { revision: number }; editable: boolean }>(
      await page.item(w.omar, item.id),
    );
    expect(view).toMatchObject({ editable: true, item: { revision: 1 } });
    const change = { intent: 'save', verdict: 'RIGHT', note: '', revision: '1' };
    expect(statusOf(await page.save(w.omar, item.id, change))).toBe(302);
    expect(await read()).toMatchObject({ verdict: 'RIGHT', findings: [], revision: 2 });
    // a form that makes no sense stores nothing
    const bad = await page.save(w.omar, item.id, {
      intent: 'save',
      verdict: 'WRONG',
      revision: '2',
    });
    expect(statusOf(bad)).toBe(400);
    expect(await read()).toMatchObject({ verdict: 'RIGHT', revision: 2 });
  });

  it('keeps the first of two auditors who save the same item at once', async () => {
    for (let round = 0; round < 5; round++) {
      await resetDb();
      const { w, a, item, omar, paula, read } = await one();
      const results = await Promise.all([
        saveAuditItem(omar, w.project.id, a.id, item.id, WRONG),
        saveAuditItem(paula, w.project.id, a.id, item.id, RIGHT),
      ]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      const stored = await read();
      expect(stored.revision).toBe(1);
      expect(stored.verdict).toBe(results[0].ok ? 'WRONG' : 'RIGHT');
      expect(results.find((r) => !r.ok)).toEqual({
        ok: false,
        error: 'taken',
        by: results[0].ok ? 'Omar' : 'Paula',
      });
    }
  });

  it('takes the same form twice as one save, and an old form not at all', async () => {
    const { w, a, item, omar, read } = await one();
    const save = (entry: typeof WRONG | typeof RIGHT) =>
      saveAuditItem(omar, w.project.id, a.id, item.id, entry);
    expect(await Promise.all([save(WRONG), save(WRONG)])).toEqual([{ ok: true }, { ok: true }]);
    expect((await read()).revision).toBe(1);
    // another tab still on the empty form
    expect(await save(RIGHT)).toEqual({ ok: false, error: 'changed' });
    expect(await read()).toMatchObject({ verdict: 'WRONG', revision: 1 });
    expect(await save({ ...RIGHT, revision: 1 })).toEqual({ ok: true });
  });

  it('never lets a save in after the close, and counts every save before it', async () => {
    for (let round = 0; round < 6; round++) {
      await resetDb();
      const w = await setup(4);
      for (let i = 0; i < 4; i++) await done(w, w.ann, w.rita);
      const a = await audit(w);
      const paula = await as(w, w.pm, 'PROJECT_MANAGER');
      const save = (i: number) =>
        saveAuditItem(paula, w.project.id, a.id, a.items[i].id, i === 0 ? WRONG : RIGHT);
      const close = () => closeQualityAudit(w.project, a.id, w.pm.id, { partial: true });
      const [first, second, closed, third, fourth] = await Promise.all([
        save(0),
        save(1),
        close(),
        save(2),
        save(3),
      ]);
      expect(closed).toEqual({ ok: true });
      const saves = [first, second, third, fourth];
      for (const s of saves) if (!s.ok) expect(s).toEqual({ ok: false, error: 'closed' });
      const stored = await prisma.qualityAuditItem.count({
        where: { auditId: a.id, auditedAt: { not: null } },
      });
      expect(stored).toBe(saves.filter((s) => s.ok).length);
      // what the trail says about the close is what the audit holds
      const entry = (await trail(w.project.id)).find((t) => t.action === 'quality_audit.closed')!;
      expect(entry.detail).toMatchObject({ items: 4, audited: stored, wrong: first.ok ? 1 : 0 });
    }
  });

  it('is closed once and for all', async () => {
    const { w, a, item, read } = await one();
    const page = pages(w, a.id);
    await page.save(w.omar, item.id);
    const before = await read();
    const closes = await Promise.all([
      page.post(w.pm, { intent: 'close' }),
      page.post(w.pm, { intent: 'close' }),
    ]);
    expect(closes.map(statusOf).sort()).toEqual([302, 409]);
    const again = await page.save(w.omar, item.id, { ...WRONG_FORM, revision: '1', note: 'more' });
    expect(statusOf(again)).toBe(409);
    expect(payload<{ error: string }>(again).error).toMatch(/closed in the meantime/);
    expect(statusOf(await page.post(w.pm, { intent: 'ask', userId: w.rita.id }))).toBe(409);
    expect(statusOf(await page.post(w.pm, { intent: 'take-off', userId: w.omar.id }))).toBe(409);
    expect(await read()).toEqual(before);
    expect(payload(await page.item(w.omar, item.id))).toMatchObject({ editable: false });
    const actions = (await trail(w.project.id)).map((t) => t.action);
    expect(actions.filter((x) => x === 'quality_audit.closed')).toHaveLength(1);
  });
});

describe('the work itself', () => {
  beforeEach(resetDb);

  it('is not changed by anything an audit does', async () => {
    const w = await setup(3, 2);
    await prisma.project.update({ where: { id: w.project.id }, data: { rateCents: 25 } });
    // enough of everything: a completed task, a correction, a gold task with scores, a spot check
    for (const who of [w.ann, w.ben]) {
      await done(w, who, w.rita);
      await done(w, who, w.rita, 'FIX');
    }
    await prisma.task.update({
      where: { id: w.tasks[2].id },
      data: { isGold: true, goldAnswer: label('positive') },
    });
    await submitWork(w.project, w.ann.id, label('negative'));
    await prisma.project.update({ where: { id: w.project.id }, data: { reviewRequired: false } });
    await createTasks(w.project.id, [{ text: 'unreviewed' }]);
    const unseen = await submitWork(w.project, w.ann.id, label('positive'));
    expect(
      (
        await recordSpotCheck(unseen.id, w.rita.id, {
          verdict: 'APPROVE',
          qaScore: 5,
          feedback: '',
        })
      ).ok,
    ).toBe(true);

    const fresh = await prisma.project.findUniqueOrThrow({ where: { id: w.project.id } });
    const today = new Date().toISOString().slice(0, 10);
    const range = { from: '2020-01-01', to: today };
    const everything = async () => {
      const exported = [];
      for await (const task of exportTasks(fresh, {
        scope: 'all',
        annotators: 'email',
        needs: 'annotations',
      })) {
        exported.push(task);
      }
      const byId = { orderBy: { id: 'asc' } } as const;
      return JSON.stringify({
        assignments: await prisma.assignment.findMany(byId),
        tasks: await prisma.task.findMany(byId),
        reviews: await prisma.review.findMany(byId),
        disputes: await prisma.dispute.findMany(byId),
        gold: await prisma.goldRevision.findMany(byId),
        credited: await prisma.creditedInterval.findMany(byId),
        project: await prisma.project.findMany(byId),
        pay: await payoutReport(w.org.id, range),
        quality: await projectQuality(fresh),
        told: await prisma.notification.findMany({
          ...byId,
          where: { userId: { in: [w.ann.id, w.ben.id, w.rita.id] } },
        }),
        exported,
      });
    };
    const before = await everything();
    expect(before).toContain('"goldScore":0');
    expect(before).toContain('"consensus":{');

    const a = await audit(w, { auditorIds: [w.omar.id] });
    expect(a.items).toHaveLength(5);
    const page = pages(w, a.id);
    for (const item of a.items) {
      expect(statusOf(await page.item(w.omar, item.id))).toBe(200);
      expect(statusOf(await page.save(w.omar, item.id))).toBe(302);
    }
    await page.csv(w.pm);
    expect(statusOf(await page.post(w.pm, { intent: 'close' }))).toBe(302);
    expect(await everything()).toBe(before);
  });

  it('can change after the draw without changing the audit', async () => {
    const w = await setup(2);
    const work = await done(w, w.ann, w.rita, 'FIX');
    const a = await audit(w);
    const [item] = a.items;
    const page = pages(w, a.id);
    type View = {
      changes: string[];
      answers: Record<string, { labels: string[] }>;
      timeline: Array<{ key: string; afterDraw: boolean; answer: string | null }>;
      auditSchema: { labels: string[] };
      item: { reviewStatus: string };
    };
    expect(payload<View>(await page.item(w.pm, item.id)).changes).toEqual([]);
    await page.save(w.pm, item.id);

    // the correction is overturned: the annotator's own answer counts now
    const opened = await openDispute(work.id, w.ann.id, 'mine was right');
    if (!opened.ok) throw new Error(opened.error);
    expect(payload<View>(await page.item(w.pm, item.id)).changes).toEqual([
      expect.stringMatching(/disputes a decision/),
    ]);
    await resolveDispute(opened.dispute.id, w.omar.id, {
      outcome: 'OVERTURNED',
      resolution: 'yes',
    });
    const view = payload<View>(await page.item(w.pm, item.id));
    expect(view.changes).toEqual([expect.stringMatching(/a different one/)]);
    expect(view.answers.drawn).toEqual(label('negative'));
    expect(view.answers.submitted).toEqual(label('positive'));
    expect(view.item.reviewStatus).toBe('FIXED');
    expect(view.timeline.filter((e) => e.afterDraw).map((e) => e.key)).toEqual([
      `dispute:${opened.dispute.id}`,
      `resolved:${opened.dispute.id}`,
    ]);

    // the labels of the draw stay with the audit
    await prisma.project.update({
      where: { id: w.project.id },
      data: {
        schema: {
          kind: 'text_classification',
          textField: 'text',
          labels: ['positive', 'mixed'],
          multiple: false,
        },
      },
    });
    const later = payload<View>(await page.item(w.pm, item.id));
    expect(later.auditSchema.labels).toEqual(['positive', 'negative']);
    const results = payload<{ results: { reviewers: Array<{ name: string; wrong: number }> } }>(
      await page.open(w.pm),
    ).results;
    // still the reviewer who had accepted it at the draw
    expect(results.reviewers).toMatchObject([{ name: 'Rita', wrong: 1 }]);
  });

  it('shows work the annotator took back after the draw as no longer accepted', async () => {
    const w = await setup(2);
    await prisma.project.update({
      where: { id: w.project.id },
      data: { reviewRequired: false, overlap: 2 },
    });
    const now = new Date();
    const work = await submitWork(w.project, w.ann.id, label('positive'), {
      now: new Date(now.getTime() - 5 * 60_000 - 10_000),
    });
    const a = await audit(w);
    expect(a.items.map((i) => i.reviewerId)).toEqual([null]);
    expect(await takeBackSubmission(work.id, w.ann.id, now)).toMatchObject({ ok: true });
    const view = payload<{ changes: string[]; editable: boolean }>(
      await pages(w, a.id).item(w.pm, a.items[0].id),
    );
    expect(view.changes).toEqual([expect.stringMatching(/not accepted any more/)]);
    expect(view.editable).toBe(true);
  });
});

describe('the CSV', () => {
  beforeEach(resetDb);

  it('has a row per item, guards what people wrote, and is recorded', async () => {
    const w = await setup(2);
    await done(w, w.ann, w.rita);
    await done(w, w.ben, w.rita, 'FIX');
    const a = await audit(w, { name: '=May' });
    const page = pages(w, a.id);
    await page.save(w.pm, a.items[0].id, {
      ...WRONG_FORM,
      findingCategory: ['wrong_choice', 'other'],
      findingSeverity: ['MINOR', 'CRITICAL'],
      findingNote: ['', '"quoted", and more'],
      note: '=HYPERLINK("http://evil.test")',
    });
    const response = (await page.csv(w.pm)) as Response;
    expect(response.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(response.headers.get('Content-Disposition')).toBe(
      'attachment; filename="quality-audit-may.csv"',
    );
    const text = await response.text();
    const [head, first, second, end] = text.split('\r\n');
    expect(head).toMatch(/^item,task,external_id,batch,annotator,accepted_by,/);
    expect(first).toContain(',wrong,critical,wrong_choice other,');
    expect(first).toContain(`"'=HYPERLINK(""http://evil.test"")"`);
    expect(first).toContain('(critical): ""quoted"", and more"');
    expect(second).toMatch(/^2,.*Rita.*,,,,,,,$/);
    expect(end).toBe('');

    await page.post(w.pm, { intent: 'close', partial: 'yes' });
    // the work moves on, the file of a closed audit does not
    await prisma.assignment.updateMany({
      data: { submittedAt: new Date(), reviewStatus: 'SENT_BACK', payableAt: null },
    });
    await prisma.review.updateMany({ data: { overturnedAt: new Date() } });
    expect(await ((await page.csv(w.pm)) as Response).text()).toBe(text);

    const downloads = (await trail(w.project.id)).filter(
      (t) => t.action === 'export.quality_audit',
    );
    expect(downloads.map((t) => t.detail)).toEqual([
      { auditId: a.id, name: '=May', open: true },
      { auditId: a.id, name: '=May', open: false },
    ]);
  });
});
