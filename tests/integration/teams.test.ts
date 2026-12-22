import { beforeEach, describe, expect, it } from 'vitest';

import { coverageProblem } from '~/domain/audience';
import { describeActivity } from '~/domain/activity';
import { createApiToken } from '~/models/api-tokens.server';
import { needsAttention } from '~/models/attention.server';
import { batchCoverage, setBatchAudience, setMemberTags } from '~/models/audience.server';
import { openBatches, promoteToGold } from '~/models/gold.server';
import { payoutReport } from '~/models/payouts.server';
import { removePerson } from '~/models/people.server';
import { duplicateProject } from '~/models/projects.server';
import {
  claimNextTask,
  countAvailable,
  extendAssignment,
  releaseAssignment,
  resubmitAssignment,
  skipAssignment,
  submitAssignment,
} from '~/models/queue.server';
import { recordReview } from '~/models/reviews.server';
import { planMove } from '~/models/task-bulk.server';
import { changeTeamMembers, createTeam, deleteTeam } from '~/models/teams.server';
import { loader as accountLoader } from '~/routes/account';
import { action as apiBatches } from '~/routes/api-v1-batches';
import { action as batchAction, loader as batchLoader } from '~/routes/batch-detail';
import { action as importAction, loader as importLoader } from '~/routes/batch-new';
import { loader as dashboardLoader } from '~/routes/dashboard';
import { action as membersAction, loader as membersLoader } from '~/routes/project-members';
import { action as startWork } from '~/routes/project-work';
import { action as teamsAction, loader as teamsLoader } from '~/routes/teams';
import { loader as workLoader } from '~/routes/work';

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

const POSITIVE = { labels: ['positive'] };
const NEGATIVE = { labels: ['negative'] };

async function setup(options: { overlap?: number; reviewRequired?: boolean } = {}) {
  const org = await createOrg();
  const project = await createTestProject(org.id, { overlap: 1, ...options });
  const pm = await createMember(org.id, 'PROJECT_MANAGER', { name: 'Pat' });
  const ann = await createMember(org.id, 'ANNOTATOR', { name: 'Ann' });
  const ben = await createMember(org.id, 'ANNOTATOR', { name: 'Ben' });
  const cy = await createMember(org.id, 'ANNOTATOR', { name: 'Cy' });
  await addToProject(project.id, ann, ben, cy);
  const team = async (name: string, ...people: Array<{ id: string }>) => {
    const made = await createTeam(org.id, pm.id, name);
    if (!made.ok) throw new Error(made.error);
    if (people.length > 0)
      await changeTeamMembers(org.id, pm.id, made.id, { add: people.map((p) => p.id) });
    return made.id;
  };
  const give = async (
    batchId: string,
    choice: { teamIds?: string[]; tags?: string[]; userIds?: string[] } | null,
  ) => {
    const saved = await setBatchAudience(
      project,
      batchId,
      pm.id,
      choice && { teamIds: [], tags: [], userIds: [], ...choice },
    );
    if (!saved.ok) throw new Error(JSON.stringify(saved));
  };
  /** Which task each person would get, and whether the dashboard says the same. */
  const gets = async (person: { id: string }) => {
    const fresh = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    const count = (await countAvailable([project.id], person.id)).get(project.id) ?? 0;
    const claim = await claimNextTask(fresh, person.id);
    if (!claim.ok) {
      expect([claim.reason, count]).toEqual(['empty', 0]);
      return null;
    }
    expect(count).toBeGreaterThan(0);
    await releaseAssignment(claim.assignment.id, person.id);
    return claim.assignment.taskId;
  };
  return { org, project, pm, ann, ben, cy, team, give, gets };
}

beforeEach(resetDb);

describe('who gets a task', () => {
  it('is everyone until a batch says otherwise, then its teams, tags or people, any of them', async () => {
    const s = await setup();
    const [task] = await createTasks(s.project.id, [{ text: 'for some' }]);
    expect(await s.gets(s.ann)).toBe(task.id);

    const nurses = await s.team('Nurses', s.ann);
    await s.give(task.batchId, { teamIds: [nurses] });
    expect([await s.gets(s.ann), await s.gets(s.ben), await s.gets(s.cy)]).toEqual([
      task.id,
      null,
      null,
    ]);

    await setMemberTags(s.project, s.ben.id, ['french'], s.pm.id);
    await s.give(task.batchId, { tags: ['french'] });
    expect([await s.gets(s.ann), await s.gets(s.ben)]).toEqual([null, task.id]);

    await s.give(task.batchId, { userIds: [s.cy.id] });
    expect([await s.gets(s.ben), await s.gets(s.cy)]).toEqual([null, task.id]);

    // more than one kind: being in any of them is enough
    await s.give(task.batchId, { teamIds: [nurses], tags: ['french'] });
    expect([await s.gets(s.ann), await s.gets(s.ben), await s.gets(s.cy)]).toEqual([
      task.id,
      task.id,
      null,
    ]);
    await s.give(task.batchId, null);
    expect(await s.gets(s.cy)).toBe(task.id);
  });

  it('holds in import order, shuffled and with gold spacing, and passes over to the next batch', async () => {
    const s = await setup();
    const [first] = await createTasks(s.project.id, [{ text: 'first' }]);
    const [second] = await createTasks(s.project.id, [{ text: 'second' }]);
    await s.give(first.batchId, { userIds: [s.ann.id] });
    for (const settings of [
      {},
      { queueOrder: 'SHUFFLED' as const },
      { goldEvery: 5 },
      { queueOrder: 'SHUFFLED' as const, goldEvery: 5 },
    ]) {
      await prisma.project.update({ where: { id: s.project.id }, data: settings });
      expect(await s.gets(s.ann)).toBe(first.id);
      expect(await s.gets(s.ben)).toBe(second.id);
    }
  });

  it('counts a tag on this project only, and a change from the next claim on', async () => {
    const s = await setup();
    const other = await createTestProject(s.org.id, { name: 'Other' });
    await addToProject(other.id, s.ann);
    await setMemberTags(other, s.ann.id, ['french'], s.pm.id);
    const [task] = await createTasks(s.project.id, [{ text: 'bonjour' }]);
    await s.give(task.batchId, { tags: ['french'] });
    expect(await s.gets(s.ann)).toBeNull();
    await setMemberTags(s.project, s.ann.id, ['french'], s.pm.id);
    expect(await s.gets(s.ann)).toBe(task.id);
    await setMemberTags(s.project, s.ann.id, [], s.pm.id);
    expect(await s.gets(s.ann)).toBeNull();
  });

  it('tells someone the batch is not for that there is no work, and nothing more', async () => {
    const s = await setup();
    const [task] = await createTasks(s.project.id, [{ text: 'not yours' }]);
    await s.give(task.batchId, { teamIds: [await s.team('Nurses', s.ann)] });
    const cookie = await cookieFor(s.ben, s.org.id);
    const page = payload<{ projects: Array<{ available: number }> }>(
      await run(dashboardLoader, makeRequest('/', { cookie })),
    );
    expect(page.projects[0].available).toBe(0);
    const started = await run(
      startWork,
      makeRequest(`/projects/${s.project.id}/work`, { cookie, form: {} }),
      { projectId: s.project.id },
    );
    expect(locationOf(started)).toBe(`/projects/${s.project.id}?queue=empty`);
  });

  it('is nobody, not everyone, once the last of them is gone', async () => {
    const s = await setup();
    const [task] = await createTasks(s.project.id, [{ text: 'x' }]);
    await s.give(task.batchId, { userIds: [s.ann.id] });
    expect((await removePerson(s.org.id, s.pm.id, s.ann.id)).ok).toBe(true);
    expect(await prisma.batchPerson.count()).toBe(0);
    expect(await s.gets(s.ben)).toBeNull();
    const [coverage] = (await batchCoverage({ batchId: task.batchId })).values();
    expect(coverageProblem(coverage)).toMatch(/^Nobody can work on it: 1 open task\./);
  });
});

describe('work that was started', () => {
  it('is finished and paid when the person leaves the team while they hold it', async () => {
    const s = await setup({ reviewRequired: true });
    await prisma.project.update({ where: { id: s.project.id }, data: { rateCents: 25 } });
    const project = await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } });
    const [task] = await createTasks(s.project.id, [{ text: 'started' }, { text: 'next' }]);
    const nurses = await s.team('Nurses', s.ann);
    await s.give(task.batchId, { teamIds: [nurses] });

    const t0 = new Date(Date.now() - 60 * 60_000);
    const claim = await claimNextTask(project, s.ann.id, t0);
    if (!claim.ok) throw new Error(claim.reason);
    const id = claim.assignment.id;
    await changeTeamMembers(s.org.id, s.pm.id, nurses, { remove: [s.ann.id] });
    await s.give(task.batchId, { userIds: [s.ben.id] });

    // the same task on a reload, more time, and the submission
    const again = await claimNextTask(project, s.ann.id, new Date(t0.getTime() + 60_000));
    expect(again).toMatchObject({ ok: true, resumed: true, assignment: { id } });
    const late = new Date(t0.getTime() + 29 * 60_000);
    expect((await extendAssignment(id, s.ann.id, 30, late)).ok).toBe(true);
    const done = await submitAssignment(
      id,
      s.ann.id,
      { answer: POSITIVE, activeSeconds: 60, reviewRequired: true },
      late,
    );
    expect(done.ok).toBe(true);

    // sent back: revised, approved and paid, still outside the audience
    const reviewer = await createMember(s.org.id, 'REVIEWER');
    await recordReview(id, reviewer.id, { decision: 'SEND_BACK', qaScore: 2, feedback: 'look' });
    const revised = await resubmitAssignment(id, s.ann.id, { answer: NEGATIVE, activeSeconds: 5 });
    expect(revised.ok).toBe(true);
    await recordReview(id, reviewer.id, { decision: 'APPROVE', qaScore: 5, feedback: '' });
    const range = { from: '2000-01-01', to: '2100-01-01' };
    expect((await payoutReport(s.org.id, range, s.project.id)).totalCents).toBe(25);
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({
      status: 'COMPLETE',
    });
    // and nothing new from there
    expect(await s.gets(s.ann)).toBeNull();
    expect(await s.gets(s.ben)).not.toBeNull();
  });

  it('goes to the people the batch is for by then when a claim runs out', async () => {
    const s = await setup();
    const [task] = await createTasks(s.project.id, [{ text: 'left lying' }]);
    const t0 = new Date(Date.now() - 2 * 60 * 60_000);
    expect((await claimNextTask(s.project, s.ann.id, t0)).ok).toBe(true);
    await s.give(task.batchId, { userIds: [s.ben.id] });
    expect(await s.gets(s.ann)).toBeNull();
    expect(await s.gets(s.ben)).toBe(task.id);
  });

  it('gives an extra slot for low agreement to someone the batch is for, and says when nobody is left', async () => {
    const s = await setup({ overlap: 2, reviewRequired: false });
    await prisma.project.update({
      where: { id: s.project.id },
      data: { agreementThreshold: 0.9, maxExtraAnnotators: 1 },
    });
    const [task] = await createTasks(s.project.id, [{ text: 'hard to say' }]);
    const nurses = await s.team('Nurses', s.ann, s.ben);
    await s.give(task.batchId, { teamIds: [nurses] });
    await submitWork(s.project, s.ann.id, POSITIVE);
    await submitWork(s.project, s.ben.id, NEGATIVE);
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({
      status: 'OPEN',
      extraSlots: 1,
    });
    // Cy could give the third answer, and the batch is not for Cy
    expect(await s.gets(s.cy)).toBeNull();
    const stuck = async () =>
      (await batchCoverage({ batchId: task.batchId })).get(task.batchId)?.stuck;
    expect(await stuck()).toBe(1);
    expect((await needsAttention(s.org.id)).map((i) => i.kind)).toEqual(['stuck-batch']);

    await changeTeamMembers(s.org.id, s.pm.id, nurses, { add: [s.cy.id], remove: [s.ann.id] });
    expect(await stuck()).toBe(0);
    await submitWork(s.project, s.cy.id, POSITIVE);
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({
      status: 'ADJUDICATION',
    });
  });
});

describe('a batch its people cannot finish', () => {
  it('says so on its page, in the list and on the dashboard, and why', async () => {
    const s = await setup({ overlap: 3 });
    const [task] = await createTasks(s.project.id, [{ text: 'a' }, { text: 'b' }]);
    // three people, three answers: fine
    expect((await needsAttention(s.org.id)).length).toBe(0);
    await s.give(task.batchId, { userIds: [s.ann.id, s.ben.id] });
    const why =
      '2 open tasks can never be finished. A task needs answers from 3 different people, and only 2 people can get this batch.';
    expect(await needsAttention(s.org.id)).toEqual([
      {
        kind: 'stuck-batch',
        projectId: s.project.id,
        projectName: 'Sentiment',
        batchId: task.batchId,
        batchName: 'batch',
        problem: why,
      },
    ]);
    const page = payload<{ problem: string | null }>(
      await run(
        batchLoader,
        makeRequest(`/projects/${s.project.id}/batches/${task.batchId}`, {
          cookie: await cookieFor(s.pm, s.org.id),
        }),
        { projectId: s.project.id, batchId: task.batchId },
      ),
    );
    expect(page.problem).toBe(why);
    // a batch that stands still on purpose is nothing to look at
    await prisma.batch.update({ where: { id: task.batchId }, data: { pausedAt: new Date() } });
    expect(await needsAttention(s.org.id)).toEqual([]);
  });

  it('counts the work of people who left, and a skip, task by task', async () => {
    const s = await setup({ overlap: 2, reviewRequired: false });
    const tasks = await createTasks(s.project.id, [{ text: '1' }, { text: '2' }, { text: '3' }]);
    const nurses = await s.team('Nurses', s.ann, s.ben);
    await s.give(tasks[0].batchId, { teamIds: [nurses] });
    const read = async () => {
      const c = (await batchCoverage({ projectId: s.project.id })).get(tasks[0].batchId)!;
      return { able: c.able, open: c.open, stuck: c.stuck };
    };
    expect(await read()).toEqual({ able: 2, open: 3, stuck: 0 });
    // Ann answers the first and skips the second, which then lacks a person
    await submitWork(s.project, s.ann.id, POSITIVE);
    const second = await claimNextTask(s.project, s.ann.id);
    if (!second.ok) throw new Error(second.reason);
    await skipAssignment(second.assignment.id, s.ann.id, 'Unclear instructions');
    expect(await read()).toEqual({ able: 2, open: 3, stuck: 1 });
    // she leaves: her answer counts, so the first can be finished by Ben alone
    await changeTeamMembers(s.org.id, s.pm.id, nurses, { remove: [s.ann.id] });
    expect(await read()).toEqual({ able: 1, open: 3, stuck: 2 });
    await submitWork(s.project, s.ben.id, POSITIVE);
    expect(await read()).toEqual({ able: 1, open: 2, stuck: 2 });
  });

  it('counts only those who are on the project, label and have qualified', async () => {
    const s = await setup();
    const [task] = await createTasks(s.project.id, [{ text: 'x' }]);
    const dee = await createMember(s.org.id, 'ANNOTATOR', { name: 'Dee' });
    const nurses = await s.team('Nurses', dee);
    await s.give(task.batchId, { teamIds: [nurses] });
    const problem = async () => {
      const c = (await batchCoverage({ batchId: task.batchId })).get(task.batchId)!;
      return coverageProblem(c);
    };
    expect(await problem()).toContain('The one person it is for is not on this project.');
    await addToProject(s.project.id, dee);
    expect(await problem()).toBeNull();
    await prisma.project.update({
      where: { id: s.project.id },
      data: { qualificationRequired: true },
    });
    expect(await problem()).toContain('has not passed the qualification test');
    await prisma.membership.updateMany({ where: { userId: dee.id }, data: { role: 'REVIEWER' } });
    expect(await problem()).toContain('Nobody who labels is among those it is for.');
  });
});

describe('gold tasks', () => {
  it('go only to the people their batch is for, and to a batch for the same people first', async () => {
    const s = await setup({ reviewRequired: false });
    const french = await createTasks(s.project.id, [{ text: 'fini' }, { text: 'ouvert' }]);
    const everyone = await createTasks(s.project.id, [{ text: 'open' }]);
    await s.give(french[0].batchId, { userIds: [s.ann.id, s.ben.id] });
    const done = await submitWork(s.project, s.ann.id, POSITIVE);
    expect(done.taskId).toBe(french[0].id);

    // the newest batch is for everyone; a French text would stand out there
    expect((await openBatches(s.project.id)).map((b) => b.id)).toEqual([
      everyone[0].batchId,
      french[0].batchId,
    ]);
    expect(await openBatches(s.project.id, undefined, [french[0].batchId])).toEqual([
      { id: french[0].batchId, name: 'batch', audience: 'Ann and Ben' },
      { id: everyone[0].batchId, name: 'batch', audience: null },
    ]);
    const made = await promoteToGold(s.project, [french[0].id], s.pm.id);
    const copy = await prisma.task.findUniqueOrThrow({ where: { id: made.created[0] } });
    expect(copy).toMatchObject({ batchId: french[0].batchId, isGold: true });

    // with every regular task gone only gold is left, and it is not for Cy
    await prisma.task.updateMany({ where: { isGold: false }, data: { status: 'COMPLETE' } });
    expect(await s.gets(s.cy)).toBeNull();
    expect(await s.gets(s.ben)).toBe(copy.id);
    // Ann did the original
    expect(await s.gets(s.ann)).toBeNull();
  });

  it('look the same on the work page, which says nothing about who the batch is for', async () => {
    const s = await setup();
    const tasks = await createTasks(s.project.id, [{ text: 'one' }, { text: 'two' }]);
    await prisma.task.update({
      where: { id: tasks[1].id },
      data: { isGold: true, goldAnswer: POSITIVE },
    });
    await s.give(tasks[0].batchId, { teamIds: [await s.team('Secret team', s.ann)] });
    const pages: string[] = [];
    for (let i = 0; i < 2; i++) {
      const claim = await claimNextTask(s.project, s.ann.id);
      if (!claim.ok) throw new Error(claim.reason);
      const page = payload<Record<string, unknown>>(
        await run(
          workLoader,
          makeRequest(`/work/${claim.assignment.id}`, { cookie: await cookieFor(s.ann, s.org.id) }),
          { assignmentId: claim.assignment.id },
        ),
      );
      pages.push(JSON.stringify(page));
      await skipAssignment(claim.assignment.id, s.ann.id, 'Unclear instructions');
    }
    for (const page of pages) expect(page).not.toMatch(/Secret team|audience|isGold/i);
  });
});

describe('managing teams', () => {
  const post = async (
    user: { id: string },
    orgId: string,
    form: Record<string, string | string[]>,
  ) => run(teamsAction, makeRequest('/teams', { cookie: await cookieFor(user, orgId), form }));

  it('is for admins and project managers', async () => {
    const s = await setup();
    const admin = await createMember(s.org.id, 'ADMIN');
    const reviewer = await createMember(s.org.id, 'REVIEWER');
    for (const [person, status] of [
      [admin, 200],
      [s.pm, 200],
      [reviewer, 403],
      [s.ann, 403],
    ] as const) {
      const cookie = await cookieFor(person, s.org.id);
      expect(statusOf(await run(teamsLoader, makeRequest('/teams', { cookie })))).toBe(status);
      const made = await post(person, s.org.id, { intent: 'create', name: `Of ${person.name}` });
      expect(statusOf(made)).toBe(status);
    }
    expect(await prisma.team.count()).toBe(2);
  });

  it('makes, fills, renames and deletes a team, with a sentence for each', async () => {
    const s = await setup();
    await post(s.pm, s.org.id, { intent: 'create', name: ' Night  shift ' });
    const team = await prisma.team.findFirstOrThrow();
    expect(team.name).toBe('Night shift');
    const twice = await post(s.pm, s.org.id, { intent: 'create', name: 'night SHIFT' });
    expect(payload<{ nameError: string }>(twice).nameError).toMatch(/already/);

    const teamId = team.id;
    await post(s.pm, s.org.id, { intent: 'add', teamId, userId: [s.ben.id, s.ann.id] });
    // the same again changes nothing and is not recorded
    await post(s.pm, s.org.id, { intent: 'add', teamId, userId: [s.ann.id] });
    await post(s.pm, s.org.id, { intent: 'take-out', teamId, userId: s.ben.id });
    await post(s.pm, s.org.id, { intent: 'rename', teamId, name: 'Early shift' });
    const refused = await post(s.pm, s.org.id, { intent: 'add', teamId, userId: s.pm.id });
    expect(payload<{ error: string }>(refused).error).toMatch(/does not label/);

    const [task] = await createTasks(s.project.id, [{ text: 'x' }]);
    await s.give(task.batchId, { teamIds: [teamId] });
    const used = await post(s.pm, s.org.id, { intent: 'delete', teamId });
    expect(statusOf(used)).toBe(400);
    expect(payload<{ error: string }>(used).error).toContain('“batch” in Sentiment');
    await s.give(task.batchId, null);
    expect(statusOf(await post(s.pm, s.org.id, { intent: 'delete', teamId }))).toBe(200);
    expect(await prisma.team.count()).toBe(0);

    const entries = await prisma.activity.findMany({ where: { orgId: s.org.id } });
    const said = entries.map((e) => describeActivity(e.action, e.detail));
    expect(said.sort()).toEqual(
      [
        'made the team “Night shift”',
        'added Ann and Ben to the team “Night shift”',
        'took Ben out of the team “Night shift”',
        'renamed the team “Night shift” to “Early shift”',
        'changed who “batch” is for, from everyone to the team “Early shift”',
        'changed who “batch” is for, from the team “Early shift” to everyone',
        'deleted the team “Early shift” of 1 person',
      ].sort(),
    );
  });

  it('makes one team when the button is pressed twice', async () => {
    const s = await setup();
    const made = await Promise.all([1, 2, 3].map(() => createTeam(s.org.id, s.pm.id, 'Nurses')));
    expect(made.filter((m) => m.ok)).toHaveLength(1);
    expect(await prisma.team.count()).toBe(1);
    expect(await prisma.activity.count({ where: { action: 'team.created' } })).toBe(1);
  });

  it('takes someone who leaves the organisation out of its teams', async () => {
    const s = await setup();
    await s.team('Nurses', s.ann, s.ben);
    await removePerson(s.org.id, s.pm.id, s.ann.id);
    expect((await prisma.teamMember.findMany()).map((m) => m.userId)).toEqual([s.ben.id]);
    const entry = await prisma.activity.findFirstOrThrow({ where: { action: 'person.removed' } });
    expect(describeActivity(entry.action, entry.detail)).toBe(
      'removed Ann from the organisation and from the team “Nurses”',
    );
  });

  it('shows people the names of their own teams and nobody in them', async () => {
    const s = await setup();
    await s.team('Nurses', s.ann, s.ben);
    await s.team('Drivers', s.ben);
    const page = payload<{ teams: string[] }>(
      await run(
        accountLoader,
        makeRequest('/account', { cookie: await cookieFor(s.ann, s.org.id) }),
      ),
    );
    expect(page.teams).toEqual(['Nurses']);
    expect(JSON.stringify(page)).not.toMatch(/Ben|Drivers/);
  });
});

describe('another organisation', () => {
  it('cannot be reached with its ids, and cannot reach in', async () => {
    const s = await setup();
    const o = await setup();
    const theirs = await o.team('Theirs', o.ann);
    const [ours] = await createTasks(s.project.id, [{ text: 'ours' }]);
    const [their] = await createTasks(o.project.id, [{ text: 'theirs' }]);

    // their team, their people
    expect(await changeTeamMembers(s.org.id, s.pm.id, theirs, { add: [s.ann.id] })).toEqual({
      ok: false,
      error: 'That team is not there any more.',
    });
    expect((await deleteTeam(s.org.id, s.pm.id, theirs)).ok).toBe(false);
    const mine = await s.team('Mine');
    expect((await changeTeamMembers(s.org.id, s.pm.id, mine, { add: [o.ann.id] })).ok).toBe(false);
    for (const choice of [
      { teamIds: [theirs], tags: [], userIds: [] },
      { teamIds: [], tags: [], userIds: [o.ann.id] },
      { teamIds: [mine], tags: [], userIds: [o.ann.id] },
    ]) {
      const set = await setBatchAudience(s.project, ours.batchId, s.pm.id, choice);
      expect(set).toMatchObject({ ok: false, error: 'refused' });
      expect(JSON.stringify(set)).not.toContain('Theirs');
    }
    // their batch, their member
    expect(await setBatchAudience(s.project, their.batchId, s.pm.id, null)).toEqual({
      ok: false,
      error: 'not_found',
    });
    expect((await setMemberTags(s.project, o.ann.id, ['x'], s.pm.id)).ok).toBe(false);

    const cookie = await cookieFor(s.pm, s.org.id);
    const page = payload<{ teams: Array<{ id: string }>; people: unknown[] }>(
      await run(teamsLoader, makeRequest('/teams', { cookie })),
    );
    expect(page.teams.map((t) => t.id)).toEqual([mine]);
    expect(page.people).toHaveLength(3);
    const options = payload<{ audience: { teams: unknown[] } }>(
      await run(importLoader, makeRequest(`/projects/${s.project.id}/batches/new`, { cookie }), {
        projectId: s.project.id,
      }),
    );
    expect(options.audience.teams).toHaveLength(1);
    expect(await prisma.batchTeam.count()).toBe(0);
    expect(await prisma.batchPerson.count()).toBe(0);
  });

  it('is not let in through a person who belongs to both', async () => {
    const s = await setup();
    const o = await setup();
    await prisma.membership.create({
      data: { orgId: o.org.id, userId: s.ann.id, role: 'ANNOTATOR' },
    });
    await o.team('Theirs', s.ann);
    await removePerson(s.org.id, s.pm.id, s.ann.id);
    // only the teams of the organisation they left
    expect(await prisma.teamMember.count({ where: { userId: s.ann.id } })).toBe(1);
  });
});

describe('the pages', () => {
  it('sets who a batch is for, and refuses what makes no sense', async () => {
    const s = await setup();
    const [task] = await createTasks(s.project.id, [{ text: 'x' }]);
    const post = async (form: Record<string, string | string[]>) =>
      run(
        batchAction,
        makeRequest(`/projects/${s.project.id}/batches/${task.batchId}`, {
          cookie: await cookieFor(s.pm, s.org.id),
          form: { intent: 'audience', ...form },
        }),
        { projectId: s.project.id, batchId: task.batchId },
      );
    expect(statusOf(await post({ audience: 'chosen' }))).toBe(400);
    // on the staff, and not someone who labels here
    expect(statusOf(await post({ audience: 'chosen', audiencePerson: s.pm.id }))).toBe(400);
    expect(
      statusOf(await post({ audience: 'chosen', audiencePerson: s.ann.id, audienceTag: 'Fr' })),
    ).toBe(302);
    expect(
      await prisma.batch.findUniqueOrThrow({
        where: { id: task.batchId },
        include: { people: true },
      }),
    ).toMatchObject({
      audience: 'CHOSEN',
      audienceTags: ['fr'],
      people: [{ userId: s.ann.id }],
    });
    // the same again is no change and no entry
    await post({ audience: 'chosen', audiencePerson: s.ann.id, audienceTag: 'fr' });
    expect(await prisma.activity.count({ where: { action: 'batch.audience' } })).toBe(1);

    // someone named who left the project stays named when the rest is saved
    await prisma.projectMember.deleteMany({ where: { userId: s.ann.id } });
    expect(statusOf(await post({ audience: 'chosen', audiencePerson: [s.ann.id, s.ben.id] }))).toBe(
      302,
    );
    const annotator = await run(
      batchAction,
      makeRequest(`/projects/${s.project.id}/batches/${task.batchId}`, {
        cookie: await cookieFor(s.ben, s.org.id),
        form: { intent: 'audience', audience: 'everyone' },
      }),
      { projectId: s.project.id, batchId: task.batchId },
    );
    expect(statusOf(annotator)).toBe(403);
  });

  it('keeps the qualification test for everyone', async () => {
    const s = await setup();
    const [question] = await createTasks(s.project.id, [{ text: 'q' }]);
    await prisma.task.update({ where: { id: question.id }, data: { isQualification: true } });
    expect(
      await setBatchAudience(s.project, question.batchId, s.pm.id, {
        teamIds: [],
        tags: [],
        userIds: [s.ann.id],
      }),
    ).toMatchObject({ ok: false, error: 'refused' });
  });

  it('imports a batch for certain people, so nobody else gets a task in between', async () => {
    const s = await setup();
    const nurses = await s.team('Nurses', s.ann);
    const post = async (form: Record<string, string>) =>
      run(
        importAction,
        makeRequest(`/projects/${s.project.id}/batches/new`, {
          cookie: await cookieFor(s.pm, s.org.id),
          form: { file: new File(['{"text":"a"}\n{"text":"b"}'], 'ward.jsonl'), ...form },
        }),
        { projectId: s.project.id },
      );
    const theirs = await (await setup()).team('Theirs');
    expect(statusOf(await post({ audience: 'chosen', audienceTeam: theirs }))).toBe(400);
    expect(await prisma.batch.count({ where: { projectId: s.project.id } })).toBe(0);
    expect(
      statusOf(await post({ audience: 'chosen', audienceTeam: nurses, qualification: 'on' })),
    ).toBe(400);
    expect(statusOf(await post({ audience: 'chosen', audienceTeam: nurses }))).toBe(302);
    expect(await s.gets(s.ben)).toBeNull();
    expect(await s.gets(s.ann)).not.toBeNull();
    const entry = await prisma.activity.findFirstOrThrow({ where: { action: 'batch.imported' } });
    expect(describeActivity(entry.action, entry.detail)).toBe(
      'imported 2 tasks as “ward”, for the team “Nurses”',
    );
  });

  it('takes teams and tags in an API upload, by name', async () => {
    const s = await setup();
    await s.team('Nurses', s.ann);
    const { token } = await createApiToken(s.org.id, s.pm.id, {
      name: 'Pipeline',
      scopes: ['READ', 'IMPORT'],
      expiresInDays: null,
    });
    const send = (query: string) =>
      run(
        apiBatches,
        makeRequest(`/api/v1/projects/${s.project.id}/batches?filename=a.jsonl&${query}`, {
          headers: { Authorization: `Bearer ${token}` },
          body: '{"text":"a"}',
        }),
        { projectId: s.project.id },
      );
    expect(statusOf(await send('team=Doctors'))).toBe(400);
    expect(statusOf(await send('tag='))).toBe(400);
    expect(await prisma.batch.count()).toBe(0);
    expect(statusOf(await send('team=nurses&tag=French'))).toBe(201);
    expect(await prisma.batch.findFirstOrThrow({ include: { teams: true } })).toMatchObject({
      audience: 'CHOSEN',
      audienceTags: ['french'],
      teams: [{}],
    });
  });

  it('saves tags on the Members tab, and copies them with the project', async () => {
    const s = await setup();
    const cookie = await cookieFor(s.pm, s.org.id);
    const path = `/projects/${s.project.id}/members`;
    const params = { projectId: s.project.id };
    const post = (form: Record<string, string>) =>
      run(membersAction, makeRequest(path, { cookie, form: { intent: 'tags', ...form } }), params);
    expect(statusOf(await post({ userId: s.ann.id, tags: 'x'.repeat(50) }))).toBe(400);
    expect(statusOf(await post({ userId: s.pm.id, tags: 'x' }))).toBe(404);
    await post({ userId: s.ann.id, tags: 'French, Medical' });
    await post({ userId: s.ann.id, tags: 'medical, french' });
    const page = payload<{ members: Array<{ userId: string; tags: string[] }> }>(
      await run(membersLoader, makeRequest(path, { cookie }), params),
    );
    expect(page.members.find((m) => m.userId === s.ann.id)?.tags).toEqual(['french', 'medical']);
    expect(await prisma.activity.count({ where: { action: 'member.tags' } })).toBe(1);
    const copy = await duplicateProject(s.project, s.pm.id);
    const member = await prisma.projectMember.findFirstOrThrow({
      where: { projectId: copy.id, userId: s.ann.id },
    });
    expect(member.tags).toEqual(['french', 'medical']);
  });

  it('says when tasks are moved to a batch for other people', async () => {
    const s = await setup();
    const [a] = await createTasks(s.project.id, [{ text: 'a' }]);
    const [b] = await createTasks(s.project.id, [{ text: 'b' }]);
    const picked = { kind: 'picked' as const, ids: [a.id] };
    const before = await planMove(s.project, picked, b.batchId);
    await s.give(b.batchId, { userIds: [s.ann.id] });
    const after = await planMove(s.project, picked, b.batchId);
    if (!before.ok || !after.ok) throw new Error('no plan');
    expect(before.plan.notes).toEqual([]);
    expect(after.plan.notes).toEqual([
      '“batch” is for Ann, unlike the batches 1 open task comes from. From now on it goes to those people.',
    ]);
    // who gets them is part of what is confirmed
    expect(after.plan.digest).not.toBe(before.plan.digest);
  });
});
