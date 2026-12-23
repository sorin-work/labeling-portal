import { beforeEach, describe, expect, it } from 'vitest';

import { labelExport } from '~/models/label-export.server';
import { addPerson, changeRole, removePerson } from '~/models/people.server';
import { createApiToken } from '~/models/api-tokens.server';
import { action as accountAction } from '~/routes/account';
import { action as threadAction, loader as threadsLoader } from '~/routes/comment-threads';
import { loader as downloadLoader } from '~/routes/client-download';
import { loader as qualityLoader } from '~/routes/client-quality';
import { action as questionAction, loader as questionLoader } from '~/routes/client-question';
import { loader as questionsLoader } from '~/routes/client-questions';
import { loader as clientTaskLoader } from '~/routes/client-task';
import { loader as notificationsLoader } from '~/routes/notifications';
import { action as membersAction, loader as membersLoader } from '~/routes/project-members';
import { action as auditAction } from '~/routes/quality-audit';

import { clientWorld, signedIn, type ClientWorld } from './client-world';
import {
  addToProject,
  cookieFor,
  createMember,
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

let w: ClientWorld;

beforeEach(async () => {
  await resetDb();
  w = await clientWorld();
});

const as = (user: { id: string }) => cookieFor(user, w.org.id);

describe('who is a client of a project', () => {
  const members = async (user: { id: string }, form: Record<string, string>) =>
    run(membersAction, makeRequest('/', { cookie: await as(user), form }), {
      projectId: w.project.id,
    });

  it('is decided by managers, apart from who works on it', async () => {
    const second = await createMember(w.org.id, 'CLIENT', { name: 'Second Client' });
    const add = { intent: 'client-add', userId: second.id };
    expect(statusOf(await members(w.rita, add))).toBe(403);
    await members(w.pm, add);
    await members(w.pm, add);
    expect(await prisma.projectClient.count({ where: { userId: second.id } })).toBe(1);
    expect(await prisma.activity.count({ where: { action: 'client.added' } })).toBe(1);
    // the other form does not make a client a member, and this one no member a client
    expect(statusOf(await members(w.pm, { intent: 'add', userId: second.id }))).toBe(400);
    expect(await prisma.projectMember.count({ where: { userId: second.id } })).toBe(0);
    expect(statusOf(await members(w.pm, { intent: 'client-add', userId: w.ann.id }))).toBe(400);

    const page = payload<{
      members: Array<{ name: string }>;
      candidates: Array<{ name: string }>;
      clients: { clients: Array<{ name: string }> };
    }>(
      await run(membersLoader, makeRequest('/', { cookie: await as(w.pm) }), {
        projectId: w.project.id,
      }),
    );
    expect(page.clients.clients.map((c) => c.name)).toEqual(['Clio Buyer', 'Second Client']);
    expect([...page.members, ...page.candidates].map((m) => m.name)).not.toContain('Clio Buyer');

    await members(w.pm, { intent: 'client-remove', userId: second.id });
    expect(await prisma.projectClient.count({ where: { userId: second.id } })).toBe(0);
  });

  it('is never someone who labeled or reviewed here', async () => {
    const admin = await createMember(w.org.id, 'ADMIN');
    for (const person of [w.ann, w.rita]) {
      const changed = await changeRole(w.org.id, admin.id, person.id, 'CLIENT');
      expect(changed).toMatchObject({ ok: false });
    }
    // removed and added again is no way around it
    await removePerson(w.org.id, admin.id, w.ann.id);
    const added = await addPerson(w.org.id, admin.id, {
      name: 'Annika',
      email: 'zwart@staff.test',
      role: 'CLIENT',
      password: 'password123',
    } as never);
    expect(added).toMatchObject({ ok: false });
  });

  it('loses the places of the role before', async () => {
    const admin = await createMember(w.org.id, 'ADMIN');
    const idle = await createMember(w.org.id, 'ANNOTATOR');
    await addToProject(w.project.id, idle);
    await createApiToken(w.org.id, idle.id, { name: 'x', scopes: ['READ'], expiresInDays: null });
    expect(await changeRole(w.org.id, admin.id, idle.id, 'CLIENT')).toEqual({ ok: true });
    expect(await prisma.projectMember.count({ where: { userId: idle.id } })).toBe(0);
    expect(await prisma.apiToken.count({ where: { userId: idle.id, revokedAt: null } })).toBe(0);

    await prisma.projectClient.create({ data: { projectId: w.project.id, userId: idle.id } });
    await changeRole(w.org.id, admin.id, idle.id, 'ANNOTATOR');
    expect(await prisma.projectClient.count({ where: { userId: idle.id } })).toBe(0);
    await removePerson(w.org.id, admin.id, w.client.id);
    expect(await prisma.projectClient.count({ where: { userId: w.client.id } })).toBe(0);
  });

  it('makes no API tokens, and sees no notice from an earlier role', async () => {
    const made = await run(
      accountAction,
      makeRequest('/account', {
        cookie: w.cookie,
        form: { intent: 'token-create', name: 'mine' },
      }),
    );
    expect(statusOf(made)).toBe(403);
    expect(await prisma.apiToken.count()).toBe(0);
    const list = await run(notificationsLoader, makeRequest('/', { cookie: w.cookie }));
    const text = JSON.stringify(payload(list));
    expect(text).toContain('is finished');
    expect(text).not.toContain('Ritva');
  });
});

describe('stand-ins for names', () => {
  type Task = { task: { answers: Array<{ by: string }> } };
  const names = async (taskId: string, project = w.project) =>
    payload<Task>(
      await run(clientTaskLoader, makeRequest('/', { cookie: w.cookie }), {
        projectId: project.id,
        taskId,
      }),
    ).task.answers.map((a) => a.by);

  it('stay the same, also when more people come and when someone leaves', async () => {
    const [one, two] = w.tasks.map((t) => t.id);
    const both = await names(one);
    expect(both).toEqual(['Annotator 1', 'Annotator 2']);
    expect(await names(two)).toEqual(both);
    const numberOf = async (userId: string) =>
      (
        await prisma.clientAlias.findFirstOrThrow({
          where: { projectId: w.project.id, userId, kind: 'ANNOTATOR' },
        })
      ).number;
    const before = [await numberOf(w.ann.id), await numberOf(w.ben.id)];

    const third = await createMember(w.org.id, 'ANNOTATOR', { name: 'Third' });
    await addToProject(w.project.id, third);
    const [extra] = await createTasks(w.project.id, [{ text: 'more' }]);
    await prisma.project.update({ where: { id: w.project.id }, data: { reviewRequired: false } });
    for (const who of [third, w.ben]) {
      await submitWork(w.project, who.id, { labels: ['positive'] });
    }
    expect(await names(extra.id)).toContain('Annotator 3');
    await removePerson(w.org.id, w.pm.id, w.ann.id);
    expect(await names(one)).toEqual(['Annotator 1', 'Annotator 2']);
    expect([await numberOf(w.ann.id), await numberOf(w.ben.id)]).toEqual(before);
  });

  it('are given once when two pages ask for them at the same moment', async () => {
    const [one, two] = w.tasks.map((t) => t.id);
    const [a, b, c] = await Promise.all([names(one), names(two), names(one)]);
    expect(a).toEqual(b);
    expect(a).toEqual(c);
    expect(await prisma.clientAlias.count({ where: { kind: 'ANNOTATOR' } })).toBe(2);
  });
});

describe('the download', () => {
  const get = (query = '') =>
    run(
      downloadLoader,
      makeRequest(`/client/projects/${w.project.id}/download${query}`, { cookie: w.cookie }),
      { projectId: w.project.id },
    ) as Promise<Response>;

  it('is there when the project allows it, and is logged', async () => {
    const file = await get('?format=csv');
    expect(file.status).toBe(200);
    const text = await file.text();
    expect(text.split('\r\n')[0]).toBe('task_id,external_id,batch,labels,result,data');
    expect(text).toContain('the first text');
    expect(text).not.toContain('gold');
    const log = await prisma.activity.findFirstOrThrow({ where: { action: 'export.labels' } });
    expect(log).toMatchObject({ actorId: w.client.id, detail: { via: 'client', format: 'csv' } });

    await run(
      membersAction,
      makeRequest('/', {
        cookie: await as(w.pm),
        form: { intent: 'client-export', allowed: 'no' },
      }),
      { projectId: w.project.id },
    );
    expect((await get('?format=csv')).status).toBe(403);
  });

  it('takes no more than a format and a batch of the project', async () => {
    expect((await get('?format=xlsx')).status).toBe(400);
    // a format of another kind of project
    expect((await get('?format=coco')).status).toBe(400);
    const other = await createTestProject(w.org.id, { name: 'Other' });
    const [task] = await createTasks(other.id, [{ text: 'not theirs' }]);
    expect((await get(`?batch=${task.batchId}`)).status).toBe(404);
    // what the managers' export takes is not read here
    await prisma.task.update({ where: { id: w.tasks[1].id }, data: { status: 'OPEN' } });
    const text = await (await get('?scope=all&annotators=email&versions=yes')).text();
    expect(text).not.toContain('the second text');
    expect(text).not.toContain('@');
    const lines = text.trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(Object.keys(JSON.parse(lines[0]) as object)).toEqual([
      'task_id',
      'external_id',
      'batch',
      'data',
      'result',
      'answers',
    ]);
  });

  it('is not the one of the managers', async () => {
    const current = await signedIn(w.org.id, w.client.id);
    const result = await labelExport(current, w.project.id, makeRequest('/?format=csv')).catch(
      (error: Response) => error,
    );
    expect(result.status).toBe(404);
  });
});

describe('comment threads', () => {
  const post = async (user: { id: string }, form: Record<string, string>) =>
    (await run(
      threadAction,
      makeRequest('/comment-threads', { cookie: await as(user), form }),
    )) as Response;
  const read = async (threadId: string, user = w.client) =>
    run(questionLoader, makeRequest('/', { cookie: await as(user) }), {
      projectId: w.project.id,
      threadId,
    });
  const reply = async (threadId: string, body: string, key = crypto.randomUUID()) =>
    run(questionAction, makeRequest('/', { cookie: w.cookie, form: { body, key } }), {
      projectId: w.project.id,
      threadId,
    });

  it('are closed until a manager opens one, and closed again after that', async () => {
    expect(statusOf(await read(w.closed.id))).toBe(404);
    expect(statusOf(await reply(w.closed.id, 'Hello?'))).toBe(404);
    const open = { intent: 'open-to-clients', threadId: w.closed.id };
    expect((await post(w.rita, open)).status).toBe(403);
    expect((await post(w.ann, open)).status).toBe(403);
    expect((await post(w.pm, open)).status).toBe(200);
    expect(statusOf(await read(w.closed.id))).toBe(200);
    const notices = await prisma.notification.findMany({
      where: { userId: w.client.id, kind: 'client.comment' },
    });
    expect(notices).toHaveLength(1);
    expect(notices[0].link).toBe(`/client/projects/${w.project.id}/questions/${w.closed.id}`);
    expect(JSON.stringify(notices[0].detail)).toBe('{"projectName":"Reviews"}');

    await post(w.pm, { intent: 'close-to-clients', threadId: w.closed.id });
    expect(statusOf(await read(w.closed.id))).toBe(404);
  });

  it('about a gold task cannot be opened, and one that was is not shown', async () => {
    expect(statusOf(await read(w.goldThread.id))).toBe(404);
    const list = JSON.stringify(
      payload(
        await run(questionsLoader, makeRequest('/', { cookie: w.cookie }), {
          projectId: w.project.id,
        }),
      ),
    );
    expect(list).toContain(w.opened.id);
    expect(list).not.toContain(w.goldThread.id);
    await prisma.commentThread.update({
      where: { id: w.goldThread.id },
      data: { clientSeesAt: null },
    });
    const refused = await post(w.pm, { intent: 'open-to-clients', threadId: w.goldThread.id });
    expect(refused.status).toBe(403);
  });

  it('take a reply of a client, whom the annotator does not get to know', async () => {
    const key = crypto.randomUUID();
    const first = await reply(w.opened.id, 'It is meant seriously.', key);
    expect(payload(first)).toEqual({ ok: true, error: null });
    await reply(w.opened.id, 'It is meant seriously.', key);
    expect(await prisma.comment.count({ where: { byClient: true } })).toBe(1);

    const panel = async (user: { id: string }) =>
      (
        (await run(
          threadsLoader,
          makeRequest(`/comment-threads?threadId=${w.opened.id}`, { cookie: await as(user) }),
        )) as Response
      ).text();
    const annika = await panel(w.ann);
    expect(annika).toContain('It is meant seriously.');
    expect(annika).toContain('The client');
    expect(annika).not.toContain('Clio');
    expect(await panel(w.pm)).toContain('Clio Buyer');

    const notice = await prisma.notification.findFirstOrThrow({
      where: { userId: w.ann.id, kind: { startsWith: 'comment.' } },
    });
    expect(JSON.stringify(notice.detail)).not.toContain('Clio');
    // nobody can name the client with an "@"
    expect(annika + (await panel(w.pm))).not.toContain('"name":"Clio Buyer"');
  });

  it('tell the client of a reply by a notice that names nobody', async () => {
    await prisma.notification.deleteMany({});
    await post(w.rita, {
      intent: 'reply',
      threadId: w.opened.id,
      body: 'Thanks, Clio Buyer.',
      key: crypto.randomUUID(),
    });
    const told = await prisma.notification.findMany({ where: { userId: w.client.id } });
    expect(told.map((n) => n.kind)).toEqual(['client.comment']);
    expect(JSON.stringify(told)).not.toContain('Ritva');
    // and not of one in a thread that is closed to them
    await post(w.rita, {
      intent: 'reply',
      threadId: w.closed.id,
      body: 'Between us.',
      key: crypto.randomUUID(),
    });
    expect(await prisma.notification.count({ where: { userId: w.client.id } })).toBe(1);
  });

  it('refuse a client of the organisation who is not on the project', async () => {
    const other = await createMember(w.org.id, 'CLIENT');
    expect(statusOf(await read(w.opened.id, other))).toBe(404);
  });
});

describe('quality audits', () => {
  const show = async (auditId: string, intent = 'client-show', user = w.pm) =>
    run(auditAction, makeRequest('/', { cookie: await as(user), form: { intent } }), {
      projectId: w.project.id,
      auditId,
    });
  const seen = async () =>
    payload<{ audits: Array<Record<string, unknown>> }>(
      await run(qualityLoader, makeRequest('/', { cookie: w.cookie }), {
        projectId: w.project.id,
      }),
    ).audits;

  it('are shown and hidden by a manager, with the result and nothing about people', async () => {
    const [audit, ...rest] = await seen();
    // the one about a person is left out whatever its row says
    expect(rest).toEqual([]);
    expect(audit).toMatchObject({ audited: 1, wrong: 1, rate: 1, population: 4 });
    expect(Object.keys(audit)).not.toContain('annotators');
    expect(Object.keys(audit)).not.toContain('reviewers');
    expect(statusOf(await show(w.shared.id, 'client-hide', w.rita))).toBe(403);
    expect(locationOf(await show(w.shared.id, 'client-hide'))).toContain('/audits/');
    expect(await seen()).toEqual([]);
    await show(w.shared.id);
    expect(await seen()).toHaveLength(1);
  });

  it('about one person, or still open, cannot be shown', async () => {
    const person = await prisma.qualityAudit.findFirstOrThrow({
      where: { name: 'about one person' },
    });
    await prisma.qualityAudit.updateMany({ data: { clientSeesAt: null } });
    expect(statusOf(await show(person.id))).toBe(409);
    await prisma.qualityAudit.update({ where: { id: w.shared.id }, data: { closedAt: null } });
    expect(statusOf(await show(w.shared.id))).toBe(409);
    expect(await prisma.qualityAudit.count({ where: { clientSeesAt: { not: null } } })).toBe(0);
  });
});
