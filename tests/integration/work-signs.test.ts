import { Prisma, type Role } from '@prisma/client';
import { beforeEach, describe, expect, it } from 'vitest';

import { SCHEMA_TEMPLATES, type SchemaKind } from '~/domain/task-schema';
import { addDailyJobs } from '~/lib/jobs.server';
import { needsAttention } from '~/models/attention.server';
import { JOB_HANDLERS, runDueJobs } from '~/models/jobs.server';
import {
  decideSign,
  KEEP_DECIDED_DAYS,
  lookForSigns,
  readWork,
  signsAbout,
} from '~/models/work-signs.server';
import { loader as dashboardLoader } from '~/routes/dashboard';
import { action, loader } from '~/routes/project-annotator';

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

const MINUTE = 60_000;
const LONG = 'This is what the customer wrote to us about the order. '.repeat(20);

type Person = { id: string; name: string };
/** What someone answers to the task with this number, and in how many seconds. */
type Does = (nth: number) => { answer: object; seconds?: number };

const label = (name: string) => ({ labels: [name] });
/** What the task is about, and what most people say. */
const usual: Does = (nth) => ({
  answer: label((nth * 7) % 10 < 4 ? 'positive' : 'negative'),
  seconds: 40,
});
const alwaysPositive: Does = () => ({ answer: label('positive'), seconds: 40 });

let clock = Date.now() - 20 * 24 * 60 * MINUTE;

/** Everybody does the same new tasks, as accepted work with pay. */
async function work(
  project: { id: string },
  people: Array<[Person, Does]>,
  count: number,
  data: (nth: number) => Record<string, unknown> = (nth) => ({ text: `item ${nth}` }),
) {
  const tasks = await createTasks(
    project.id,
    Array.from({ length: count }, (_, nth) => data(nth)),
  );
  const rows: Prisma.AssignmentCreateManyInput[] = [];
  for (const [nth, task] of tasks.entries()) {
    clock += MINUTE;
    for (const [person, does] of people) {
      const { answer, seconds = 40 } = does(nth);
      const at = new Date(clock + seconds * 1000);
      rows.push({
        projectId: project.id,
        taskId: task.id,
        userId: person.id,
        status: 'SUBMITTED',
        claimedAt: new Date(clock),
        expiresAt: new Date(clock + 30 * MINUTE),
        submittedAt: at,
        answer,
        activeSeconds: seconds,
        reviewStatus: 'NOT_REQUIRED',
        rateCents: 10,
        payMode: 'PER_TASK',
        payableAt: at,
      });
    }
  }
  await prisma.assignment.createMany({ data: rows });
  return tasks;
}

async function setup(firstRole: Role = 'ANNOTATOR') {
  const org = await createOrg();
  const project = await createTestProject(org.id, { overlap: 4, reviewRequired: false });
  const member = (name: string, role: Role = 'ANNOTATOR') => createMember(org.id, role, { name });
  const pm = await member('Pat', 'PROJECT_MANAGER');
  const ann = await member('Ann', firstRole);
  const others = [await member('Ben'), await member('Cleo'), await member('Dan')];
  await addToProject(project.id, ann, ...others);
  const cookies = { pm: await cookieFor(pm, org.id) };
  return { org, project, pm, ann, others, cookies, member };
}
type World = Awaited<ReturnType<typeof setup>>;

const everybody = (s: World, first: Does): Array<[Person, Does]> => [
  [s.ann, first],
  ...s.others.map((person): [Person, Does] => [person, usual]),
];

const pageOf = (s: World, person: Person, cookie: string, query = '') =>
  run(
    loader,
    makeRequest(`/projects/${s.project.id}/annotators/${person.id}${query}`, { cookie }),
    {
      projectId: s.project.id,
      userId: person.id,
    },
  );
const post = (s: World, person: Person, cookie: string, form: Record<string, string>) =>
  run(action, makeRequest('/x', { cookie, form }), {
    projectId: s.project.id,
    userId: person.id,
  });
const trail = (action: string) => prisma.activity.findMany({ where: { action } });

type Page = {
  signs?: Awaited<ReturnType<typeof signsAbout>>;
  behind?: { title: string; tasks: number };
  work: unknown[];
};

beforeEach(resetDb);

describe('the daily job', () => {
  it('finds who always gives one label, stores that and nothing about anybody else', async () => {
    const s = await setup();
    await work(s.project, everybody(s, alwaysPositive), 80);
    const before = await prisma.assignment.findMany({ orderBy: { id: 'asc' } });

    const now = new Date();
    await addDailyJobs(JOB_HANDLERS, now);
    // the day's job adds one for the project
    await runDueJobs(now, { limit: 50 });
    await runDueJobs(new Date(), { limit: 50 });

    const signs = await prisma.workSign.findMany();
    expect(signs).toMatchObject([
      {
        kind: 'LABELS',
        userId: s.ann.id,
        otherId: null,
        state: 'OPEN',
        tasks: 80,
        facts: { label: 'positive', count: 80, tasks: 80, others: 0.4, compared: 'same' },
      },
    ]);
    expect(signs[0].taskIds).toHaveLength(80);
    expect(JSON.stringify(signs)).not.toContain(s.others[0].id);

    // nothing happened by itself
    expect(await prisma.assignment.findMany({ orderBy: { id: 'asc' } })).toEqual(before);
    expect(await prisma.annotatorHold.count()).toBe(0);
    expect(await prisma.notification.count()).toBe(0);
    expect(await prisma.activity.count({ where: { action: { startsWith: 'sign.' } } })).toBe(0);
  });

  it('says nothing about four people who do their work', async () => {
    const s = await setup();
    await work(s.project, everybody(s, usual), 80);
    await lookForSigns(s.project.id);
    expect(await prisma.workSign.count()).toBe(0);
  });

  it('looks at projects that are active, and at each once a day', async () => {
    const s = await setup();
    const [paused] = [await createTestProject(s.org.id, { status: 'PAUSED' })];
    await work(s.project, everybody(s, usual), 1);
    await work(paused, everybody(s, usual), 1);
    const run = { job: { id: 'j', attempts: 1, maxAttempts: 1 }, holds: async () => true };
    const now = () => new Date();
    for (let twice = 0; twice < 2; twice += 1) {
      await JOB_HANDLERS['work-signs-day'].run({ day: '2026-12-23' }, { ...run, now });
    }
    const jobs = await prisma.job.findMany({ where: { kind: 'work-signs' } });
    expect(jobs.map((job) => job.payload)).toEqual([{ projectId: s.project.id }]);
  });

  it('keeps an open sign up to date, and removes it when it holds no longer', async () => {
    const s = await setup();
    await work(s.project, everybody(s, alwaysPositive), 80);
    await lookForSigns(s.project.id);
    const [first] = await prisma.workSign.findMany();
    await work(s.project, everybody(s, alwaysPositive), 20);
    await lookForSigns(s.project.id);
    const [second] = await prisma.workSign.findMany();
    expect(second).toMatchObject({ id: first.id, foundAt: first.foundAt, tasks: 100 });

    // they were right after all: the others change what they said
    await prisma.assignment.updateMany({ data: { answer: label('positive') } });
    await lookForSigns(s.project.id);
    expect(await prisma.workSign.count()).toBe(0);
  });

  it('writes nothing when a newer run has taken its job', async () => {
    const s = await setup();
    await work(s.project, everybody(s, alwaysPositive), 80);
    await lookForSigns(s.project.id, new Date(), async () => false);
    expect(await prisma.workSign.count()).toBe(0);
  });

  it('drops the sign of somebody who left the organisation', async () => {
    const s = await setup();
    await work(s.project, everybody(s, alwaysPositive), 80);
    await lookForSigns(s.project.id);
    await prisma.membership.deleteMany({ where: { userId: s.ann.id } });
    expect(await needsAttention(s.org.id)).toEqual([]);
    await lookForSigns(s.project.id);
    expect(await prisma.workSign.count()).toBe(0);
  });

  it('removes decided signs in the end', async () => {
    const s = await setup();
    await work(s.project, everybody(s, alwaysPositive), 80);
    await lookForSigns(s.project.id);
    const old = new Date(Date.now() - (KEEP_DECIDED_DAYS + 1) * 24 * 3600_000);
    const { id } = await prisma.workSign.findFirstOrThrow();
    await decideSign(s.project, id, { reviews: false, reason: 'x' }, s.pm.id, old);
    await JOB_HANDLERS['work-signs-day'].run(
      { day: '2026-12-23' },
      {
        job: { id: 'j', attempts: 1, maxAttempts: 1 },
        holds: async () => true,
        now: () => new Date(),
      },
    );
    expect(await prisma.workSign.count()).toBe(0);
  });
});

describe('what the job reads', () => {
  const row = { text: LONG, prompt: LONG, response: LONG, response_a: LONG, response_b: LONG };
  const picture = { image_url: 'https://example.test/a.png', width: 100, height: 100 };
  const turns = [
    { role: 'user', content: LONG },
    { role: 'assistant', content: 'Here you are' },
  ];
  const answers: Record<SchemaKind, { data: object; answer: object; length: number | null }> = {
    text_classification: { data: row, answer: label('neutral'), length: LONG.length },
    image_classification: { data: picture, answer: label('blurry'), length: null },
    ner: { data: row, answer: { spans: [] }, length: LONG.length },
    bbox: {
      data: picture,
      answer: { boxes: [], imageWidth: 100, imageHeight: 100 },
      length: null,
    },
    pairwise: {
      data: row,
      answer: { preference: 'A', scores: { a: {}, b: {} }, rationale: '' },
      length: 3 * LONG.length,
    },
    form: { data: row, answer: { values: { verdict: 'no', quality: 1 } }, length: 2 * LONG.length },
    conversation: {
      data: { conversation: turns },
      answer: { turns: [], wrongTurn: null, overall: { overall: 4 } },
      length: LONG.length + 12,
    },
    ranking: {
      data: { prompt: LONG, response_1: LONG, response_2: LONG },
      answer: {
        ranking: [['response_2'], ['response_1']],
        scores: {},
        rationale: '',
        shown: ['response_1', 'response_2'],
      },
      length: 3 * LONG.length,
    },
  };

  it.each(Object.keys(answers) as SchemaKind[])('%s: the length and the answer', async (kind) => {
    const org = await createOrg();
    const project = await createTestProject(org.id, { schema: SCHEMA_TEMPLATES[kind] });
    const ann = await createMember(org.id, 'ANNOTATOR', { name: 'Ann' });
    const { data, answer, length } = answers[kind];
    const [task] = await work(project, [[ann, () => ({ answer, seconds: 0 })]], 1, () => ({
      ...data,
    }));
    const read = await readWork(project, new Date());
    expect(read.tasks.get(task.id)).toMatchObject({ length, right: null, judged: false });
    // no measured time: the time since the claim, a second at least
    expect(read.work).toMatchObject([{ person: ann.id, seconds: 1, wrong: null, recent: true }]);
    expect(read.work[0].answer).not.toBeNull();
  });

  it('knows a right answer from gold, a correction and the result, and not from kept suggestions', async () => {
    const s = await setup();
    const tasks = await work(s.project, everybody(s, alwaysPositive), 5);
    const [gold, fixed, result, suggested, retired] = tasks.map((t) => t.id);
    const consensus = label('negative');
    await prisma.task.update({
      where: { id: gold },
      data: { isGold: true, goldAnswer: label('negative') },
    });
    await prisma.task.update({
      where: { id: retired },
      data: { isGold: true, goldAnswer: label('negative'), goldRetiredAt: new Date() },
    });
    await prisma.task.update({ where: { id: result }, data: { consensus } });
    await prisma.task.update({
      where: { id: suggested },
      data: { consensus, suggestion: label('positive') },
    });
    const corrected = await prisma.assignment.findFirstOrThrow({ where: { taskId: fixed } });
    const review = await prisma.review.create({
      data: {
        assignmentId: corrected.id,
        reviewerId: s.pm.id,
        decision: 'FIX',
        correctedAnswer: label('negative'),
      },
    });
    const read = async () => (await readWork(s.project, new Date())).tasks;
    let known = await read();
    expect(known.get(gold)).toMatchObject({ right: ['negative'], judged: true, place: null });
    expect(known.get(fixed)).toMatchObject({ right: ['negative'], judged: true });
    // what the annotators said together is compared with, but settles nothing
    expect(known.get(result)).toMatchObject({ right: null, judged: true });
    expect(known.get(suggested)).toMatchObject({ judged: false });
    expect(known.get(retired)).toMatchObject({ right: null, judged: false });
    // a correction that a dispute overturned is none
    await prisma.review.update({ where: { id: review.id }, data: { overturnedAt: new Date() } });
    known = await read();
    expect(known.get(fixed)).toMatchObject({ right: null, judged: false });
  });

  it('finds long texts handed in within seconds, by the time that was measured', async () => {
    const s = await setup();
    const hurried: Does = (nth) => ({ ...usual(nth), seconds: 2 });
    await work(s.project, everybody(s, hurried), 40, (nth) => ({ text: `${nth} ${LONG}` }));
    await lookForSigns(s.project.id);
    expect(await prisma.workSign.findMany()).toMatchObject([
      { kind: 'PACE', userId: s.ann.id, facts: { count: 40, tasks: 40, seconds: 2, others: 0 } },
    ]);
  });
});

describe('who sees a sign', () => {
  async function withSign(role: Role = 'ANNOTATOR') {
    const s = await setup(role);
    await work(s.project, everybody(s, alwaysPositive), 60);
    await lookForSigns(s.project.id);
    const sign = await prisma.workSign.findFirstOrThrow();
    return { ...s, sign };
  }

  it('managers do, on the page of the person and in the needs-attention list', async () => {
    const s = await withSign();
    const page = payload<Page>(await pageOf(s, s.ann, s.cookies.pm));
    expect(page.signs?.open).toMatchObject([
      {
        id: s.sign.id,
        sentence:
          'Ann answered “positive” on 60 of 60 tasks (100%). On the same tasks, other people did so 40% of the time.',
        evidence: 60,
      },
    ]);
    expect(payload<Page>(await pageOf(s, s.others[0], s.cookies.pm)).signs?.open).toEqual([]);
    const dashboard = payload<{ attention: unknown[] }>(
      await run(dashboardLoader, makeRequest('/', { cookie: s.cookies.pm })),
    );
    expect(dashboard.attention).toContainEqual({
      kind: 'work-signs',
      projectId: s.project.id,
      projectName: 'Sentiment',
      userId: s.ann.id,
      names: ['Ann'],
      count: 1,
    });
  });

  it('the tasks behind it can be listed alone', async () => {
    const s = await withSign();
    await work(s.project, [[s.ann, usual]], 5);
    const page = payload<Page>(await pageOf(s, s.ann, s.cookies.pm, `?sign=${s.sign.id}`));
    expect(page.behind).toMatchObject({ tasks: 60 });
    expect(page).toMatchObject({ page: { total: 60 } });
    // on somebody else's page, or gone: the whole list
    const other = payload<Page>(await pageOf(s, s.others[0], s.cookies.pm, `?sign=${s.sign.id}`));
    expect(other.behind).toBeUndefined();
  });

  it('reviewers do not, and are not told that there is one', async () => {
    const s = await withSign();
    const reviewer = await s.member('Rae', 'REVIEWER');
    await addToProject(s.project.id, reviewer);
    const cookie = await cookieFor(reviewer, s.org.id);
    const page = payload<Page>(await pageOf(s, s.ann, cookie, `?sign=${s.sign.id}`));
    expect(page).not.toHaveProperty('signs');
    expect(page).not.toHaveProperty('behind');
    expect(page.work.length).toBeGreaterThan(0);
    const said = await post(s, s.ann, cookie, { intent: 'sign-reviews', signId: s.sign.id });
    expect(statusOf(said)).toBe(403);
  });

  it('annotators and other organisations get nothing', async () => {
    const s = await withSign();
    const own = await cookieFor(s.ann, s.org.id);
    expect(statusOf(await pageOf(s, s.ann, own))).toBe(403);
    const dashboard = payload(await run(dashboardLoader, makeRequest('/', { cookie: own })));
    expect(dashboard).toMatchObject({ attention: null });
    expect(JSON.stringify(dashboard)).not.toMatch(/sign of|work-signs/);

    const elsewhere = await createOrg('Other');
    const stranger = await createMember(elsewhere.id, 'ADMIN');
    const cookie = await cookieFor(stranger, elsewhere.id);
    expect(statusOf(await pageOf(s, s.ann, cookie))).toBe(404);
    const form = { intent: 'sign-reviews', signId: s.sign.id };
    expect(statusOf(await post(s, s.ann, cookie, form))).toBe(404);
    // nor through a project of their own
    const mine = await createTestProject(elsewhere.id);
    expect(await decideSign(mine, s.sign.id, { reviews: true }, stranger.id)).toEqual({
      ok: false,
      error: 'not_found',
    });
  });

  it('an admin who labels does not see or decide one about themselves', async () => {
    const s = await withSign('ADMIN');
    const cookie = await cookieFor(s.ann, s.org.id);
    expect(payload<Page>(await pageOf(s, s.ann, cookie)).signs).toMatchObject({
      open: [],
      decided: [],
    });
    expect(await needsAttention(s.org.id, new Date(), s.ann.id)).toEqual([]);
    expect(await needsAttention(s.org.id, new Date(), s.pm.id)).toHaveLength(1);
    await post(s, s.ann, cookie, { intent: 'sign-reviews', signId: s.sign.id });
    expect(await prisma.workSign.findFirstOrThrow()).toMatchObject({ state: 'OPEN' });
  });
});

describe('what a manager does with it', () => {
  async function withSign() {
    const s = await setup();
    await work(s.project, everybody(s, alwaysPositive), 60);
    await lookForSigns(s.project.id);
    const sign = await prisma.workSign.findFirstOrThrow();
    const say = (form: Record<string, string>) =>
      post(s, s.ann, s.cookies.pm, { signId: sign.id, ...form });
    return { ...s, sign, say };
  }

  it('puts it aside with a reason; it stays away until there is as much new work', async () => {
    const s = await withSign();
    const empty = await s.say({ intent: 'sign-aside', reason: '  ' });
    expect(statusOf(empty)).toBe(400);
    expect(payload(empty)).toMatchObject({ signId: s.sign.id });

    const done = await s.say({ intent: 'sign-aside', reason: 'Only praise in that batch' });
    expect(locationOf(done)).toBe(`/projects/${s.project.id}/annotators/${s.ann.id}`);
    expect(await prisma.workSign.findFirstOrThrow()).toMatchObject({
      state: 'ASIDE',
      reason: 'Only praise in that batch',
      decidedByName: 'Pat',
      openKey: null,
    });
    expect(await trail('sign.put_aside')).toMatchObject([
      {
        actorId: s.pm.id,
        projectId: s.project.id,
        detail: { userName: 'Ann', reason: 'Only praise in that batch' },
      },
    ]);
    expect(await prisma.annotatorHold.count()).toBe(0);

    // the same work, a revision of it, and too little new work
    await prisma.assignment.updateMany({
      where: { userId: s.ann.id },
      data: { submittedAt: new Date() },
    });
    await lookForSigns(s.project.id);
    await work(s.project, everybody(s, alwaysPositive), 45);
    await lookForSigns(s.project.id);
    expect(await prisma.workSign.count()).toBe(1);
    // as much as it was about
    await work(s.project, everybody(s, alwaysPositive), 20);
    await lookForSigns(s.project.id);
    expect(await prisma.workSign.findMany({ where: { state: 'OPEN' } })).toMatchObject([
      { userId: s.ann.id, tasks: 65 },
    ]);
  });

  it('has further work reviewed, and what was handed in stays as it is', async () => {
    const s = await withSign();
    const before = await prisma.assignment.findMany({ orderBy: { id: 'asc' } });
    await s.say({ intent: 'sign-reviews' });
    expect(await prisma.annotatorHold.findMany()).toMatchObject([
      { userId: s.ann.id, offQueueAt: null },
    ]);
    expect(await prisma.assignment.findMany({ orderBy: { id: 'asc' } })).toEqual(before);
    expect(await trail('sign.reviews')).toHaveLength(1);
    // in a project that reviews nothing
    await createTasks(s.project.id, [{ text: 'next' }]);
    const next = await submitWork(s.project, s.ann.id, label('positive'));
    expect(next).toMatchObject({ reviewStatus: 'PENDING', reviewSample: 'PERSON' });
    const page = payload<Page>(await pageOf(s, s.ann, s.cookies.pm));
    expect(page.signs?.decided).toMatchObject([{ reviews: true, decidedByName: 'Pat' }]);
    expect(page.signs?.reviewAllAt).toBeInstanceOf(Date);
  });

  it('leaves the date of a measure that is in force', async () => {
    const s = await withSign();
    const reviewAllAt = new Date('2026-12-01T00:00:00Z');
    await prisma.annotatorHold.create({
      data: { projectId: s.project.id, userId: s.ann.id, reviewAllAt },
    });
    await s.say({ intent: 'sign-reviews' });
    expect(await prisma.annotatorHold.findFirstOrThrow()).toMatchObject({ reviewAllAt });
  });

  it('two managers at once: one decides, the other is told', async () => {
    const s = await withSign();
    const done = await Promise.all([
      decideSign(s.project, s.sign.id, { reviews: true }, s.pm.id),
      decideSign(s.project, s.sign.id, { reviews: false, reason: 'fine' }, s.pm.id),
    ]);
    expect(done.filter((d) => d.ok)).toHaveLength(1);
    expect(done).toContainEqual({ ok: false, error: 'decided' });
    const entries = [...(await trail('sign.reviews')), ...(await trail('sign.put_aside'))];
    expect(entries).toHaveLength(1);
  });

  it('a decision made while the job reads is not undone by it', async () => {
    const s = await withSign();
    await lookForSigns(s.project.id, new Date(), async () => {
      const decided = await decideSign(
        s.project,
        s.sign.id,
        { reviews: false, reason: 'fine' },
        s.pm.id,
      );
      return decided.ok;
    });
    expect(await prisma.workSign.findMany()).toMatchObject([{ id: s.sign.id, state: 'ASIDE' }]);
  });

  it('a sign about two people is on both pages, and reviews are for both', async () => {
    const s = await setup();
    // hard gold tasks: the two are wrong in the same way, the others in their own
    const LABELS = ['a', 'b', 'c', 'd', 'e'];
    const schema = { ...SCHEMA_TEMPLATES.text_classification, labels: LABELS };
    await prisma.project.update({ where: { id: s.project.id }, data: { schema } });
    const off =
      (by: (nth: number) => number): Does =>
      (nth) => ({
        answer: label(LABELS[(nth + by(nth)) % 5]),
      });
    const same = off((nth) => (nth % 2 ? 1 + (nth % 3) : 0));
    const [ben, cleo, dan] = s.others;
    const tasks = await work(
      s.project,
      [
        [s.ann, same],
        [ben, same],
        [cleo, off((nth) => (nth % 3 ? 0 : 4))],
        [dan, off((nth) => (nth % 5 ? 0 : 1))],
      ],
      90,
    );
    for (const [nth, { id }] of tasks.entries()) {
      await prisma.task.update({
        where: { id },
        data: { isGold: true, goldAnswer: label(LABELS[nth % 5]) },
      });
    }
    await lookForSigns(s.project.id);
    const signs = await prisma.workSign.findMany();
    expect(signs).toMatchObject([{ kind: 'PAIR', facts: { count: 45, tasks: 45, shared: 90 } }]);
    for (const [person, other] of [
      [s.ann, ben],
      [ben, s.ann],
    ]) {
      const page = payload<Page>(await pageOf(s, person, s.cookies.pm));
      expect(page.signs?.open).toMatchObject([{ other: { id: other.id } }]);
      expect(page.signs?.open[0].sentence).toContain(`${person.name} and ${other.name} both did`);
    }
    const names = (await needsAttention(s.org.id)).flatMap((i) =>
      i.kind === 'work-signs' ? [i.names.sort()] : [],
    );
    expect(names).toEqual([['Ann', 'Ben']]);
    await post(s, ben, s.cookies.pm, { intent: 'sign-reviews', signId: signs[0].id });
    const held = await prisma.annotatorHold.findMany({ where: { reviewAllAt: { not: null } } });
    expect(held.map((h) => h.userId).sort()).toEqual([s.ann.id, ben.id].sort());
    await lookForSigns(s.project.id);
    expect(await prisma.workSign.count({ where: { state: 'OPEN' } })).toBe(0);
  });
});
