import type { Role } from '@prisma/client';
import type { RouteConfigEntry } from '@react-router/dev/routes';
import { matchRoutes, type RouteObject } from 'react-router';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { assignmentRef } from '~/domain/reference';
import type { SearchResult } from '~/domain/search';
import { searchLimiter } from '~/lib/rate-limit.server';
import { claimNextTask } from '~/models/queue.server';
import { loader } from '~/routes/search';

import routes from '../../app/routes';
import { clientWorld } from './client-world';
import {
  addToProject,
  cookieFor,
  createMember,
  createOrg,
  createTasks,
  createTestProject,
  locationOf,
  makeRequest,
  prisma,
  resetDb,
  run,
  statusOf,
  submitWork,
} from './helpers';

type Person = { id: string };
type Staff = Exclude<Role, 'CLIENT'>;
const STAFF: Staff[] = ['ADMIN', 'PROJECT_MANAGER', 'REVIEWER', 'ANNOTATOR'];

type World = Awaited<ReturnType<typeof world>>;
let w: World;

/**
 * Two projects of one organisation and one of another. Everybody works on
 * "Harbour reviews"; the reviewer and the annotators are not on "Secret
 * tenders". The other organisation has the same names and external ids.
 */
async function world() {
  await resetDb();
  const org = await createOrg('Harbour');
  const people = {} as Record<Role, Person>;
  for (const role of STAFF) {
    people[role] = await createMember(org.id, role, {
      name: `Quinn ${role.toLowerCase().replace('_', ' ')}`,
      email: `quinn-${STAFF.indexOf(role)}@example.test`,
    });
  }
  const second = await createMember(org.id, 'ANNOTATOR', { name: 'Tamsin Oakes' });
  people.CLIENT = await createMember(org.id, 'CLIENT', { name: 'Clio Buyer' });
  const open = await createTestProject(org.id, { name: 'Harbour reviews' });
  const secret = await createTestProject(org.id, { name: 'Secret tenders' });
  await addToProject(open.id, people.REVIEWER, people.ANNOTATOR, second);
  const tasks = await createTasks(open.id, [
    { text: 'a sentence about lighthouses' },
    { text: 'another one' },
    { text: 'the third' },
  ]);
  const hidden = await createTasks(secret.id, [{ text: 'sealed offer' }]);
  await prisma.task.update({ where: { id: hidden[0].id }, data: { externalId: 'tender-1' } });
  await prisma.batch.update({ where: { id: tasks[0].batchId }, data: { name: 'Spring intake' } });
  await prisma.batch.update({ where: { id: hidden[0].batchId }, data: { name: 'Spring offers' } });

  const other = await createOrg('Elsewhere');
  const theirs = await createTestProject(other.id, { name: 'Harbour elsewhere' });
  const foreign = await createTasks(theirs.id, [{ text: 'not yours' }]);
  await prisma.batch.update({ where: { id: foreign[0].batchId }, data: { name: 'Spring other' } });
  await createMember(other.id, 'ADMIN', { name: 'Quinn Elsewhere' });

  const mine = await submitWork(open, people.ANNOTATOR.id, { labels: ['positive'] });
  const colleagues = await submitWork(open, second.id, { labels: ['positive'] });
  return { org, people, second, open, secret, tasks, hidden, theirs, foreign, mine, colleagues };
}

async function find(who: Person, q: string, at = '/', orgId = w.org.id): Promise<SearchResult[]> {
  const address = `/search?${new URLSearchParams({ q, at })}`;
  const response = (await run(
    loader,
    makeRequest(address, { cookie: await cookieFor(who, orgId) }),
  )) as Response;
  expect(response.status).toBe(200);
  return ((await response.json()) as { results: SearchResult[] }).results;
}
const links = (results: SearchResult[]) => results.map((r) => r.to);
const labels = (results: SearchResult[]) => results.map((r) => r.label);

describe('the search', () => {
  beforeAll(async () => {
    w = await world();
  });
  beforeEach(() => searchLimiter.reset(w.people.ANNOTATOR.id));

  it('is for people who are signed in', async () => {
    const result = await run(loader, makeRequest('/search?q=x'));
    expect(locationOf(result)).toMatch(/^\/login/);
  });

  it('is not kept by anything on the way', async () => {
    const cookie = await cookieFor(w.people.ADMIN, w.org.id);
    const response = (await run(loader, makeRequest('/search?q=x', { cookie }))) as Response;
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('finds projects by their name: all of the organisation for managers, else their own', async () => {
    const found = async (role: Role, q: string) =>
      labels((await find(w.people[role], q)).filter((r) => r.group === 'projects' && !r.post));
    for (const role of ['ADMIN', 'PROJECT_MANAGER'] as const) {
      expect(await found(role, 'secret')).toEqual(['Secret tenders']);
      expect(await found(role, 'harbour')).toEqual(['Harbour reviews']);
    }
    for (const role of ['REVIEWER', 'ANNOTATOR'] as const) {
      expect(await found(role, 'secret')).toEqual([]);
      expect(await found(role, 'harbour')).toEqual(['Harbour reviews']);
    }
    expect(await found('CLIENT', 'harbour')).toEqual([]);
  });

  it('goes straight to a page of a project that is named', async () => {
    const tab = `/projects/${w.open.id}/quality`;
    expect(links(await find(w.people.REVIEWER, 'harbour quality'))).toEqual([tab]);
    expect(links(await find(w.people.PROJECT_MANAGER, 'quality harb'))).toContain(tab);
    expect(await find(w.people.ANNOTATOR, 'harbour quality')).toEqual([]);
    // the word for a page alone is the page of the project they are in
    const here = await find(w.people.REVIEWER, 'quality', `/projects/${w.open.id}/tasks`);
    expect(here[0]).toMatchObject({ group: 'here', to: tab, detail: 'Harbour reviews' });
    expect(links(await find(w.people.REVIEWER, 'quality'))).not.toContain(tab);
  });

  it('finds the tabs that depend on the project only when it has them', async () => {
    const tabs = async (role: Role, q: string) =>
      links(await find(w.people[role], q, `/projects/${w.open.id}`)).filter((to) =>
        /\/(adjudication|audits|results)$/.test(to),
      );
    expect(await tabs('REVIEWER', 'adjudication')).toEqual([]);
    expect(await tabs('REVIEWER', 'audits')).toEqual([]);
    expect(await tabs('PROJECT_MANAGER', 'audits')).toHaveLength(1);
    expect(await tabs('PROJECT_MANAGER', 'results')).toEqual([]);
    await prisma.project.update({ where: { id: w.open.id }, data: { agreementThreshold: 0.5 } });
    expect(await tabs('REVIEWER', 'adjudication')).toHaveLength(1);
    await prisma.project.update({ where: { id: w.open.id }, data: { agreementThreshold: null } });
  });

  it('finds batches and templates for managers only', async () => {
    const batches = async (role: Role) =>
      labels((await find(w.people[role], 'spring')).filter((r) => r.group === 'batches')).sort();
    expect(await batches('PROJECT_MANAGER')).toEqual(['Spring intake', 'Spring offers']);
    expect(await batches('ADMIN')).toEqual(['Spring intake', 'Spring offers']);
    expect(await batches('REVIEWER')).toEqual([]);
    expect(await batches('ANNOTATOR')).toEqual([]);
    expect(await batches('CLIENT')).toEqual([]);
    const templates = async (role: Role) =>
      (await find(w.people[role], 'template')).filter((r) => r.group === 'templates').length;
    expect(await templates('PROJECT_MANAGER')).toBeGreaterThan(3);
    for (const role of ['REVIEWER', 'ANNOTATOR', 'CLIENT'] as const) {
      expect(await templates(role)).toBe(0);
    }
  });

  it('finds people, by name or address, for whom the People page is open', async () => {
    const people = async (role: Role, q: string) =>
      labels((await find(w.people[role], q)).filter((r) => r.group === 'people'));
    expect(await people('ADMIN', 'tamsin')).toEqual(['Tamsin Oakes']);
    expect(await people('ADMIN', 'OAKES tam')).toEqual(['Tamsin Oakes']);
    // nobody of the other organisation
    expect(await people('ADMIN', 'quinn')).toHaveLength(4);
    expect(await people('ADMIN', 'client-')).toEqual(['Clio Buyer']);
    for (const role of ['PROJECT_MANAGER', 'REVIEWER', 'ANNOTATOR', 'CLIENT'] as const) {
      expect(await people(role, 'tamsin'), role).toEqual([]);
    }
  });

  it('takes % and _ in what is typed as they are', async () => {
    for (const q of ['%', '_', '%%', '\\', "'", '\u0000', '(']) {
      const found = await find(w.people.ADMIN, q);
      expect(
        found.filter((r) => r.group === 'people' || r.group === 'batches'),
        q,
      ).toEqual([]);
    }
  });

  it('finds a task by its number, its id and its external id, for who may open its page', async () => {
    const [task] = w.tasks;
    const page = `/projects/${w.open.id}/tasks/${task.id}`;
    const at = `/projects/${w.open.id}/quality`;
    for (const role of ['ADMIN', 'PROJECT_MANAGER', 'REVIEWER'] as const) {
      for (const q of ['1', '#1', 'task 1', task.id, 't1']) {
        const [first] = await find(w.people[role], q, at);
        expect(first, `${role} ${q}`).toMatchObject({ label: 'Task 1', note: 't1', to: page });
      }
    }
    // the other project of the organisation: only managers are told
    for (const q of [w.hidden[0].id, 'tender-1']) {
      expect(links(await find(w.people.PROJECT_MANAGER, q))).toEqual([
        `/projects/${w.secret.id}/tasks/${w.hidden[0].id}`,
      ]);
      expect(await find(w.people.REVIEWER, q)).toEqual([]);
    }
    // outside a project a number is a task of each of them
    const both = (await find(w.people.PROJECT_MANAGER, '#1')).map((r) => r.detail).sort();
    expect(both).toEqual(['Harbour reviews', 'Secret tenders']);
    expect((await find(w.people.REVIEWER, '#1')).map((r) => r.detail)).toEqual(['Harbour reviews']);
    // and nobody learns of the other organisation
    expect(await find(w.people.ADMIN, w.foreign[0].id)).toEqual([]);
  });

  it('finds an external id that is longer than an index row could hold', async () => {
    const long = 'x'.repeat(5000);
    await prisma.task.update({ where: { id: w.tasks[2].id }, data: { externalId: long } });
    const found = await find(w.people.ADMIN, long.slice(0, 100));
    expect(found).toEqual([]);
    await prisma.task.update({ where: { id: w.tasks[2].id }, data: { externalId: 't3' } });
  });

  it('finds a submission by its reference', async () => {
    const ref = assignmentRef(w.mine.id);
    const page = `/projects/${w.open.id}/tasks/${w.mine.taskId}`;
    for (const role of ['ADMIN', 'PROJECT_MANAGER', 'REVIEWER'] as const) {
      for (const q of [ref, ref.toLowerCase(), `ref ${ref}`]) {
        expect(await find(w.people[role], q), `${role} ${q}`).toEqual([
          { group: 'tasks', label: `Submission ${ref}`, detail: 'Harbour reviews', to: page },
        ]);
      }
    }
    // a reviewer who is not on the project any more
    const away = await createMember(w.org.id, 'REVIEWER');
    expect(await find(away, ref)).toEqual([]);
  });

  it('tells an annotator nothing about tasks, whether they exist or not', async () => {
    const at = `/projects/${w.open.id}`;
    for (const q of [
      '1',
      '#1',
      '#999',
      'task 2',
      w.tasks[0].id,
      't1',
      w.hidden[0].id,
      'tender-1',
      'lighthouses',
      'Tamsin',
      'Secret',
      'Spring',
      assignmentRef(w.colleagues.id),
      w.colleagues.id,
    ]) {
      expect(await find(w.people.ANNOTATOR, q, at), q).toEqual([]);
    }
    // the address of somebody else's work is no help either
    for (const page of [`/work/${w.colleagues.id}`, `/review/${w.colleagues.id}`]) {
      expect(await find(w.people.ANNOTATOR, 'overview', page)).toEqual([]);
    }
  });

  it('finds their own work for an annotator, and says the same of gold tasks', async () => {
    const mine = {
      group: 'tasks',
      label: `Your work ${assignmentRef(w.mine.id)}`,
      detail: 'Harbour reviews',
      to: `/my-work/${w.mine.id}`,
    };
    const find_ = () => find(w.people.ANNOTATOR, assignmentRef(w.mine.id));
    expect(await find_()).toEqual([mine]);
    await prisma.task.update({
      where: { id: w.mine.taskId },
      data: { isGold: true, goldAnswer: { labels: ['positive'] } },
    });
    expect(await find_()).toEqual([mine]);
    await prisma.task.update({
      where: { id: w.mine.taskId },
      data: { isGold: false, goldAnswer: undefined },
    });
  });

  it('leads to the task somebody has in hand, until its time is up', async () => {
    const claim = await claimNextTask(w.open, w.second.id);
    if (!claim.ok) throw new Error(claim.reason);
    const { id } = claim.assignment;
    const at = `/work/${id}`;
    expect(links(await find(w.second, assignmentRef(id)))).toEqual([at]);
    // the project of the task they are on, without a next one
    const here = await find(w.second, '', at);
    expect(labels(here)).toEqual(['Overview']);
    expect(labels(await find(w.second, 'instr', at))).toEqual(['Instructions']);
    await prisma.assignment.update({
      where: { id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    expect(await find(w.second, assignmentRef(id))).toEqual([]);
    await prisma.assignment.delete({ where: { id } });
  });

  it('offers what can be done here, with the forms of the pages', async () => {
    const at = `/projects/${w.open.id}/members`;
    const [first, pause] = await find(w.people.PROJECT_MANAGER, '', at);
    expect(first).toMatchObject({ label: 'Start reviewing', to: `/projects/${w.open.id}/review` });
    expect(pause).toEqual({
      group: 'here',
      label: 'Pause this project',
      detail: 'Harbour reviews',
      to: `/projects/${w.open.id}/settings`,
      post: { intent: 'pause' },
      confirm: expect.any(String),
    });
    const next = { label: 'Next task', to: `/projects/${w.open.id}/work`, post: {} };
    expect((await find(w.people.ANNOTATOR, '', at))[0]).toMatchObject(next);
    // also from a page that belongs to no project
    expect((await find(w.people.ANNOTATOR, 'next task', '/earnings'))[0]).toMatchObject(next);
    for (const role of ['REVIEWER', 'ANNOTATOR', 'CLIENT'] as const) {
      const found = await find(w.people[role], 'pause', at);
      expect(found.filter((r) => r.post)).toEqual([]);
    }
  });

  it('leads to the task table for a text, only from inside a project', async () => {
    const found = await find(w.people.REVIEWER, 'light & house', `/projects/${w.open.id}`);
    expect(found).toEqual([
      expect.objectContaining({
        to: `/projects/${w.open.id}/tasks?q=light+%26+house`,
        keep: false,
      }),
    ]);
    expect(await find(w.people.REVIEWER, 'light & house')).toEqual([]);
  });

  it('never says what a task says', async () => {
    for (const role of STAFF) {
      for (const q of ['lighthouses', '1', w.tasks[0].id, assignmentRef(w.mine.id)]) {
        const text = JSON.stringify(await find(w.people[role], q));
        expect(text).not.toContain('a sentence about');
      }
    }
  });

  it('stops somebody who asks without a pause', async () => {
    for (let i = 0; i < searchLimiter.limitPerWindow; i++) {
      await searchLimiter.hit(w.people.ANNOTATOR.id);
    }
    const cookie = await cookieFor(w.people.ANNOTATOR, w.org.id);
    const response = await run(loader, makeRequest('/search?q=x', { cookie }));
    expect(statusOf(response)).toBe(429);
  });
});

// ---------- every result leads to a page that opens ----------

type RouteModule = { loader?: (args: never) => unknown; action?: (args: never) => unknown };
const modules = import.meta.glob<RouteModule>('../../app/routes/*.{ts,tsx}');
const asObjects = (entries: RouteConfigEntry[]): RouteObject[] =>
  entries.map((entry) =>
    entry.index
      ? { id: entry.file, index: true }
      : { id: entry.file, path: entry.path, children: entry.children && asObjects(entry.children) },
  );
const table = asObjects(routes as RouteConfigEntry[]);

/** Calls every loader on the way to an address, and says which one refused. */
async function refusals(to: string, cookie: string): Promise<string[]> {
  const matches = matchRoutes(table, to) ?? [];
  const wrong = matches.at(-1)?.route.path === '*' ? [`${to} is no page`] : [];
  for (const { route, params } of matches) {
    const { loader: load } = await modules[`../../app/${route.id}`]();
    if (!load) continue;
    const got = await run(load, makeRequest(to, { cookie }), params as Record<string, string>);
    // a submission that needs nothing sends them on to the list
    const sentOn = locationOf(got) === '/my-work';
    if (statusOf(got) !== 200 && !sentOn) wrong.push(`${route.id} at ${to}: ${statusOf(got)}`);
  }
  return wrong;
}

describe('every result', () => {
  it('opens for the person who found it, in every role', async () => {
    const c = await clientWorldOnly();
    // the template of that world has nothing in it, and its page says so
    await prisma.projectTemplate.deleteMany();
    const words = [
      '',
      // between them in every name of the tables
      ...'aeiouy',
      '1',
      'template',
      'reviews quality',
      'reviews audits',
      ...c.work.flatMap(({ id, taskId }) => [taskId, assignmentRef(id)]),
    ];
    const places = ['/', `/projects/${c.project.id}`, `/client/projects/${c.project.id}`];
    const who: Record<Role, Person> = {
      ADMIN: await createMember(c.org.id, 'ADMIN'),
      PROJECT_MANAGER: c.pm,
      REVIEWER: c.rita,
      ANNOTATOR: c.ann,
      CLIENT: c.client,
    };
    const wrong: string[] = [];
    for (const role of Object.keys(who) as Role[]) {
      const cookie = await cookieFor(who[role], c.org.id);
      const seen = new Set<string>();
      for (const at of places) {
        const found = await Promise.all(words.map((q) => find(who[role], q, at, c.org.id)));
        // the forms have a test of their own
        for (const result of found.flat()) if (!result.post) seen.add(result.to.split('#')[0]);
        await searchLimiter.reset(who[role].id);
      }
      expect(seen.size, role).toBeGreaterThan(5);
      for (const to of seen) {
        wrong.push(...(await refusals(to, cookie)).map((what) => `${role}: ${what}`));
      }
    }
    expect(wrong).toEqual([]);
  }, 180_000);

  it('that posts a form is taken by the action of the page', async () => {
    const c = await clientWorldOnly();
    const status = async () =>
      (await prisma.project.findUniqueOrThrow({ where: { id: c.project.id } })).status;
    const post = async (who: Person, label: string) => {
      const found = await find(who, label, `/projects/${c.project.id}`, c.org.id);
      const result = found.find((r) => r.label === label)!;
      const route = matchRoutes(table, result.to)!.at(-1)!;
      const { action } = await modules[`../../app/${route.route.id}`]();
      return run(
        action!,
        makeRequest(result.to, { cookie: await cookieFor(who, c.org.id), form: result.post }),
        route.params as Record<string, string>,
      );
    };
    expect(statusOf(await post(c.pm, 'Pause this project'))).toBe(302);
    expect(await status()).toBe('PAUSED');
    expect(statusOf(await post(c.pm, 'Reactivate this project'))).toBe(302);
    expect(await status()).toBe('ACTIVE');
    await prisma.project.update({ where: { id: c.project.id }, data: { status: 'DRAFT' } });
    expect(statusOf(await post(c.pm, 'Launch this project'))).toBe(302);
    expect(await status()).toBe('ACTIVE');
    expect(locationOf(await post(c.rita, 'Start reviewing'))).toMatch(/review/);
    await createTasks(c.project.id, [{ text: 'fresh' }]);
    expect(locationOf(await post(c.ann, 'Next task'))).toMatch(/^\/work\//);
  });
});

async function clientWorldOnly() {
  await resetDb();
  return clientWorld();
}

describe('a client', () => {
  it('finds their projects, pages and batches, and nothing else', async () => {
    const c = await clientWorldOnly();
    const at = `/client/projects/${c.project.id}`;
    const base = at;
    const ask = (q: string, place = '/client') => find(c.client, q, place, c.org.id);

    expect(links(await ask('', at))).toEqual([base, `${base}/questions`, `${base}/quality`]);
    expect(links(await ask('reviews questions'))).toEqual([`${base}/questions`]);
    expect((await ask('reviews'))[0]).toEqual({ group: 'projects', label: 'Reviews', to: base });

    await prisma.batch.updateMany({ where: { projectId: c.project.id }, data: { name: 'Lot' } });
    const gold = await createTasks(c.project.id, [{ text: 'known' }]);
    await prisma.task.updateMany({
      where: { batchId: gold[0].batchId },
      data: { isGold: true, goldAnswer: { labels: ['positive'] } },
    });
    await prisma.batch.update({ where: { id: gold[0].batchId }, data: { name: 'Lot of gold' } });
    const lots = await ask('lot');
    expect(labels(lots)).not.toContain('Lot of gold');
    expect(links(lots)).toContain(`${base}/batches/${c.params.batchId}`);

    // tasks, submissions, people, and the staff's pages of the same project
    for (const q of [
      '1',
      '#1',
      c.gold.id,
      c.work[0].taskId,
      assignmentRef(c.work[0].id),
      c.ann.name,
      c.rita.name,
      'settings of',
      'pause',
      'internal-description',
    ]) {
      expect(await ask(q, at), q).toEqual([]);
    }
    expect(await ask('questions', `/projects/${c.project.id}`)).toEqual([]);

    // one they were not added to, and one that is over
    await createTestProject(c.org.id, { name: 'Reviews of others' });
    expect(labels(await ask('others'))).toEqual([]);
    await prisma.project.update({ where: { id: c.project.id }, data: { status: 'ARCHIVED' } });
    expect(await ask('reviews', at)).toEqual([]);
  });

  it('finds the page about quality only while an audit is shown to them', async () => {
    const c = await clientWorldOnly();
    await prisma.qualityAudit.updateMany({ data: { clientSeesAt: null } });
    const found = await find(c.client, 'quality', `/client/projects/${c.project.id}`, c.org.id);
    expect(found).toEqual([]);
  });
});
