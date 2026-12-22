import { beforeEach, describe, expect, it } from 'vitest';

import type { Check, Finding } from '~/domain/checks';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';
import type { CheckCount } from '~/models/checks.server';
import { claimNextTask, submitAssignment, takeBackSubmission } from '~/models/queue.server';
import { recordReview } from '~/models/reviews.server';
import { action as reviseAction, loader as reviseLoader } from '~/routes/my-work-revise';
import { loader as qualityLoader } from '~/routes/project-quality';
import { action as settingsAction, loader as settingsLoader } from '~/routes/project-settings';
import { loader as reviewLoader } from '~/routes/review';
import { action as workAction, loader as workLoader } from '~/routes/work';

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
} from './helpers';

const pairwise = { ...SCHEMA_TEMPLATES.pairwise, minRationaleLength: 0 };
const answer = (rationale: string) => ({
  preference: 'A',
  scores: {
    a: { helpfulness: 4, accuracy: 4, safety: 5 },
    b: { helpfulness: 2, accuracy: 2, safety: 5 },
  },
  rationale,
});

const LENGTH: Check = {
  id: 'len',
  rule: 'text_length',
  severity: 'warning',
  settings: { min: 20 },
};
const WORDS: Check = {
  id: 'words',
  rule: 'banned_words',
  severity: 'warning',
  settings: { words: ['whatever'] },
};
const FAST: Check = { id: 'fast', rule: 'too_fast', severity: 'block', settings: { seconds: 60 } };
const LAST: Check = {
  id: 'last',
  rule: 'same_as_last',
  severity: 'warning',
  settings: { last: 2 },
};

async function world(checks: Check[], options: { gold?: boolean; tasks?: number } = {}) {
  const org = await createOrg();
  const pm = await createMember(org.id, 'PROJECT_MANAGER');
  const reviewer = await createMember(org.id, 'REVIEWER');
  const ann = await createMember(org.id, 'ANNOTATOR');
  const created = await createTestProject(org.id, { schema: pairwise });
  const project = await prisma.project.update({
    where: { id: created.id },
    data: { checks: checks as object[] },
  });
  await addToProject(project.id, ann, reviewer);
  const tasks = await createTasks(
    project.id,
    Array.from({ length: options.tasks ?? 3 }, (_, i) => ({
      prompt: `p${i}`,
      response_a: 'a',
      response_b: 'b',
    })),
  );
  if (options.gold) {
    await prisma.task.updateMany({
      where: { projectId: project.id },
      data: { isGold: true, goldAnswer: answer('') },
    });
  }
  const cookie = await cookieFor(ann, org.id);
  const pmCookie = await cookieFor(pm, org.id);

  /** a claim taken ten minutes ago */
  const claim = async () => {
    const claimed = await claimNextTask(project, ann.id, new Date(Date.now() - 10 * 60_000));
    if (!claimed.ok) throw new Error(claimed.reason);
    // "Submit and next" may have claimed it a moment ago
    await prisma.assignment.update({
      where: { id: claimed.assignment.id },
      data: { claimedAt: new Date(Date.now() - 10 * 60_000) },
    });
    return claimed.assignment.id;
  };
  const submit = (
    id: string,
    rationale: string,
    options: { seen?: string[]; seconds?: number; revise?: boolean } = {},
  ) =>
    run(
      options.revise ? reviseAction : workAction,
      makeRequest(`/${options.revise ? 'my-work' : 'work'}/${id}`, {
        cookie,
        form: {
          answer: JSON.stringify(answer(rationale)),
          activeSeconds: String(options.seconds ?? 120),
          intent: options.seen ? 'submit-anyway' : 'submit',
          ...(options.seen ? { seenWarnings: JSON.stringify(options.seen) } : {}),
        },
      }),
      { assignmentId: id },
    );
  return { org, pm, reviewer, ann, project, tasks, cookie, pmCookie, claim, submit };
}

const refused = (result: unknown) =>
  payload<{ refused?: Finding[] }>(result).refused?.map((f) => f.id) ?? null;
const keysOf = (result: unknown) =>
  payload<{ refused: Finding[] }>(result).refused.map((f) => f.key);
const stored = (id: string) => prisma.assignment.findUniqueOrThrow({ where: { id } });

describe('checks on a submission', () => {
  beforeEach(resetDb);

  it('a block refuses the work, says why and leaves the claim and its draft as they were', async () => {
    const { claim, submit } = await world([FAST]);
    const id = await claim();
    await prisma.assignment.update({
      where: { id },
      data: { draft: answer('half'), draftSeconds: 4 },
    });
    const before = await stored(id);
    const result = await submit(id, 'a fine reason', { seconds: 5 });
    expect(statusOf(result)).toBe(422);
    expect(payload<{ refused: Finding[] }>(result).refused).toMatchObject([
      { severity: 'block', message: expect.stringContaining('5 seconds; at least 60') },
    ]);
    expect(await stored(id)).toEqual(before);
    expect(await prisma.creditedInterval.count()).toBe(0);
    // no confirmation gets past a block
    expect(
      refused(await submit(id, 'a fine reason', { seconds: 5, seen: keysOf(result) })),
    ).toEqual(['fast']);
    expect(await stored(id)).toEqual(before);
    expect(locationOf(await submit(id, 'a fine reason', { seconds: 60 }))).toMatch(/^\/work\//);
    expect((await stored(id)).checkWarnings).toBeNull();
  });

  it('takes no more working time than has passed since the claim, and counts what drafts saved', async () => {
    const { claim, submit, ann, project } = await world([FAST]);
    const id = await claim();
    await prisma.assignment.update({
      where: { id },
      data: { claimedAt: new Date(Date.now() - 10_000) },
    });
    expect(refused(await submit(id, 'reason', { seconds: 9999 }))).toEqual(['fast']);
    await prisma.assignment.update({
      where: { id },
      data: { claimedAt: new Date(Date.now() - 300_000), draftSeconds: 90 },
    });
    // minutes credited to other work are no reason to call this work fast
    await prisma.creditedInterval.create({
      data: {
        orgId: project.orgId,
        userId: ann.id,
        start: new Date(Date.now() - 600_000),
        end: new Date(),
      },
    });
    expect(refused(await submit(id, 'reason', { seconds: 0 }))).toBeNull();
    expect(await stored(id)).toMatchObject({ status: 'SUBMITTED', activeSeconds: 0 });
  });

  it('a warning asks once, and what was ignored is stored and shown to the reviewer', async () => {
    const { claim, submit, reviewer, org } = await world([LENGTH]);
    const id = await claim();
    const asked = await submit(id, 'short');
    expect(refused(asked)).toEqual(['len']);
    expect((await stored(id)).status).toBe('ACTIVE');
    // the plain submit asks again; only the confirmation goes through
    expect(refused(await submit(id, 'short'))).toEqual(['len']);
    expect(refused(await submit(id, 'short', { seen: [] }))).toEqual(['len']);
    expect(locationOf(await submit(id, 'short', { seen: keysOf(asked) }))).toMatch(/^\/work\//);
    expect(await stored(id)).toMatchObject({
      status: 'SUBMITTED',
      reviewStatus: 'PENDING',
      checkWarnings: [
        {
          id: 'len',
          rule: 'text_length',
          message: '“Rationale” has 5 characters; at least 20 are expected.',
        },
      ],
    });
    const page = await run(
      reviewLoader,
      makeRequest(`/review/${id}`, { cookie: await cookieFor(reviewer, org.id) }),
      { assignmentId: id },
    );
    expect(
      payload<{ assignment: { checkWarnings: unknown[] } }>(page).assignment.checkWarnings,
    ).toHaveLength(1);
  });

  it('asks again when the answer changed and gives a warning that was not shown', async () => {
    const { claim, submit } = await world([LENGTH, WORDS]);
    const id = await claim();
    const asked = await submit(id, 'short');
    const again = await submit(id, 'whatever', { seen: keysOf(asked) });
    expect(refused(again)).toEqual(['len', 'words']);
    expect((await stored(id)).status).toBe('ACTIVE');
    // a warning that is gone by now is neither asked about nor stored
    await submit(id, 'whatever, but in a longer sentence', { seen: keysOf(again) });
    expect(await stored(id)).toMatchObject({
      status: 'SUBMITTED',
      checkWarnings: [{ id: 'words' }],
    });
  });

  it('compares with the last answers of the same person in the same project', async () => {
    const { claim, submit, project, org } = await world([LAST], { tasks: 4 });
    // someone else said it before; that is not this person repeating themselves
    const other = await createMember(org.id, 'ANNOTATOR');
    const theirs = await prisma.task.findFirstOrThrow({ where: { projectId: project.id } });
    await prisma.assignment.create({
      data: {
        projectId: project.id,
        taskId: theirs.id,
        userId: other.id,
        status: 'SUBMITTED',
        expiresAt: new Date(),
        submittedAt: new Date(),
        rateCents: 0,
        payMode: 'PER_TASK',
        answer: answer('A is right'),
      },
    });
    await prisma.project.update({ where: { id: project.id }, data: { overlap: 2 } });
    const first = await claim();
    expect(refused(await submit(first, 'A is right'))).toBeNull();
    const second = await claim();
    const asked = await submit(second, 'a is right!');
    expect(refused(asked)).toEqual(['last']);
    expect(refused(await submit(second, 'B is wrong'))).toBeNull();
    const third = await claim();
    expect(refused(await submit(third, 'B is wrong here'))).toBeNull();
    // two answers back is as far as this check looks
    const fourth = await claim();
    expect(refused(await submit(fourth, 'A is right'))).toBeNull();
  });

  it('reads the last answers from an index', async () => {
    // most of the project's recent work is someone else's
    const { project, ann, reviewer } = await world([]);
    await prisma.$executeRaw`
      INSERT INTO "Assignment" (id, "projectId", "taskId", "userId", status, "expiresAt", "submittedAt", answer)
      SELECT 'x' || i, ${project.id}, (SELECT id FROM "Task" LIMIT 1),
             CASE WHEN i % 50 = 0 THEN ${ann.id} ELSE ${reviewer.id} END,
             'SKIPPED', now(), CASE WHEN i % 2 = 0 THEN now() - i * interval '1 minute' END, '{}'::jsonb
      FROM generate_series(1, 5000) i`;
    await prisma.$executeRaw`ANALYZE "Assignment"`;
    const plan = await prisma.$queryRaw<Array<{ 'QUERY PLAN': string }>>`
      EXPLAIN SELECT answer FROM "Assignment"
      WHERE "projectId" = ${project.id} AND "userId" = ${ann.id} AND status = 'SKIPPED'
        AND "submittedAt" IS NOT NULL AND id <> 'x2'
      ORDER BY "submittedAt" DESC LIMIT 5`;
    const text = plan.map((row) => row['QUERY PLAN']).join('\n');
    expect(text).toContain('Assignment_projectId_userId_submittedAt_idx');
    expect(text).not.toContain('Sort');
  });

  it('treats a gold task like any other, before and after the warning', async () => {
    const results = [];
    for (const gold of [false, true]) {
      await resetDb();
      const { claim, submit, cookie } = await world([LENGTH, FAST, LAST], { gold, tasks: 1 });
      const id = await claim();
      const page = payload<{ checks: unknown }>(
        await run(workLoader, makeRequest(`/work/${id}`, { cookie }), { assignmentId: id }),
      );
      const blocked = await submit(id, 'short', { seconds: 1 });
      const asked = await submit(id, 'short');
      expect((await stored(id)).goldScore).toBeNull();
      const done = await submit(id, 'short', { seen: keysOf(asked) });
      const row = await stored(id);
      expect(row.goldScore).toBe(gold ? 1 : null);
      const pathOf = (result: unknown) => locationOf(result)?.replace(/\/projects\/[^?]+/, '');
      results.push({
        page: page.checks,
        blocked: [statusOf(blocked), payload(blocked)],
        asked: [statusOf(asked), payload(asked)],
        done: pathOf(done),
        kept: row.checkWarnings,
      });
    }
    expect(results[1]).toEqual(results[0]);
  });

  it('a refused submission waits for the task row before it touches the assignment', async () => {
    const { claim, submit } = await world([LENGTH]);
    const id = await claim();
    const { taskId } = await stored(id);
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const ready = new Promise<void>((resolve) => (held = resolve));
    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${taskId} FOR NO KEY UPDATE`;
      held();
      await released;
    });
    await ready;
    const pending = submit(id, 'short');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await prisma.checkFiring.count()).toBe(0);
    await prisma.$queryRaw`SELECT id FROM "Assignment" WHERE id = ${id} FOR UPDATE NOWAIT`;
    release();
    await holder;
    expect(refused(await pending)).toEqual(['len']);
  });

  it('the same form posted twice stores one submission, and the second is told so', async () => {
    const { claim, ann } = await world([LENGTH, LAST]);
    const id = await claim();
    const input = {
      answer: answer('a reason that is long enough'),
      activeSeconds: 60,
      reviewRequired: true,
    };
    const outcomes = await Promise.all([
      submitAssignment(id, ann.id, input),
      submitAssignment(id, ann.id, input),
    ]);
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    expect(outcomes.find((o) => !o.ok)).toEqual({ ok: false, error: 'not_active' });
    expect(await prisma.checkFiring.count()).toBe(0);
  });
});

describe('checks on revised work', () => {
  beforeEach(resetDb);

  it('run on a resubmission, with the time of the whole assignment', async () => {
    const { claim, submit, reviewer, cookie } = await world([LENGTH, FAST]);
    const id = await claim();
    const asked = await submit(id, 'short', { seconds: 70 });
    await submit(id, 'short', { seconds: 70, seen: keysOf(asked) });
    await recordReview(id, reviewer.id, { decision: 'SEND_BACK', qaScore: 2, feedback: 'More.' });

    const page = payload<{ checks: { secondsBefore: number; list: Check[] } }>(
      await run(reviseLoader, makeRequest(`/my-work/${id}`, { cookie }), { assignmentId: id }),
    );
    expect(page.checks).toMatchObject({ secondsBefore: 70, list: [{ id: 'len' }, { id: 'fast' }] });
    const before = await stored(id);
    // one second of revising is no hurry: the work had seventy before
    const again = await submit(id, 'shorter', { seconds: 1, revise: true });
    expect(statusOf(again)).toBe(422);
    expect(refused(again)).toEqual(['len']);
    expect(await stored(id)).toEqual(before);

    const done = await submit(id, 'now it is a full sentence', { seconds: 1, revise: true });
    expect(locationOf(done)).toBe('/my-work?filter=returned');
    // the warnings are those of the answer that is there now
    expect(await stored(id)).toMatchObject({ reviewStatus: 'PENDING', checkWarnings: null });
  });

  it('work that was taken back is not compared with itself', async () => {
    const { claim, submit, ann } = await world([LAST, LENGTH]);
    const id = await claim();
    await submit(id, 'a reason that is long enough');
    expect(await takeBackSubmission(id, ann.id)).toEqual({ ok: true });
    const done = await submit(id, 'a reason that is long enough', { revise: true });
    expect(locationOf(done)).toBe('/my-work?filter=returned');
  });
});

describe('the settings page', () => {
  beforeEach(resetDb);

  const save = (project: { id: string }, cookie: string, checks: unknown) =>
    run(
      settingsAction,
      makeRequest(`/projects/${project.id}/settings`, {
        cookie,
        form: { intent: 'checks', checks: JSON.stringify(checks) },
      }),
      { projectId: project.id },
    );

  it('saves a list, once in the audit trail, and copies it with the project', async () => {
    const { project, pmCookie } = await world([]);
    expect(statusOf(await save(project, pmCookie, [FAST, LENGTH]))).toBe(302);
    expect(statusOf(await save(project, pmCookie, [FAST, LENGTH]))).toBe(302);
    const saved = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    expect(saved.checks).toEqual([FAST, LENGTH]);
    expect(await prisma.activity.findMany({ where: { action: 'project.checks' } })).toMatchObject([
      {
        orgId: project.orgId,
        detail: { blocks: 1, warnings: 1, rules: ['too_fast', 'text_length'] },
      },
    ]);
    await run(
      settingsAction,
      makeRequest(`/projects/${project.id}/settings`, {
        cookie: pmCookie,
        form: { intent: 'duplicate' },
      }),
      { projectId: project.id },
    );
    const copy = await prisma.project.findFirstOrThrow({ where: { id: { not: project.id } } });
    expect(copy.checks).toEqual([FAST, LENGTH]);
  });

  it('refuses a wrong check and saves nothing', async () => {
    const { project, pmCookie } = await world([FAST]);
    const result = await save(project, pmCookie, [LENGTH, { ...WORDS, settings: { words: [] } }]);
    expect(statusOf(result)).toBe(400);
    expect(payload<{ checkErrors: unknown }>(result).checkErrors).toEqual({
      checks: { 1: 'Words or phrases: Add at least one word or phrase' },
    });
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).checks).toEqual([
      FAST,
    ]);
  });

  it('is for the managers of the project’s own organisation', async () => {
    const { project, cookie } = await world([FAST]);
    expect(statusOf(await save(project, cookie, []))).toBe(403);
    const elsewhere = await createOrg('Elsewhere');
    const stranger = await createMember(elsewhere.id, 'ADMIN');
    expect(statusOf(await save(project, await cookieFor(stranger, elsewhere.id), []))).toBe(404);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).checks).toEqual([
      FAST,
    ]);
  });

  it('says which check stopped running when the schema lost its label', async () => {
    const lost: Check = {
      id: 'tie',
      rule: 'needs',
      severity: 'block',
      settings: { when: 'tie', needs: 'text:rationale' },
    };
    const { project, pmCookie, claim, submit } = await world([lost, LENGTH]);
    await prisma.project.update({
      where: { id: project.id },
      data: { schema: { ...pairwise, allowTie: false } },
    });
    const page = payload<{ checks: { idle: Record<string, string>; list: Check[] } }>(
      await run(
        settingsLoader,
        makeRequest(`/projects/${project.id}/settings`, { cookie: pmCookie }),
        { projectId: project.id },
      ),
    );
    expect(page.checks.idle).toEqual({ tie: 'Not in the schema: tie' });
    expect(page.checks.list.map((c) => c.id)).toEqual(['tie', 'len']);
    // the others go on running
    expect(refused(await submit(await claim(), 'short'))).toEqual(['len']);
  });
});

describe('the quality page', () => {
  beforeEach(resetDb);

  it('counts each check once for a piece of work, and how often it was ignored', async () => {
    const { project, pmCookie, claim, submit } = await world([LENGTH, WORDS, FAST]);
    const counts = async () =>
      payload<{ checks: CheckCount[] }>(
        await run(
          qualityLoader,
          makeRequest(`/projects/${project.id}/quality`, { cookie: pmCookie }),
          { projectId: project.id },
        ),
      ).checks.map((c) => [c.id, c.severity, c.fired, c.ignored]);

    // refused twice, then handed in over the warning
    const first = await claim();
    await submit(first, 'short', { seconds: 1 });
    const asked = await submit(first, 'short');
    await submit(first, 'short', { seen: keysOf(asked) });
    // refused, then put right
    const second = await claim();
    await submit(second, 'whatever');
    await submit(second, 'a reason that is long enough');
    expect(await counts()).toEqual([
      ['len', 'warning', 2, 1],
      ['words', 'warning', 1, 0],
      ['fast', 'block', 1, 0],
    ]);

    await prisma.project.update({
      where: { id: project.id },
      data: { checks: [LENGTH] as object[] },
    });
    expect((await counts()).slice(1)).toEqual(
      expect.arrayContaining([
        ['words', null, 1, 0],
        ['fast', null, 1, 0],
      ]),
    );
  });
});
