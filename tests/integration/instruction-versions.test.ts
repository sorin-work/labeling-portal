import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { Role } from '@prisma/client';

import { loader as dashboardLoader } from '~/routes/dashboard';
import { loader as downloadLoader } from '~/routes/project-download';
import { action as readAction, loader as readLoader } from '~/routes/project-instructions';
import { loader as membersLoader } from '~/routes/project-members';
import { loader as overviewLoader } from '~/routes/project-overview';
import { loader as qualityLoader } from '~/routes/project-quality';
import { action as settingsAction } from '~/routes/project-settings';
import { action as newProjectAction } from '~/routes/project-new';
import { action as claimAction } from '~/routes/project-work';
import { loader as reviewLoader } from '~/routes/review';
import { loader as reviseLoader } from '~/routes/my-work-revise';
import { loader as workLoader } from '~/routes/work';
import {
  confirmInstructions,
  stopAskingToConfirm,
  type VersionQuality,
} from '~/models/instructions.server';
import {
  claimNextTask,
  countAvailable,
  resubmitAssignment,
  submitAssignment,
  takeBackSubmission,
} from '~/models/queue.server';
import { recordReview } from '~/models/reviews.server';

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

const ANSWER = { labels: ['positive'] };
const FIRST = 'Pick a label.\n\nIrony is neutral.';
const SECOND = 'Pick a label.\n\nIrony is negative.';

/** A project whose version 1 exists, as after the migration, with a manager and an annotator. */
async function setup(tasks = 5) {
  const org = await createOrg();
  const project = await createTestProject(org.id, { instructions: FIRST });
  await prisma.instructionVersion.create({
    data: { projectId: project.id, number: 1, text: FIRST },
  });
  await createTasks(
    project.id,
    Array.from({ length: tasks }, (_, i) => ({ text: `text ${i}` })),
  );
  const pm = await createMember(org.id, 'PROJECT_MANAGER', { name: 'Pat' });
  const ann = await createMember(org.id, 'ANNOTATOR');
  await addToProject(project.id, ann);
  const pmCookie = await cookieFor(pm, org.id);
  const cookie = await cookieFor(ann, org.id);
  const params = { projectId: project.id };
  const save = (instructions: string, more: Record<string, string> = {}) =>
    run(
      settingsAction,
      makeRequest(`/projects/${project.id}/settings`, {
        cookie: pmCookie,
        form: {
          name: project.name,
          schema: JSON.stringify(project.schema),
          reviewRequired: 'on',
          goldFeedback: 'on',
          instructions,
          ...more,
        },
      }),
      params,
    );
  const ask = (instructions: string) => save(instructions, { instructionsConfirm: 'on' });
  const claim = () => claimNextTask(project, ann.id);
  const submit = (id: string) =>
    submitAssignment(id, ann.id, { answer: ANSWER, activeSeconds: 1, reviewRequired: true });
  // a form sends the line ends of a browser, so the saved text has them
  const versions = async () => {
    const rows = await prisma.instructionVersion.findMany({
      where: { projectId: project.id },
      orderBy: { number: 'asc' },
    });
    return rows.map((row) => ({ ...row, text: row.text.replaceAll('\r\n', '\n') }));
  };
  const confirm = (number: number | string, query = '', as = cookie) =>
    run(
      readAction,
      makeRequest(`/projects/${project.id}/instructions${query}`, {
        cookie: as,
        form: { intent: 'confirm', version: String(number) },
      }),
      params,
    );
  const member = async (role: Role) => {
    const user = await createMember(org.id, role);
    await addToProject(project.id, user);
    return { user, cookie: await cookieFor(user, org.id) };
  };
  return {
    org,
    project,
    pm,
    ann,
    pmCookie,
    cookie,
    params,
    save,
    ask,
    claim,
    submit,
    versions,
    confirm,
    member,
  };
}

async function claimed(claim: ReturnType<typeof claimNextTask>) {
  const result = await claim;
  if (!result.ok) throw new Error(`nothing to claim: ${result.reason}`);
  return result.assignment;
}

beforeEach(resetDb);

describe('a version per change', () => {
  it('is made by a save that changes the text, with the note, the author and the time', async () => {
    const { save, versions, pm } = await setup();
    await save(FIRST, { instructionsNote: 'nothing changed', instructionsConfirm: 'on' });
    // the form sends the line ends of a browser
    await save(FIRST.replaceAll('\n', '\r\n'));
    expect(await versions()).toHaveLength(1);
    await save(SECOND, { instructionsNote: ' Irony is\nnegative now ' });
    expect(await versions()).toMatchObject([
      { number: 1, text: FIRST },
      {
        number: 2,
        text: SECOND,
        note: 'Irony is negative now',
        mustConfirm: false,
        createdById: pm.id,
      },
    ]);
  });

  it('starts at 1 for a new project and for a copy', async () => {
    const { org, project, pmCookie, params, ask } = await setup();
    await ask(SECOND);
    await run(
      settingsAction,
      makeRequest(`/projects/${project.id}/settings`, {
        cookie: pmCookie,
        form: { intent: 'duplicate' },
      }),
      params,
    );
    await run(
      newProjectAction,
      makeRequest('/projects/new', {
        cookie: pmCookie,
        form: { name: 'New', schema: JSON.stringify(project.schema), instructions: 'Hello' },
      }),
    );
    const others = await prisma.instructionVersion.findMany({
      where: { project: { orgId: org.id }, NOT: { projectId: project.id } },
      orderBy: { text: 'asc' },
    });
    // a copy asks nobody to confirm what its people have never seen change
    expect(others).toMatchObject([
      { number: 1, text: 'Hello', mustConfirm: false },
      { number: 1, text: SECOND.replaceAll('\n', '\r\n'), mustConfirm: false },
    ]);
  });

  it('is made up for a project that has none, from the text before the save', async () => {
    const { save, versions } = await setup();
    await prisma.instructionVersion.deleteMany();
    await save(SECOND);
    expect(await versions()).toMatchObject([
      { number: 1, text: FIRST, createdById: null },
      { number: 2, text: SECOND },
    ]);
  });

  it('is given to every project by the migration, dated when the text last changed', async () => {
    const { project, org } = await setup();
    const changed = new Date('2026-02-03T04:05:06Z');
    await prisma.instructionVersion.deleteMany();
    await prisma.project.update({
      where: { id: project.id },
      data: { instructionsUpdatedAt: changed },
    });
    const silent = await createTestProject(org.id, { name: 'No instructions' });
    const sql = readFileSync(
      join(process.cwd(), 'prisma/migrations/20261222200047_instruction_versions/migration.sql'),
      'utf8',
    );
    await prisma.$executeRawUnsafe(sql.slice(sql.indexOf('INSERT INTO')));
    const rows = await prisma.instructionVersion.findMany({ orderBy: { text: 'desc' } });
    expect(rows).toMatchObject([
      { projectId: project.id, number: 1, text: FIRST, createdById: null, createdAt: changed },
      {
        projectId: silent.id,
        number: 1,
        text: '',
        mustConfirm: false,
        createdAt: silent.createdAt,
      },
    ]);
  });

  it('gets a number of its own when two managers save at once', async () => {
    const { save, versions } = await setup();
    await Promise.all([save('one'), save('two'), save('three')]);
    expect((await versions()).map((v) => v.number)).toEqual([1, 2, 3, 4]);
    const project = await prisma.project.findFirstOrThrow();
    expect((await versions()).at(-1)?.text).toBe(project.instructions);
  });
});

describe('the wait for a confirmation', () => {
  it('stops nobody when the manager did not ask', async () => {
    const { save, claim } = await setup();
    await save(SECOND);
    expect((await claim()).ok).toBe(true);
  });

  it('is enforced by the claim itself, also for a project read before the save', async () => {
    const { ask, claim, project, ann, confirm } = await setup();
    await ask(SECOND);
    // `project` is the row from before: the claim looks for itself
    expect(await claim()).toEqual({ ok: false, reason: 'instructions' });
    expect(await prisma.assignment.count()).toBe(0);
    expect((await countAvailable([project.id], ann.id)).get(project.id)).toBe(0);
    await confirm(2);
    expect((await countAvailable([project.id], ann.id)).get(project.id)).toBe(5);
    expect(await claimed(claim())).toMatchObject({ instructionsAtClaim: 2 });
  });

  it('sends the annotator to the text, and says why on the dashboard and the overview', async () => {
    const { ask, project, cookie, params } = await setup();
    await ask(SECOND);
    const refused = await run(
      claimAction,
      makeRequest(`/projects/${project.id}/work`, { cookie, form: {} }),
      params,
    );
    expect(locationOf(refused)).toBe(`/projects/${project.id}/instructions`);
    const dashboard = payload<{ projects: Array<{ available: number; readFirst: boolean }> }>(
      await run(dashboardLoader, makeRequest('/', { cookie })),
    );
    expect(dashboard.projects).toMatchObject([{ available: 0, readFirst: true }]);
    const overview = payload<{ mustRead: boolean }>(
      await run(overviewLoader, makeRequest(`/projects/${project.id}`, { cookie }), params),
    );
    expect(overview.mustRead).toBe(true);
  });

  it('leaves a claim they hold, its hand-in and a revision alone', async () => {
    const { ask, claim, submit, project, ann } = await setup();
    const reviewer = await createMember(project.orgId, 'REVIEWER');
    const back = await claimed(claim());
    await submit(back.id);
    await recordReview(back.id, reviewer.id, {
      decision: 'SEND_BACK',
      feedback: 'Again',
      qaScore: null,
    });
    const held = await claimed(claim());
    await ask(SECOND);
    const resumed = await claim();
    expect(resumed).toMatchObject({ ok: true, resumed: true, assignment: { id: held.id } });
    expect((await submit(held.id)).ok).toBe(true);
    expect(
      await resubmitAssignment(back.id, ann.id, { answer: ANSWER, activeSeconds: 1 }),
    ).toMatchObject({ ok: true });
    // and only then the next one waits
    expect(await claim()).toEqual({ ok: false, reason: 'instructions' });
  });

  it('is not lifted by a typo fixed later, and ends with the version that has the change', async () => {
    const { ask, save, claim, confirm } = await setup();
    await ask(SECOND);
    await save(`${SECOND}\nThanks!`);
    expect(await claim()).toEqual({ ok: false, reason: 'instructions' });
    await confirm(1);
    expect(await claim()).toEqual({ ok: false, reason: 'instructions' });
    await confirm(3);
    expect((await claim()).ok).toBe(true);
  });

  it('ends for everybody when a manager stops asking, which is in the audit trail', async () => {
    const { ask, claim, project, pm, params, pmCookie, cookie } = await setup();
    await ask(SECOND);
    const stop = (as: string) =>
      run(
        readAction,
        makeRequest(`/projects/${project.id}/instructions`, {
          cookie: as,
          form: { intent: 'stop-asking' },
        }),
        params,
      );
    expect(statusOf(await stop(cookie))).toBe(403);
    expect(await claim()).toEqual({ ok: false, reason: 'instructions' });
    expect(statusOf(await stop(pmCookie))).toBe(302);
    expect((await claim()).ok).toBe(true);
    expect(await stopAskingToConfirm(project, pm.id)).toBe(false);
    expect(await prisma.activity.count({ where: { action: 'project.instructions_lifted' } })).toBe(
      1,
    );
  });
});

describe('"I have read this"', () => {
  it('counts once when pressed twice, and ends the notices about the text', async () => {
    const { ask, project, ann, pm } = await setup();
    await ask(SECOND);
    const unread = () =>
      prisma.notification.count({ where: { userId: ann.id, readAt: null, projectId: project.id } });
    expect(await unread()).toBe(1);
    const both = await Promise.all([
      confirmInstructions(project.id, ann.id, 2),
      confirmInstructions(project.id, ann.id, 2),
    ]);
    expect(both).toEqual([
      { ok: true, newer: false },
      { ok: true, newer: false },
    ]);
    expect(await prisma.instructionRead.count()).toBe(1);
    expect(await unread()).toBe(0);
    expect(await prisma.instructionRead.count({ where: { userId: pm.id } })).toBe(0);
  });

  it('covers the version that was on the page, not one that came meanwhile', async () => {
    const { ask, confirm, claim } = await setup();
    await ask(SECOND);
    await ask('Something else entirely');
    const result = await confirm(2);
    expect(payload<{ error: string }>(result).error).toContain('changed again');
    expect(await claim()).toEqual({ ok: false, reason: 'instructions' });
  });

  it('refuses versions that do not exist, people who do not label and other organisations', async () => {
    const { ask, confirm, project, params, member } = await setup();
    await ask(SECOND);
    for (const bad of [0, 3, 'x', '1.5']) expect(statusOf(await confirm(bad))).toBe(400);
    const reviewer = await member('REVIEWER');
    expect(statusOf(await confirm(2, '', reviewer.cookie))).toBe(403);
    const other = await createOrg('Other');
    const stranger = await cookieFor(await createMember(other.id, 'ADMIN'), other.id);
    expect(statusOf(await confirm(2, '', stranger))).toBe(404);
    const page = await run(
      readLoader,
      makeRequest(`/projects/${project.id}/instructions`, { cookie: stranger }),
      params,
    );
    expect(statusOf(page)).toBe(404);
    expect(await prisma.instructionRead.count()).toBe(0);
  });

  it('leads back to the work the person came from', async () => {
    const { ask, claim, confirm, project } = await setup();
    const held = await claimed(claim());
    await ask(SECOND);
    expect(locationOf(await confirm(2))).toBe(`/work/${held.id}`);
    await prisma.assignment.updateMany({ data: { status: 'RELEASED' } });
    expect(locationOf(await confirm(2))).toBe(`/projects/${project.id}`);
  });
});

describe('the version of a piece of work', () => {
  it('is kept from the claim, and again from the hand-in when the text changed', async () => {
    const { save, claim, submit, ann } = await setup();
    const first = await claimed(claim());
    expect(first).toMatchObject({ instructionsAtClaim: 1, instructionsAtHandIn: null });
    await save(SECOND);
    await submit(first.id);
    const marks = () =>
      prisma.assignment.findUniqueOrThrow({
        where: { id: first.id },
        select: { instructionsAtClaim: true, instructionsAtHandIn: true },
      });
    expect(await marks()).toEqual({ instructionsAtClaim: 1, instructionsAtHandIn: 2 });
    await takeBackSubmission(first.id, ann.id);
    await save('A third text');
    await resubmitAssignment(first.id, ann.id, { answer: ANSWER, activeSeconds: 1 });
    expect(await marks()).toEqual({ instructionsAtClaim: 1, instructionsAtHandIn: 3 });
  });

  it('stays empty for old rows, whose notice still goes by the dates', async () => {
    const { save, claim, submit, cookie, member } = await setup();
    const old = await claimed(claim());
    await submit(old.id);
    await prisma.assignment.updateMany({
      data: {
        instructionsAtClaim: null,
        instructionsAtHandIn: null,
        submittedAt: new Date(Date.now() - 3600_000),
      },
    });
    const next = await claimed(claim());
    const changed = async () =>
      payload<{ instructionsChanged: boolean }>(
        await run(workLoader, makeRequest(`/work/${next.id}`, { cookie }), {
          assignmentId: next.id,
        }),
      ).instructionsChanged;
    expect(await changed()).toBe(false);
    await save(SECOND);
    expect(await changed()).toBe(true);
    // the page behind the notice still has something to show
    const page = payload<Reading>(
      await run(readLoader, makeRequest(`/projects/${next.projectId}/instructions`, { cookie }), {
        projectId: next.projectId,
      }),
    );
    expect(page).toMatchObject({ known: null, comparison: { from: 1, to: 2 } });
    const reviewer = await member('REVIEWER');
    const review = payload<{ instructionsHtml: string; olderInstructions?: unknown }>(
      await run(reviewLoader, makeRequest(`/review/${old.id}`, { cookie: reviewer.cookie }), {
        assignmentId: old.id,
      }),
    );
    expect(review.instructionsHtml).toContain('Irony');
    expect(review.olderInstructions).toBeUndefined();
    const row = await prisma.assignment.findUniqueOrThrow({ where: { id: old.id } });
    expect(row.instructionsAtClaim).toBeNull();
  });

  it('gives a notice that ends with the confirmation, on the work and the revise page', async () => {
    const { save, claim, submit, cookie, confirm, project } = await setup();
    const reviewer = await createMember(project.orgId, 'REVIEWER');
    const back = await claimed(claim());
    // the text changes while they hold the claim, and the page does not say so
    await save(SECOND);
    await submit(back.id);
    await recordReview(back.id, reviewer.id, {
      decision: 'SEND_BACK',
      feedback: 'Again',
      qaScore: null,
    });
    const held = await claimed(claim());
    const load = async () => {
      const work = await run(workLoader, makeRequest(`/work/${held.id}`, { cookie }), {
        assignmentId: held.id,
      });
      const revise = await run(reviseLoader, makeRequest(`/my-work/${back.id}`, { cookie }), {
        assignmentId: back.id,
      });
      return [
        payload<{ instructionsChanged: boolean }>(work),
        payload<{ instructionsChanged: boolean; whatChanged?: string }>(revise),
      ] as const;
    };
    const [work, revise] = await load();
    expect(work.instructionsChanged).toBe(true);
    expect(revise).toMatchObject({
      instructionsChanged: true,
      whatChanged: `/projects/${project.id}/instructions?for=${back.id}`,
    });
    expect(locationOf(await confirm(2, `?for=${back.id}`))).toBe(`/my-work/${back.id}`);
    for (const page of await load()) expect(page.instructionsChanged).toBe(false);
  });
});

type Reading = {
  current: number;
  known: number | null;
  mustRead: boolean;
  confirmedAt: Date | null;
  comparison: { from: number; to: number; summary: string } | null;
  instructionsHtml: string;
  canConfirm: boolean;
};

describe('the pages', () => {
  it('compares with the version the person knows, and never with someone else’s work', async () => {
    const { save, claim, submit, project, cookie, params, member } = await setup();
    const read = async (as: string, query = '') =>
      payload<Reading>(
        await run(
          readLoader,
          makeRequest(`/projects/${project.id}/instructions${query}`, { cookie: as }),
          params,
        ),
      );
    // a newcomer gets the text, with nothing to compare
    await save(SECOND);
    expect(await read(cookie)).toMatchObject({ current: 2, known: null, comparison: null });
    const work = await claimed(claim());
    await submit(work.id);
    await save('Pick a label.\n\nIrony is <b>positive</b>.');
    await save('Pick a label.\n\nIrony is **odd**.');
    const page = await read(cookie);
    expect(page).toMatchObject({ current: 4, known: 2, comparison: { from: 2, to: 4 } });
    expect(page.instructionsHtml).toContain('<strong>odd</strong>');
    const other = await member('ANNOTATOR');
    expect(await read(other.cookie, `?for=${work.id}`)).toMatchObject({
      known: null,
      comparison: null,
    });
  });

  it('shows the versions on the overview, with who confirmed for managers only', async () => {
    const { ask, confirm, project, params, cookie, pmCookie, member } = await setup();
    await member('ANNOTATOR');
    await ask(SECOND);
    await confirm(2);
    type Overview = {
      versions: Array<{ number: number; by: string | null; mustConfirm: boolean }>;
      comparison: { from: number; to: number; summary: string } | null;
      confirmations: object | null;
    };
    const open = async (as: string, query = '') =>
      payload<Overview>(
        await run(
          overviewLoader,
          makeRequest(`/projects/${project.id}${query}`, { cookie: as }),
          params,
        ),
      );
    const page = await open(pmCookie, '?from=2&to=1');
    expect(page.versions).toMatchObject([
      { number: 2, by: 'Pat', mustConfirm: true },
      { number: 1, by: null },
    ]);
    expect(page.comparison).toMatchObject({ from: 1, to: 2, summary: '1 line changed.' });
    expect(page.confirmations).toEqual({ confirmed: 1, annotators: 2, asking: true });
    expect((await open(pmCookie, '?from=1&to=9')).comparison).toBeNull();
    expect((await open(cookie)).confirmations).toBeNull();
  });

  it('shows on the members page who has confirmed, once there is anything to say', async () => {
    const { ask, confirm, project, params, pmCookie, ann, member } = await setup();
    const other = await member('ANNOTATOR');
    const reviewer = await member('REVIEWER');
    const readings = async () => {
      const page = payload<{
        members: Array<{ userId: string; reading: { text: string; waits: boolean } | null }>;
      }>(
        await run(
          membersLoader,
          makeRequest(`/projects/${project.id}/members`, { cookie: pmCookie }),
          params,
        ),
      );
      return new Map(page.members.map((m) => [m.userId, m.reading]));
    };
    expect([...(await readings()).values()]).toEqual([null, null, null]);
    await ask(SECOND);
    await confirm(2);
    const after = await readings();
    expect(after.get(ann.id)).toMatchObject({ text: 'Confirmed version 2', waits: false });
    expect(after.get(other.user.id)).toMatchObject({
      text: 'Has not confirmed version 2',
      waits: true,
    });
    expect(after.get(reviewer.user.id)).toBeNull();
  });

  it('tells the people of the project once, and only annotators that they have to confirm', async () => {
    const { ask, member, ann, project } = await setup();
    const reviewer = await member('REVIEWER');
    await ask(SECOND);
    const notices = await prisma.notification.findMany({ where: { kind: 'project.instructions' } });
    expect(notices).toHaveLength(2);
    const of = (id: string) => notices.find((n) => n.userId === id);
    expect(of(ann.id)).toMatchObject({
      link: `/projects/${project.id}/instructions`,
      detail: { mustConfirm: true },
    });
    expect(of(reviewer.user.id)).toMatchObject({ detail: { mustConfirm: false } });
  });

  it('tells a reviewer that the answer was made under an older version', async () => {
    const { save, claim, submit, member } = await setup();
    const { cookie: reviewCookie } = await member('REVIEWER');
    const work = await claimed(claim());
    await submit(work.id);
    const older = async () =>
      payload<{ olderInstructions?: { text: string; comparison: { from: number } | null } }>(
        await run(reviewLoader, makeRequest(`/review/${work.id}`, { cookie: reviewCookie }), {
          assignmentId: work.id,
        }),
      ).olderInstructions;
    expect(await older()).toBeUndefined();
    await save(SECOND);
    expect(await older()).toMatchObject({
      text: 'Made under version 1. The instructions are at version 2 now.',
      comparison: { from: 1, to: 2 },
    });
  });

  it('puts the versions in an export only when asked', async () => {
    const { save, claim, submit, project, pmCookie, params } = await setup(1);
    const work = await claimed(claim());
    await save(SECOND);
    await submit(work.id);
    const reviewer = await createMember(project.orgId, 'REVIEWER');
    await recordReview(work.id, reviewer.id, { decision: 'APPROVE', feedback: '', qaScore: null });
    const download = async (query: string) => {
      const result = await run(
        downloadLoader,
        makeRequest(`/projects/${project.id}/download?${query}`, { cookie: pmCookie }),
        params,
      );
      return (result as Response).text();
    };
    expect(await download('format=csv&scope=completed')).not.toContain('under_version');
    const csv = (await download('format=csv&scope=completed&versions=yes')).split(/\r?\n/);
    expect(csv[0]).toMatch(/,claimed_under_version,handed_in_under_version$/);
    expect(csv[1]).toMatch(/,1,2$/);
    const [line] = (await download('format=jsonl&scope=completed&versions=yes')).split('\n');
    expect(JSON.parse(line).annotations).toMatchObject([
      { claimed_under_version: 1, handed_in_under_version: 2 },
    ]);
    const entries = await prisma.activity.findMany({ where: { action: 'export.labels' } });
    expect(entries.filter((e) => (e.detail as { versions?: boolean }).versions)).toHaveLength(2);
  });

  it('reads the quality by version, by the rules of the page', async () => {
    const { save, claim, submit, project, pmCookie, params } = await setup(4);
    const reviewer = await createMember(project.orgId, 'REVIEWER');
    const load = async () =>
      payload<{ byVersion?: VersionQuality[] }>(
        await run(
          qualityLoader,
          makeRequest(`/projects/${project.id}/quality`, { cookie: pmCookie }),
          params,
        ),
      ).byVersion;
    const review = async (decision: 'APPROVE' | 'SEND_BACK') => {
      const work = await claimed(claim());
      await submit(work.id);
      await recordReview(work.id, reviewer.id, { decision, feedback: 'x', qaScore: 4 });
      return work;
    };
    await review('SEND_BACK');
    await review('APPROVE');
    // one version: nothing to compare
    expect(await load()).toBeUndefined();
    await save(SECOND);
    await review('APPROVE');
    const spot = await review('APPROVE');
    // a spot check and an overturned decision count for nobody
    await prisma.review.createMany({
      data: [
        { assignmentId: spot.id, reviewerId: reviewer.id, decision: 'SEND_BACK', spotCheck: true },
        {
          assignmentId: spot.id,
          reviewerId: reviewer.id,
          decision: 'SEND_BACK',
          overturnedAt: new Date(),
        },
      ],
    });
    expect(await load()).toMatchObject([
      { version: 2, submitted: 2, decisions: 2, approvalRate: 1, avgQaScore: 4 },
      { version: 1, submitted: 2, decisions: 2, approvalRate: 0.5, goldAccuracy: null },
    ]);
  });
});
