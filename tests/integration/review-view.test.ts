import { readFileSync } from 'node:fs';

import { beforeEach, describe, expect, it } from 'vitest';

import { recordReview } from '~/models/reviews.server';
import { action as reviseAction } from '~/routes/my-work-revise';
import { action as queueAction, loader as queueLoader } from '~/routes/project-review';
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

type Page = Awaited<ReturnType<typeof reviewLoader>>;

const loadRaw = (id: string, cookie: string, search = '') =>
  run(reviewLoader, makeRequest(`/review/${id}${search}`, { cookie }), { assignmentId: id });
const load = async (id: string, cookie: string, search = '') =>
  payload<Page>(await loadRaw(id, cookie, search));
const post = (id: string, cookie: string, form: Record<string, string>, search = '') =>
  run(reviewAction, makeRequest(`/review/${id}${search}`, { cookie, form }), { assignmentId: id });
const start = (projectId: string, cookie: string, search = '') =>
  run(queueAction, makeRequest(`/projects/${projectId}/review${search}`, { cookie, form: {} }), {
    projectId,
  });
const revise = (id: string, cookie: string, labels: string[]) =>
  run(
    reviseAction,
    makeRequest(`/my-work/${id}`, { cookie, form: { answer: JSON.stringify({ labels }) } }),
    { assignmentId: id },
  );
const holderOf = async (id: string) =>
  (await prisma.assignment.findUniqueOrThrow({ where: { id } })).reviewHeldById;

/** One task that Ann and Ben both answered, and a reviewer. */
async function setup() {
  const org = await createOrg();
  const project = await createTestProject(org.id, { overlap: 2, instructions: 'Pick **one**.' });
  const [task] = await createTasks(project.id, [{ text: 'one' }]);
  const ann = await createMember(org.id, 'ANNOTATOR', { name: 'Ann' });
  const ben = await createMember(org.id, 'ANNOTATOR', { name: 'Ben' });
  const rita = await createMember(org.id, 'REVIEWER', { name: 'Rita' });
  await addToProject(project.id, ann, ben, rita);
  const annWork = await submitWork(project, ann.id, { labels: ['positive'] });
  const benWork = await submitWork(project, ben.id, { labels: ['negative'] });
  return {
    org,
    project,
    task,
    ann,
    ben,
    rita,
    annWork,
    benWork,
    cookie: await cookieFor(rita, org.id),
    annCookie: await cookieFor(ann, org.id),
  };
}

describe('what a submission can be compared with', () => {
  beforeEach(resetDb);

  it('keeps the version that was sent back and opens what changed since', async () => {
    const { annWork, cookie, annCookie } = await setup();
    await post(annWork.id, cookie, { intent: 'send_back', feedback: 'Read it again.' });

    // sent back, and the answer on the page is still that version
    const waiting = await load(annWork.id, cookie);
    expect(waiting.compare).toEqual({ options: [], open: null });
    expect(waiting.history[0]).toMatchObject({ compare: null, versionLost: false });

    await revise(annWork.id, annCookie, ['negative']);
    const review = await prisma.review.findFirstOrThrow({ where: { assignmentId: annWork.id } });
    expect(review.answer).toEqual({ labels: ['positive'] });

    const page = await load(annWork.id, cookie);
    expect(page.assignment.answer).toEqual({ labels: ['negative'] });
    expect(page.compare.open).toMatchObject({
      value: `round:${review.id}`,
      kind: 'round',
      headline: '1 difference',
      diff: { entries: [{ change: 'changed', before: 'positive', after: 'negative' }] },
    });
    expect(page.history[0]).toMatchObject({ compare: `round:${review.id}`, versionLost: false });
    // and it can be closed
    expect((await load(annWork.id, cookie, '?compare=none')).compare.open).toBeNull();

    // the second decision is about the second version
    await post(annWork.id, cookie, { intent: 'approve', qaScore: '5' });
    const approval = await prisma.review.findFirstOrThrow({
      where: { assignmentId: annWork.id, decision: 'APPROVE' },
    });
    expect(approval.answer).toEqual({ labels: ['negative'] });
    // how it got here stays readable after the decision
    expect((await load(annWork.id, cookie)).compare.open?.value).toBe(`round:${review.id}`);
  });

  it('says so when the version was replaced before versions were kept', async () => {
    const { annWork, cookie, annCookie } = await setup();
    await post(annWork.id, cookie, { intent: 'send_back', feedback: 'Read it again.' });
    await revise(annWork.id, annCookie, ['negative']);
    await prisma.$executeRaw`UPDATE "Review" SET "answer" = NULL`;

    const page = await load(annWork.id, cookie);
    expect(page.compare).toEqual({ options: [], open: null });
    expect(page.history[0]).toMatchObject({ compare: null, versionLost: true });
  });

  it('names an accepted answer to the same task, and gives it only when asked', async () => {
    const { annWork, benWork, rita, cookie } = await setup();
    // Ben's answer waits as well: it is nobody's reference yet
    expect((await load(annWork.id, cookie)).compare.options).toEqual([]);
    const asked = `?compare=answer:${benWork.id}`;
    expect((await load(annWork.id, cookie, asked)).compare).toEqual({ options: [], open: null });

    await recordReview(benWork.id, rita.id, {
      decision: 'FIX',
      qaScore: 3,
      feedback: '',
      correctedAnswer: { labels: ['positive', 'negative'] },
    });
    const closed = await load(annWork.id, cookie);
    expect(closed.compare.options).toEqual([
      { value: `answer:${benWork.id}`, kind: 'answer', label: 'Answer by Ben' },
    ]);
    expect(closed.compare.open).toBeNull();
    // nowhere in what the page gets (the schema names every label)
    expect(JSON.stringify({ ...closed, schema: null })).not.toContain('negative');

    const opened = await load(annWork.id, cookie, asked);
    expect(opened.compare.open).toMatchObject({
      kind: 'answer',
      note: 'As a reviewer corrected it.',
    });
    expect(opened.compare.open!.diff.entries).toHaveLength(1);
  });

  it('gives no answer from another task, whatever the address asks for', async () => {
    const { org, project, annWork, ann, rita, cookie } = await setup();
    await createTasks(project.id, [{ text: 'two' }]);
    const elsewhere = await submitWork(project, ann.id, { labels: ['negative'] });
    await recordReview(elsewhere.id, rita.id, { decision: 'APPROVE', qaScore: 5, feedback: '' });
    const page = await load(annWork.id, cookie, `?compare=answer:${elsewhere.id}`);
    expect(page.compare).toEqual({ options: [], open: null });

    const stranger = await createMember((await createOrg()).id, 'REVIEWER');
    const membership = await prisma.membership.findFirstOrThrow({
      where: { userId: stranger.id },
    });
    const outside = await cookieFor(stranger, membership.orgId);
    expect(membership.orgId).not.toBe(org.id);
    expect(statusOf(await loadRaw(annWork.id, outside))).toBe(404);
  });

  it('does not offer other answers to a reviewer who labels the task', async () => {
    const { org, project, task, annWork, benWork, rita, cookie } = await setup();
    await recordReview(benWork.id, rita.id, { decision: 'APPROVE', qaScore: 5, feedback: '' });
    const lead = await createMember(org.id, 'ADMIN', { name: 'Lea' });
    const leadCookie = await cookieFor(lead, org.id);
    expect((await load(annWork.id, leadCookie)).compare.options).toHaveLength(1);

    await prisma.assignment.create({
      data: {
        projectId: project.id,
        taskId: task.id,
        userId: lead.id,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const asked = `?compare=answer:${benWork.id}`;
    expect((await load(annWork.id, leadCookie, asked)).compare).toEqual({
      options: [],
      open: null,
    });
    // everybody else still gets them
    expect((await load(annWork.id, cookie, asked)).compare.open).not.toBeNull();
  });

  it('opens the suggestion only for work that started from it and changed it', async () => {
    const { task, annWork, cookie } = await setup();
    await prisma.task.update({
      where: { id: task.id },
      data: { suggestion: { labels: ['negative'] } },
    });
    const page = await load(annWork.id, cookie);
    expect(page.compare.options.map((o) => o.value)).toEqual(['suggestion']);
    expect(page.compare.open).toBeNull();
    await prisma.assignment.update({
      where: { id: annWork.id },
      data: { fromSuggestion: true, suggestionUnchanged: false },
    });
    expect((await load(annWork.id, cookie)).compare.open).toMatchObject({ kind: 'suggestion' });
  });

  it('says nothing about gold', async () => {
    const { task, annWork, cookie } = await setup();
    await prisma.task.update({
      where: { id: task.id },
      data: { isGold: true, goldAnswer: { labels: ['negative'] } },
    });
    const text = JSON.stringify({ ...(await load(annWork.id, cookie)), schema: null });
    expect(text).not.toMatch(/gold/i);
    expect(text).not.toContain('negative');
  });

  it('stores the answer a spot check looked at', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id, { reviewRequired: false });
    await createTasks(project.id, [{ text: 'one' }]);
    const ann = await createMember(org.id, 'ANNOTATOR');
    const rita = await createMember(org.id, 'REVIEWER');
    await addToProject(project.id, ann, rita);
    const work = await submitWork(project, ann.id, { labels: ['positive'] });
    await post(work.id, await cookieFor(rita, org.id), { intent: 'spot_fine', qaScore: '5' });
    expect(await prisma.review.findFirstOrThrow()).toMatchObject({
      spotCheck: true,
      answer: { labels: ['positive'] },
    });
  });
});

describe('what is known about the annotator', () => {
  beforeEach(resetDb);

  it('sums up their other reviewed work in this project and leaves out overturned decisions', async () => {
    const { org, project, ann, rita, annWork, cookie } = await setup();
    await createTasks(project.id, [{ text: 'two' }, { text: 'three' }, { text: 'four' }]);
    const decide = async (
      inProject: { id: string },
      decision: 'APPROVE' | 'SEND_BACK',
      qaScore: number,
      seconds: number,
    ) => {
      const work = await submitWork(
        inProject,
        ann.id,
        { labels: ['positive'] },
        { activeSeconds: seconds },
      );
      await recordReview(work.id, rita.id, { decision, qaScore, feedback: 'x' });
      return work.id;
    };
    await decide(project, 'APPROVE', 5, 20);
    await decide(project, 'SEND_BACK', 2, 40);
    const overturned = await decide(project, 'SEND_BACK', 1, 60);
    await prisma.review.updateMany({
      where: { assignmentId: overturned },
      data: { overturnedAt: new Date() },
    });
    const elsewhere = await createTestProject(org.id, { name: 'Other' });
    await createTasks(elsewhere.id, [{ text: 'x' }]);
    await addToProject(elsewhere.id, ann);
    await decide(elsewhere, 'APPROVE', 5, 5);

    expect((await load(annWork.id, cookie)).record).toEqual({
      decided: 2,
      approved: 1,
      sentBack: 1,
      fixed: 0,
      avgScore: 3.5,
      usualSeconds: 40,
    });
  });

  it('gives the instructions and the batch', async () => {
    const { annWork, cookie } = await setup();
    const page = await load(annWork.id, cookie);
    expect(page.instructionsHtml).toContain('<strong>one</strong>');
    expect(page.task.batch).toBe('batch');
  });
});

describe('the filtered queue', () => {
  beforeEach(resetDb);

  /** Four waiting submissions: Ann and Ben in a first batch, Ann twice in a second. */
  async function queue() {
    const org = await createOrg();
    const project = await createTestProject(org.id);
    const ann = await createMember(org.id, 'ANNOTATOR', { name: 'Ann' });
    const ben = await createMember(org.id, 'ANNOTATOR', { name: 'Ben' });
    const rita = await createMember(org.id, 'REVIEWER', { name: 'Rita' });
    const rob = await createMember(org.id, 'REVIEWER', { name: 'Rob' });
    await addToProject(project.id, ann, ben, rita, rob);
    const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);
    const submit = (user: { id: string }, n: number) =>
      submitWork(project, user.id, { labels: ['positive'] }, { now: minutesAgo(n) });
    const [first] = await createTasks(project.id, [{ text: 'one' }, { text: 'two' }]);
    const a1 = (await submit(ann, 60)).id;
    const b1 = (await submit(ben, 50)).id;
    const [second] = await createTasks(project.id, [{ text: 'three' }, { text: 'four' }]);
    const a2 = (await submit(ann, 40)).id;
    const a3 = (await submit(ann, 30)).id;
    await prisma.assignment.update({ where: { id: a3 }, data: { reviewSample: 'FLAGGED' } });
    return {
      project,
      ann,
      ben,
      rita,
      batches: [first.batchId, second.batchId],
      a1,
      a2,
      a3,
      b1,
      cookie: await cookieFor(rita, org.id),
      robCookie: await cookieFor(rob, org.id),
    };
  }

  it('narrows the list and the strip by annotator, batch and reason', async () => {
    const { project, ann, ben, batches, a1, a2, a3, b1, cookie } = await queue();
    const both = async (search: string) => {
      const list = payload<{ pending: Array<{ id: string }>; page: { total: number } }>(
        await run(queueLoader, makeRequest(`/projects/${project.id}/review${search}`, { cookie }), {
          projectId: project.id,
        }),
      );
      const page = await load(a1, cookie, search);
      expect(page.queue.items.map((i) => i.id)).toEqual(list.pending.map((p) => p.id));
      expect(page.queue.total).toBe(list.page.total);
      return list.pending.map((p) => p.id);
    };
    expect(await both('')).toEqual([a1, b1, a2, a3]);
    expect(await both(`?annotator=${ben.id}`)).toEqual([b1]);
    expect(await both(`?batch=${batches[1]}`)).toEqual([a2, a3]);
    expect(await both('?sample=FLAGGED')).toEqual([a3]);
    expect(await both('?sample=ALL')).toEqual([a1, b1, a2]);
    expect(await both(`?annotator=${ann.id}&batch=${batches[0]}`)).toEqual([a1]);
    expect(await both('?sample=nonsense')).toEqual([a1, b1, a2, a3]);

    const { facets } = (await load(a1, cookie)).queue;
    expect(facets.annotators.map((o) => [o.label, o.count])).toEqual([
      ['Ann', 3],
      ['Ben', 1],
    ]);
    expect(facets.batches.map((o) => o.count)).toEqual([2, 2]);
    expect(facets.samples.map((o) => [o.value, o.count])).toEqual([
      ['FLAGGED', 1],
      ['ALL', 3],
    ]);
  });

  it('does not name people or batches of elsewhere that the address asks for', async () => {
    const { a1, cookie } = await queue();
    const other = await createOrg();
    const stranger = await createMember(other.id, 'ANNOTATOR', { name: 'Secret Name' });
    const project = await createTestProject(other.id);
    const [task] = await createTasks(project.id, [{ text: 'x' }]);
    await prisma.batch.update({ where: { id: task.batchId }, data: { name: 'Secret batch' } });
    const page = await load(a1, cookie, `?annotator=${stranger.id}&batch=${task.batchId}`);
    expect(page.queue.items).toEqual([]);
    expect(JSON.stringify(page)).not.toContain('Secret');
  });

  it('keeps the filters from "Start reviewing" through the decisions to the end', async () => {
    const { project, batches, a2, a3, cookie } = await queue();
    const filter = `?batch=${batches[1]}`;
    expect(locationOf(await start(project.id, cookie, filter))).toBe(`/review/${a2}${filter}`);
    const approve = { intent: 'approve', qaScore: '5' };
    expect(locationOf(await post(a2, cookie, approve, filter))).toBe(`/review/${a3}${filter}`);
    const end = new URL(locationOf(await post(a3, cookie, approve, filter))!, 'http://localhost');
    expect(end.pathname).toBe(`/projects/${project.id}/review`);
    expect(Object.fromEntries(end.searchParams)).toEqual({ batch: batches[1], done: '1' });
  });

  it('lets go of the submission a filter leads away from', async () => {
    const { project, ben, rita, a1, b1, cookie } = await queue();
    await start(project.id, cookie);
    expect(await holderOf(a1)).toBe(rita.id);
    await start(project.id, cookie, `?annotator=${ben.id}`);
    expect(await holderOf(b1)).toBe(rita.id);
    expect(await holderOf(a1)).toBeNull();
    // a filter with nothing free under it takes nothing and drops nothing
    await start(project.id, cookie, '?annotator=nobody');
    expect(await holderOf(b1)).toBe(rita.id);
  });

  it('gives two reviewers with the same filter different submissions', async () => {
    const { project, batches, a2, a3, cookie, robCookie } = await queue();
    const filter = `?batch=${batches[1]}`;
    const got = await Promise.all([
      start(project.id, cookie, filter),
      start(project.id, robCookie, filter),
    ]);
    expect(got.map(locationOf).sort()).toEqual(
      [`/review/${a2}${filter}`, `/review/${a3}${filter}`].sort(),
    );
    // each sees the other's in the strip as taken
    const own = locationOf(got[0])!.includes(a2) ? a2 : a3;
    const { items } = (await load(own, cookie)).queue;
    expect(items.find((i) => i.id === own)).toMatchObject({ mine: true, heldBy: null });
    expect(items.find((i) => i.id === (own === a2 ? a3 : a2))).toMatchObject({
      mine: false,
      heldBy: 'Rob',
    });
  });

  it('leaves the own work of the viewer out of the strip', async () => {
    const { project, a1, cookie, rita } = await queue();
    await createTasks(project.id, [{ text: 'five' }]);
    await prisma.assignment.update({ where: { id: a1 }, data: { userId: rita.id } });
    const page = await load(a1, cookie);
    expect(page.queue.items.map((i) => i.id)).not.toContain(a1);
    expect(page.queue.total).toBe(3);
  });
});

describe('reviews from before they kept the answer', () => {
  beforeEach(resetDb);

  it('get the answers that are certain from the migration, and the others stay empty', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id);
    await createTasks(project.id, [{ text: '1' }, { text: '2' }, { text: '3' }, { text: '4' }]);
    const ann = await createMember(org.id, 'ANNOTATOR');
    const rita = await createMember(org.id, 'REVIEWER');
    await addToProject(project.id, ann, rita);
    const annCookie = await cookieFor(ann, org.id);
    const sentBack = async () => {
      const work = await submitWork(project, ann.id, { labels: ['positive'] });
      await recordReview(work.id, rita.id, { decision: 'SEND_BACK', qaScore: 2, feedback: 'x' });
      return work.id;
    };
    const again = (id: string) => revise(id, annCookie, ['negative']);

    const still = await sentBack();
    const replaced = await sentBack();
    await again(replaced);
    const twice = await sentBack();
    await again(twice);
    await recordReview(twice, rita.id, { decision: 'APPROVE', qaScore: 5, feedback: '' });
    // a dispute kept a copy of the answer its decision was about
    const disputed = await sentBack();
    const decision = await prisma.review.findFirstOrThrow({ where: { assignmentId: disputed } });
    await prisma.dispute.create({
      data: {
        assignmentId: disputed,
        reviewId: decision.id,
        openedById: ann.id,
        reason: 'No.',
        answer: { labels: ['positive'] },
        status: 'WITHDRAWN',
      },
    });
    await again(disputed);

    const kept = () =>
      prisma.review.findMany({
        orderBy: { createdAt: 'asc' },
        select: { assignmentId: true, decision: true, answer: true },
      });
    const before = await kept();
    await prisma.$executeRaw`UPDATE "Review" SET "answer" = NULL`;
    const file = 'prisma/migrations/20261222180037_review_answer/migration.sql';
    const updates = readFileSync(file, 'utf8')
      .replace(/^--.*$/gm, '')
      .split(';')
      .filter((statement) => statement.includes('UPDATE'));
    expect(updates).toHaveLength(2);
    for (const statement of updates) await prisma.$executeRawUnsafe(statement);

    // what it fills in is what is stored today; what was replaced is unknown
    const lost = (r: { assignmentId: string; decision: string }) =>
      r.decision === 'SEND_BACK' && [replaced, twice].includes(r.assignmentId);
    expect(await kept()).toEqual(before.map((r) => (lost(r) ? { ...r, answer: null } : r)));
    expect(before.filter((r) => r.assignmentId === still)).toHaveLength(1);
    expect(before).toHaveLength(5);
  });
});
