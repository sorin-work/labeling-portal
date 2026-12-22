import { beforeEach, describe, expect, it } from 'vitest';

import { COMMENT_EDIT_MINUTES, COMMENTS_PER_WINDOW, MAX_OPEN_THREADS } from '~/domain/comments';
import type { CurrentUser } from '~/lib/auth.server';
import {
  countOpenThreads,
  openThread,
  panelView,
  replyToThread,
  type PanelView,
  type ThreadView,
} from '~/models/comments.server';
import { listNotifications } from '~/models/notifications.server';
import { claimNextTask, releaseAssignment } from '~/models/queue.server';
import { recordReview } from '~/models/reviews.server';
import { action, loader } from '~/routes/comment-threads';
import { loader as threadPage } from '~/routes/comment-thread';
import { loader as ownPage } from '~/routes/comments';
import { loader as projectPage } from '~/routes/project-comments';
import { loader as projectLayout } from '~/routes/project-layout';

import {
  addToProject,
  cookieFor,
  createMember,
  createOrg,
  createTasks,
  createTestProject,
  makeRequest,
  prisma,
  resetDb,
  run,
  statusOf,
  submitWork,
} from './helpers';

const NER = {
  kind: 'ner',
  textField: 'text',
  entities: [{ name: 'PERSON' }, { name: 'PLACE' }],
};

let keys = 0;
const newKey = () => `test-key-${String((keys += 1)).padStart(10, '0')}`;

type Person = { id: string; name: string; email: string };

async function setup(schema?: object) {
  const org = await createOrg();
  const project = await createTestProject(org.id, { name: 'Sentiment', overlap: 2, schema });
  await createTasks(project.id, [
    { id: 'row-1', text: 'Ada went to Paris.' },
    { id: 'row-2', text: 'Bob stayed.' },
    { id: 'row-3', text: 'Cid left.' },
  ]);
  const ann = await createMember(org.id, 'ANNOTATOR', { name: 'Ann Smith' });
  const ben = await createMember(org.id, 'ANNOTATOR', { name: 'Ben Okafor' });
  const reviewer = await createMember(org.id, 'REVIEWER', { name: 'Rafael Costa' });
  const outside = await createMember(org.id, 'REVIEWER', { name: 'Olga Outside' });
  const pm = await createMember(org.id, 'PROJECT_MANAGER', { name: 'Priya Natarajan' });
  const admin = await createMember(org.id, 'ADMIN', { name: 'Ada Admin' });
  await addToProject(project.id, ann, ben, reviewer);
  return { org, project, ann, ben, reviewer, outside, pm, admin };
}
type Setup = Awaited<ReturnType<typeof setup>>;

async function as(s: { org: { id: string } }, person: Person): Promise<CurrentUser> {
  const membership = await prisma.membership.findUniqueOrThrow({
    where: { orgId_userId: { orgId: s.org.id, userId: person.id } },
    select: { id: true, orgId: true, role: true },
  });
  return { user: { id: person.id, email: person.email, name: person.name }, membership };
}

type Reply = {
  ok: boolean;
  thread: ThreadView;
  unknown: string[];
  error?: string;
  message?: string;
  released?: boolean;
};

/** Posts to the panel's route the way the page does. */
async function post(s: Setup, person: Person, form: Record<string, string>) {
  const result = (await run(
    action,
    makeRequest('/comment-threads', { cookie: await cookieFor(person, s.org.id), form }),
  )) as Response;
  return { status: result.status, headers: result.headers, body: (await result.json()) as Reply };
}

async function read(s: Setup, person: Person, query: Record<string, string>) {
  const result = (await run(
    loader,
    makeRequest(`/comment-threads?${new URLSearchParams(query)}`, {
      cookie: await cookieFor(person, s.org.id),
    }),
  )) as Response;
  const text = await result.text();
  return { status: result.status, text, view: JSON.parse(text) as PanelView };
}

const open = (s: Setup, person: Person, about: Record<string, string>, body = 'Why?') =>
  post(s, person, { intent: 'open', body, key: newKey(), ...about });

const claim = async (s: Setup, person: Person) => {
  const project = await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } });
  const claimed = await claimNextTask(project, person.id);
  if (!claimed.ok) throw new Error(claimed.reason);
  return claimed.assignment;
};

const told = async (person: Person) =>
  (
    await prisma.notification.findMany({
      where: { userId: person.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    })
  ).map((n) => n.kind);

describe('who sees which thread', () => {
  beforeEach(resetDb);

  it('shows a question to its annotator, the reviewers and the managers, and to nobody else', async () => {
    const s = await setup();
    const work = await claim(s, s.ann);
    const { status, body } = await open(s, s.ann, { assignmentId: work.id });
    expect(status).toBe(200);
    const id = body.thread.id;
    const taskId = work.taskId;
    await submitWork(s.project, s.ben.id, { labels: ['positive'] });
    const benWork = await prisma.assignment.findFirstOrThrow({ where: { userId: s.ben.id } });
    expect(benWork.taskId).toBe(taskId);

    // the annotator, and the reviewers and managers wherever they look
    expect((await read(s, s.ann, { assignmentId: work.id })).view.threads).toHaveLength(1);
    for (const person of [s.reviewer, s.pm, s.admin]) {
      expect((await read(s, person, { taskId })).view.threads.map((t) => t.id)).toEqual([id]);
      expect((await read(s, person, { threadId: id })).status).toBe(200);
      const page = await run(
        threadPage,
        makeRequest(`/comments/${id}`, { cookie: await cookieFor(person, s.org.id) }),
        { threadId: id },
      );
      expect(statusOf(page)).toBe(200);
    }

    // the other annotator of the same task sees none of it, not even that there is one
    const mine = await read(s, s.ben, { assignmentId: benWork.id });
    expect(mine.view.threads).toEqual([]);
    expect(mine.text).not.toContain('Ann');
    const missing = await read(s, s.ben, { threadId: 'no-such-thread' });
    expect(missing.status).toBe(404);
    const queries: Array<Record<string, string>> = [
      { threadId: id },
      { assignmentId: work.id },
      { taskId },
      { taskId: 'no-such-task' },
      { assignmentId: 'no-such-assignment' },
    ];
    for (const query of queries) {
      const refused = await read(s, s.ben, query);
      expect(refused.status, JSON.stringify(query)).toBe(404);
      expect(refused.text).toBe(missing.text);
    }
    const page = await run(
      threadPage,
      makeRequest(`/comments/${id}`, { cookie: await cookieFor(s.ben, s.org.id) }),
      { threadId: id },
    );
    expect(statusOf(page)).toBe(404);

    // a reviewer who is not on the project is no reader either
    expect((await read(s, s.outside, { threadId: id })).status).toBe(404);
    expect((await read(s, s.outside, { taskId })).status).toBe(404);
  });

  it('refuses every action on a thread that someone may not see, as if it were not there', async () => {
    const s = await setup();
    const work = await claim(s, s.ann);
    const { thread } = (await open(s, s.ann, { assignmentId: work.id })).body;
    const comment = thread.comments[0].id;
    const attempts: Array<Record<string, string>> = [
      { intent: 'reply', threadId: thread.id, body: 'hi', key: newKey() },
      { intent: 'resolve', threadId: thread.id },
      { intent: 'reopen', threadId: thread.id },
      { intent: 'edit', commentId: comment, body: 'hi' },
      { intent: 'remove', commentId: comment },
      { intent: 'open', assignmentId: work.id, body: 'hi', key: newKey() },
      { intent: 'open', taskId: work.taskId, body: 'hi', key: newKey() },
    ];
    const other = await createOrg('Other');
    const stranger = await createMember(other.id, 'ADMIN', { name: 'Stranger' });
    for (const form of attempts) {
      for (const [person, at] of [
        [s.ben, s],
        [s.outside, s],
        [stranger, { ...s, org: other }],
      ] as Array<[Person, Setup]>) {
        const refused = await post(at, person, form);
        expect([refused.status, refused.body.error], form.intent).toEqual([404, 'not_found']);
      }
    }
    // an annotator cannot start a thread on the task itself, on their own task either
    expect((await open(s, s.ann, { taskId: work.taskId })).status).toBe(404);
    expect(await prisma.comment.count()).toBe(1);
    expect(await prisma.commentThread.count({ where: { status: 'OPEN' } })).toBe(1);
  });

  it('shows an annotator a thread that a reviewer opened on their submission, and not one on the task', async () => {
    const s = await setup();
    const work = await submitWork(s.project, s.ann.id, { labels: ['positive'] });
    const theirs = await open(s, s.reviewer, { assignmentId: work.id }, 'Look at the end again.');
    const internal = await open(s, s.reviewer, { taskId: work.taskId }, '@Ann Smith is this odd?');
    expect([theirs.status, internal.status]).toEqual([200, 200]);

    const mine = await read(s, s.ann, { assignmentId: work.id });
    expect(mine.view.threads.map((t) => t.id)).toEqual([theirs.body.thread.id]);
    expect(mine.text).not.toContain('is this odd');
    expect((await read(s, s.ann, { threadId: internal.body.thread.id })).status).toBe(404);

    // naming someone who may not see the thread tells nobody and gives no access
    expect(internal.body.unknown).toEqual(['Ann']);
    expect(await told(s.ann)).toEqual(['comment.opened']);
    // the review page has the threads on this submission and those on the task
    const review = await read(s, s.reviewer, { assignmentId: work.id });
    expect(review.view.threads).toHaveLength(2);
  });

  it('closes the threads with the project, and to someone who left it', async () => {
    const s = await setup();
    const work = await submitWork(s.project, s.ann.id, { labels: ['positive'] });
    const { thread } = (await open(s, s.ann, { assignmentId: work.id })).body;
    await prisma.project.update({ where: { id: s.project.id }, data: { status: 'ARCHIVED' } });
    expect((await read(s, s.ann, { threadId: thread.id })).status).toBe(404);
    expect((await read(s, s.reviewer, { threadId: thread.id })).status).toBe(404);
    expect((await read(s, s.pm, { threadId: thread.id })).status).toBe(200);

    await prisma.project.update({ where: { id: s.project.id }, data: { status: 'ACTIVE' } });
    await prisma.projectMember.deleteMany({ where: { userId: s.ann.id } });
    expect((await read(s, s.ann, { threadId: thread.id })).status).toBe(404);
    // the reviewer is told that a reply will not reach them, and it does not
    const staff = await read(s, s.reviewer, { threadId: thread.id });
    expect(staff.view.threads[0].annotatorSees).toBe(false);
    const reply = await post(s, s.reviewer, {
      intent: 'reply',
      threadId: thread.id,
      body: '@Ann Smith it is.',
      key: newKey(),
    });
    expect(reply.body.unknown).toEqual(['Ann']);
    expect(await told(s.ann)).toEqual([]);
  });

  it('takes a role change into account: who wrote as a reviewer does not keep the view', async () => {
    const s = await setup();
    const work = await submitWork(s.project, s.ann.id, { labels: ['positive'] });
    const { thread } = (await open(s, s.reviewer, { assignmentId: work.id })).body;
    await prisma.membership.updateMany({
      where: { userId: s.reviewer.id },
      data: { role: 'ANNOTATOR' },
    });
    expect((await read(s, s.reviewer, { threadId: thread.id })).status).toBe(404);
    // and hears of no more replies
    await post(s, s.ann, { intent: 'reply', threadId: thread.id, body: 'Ok.', key: newKey() });
    expect(await told(s.reviewer)).toEqual([]);
  });

  it('counts and lists for reviewers what they see, and for annotators only their own', async () => {
    const s = await setup();
    const annWork = await submitWork(s.project, s.ann.id, { labels: ['positive'] });
    const benWork = await submitWork(s.project, s.ben.id, { labels: ['positive'] });
    await open(s, s.ann, { assignmentId: annWork.id }, 'From Ann');
    await open(s, s.ben, { assignmentId: benWork.id }, 'From Ben');
    await open(s, s.pm, { taskId: annWork.taskId }, 'Between us');

    expect(await countOpenThreads(await as(s, s.reviewer), s.project)).toBe(3);
    expect(await countOpenThreads(await as(s, s.ann), s.project)).toBe(1);
    expect(await countOpenThreads(await as(s, s.outside), s.project)).toBe(0);

    const get = async (person: Person, route: typeof projectPage | typeof projectLayout) =>
      run(route, makeRequest('/x', { cookie: await cookieFor(person, s.org.id) }), {
        projectId: s.project.id,
      });
    const layout = (await get(s.reviewer, projectLayout)) as { openThreads: number };
    expect(layout.openThreads).toBe(3);
    const annLayout = (await get(s.ann, projectLayout)) as { openThreads: number };
    expect(annLayout.openThreads).toBe(0);

    const listed = (await get(s.reviewer, projectPage)) as {
      threads: Array<{ last: { text: string }; waiting: boolean }>;
    };
    expect(listed.threads.map((t) => [t.last.text, t.waiting])).toEqual([
      ['From Ann', true],
      ['From Ben', true],
      ['Between us', false],
    ]);
    expect(statusOf(await get(s.ann, projectPage))).toBe(403);
    expect(statusOf(await get(s.outside, projectPage))).toBe(404);

    const own = (await run(
      ownPage,
      makeRequest('/comments', { cookie: await cookieFor(s.ann, s.org.id) }),
    )) as { threads: Array<{ last: { text: string } }> };
    expect(own.threads.map((t) => t.last.text)).toEqual(['From Ann']);
  });
});

describe('gold', () => {
  beforeEach(resetDb);

  /** Every key and every value that is not an id, a name or a time of its own. */
  const shape = (text: string) =>
    text
      .replace(/"(id|assignmentId|ref|createdAt|editableUntil|resolvedAt)":"[^"]*"/g, '"$1":"~"')
      .replace(/"text":"[^"]*"/g, '');

  it('reads the same to the annotator as any other task, in every answer they get', async () => {
    const s = await setup();
    const [plain, gold] = await prisma.task.findMany({ orderBy: { position: 'asc' } });
    await prisma.task.update({
      where: { id: gold.id },
      // a gold copy has no external id and sits on another task's position
      data: {
        isGold: true,
        goldAnswer: { labels: ['positive'] },
        externalId: null,
        data: { text: 'Bob stayed.' },
        goldSourceId: plain.id,
      },
    });
    const seen: string[][] = [];
    for (const task of [plain, gold]) {
      const work = await prisma.assignment.create({
        data: {
          projectId: s.project.id,
          taskId: task.id,
          userId: s.ann.id,
          status: task === plain ? 'RELEASED' : 'ACTIVE',
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      const asked = await open(s, s.ann, { assignmentId: work.id });
      const reply = await post(s, s.reviewer, {
        intent: 'reply',
        threadId: asked.body.thread.id,
        body: 'Yes.',
        key: newKey(),
      });
      expect(reply.status).toBe(200);
      const single = await read(s, s.ann, { threadId: asked.body.thread.id });
      const idField = await open(s, s.ann, {
        assignmentId: work.id,
        anchor: JSON.stringify({ on: 'field', field: 'id' }),
      });
      seen.push([shape(JSON.stringify(asked.body)), shape(single.text), JSON.stringify(idField)]);
      const everything = JSON.stringify([asked.body, single.view]).toLowerCase();
      expect(everything).not.toContain('gold');
      expect(everything).not.toContain(task.id);
      expect(everything).not.toContain('external');
      expect(everything).not.toContain('position');
    }
    expect(seen[1]).toEqual(seen[0]);

    // the notices name the reference of the claim, never the task's number
    const { notifications } = await listNotifications(s.ann.id, s.org.id);
    expect(notifications).toHaveLength(2);
    for (const n of notifications) {
      expect(n.text).toMatch(
        /^Rafael Costa replied to a comment on your work [A-Z0-9]{6} in “Sentiment”\.$/,
      );
    }
    const stored = await prisma.notification.findMany({ where: { userId: s.ann.id } });
    for (const n of stored) expect(JSON.stringify(n.detail)).not.toMatch(/position|gold/);
  });

  it('shows the earlier question next to a gold copy as it does next to the task itself', async () => {
    const s = await setup();
    const first = await claim(s, s.ann);
    await open(s, s.ann, { assignmentId: first.id }, 'What about this one?');
    await releaseAssignment(first.id, s.ann.id);
    const source = await prisma.task.findUniqueOrThrow({ where: { id: first.taskId } });
    const copy = await prisma.task.create({
      data: {
        projectId: s.project.id,
        batchId: source.batchId,
        position: 2,
        data: { text: 'Ada went to Paris.' },
        isGold: true,
        goldAnswer: { labels: ['positive'] },
        goldSourceId: source.id,
      },
    });
    const views = [];
    for (const taskId of [source.id, copy.id]) {
      const again = await prisma.assignment.create({
        data: {
          projectId: s.project.id,
          taskId,
          userId: s.ann.id,
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      const view = await read(s, s.ann, { assignmentId: again.id });
      expect(view.view.threads.map((t) => t.comments[0].body)).toEqual(['What about this one?']);
      views.push(shape(view.text));
      await prisma.assignment.delete({ where: { id: again.id } });
    }
    expect(views[1]).toEqual(views[0]);
  });

  it('is said to reviewers and managers, but not to an admin about their own work', async () => {
    const s = await setup();
    await prisma.task.updateMany({ data: { isGold: true, goldAnswer: { labels: ['positive'] } } });
    const work = await claim(s, s.ann);
    const { thread } = (await open(s, s.ann, { assignmentId: work.id })).body;
    for (const person of [s.reviewer, s.pm]) {
      expect((await read(s, person, { threadId: thread.id })).view.gold).toBe(true);
    }
    const listed = (await run(
      projectPage,
      makeRequest('/x', { cookie: await cookieFor(s.reviewer, s.org.id) }),
      { projectId: s.project.id },
    )) as { threads: Array<{ gold: boolean }> };
    expect(listed.threads.map((t) => t.gold)).toEqual([true]);

    const adminWork = await claim(s, s.admin);
    const own = await open(s, s.admin, { assignmentId: adminWork.id });
    const view = await read(s, s.admin, { assignmentId: adminWork.id });
    expect(view.view.own).toBe(true);
    expect(view.text).not.toContain('gold');
    expect(JSON.stringify(own.body)).not.toContain('gold');
    // nor by the import id, which a gold copy lacks, in the project's list
    const forAdmin = (await run(
      projectPage,
      makeRequest('/x', { cookie: await cookieFor(s.admin, s.org.id) }),
      { projectId: s.project.id },
    )) as { threads: Array<{ gold: boolean; task: unknown; annotator: string | null }> };
    expect(forAdmin.threads.map((t) => [t.annotator, t.gold, t.task === null])).toEqual([
      ['Ann Smith', true, false],
      [null, false, true],
    ]);
  });
});

describe('asking and the claim', () => {
  beforeEach(resetDb);

  it('keeps the claim as it is: no time is added and nothing is submitted', async () => {
    const s = await setup();
    const work = await claim(s, s.ann);
    const before = await prisma.assignment.findUniqueOrThrow({ where: { id: work.id } });
    const asked = await open(s, s.ann, { assignmentId: work.id });
    await post(s, s.ann, {
      intent: 'reply',
      threadId: asked.body.thread.id,
      body: 'Also this.',
      key: newKey(),
    });
    expect(await prisma.assignment.findUniqueOrThrow({ where: { id: work.id } })).toEqual(before);
  });

  it('can let the task go with the question, once, and the answer still finds them', async () => {
    const s = await setup();
    const work = await claim(s, s.ann);
    const form = {
      intent: 'open',
      assignmentId: work.id,
      body: 'Is this one ours?',
      key: newKey(),
      letGo: '1',
    };
    const asked = await post(s, s.ann, form);
    expect(asked.body.released).toBe(true);
    expect(asked.headers.get('Set-Cookie')).toBeTruthy();
    const after = await prisma.assignment.findUniqueOrThrow({ where: { id: work.id } });
    expect([after.status, after.draft]).toEqual(['RELEASED', null]);

    // the same post again: no second question, and a new claim is left alone
    const again = await claim(s, s.ann);
    expect(again.id).not.toBe(work.id);
    const repeated = await post(s, s.ann, form);
    expect(repeated.status).toBe(200);
    expect(repeated.body.released).toBe(false);
    expect(await prisma.commentThread.count()).toBe(1);
    expect((await prisma.assignment.findUniqueOrThrow({ where: { id: again.id } })).status).toBe(
      'ACTIVE',
    );

    await post(s, s.reviewer, {
      intent: 'reply',
      threadId: asked.body.thread.id,
      body: 'It is.',
      key: newKey(),
    });
    const [notice] = await prisma.notification.findMany({ where: { userId: s.ann.id } });
    expect(notice.link).toBe(`/comments/${asked.body.thread.id}`);
    expect((await read(s, s.ann, { threadId: asked.body.thread.id })).status).toBe(200);
    // back on the same task, the question and its answer are there
    const view = await read(s, s.ann, { assignmentId: again.id });
    expect(again.taskId).toBe(work.taskId);
    expect(view.view.threads[0].comments.map((c) => c.body)).toEqual([
      'Is this one ours?',
      'It is.',
    ]);
  });

  it('lets nobody release a claim of someone else through a comment', async () => {
    const s = await setup();
    const work = await claim(s, s.ann);
    const refused = await open(s, s.pm, { assignmentId: work.id, letGo: '1' });
    expect([refused.status, refused.body.error]).toEqual([409, 'not_submitted']);
    expect((await prisma.assignment.findUniqueOrThrow({ where: { id: work.id } })).status).toBe(
      'ACTIVE',
    );
  });
});

describe('notices', () => {
  beforeEach(resetDb);

  it('tell who is named and who took part, each once, and say nothing of the text', async () => {
    const s = await setup();
    const work = await submitWork(s.project, s.ann.id, { labels: ['positive'] });
    const asked = await open(s, s.ann, { assignmentId: work.id }, '@Priya is SECRET right?');
    const threadId = asked.body.thread.id;
    expect(await told(s.pm)).toEqual(['comment.mention']);
    expect(await told(s.reviewer)).toEqual([]);

    await post(s, s.reviewer, {
      intent: 'reply',
      threadId,
      body: 'Yes. @Ann Smith @Rafael Costa',
      key: newKey(),
    });
    // named and taking part: one notice; naming oneself: none
    expect(await told(s.ann)).toEqual(['comment.mention']);
    expect(await told(s.reviewer)).toEqual([]);

    await post(s, s.ann, { intent: 'reply', threadId, body: 'Thanks', key: newKey() });
    expect(await told(s.reviewer)).toEqual(['comment.reply']);
    // only named, never wrote: a mention is not a subscription
    expect(await told(s.pm)).toEqual(['comment.mention']);

    const all = JSON.stringify(await prisma.notification.findMany());
    expect(all).not.toContain('SECRET');
    expect(all).not.toContain('positive');
  });

  it('offer an annotator the reviewers and managers of the project, and no other name', async () => {
    const s = await setup();
    const work = await claim(s, s.ann);
    const { view, text } = await read(s, s.ann, { assignmentId: work.id });
    expect(view.people).toEqual([
      { name: 'Ada Admin', role: 'Admin' },
      { name: 'Priya Natarajan', role: 'Project manager' },
      { name: 'Rafael Costa', role: 'Reviewer' },
    ]);
    expect(text).not.toContain('Ben');
    expect(text).not.toContain('Olga');
    expect(text).not.toContain('@example.test');
    // another annotator reads like a name nobody has
    const asked = await open(s, s.ann, { assignmentId: work.id }, '@Ben Okafor @Nobody @Olga');
    expect(asked.body.unknown).toEqual(['Ben', 'Nobody', 'Olga']);
    expect(await told(s.ben)).toEqual([]);
  });

  it('take a question about a decision to the reviewer who made it', async () => {
    const s = await setup();
    const work = await submitWork(s.project, s.ann.id, { labels: ['positive'] });
    await recordReview(work.id, s.reviewer.id, {
      decision: 'SEND_BACK',
      qaScore: 2,
      feedback: 'No.',
    });
    await open(s, s.ann, { assignmentId: work.id }, 'What is wrong with it?');
    expect(await told(s.reviewer)).toEqual(['comment.opened']);
  });
});

describe('posting', () => {
  beforeEach(resetDb);

  it('makes one comment of a repeated post, one after the other or at the same moment', async () => {
    const s = await setup();
    const work = await submitWork(s.project, s.ann.id, { labels: ['positive'] });
    const form = { intent: 'open', assignmentId: work.id, body: '@Ann Smith hm', key: newKey() };
    const opened = await Promise.all([1, 2, 3, 4].map(() => post(s, s.reviewer, form)));
    expect(new Set(opened.map((o) => o.body.thread.id)).size).toBe(1);
    expect((await post(s, s.reviewer, form)).body.thread.id).toBe(opened[0].body.thread.id);
    expect(await prisma.commentThread.count()).toBe(1);

    const reply = {
      intent: 'reply',
      threadId: opened[0].body.thread.id,
      body: 'Ok.',
      key: newKey(),
    };
    const replies = await Promise.all([1, 2, 3].map(() => post(s, s.ann, reply)));
    expect(replies.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await prisma.comment.count()).toBe(2);
    // and told people once
    expect(await told(s.ann)).toEqual(['comment.mention']);
    expect(await told(s.reviewer)).toEqual(['comment.reply']);
    // two people can come up with the same key
    const other = await post(s, s.pm, reply);
    expect(other.body.thread.comments).toHaveLength(3);
  });

  it('refuses empty and long comments, a missing key and another site', async () => {
    const s = await setup();
    const work = await claim(s, s.ann);
    const about = { assignmentId: work.id };
    expect((await open(s, s.ann, about, '  ')).status).toBe(400);
    expect((await open(s, s.ann, about, 'x'.repeat(2001))).status).toBe(400);
    expect((await open(s, s.ann, { ...about, key: '' })).status).toBe(400);
    expect((await open(s, s.ann, { ...about, anchor: '{"on":"moon"}' })).status).toBe(400);
    expect((await post(s, s.ann, { intent: 'dance' })).status).toBe(400);
    const cookie = await cookieFor(s.ann, s.org.id);
    const foreign = (await run(
      action,
      makeRequest('/comment-threads', {
        cookie,
        form: { intent: 'open', ...about, body: 'x', key: newKey() },
        headers: { Origin: 'https://evil.example' },
      }),
    )) as Response;
    expect(foreign.status).toBe(403);
    expect(await prisma.comment.count()).toBe(0);
    // a NUL would be an error in the database
    expect((await open(s, s.ann, about, 'a\u0000b')).body.thread.comments[0].body).toBe('ab');
  });

  it('has a limit per person, which refused texts and repeats do not use up', async () => {
    const s = await setup();
    const work = await submitWork(s.project, s.ann.id, { labels: ['positive'] });
    const first = { intent: 'open', assignmentId: work.id, body: 'One', key: newKey() };
    const { thread } = (await post(s, s.ann, first)).body;
    const reply = () =>
      post(s, s.ann, { intent: 'reply', threadId: thread.id, body: 'More', key: newKey() });
    for (let i = 1; i < COMMENTS_PER_WINDOW; i += 1) expect((await reply()).status).toBe(200);
    expect((await post(s, s.ann, first)).status).toBe(200);
    const refused = await reply();
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0);
    // the first one again is still answered with what it made
    expect((await post(s, s.ann, first)).status).toBe(200);
    expect(
      (
        await post(s, s.reviewer, {
          intent: 'reply',
          threadId: thread.id,
          body: 'x',
          key: newKey(),
        })
      ).status,
    ).toBe(200);
  });

  it('stops at a number of open threads in one place', async () => {
    const s = await setup();
    const work = await submitWork(s.project, s.ann.id, { labels: ['positive'] });
    const current = await as(s, s.ann);
    for (let i = 0; i <= MAX_OPEN_THREADS; i += 1) {
      const result = await openThread(current, {
        about: { assignmentId: work.id },
        body: `Question ${i}`,
        anchor: '',
        key: newKey(),
      });
      expect(result.ok || result.error).toBe(i < MAX_OPEN_THREADS ? true : 'full');
    }
  });

  it('deletes the threads with their batch', async () => {
    const s = await setup();
    const work = await claim(s, s.ann);
    await open(s, s.ann, { assignmentId: work.id });
    await prisma.batch.deleteMany({});
    expect(await prisma.comment.count()).toBe(0);
  });
});

describe('resolving, changing and removing', () => {
  beforeEach(resetDb);

  it('resolves and reopens, and a reply opens a resolved thread again', async () => {
    const s = await setup();
    const work = await submitWork(s.project, s.ann.id, { labels: ['positive'] });
    const remark = (await open(s, s.reviewer, { assignmentId: work.id })).body.thread;
    // a reviewer's remark is not the annotator's to settle; their own question is
    expect((await post(s, s.ann, { intent: 'resolve', threadId: remark.id })).status).toBe(403);
    const asked = (await open(s, s.ann, { assignmentId: work.id })).body.thread;
    const resolved = await post(s, s.ann, { intent: 'resolve', threadId: asked.id });
    expect([resolved.body.thread.status, resolved.body.thread.resolvedBy]).toEqual([
      'RESOLVED',
      'Ann Smith',
    ]);
    // a second one keeps who was first
    const twice = await post(s, s.pm, { intent: 'resolve', threadId: asked.id });
    expect(twice.body.thread.resolvedBy).toBe('Ann Smith');
    expect(await countOpenThreads(await as(s, s.pm), s.project)).toBe(1);

    const back = await post(s, s.reviewer, {
      intent: 'reply',
      threadId: asked.id,
      body: 'One more thing.',
      key: newKey(),
    });
    expect([back.body.thread.status, back.body.thread.resolvedBy]).toEqual(['OPEN', null]);
    await post(s, s.pm, { intent: 'resolve', threadId: asked.id });
    const reopened = await post(s, s.ann, { intent: 'reopen', threadId: asked.id });
    expect(reopened.body.thread.status).toBe('OPEN');
  });

  it('lets the author change a comment for a while, and tells only who is new in it', async () => {
    const s = await setup();
    const work = await submitWork(s.project, s.ann.id, { labels: ['positive'] });
    const asked = await open(s, s.ann, { assignmentId: work.id }, '@Priya look');
    const id = asked.body.thread.comments[0].id;
    const edited = await post(s, s.ann, {
      intent: 'edit',
      commentId: id,
      body: '@Priya and @Rafael look',
    });
    expect(edited.body.thread.comments[0]).toMatchObject({
      body: '@Priya and @Rafael look',
      edited: true,
      mentions: ['Priya', 'Rafael'],
    });
    expect(await told(s.pm)).toEqual(['comment.mention']);
    expect(await told(s.reviewer)).toEqual(['comment.mention']);

    // a manager can remove it, not rewrite it
    const other = await post(s, s.pm, { intent: 'edit', commentId: id, body: 'mine now' });
    expect([other.status, other.body.error]).toEqual([403, 'not_author']);
    await prisma.comment.update({
      where: { id },
      data: { createdAt: new Date(Date.now() - (COMMENT_EDIT_MINUTES + 1) * 60_000) },
    });
    const late = await post(s, s.ann, { intent: 'edit', commentId: id, body: 'too late' });
    expect([late.status, late.body.error]).toEqual([409, 'too_late']);
  });

  it('removes a comment for managers only, keeps the row and the audit entry, and drops the text', async () => {
    const s = await setup();
    const work = await submitWork(s.project, s.ann.id, { labels: ['positive'] });
    const asked = await open(s, s.ann, { assignmentId: work.id }, 'Call 555 0100');
    const { id } = asked.body.thread.comments[0];
    expect((await post(s, s.reviewer, { intent: 'remove', commentId: id })).status).toBe(403);
    expect((await post(s, s.ann, { intent: 'remove', commentId: id })).status).toBe(403);

    const removed = await Promise.all([
      post(s, s.pm, { intent: 'remove', commentId: id }),
      post(s, s.pm, { intent: 'remove', commentId: id }),
    ]);
    expect(removed.map((r) => r.status)).toEqual([200, 200]);
    const seen = await read(s, s.ann, { assignmentId: work.id });
    expect(seen.view.threads[0].comments[0]).toMatchObject({ removed: true, body: '' });
    const row = await prisma.comment.findUniqueOrThrow({ where: { id } });
    expect([row.body, row.removedById]).toEqual(['', s.pm.id]);
    const entries = await prisma.activity.findMany({ where: { action: 'comment.removed' } });
    expect(entries).toHaveLength(1);
    expect(entries[0].detail).toMatchObject({ userName: 'Ann Smith', position: 1 });
    expect(JSON.stringify(entries)).not.toContain('555');
    // and it cannot be written again
    const edit = await post(s, s.ann, { intent: 'edit', commentId: id, body: 'again' });
    expect(edit.body.error).toBe('removed');
  });
});

describe('what a thread points at', () => {
  beforeEach(resetDb);

  it('keeps the words of a span and says when the answer has changed since', async () => {
    const s = await setup(NER);
    const work = await submitWork(s.project, s.ann.id, {
      spans: [{ start: 12, end: 17, label: 'PLACE' }],
    });
    const asked = await open(s, s.reviewer, {
      assignmentId: work.id,
      anchor: JSON.stringify({ on: 'span', start: 12, end: 17, label: 'PLACE' }),
    });
    expect(asked.body.thread).toMatchObject({ anchorText: 'PLACE “Paris”', anchorChange: null });

    await recordReview(work.id, s.reviewer.id, {
      decision: 'FIX',
      qaScore: 3,
      feedback: '',
      correctedAnswer: { spans: [{ start: 0, end: 3, label: 'PERSON' }] },
    });
    const later = await read(s, s.ann, { assignmentId: work.id });
    expect(later.view.threads[0].anchorText).toBe('PLACE “Paris”');
    expect(later.view.threads[0].anchorChange).toContain('not marked any more');
  });

  it('compares with the draft for its annotator only, and gives no draft away', async () => {
    const s = await setup(NER);
    const work = await claim(s, s.ann);
    const asked = await open(s, s.ann, {
      assignmentId: work.id,
      anchor: JSON.stringify({ on: 'span', start: 0, end: 3, label: 'PERSON' }),
    });
    await prisma.assignment.update({
      where: { id: work.id },
      data: { draft: { spans: [{ start: 0, end: 3, label: 'PLACE' }] } },
    });
    const threadId = asked.body.thread.id;
    const mine = await read(s, s.ann, { threadId });
    expect(mine.view.threads[0].anchorChange).toContain('now PLACE “Ada”');
    const theirs = await read(s, s.reviewer, { threadId });
    expect(theirs.view.threads[0].anchorChange).toBeNull();
  });
});

describe('races', () => {
  beforeEach(resetDb);

  it('keeps every reply that arrives while the thread is being resolved', async () => {
    const s = await setup();
    const work = await submitWork(s.project, s.ann.id, { labels: ['positive'] });
    const { thread } = (await open(s, s.ann, { assignmentId: work.id })).body;
    const reviewer = await as(s, s.reviewer);
    await Promise.all([
      ...[1, 2, 3, 4].map((n) =>
        replyToThread(reviewer, thread.id, { body: `Reply ${n}`, key: newKey() }),
      ),
      post(s, s.ann, { intent: 'resolve', threadId: thread.id }),
    ]);
    const view = await panelView(reviewer, { threadId: thread.id });
    expect(view?.threads[0].comments).toHaveLength(5);
  });
});
