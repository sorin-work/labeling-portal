import type { Assignment } from '@prisma/client';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  categoricalField,
  categoricalValue,
  fleissKappa,
  isCategorical,
  likenessFor,
} from '~/domain/agreement';
import type { Answer } from '~/domain/answers';
import { round } from '~/domain/geometry';
import { finalAnswer } from '~/domain/outcome';
import {
  offeredColumns,
  readNumbersView,
  type MonthNumbers,
  type ProjectNumbers,
} from '~/domain/project-numbers';
import { weekPace } from '~/domain/forecast';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';
import { toDay } from '~/lib/dates';
import { allProjects, monthNumbers } from '~/models/all-projects.server';
import { projectAgreements } from '~/models/agreement.server';
import { createApiToken } from '~/models/api-tokens.server';
import { payReport } from '~/models/pay-report.server';
import { projectSchema } from '~/models/projects.server';
import type { CurrentUser } from '~/lib/auth.server';
import { loader as progressLoader } from '~/routes/project-progress';
import { loader as qualityLoader } from '~/routes/project-quality';
import { action as settingsAction, loader as settingsLoader } from '~/routes/project-settings';
import { action, loader } from '~/routes/projects-numbers';
import { loader as csvLoader } from '~/routes/projects-numbers-export';

import { seedOrganisation } from '../../prisma/seed';
import { callApi } from './api-client';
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
import { addManyProjects, createLargeProject } from './large-fixture';

type Table = { by: 'project'; rows: ProjectNumbers[]; columns: string[]; projects: number };
type Months = { by: 'month'; months: MonthNumbers[] };

const PATH = '/projects/numbers';

async function page<T = Table>(cookie: string, query = ''): Promise<T> {
  const result = await run(loader, makeRequest(PATH + query, { cookie }));
  if (result instanceof Response) throw new Error(`refused with ${result.status}`);
  return payload<T>(result);
}

describe('over all demo projects', () => {
  let cookie: string;
  let orgId: string;
  let pm: { id: string };

  beforeAll(async () => {
    await resetDb();
    const org = await createOrg('Demo');
    orgId = org.id;
    await seedOrganisation(prisma, org, { emailDomain: 'demo.test', passwordHash: '!' });
    const { user } = await prisma.membership.findFirstOrThrow({
      where: { orgId, role: 'PROJECT_MANAGER' },
      include: { user: true },
    });
    pm = user;
    cookie = await cookieFor(user, orgId);
  }, 180_000);

  it('has every number as the pages of the project have it', async () => {
    const { rows } = await page(cookie, '?status=all');
    expect(rows).toHaveLength(await prisma.project.count());
    expect(rows.length).toBeGreaterThan(10);
    for (const row of rows) {
      const params = { projectId: row.id };
      const progress = payload<Awaited<ReturnType<typeof progressLoader>>>(
        await run(progressLoader, makeRequest('/progress', { cookie }), params),
      );
      const quality = payload<Awaited<ReturnType<typeof qualityLoader>>>(
        await run(qualityLoader, makeRequest('/quality', { cookie }), params),
      );
      const { agreement, gold } = quality;
      expect(row, row.name).toMatchObject({
        tasks: progress.backlog.tasks,
        complete: progress.backlog.complete,
        pace: weekPace(progress.days),
        forecast: progress.forecast,
        dueDate: progress.dueDate,
        due: progress.due,
        waiting: progress.backlog.pendingReview,
        gold,
        agreement: agreement.categorical
          ? { kind: 'kappa', value: agreement.fleiss }
          : { kind: 'mean', value: agreement.meanTaskAgreement },
        money: {
          soFarCents: progress.money!.soFarCents,
          budgetCents: progress.money!.budgetCents,
          budget: progress.money!.budget,
        },
      });
      // the last point of the small line is the pace
      expect(row.weeks.at(-1)).toBe(row.pace);
    }
    // the demo has something in every column, or the lines above compare nothing
    expect(rows.some((r) => r.forecast.kind === 'range')).toBe(true);
    expect(rows.some((r) => r.agreement.kind === 'mean' && r.agreement.value !== null)).toBe(true);
    expect(rows.some((r) => r.gold.answers > 0)).toBe(true);
    expect(rows.some((r) => r.money!.budget !== null && r.due !== null)).toBe(true);
    expect(rows.some((r) => r.clientName && r.ownLabels.length > 0)).toBe(true);
  }, 120_000);

  it('counts in SQL what finalAnswer and kappa say one answer at a time', async () => {
    const projects = await prisma.project.findMany();
    const agreements = await projectAgreements(projects);
    let compared = 0;
    for (const project of projects) {
      const schema = projectSchema(project);
      expect(isCategorical(schema)).toBe(categoricalField(schema) !== null);
      if (!isCategorical(schema)) continue;
      const tasks = await prisma.task.findMany({
        where: { projectId: project.id, isGold: false },
        include: {
          assignments: { where: { status: 'SUBMITTED' }, include: { reviews: true } },
        },
      });
      const items = tasks
        .map((task) =>
          task.assignments
            .map((a) =>
              categoricalValue(
                schema,
                finalAnswer<Answer>(
                  a.answer as unknown as Answer,
                  a.reviews.map((r) => ({
                    ...r,
                    correctedAnswer: (r.correctedAnswer ?? null) as unknown as Answer | null,
                  })),
                ),
              ),
            )
            .filter((value) => value !== null),
        )
        .filter((values) => values.length >= 2);
      const kappa = fleissKappa(items, likenessFor(schema));
      expect(agreements.get(project.id)!.fleiss, project.name).toBe(
        kappa === null ? null : round(kappa, 3),
      );
      if (kappa !== null) compared += 1;
    }
    expect(compared).toBeGreaterThan(4);
  }, 60_000);

  it('has months that agree with the pay report and with a count by hand', async () => {
    const { months } = await page<Months>(cookie, '?by=month&months=all');
    expect(months.length).toBeGreaterThan(0);
    for (const row of months) {
      const start = new Date(`${row.month}-01T00:00:00Z`);
      const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
      const last = toDay(new Date(end.getTime() - 1));
      const { statements } = await payReport(orgId, { from: toDay(start), to: last });
      expect(row.costCents, row.month).toBe(statements.reduce((s, x) => s + x.balanceCents, 0));
      const handedIn = await prisma.assignment.findMany({
        where: { status: 'SUBMITTED', submittedAt: { gte: start, lt: end } },
        include: { task: { select: { isGold: true } } },
      });
      const reviews = await prisma.review.findMany({
        where: { createdAt: { gte: start, lt: end } },
      });
      const sum = (list: Assignment[]) => list.reduce((s, a) => s + a.activeSeconds, 0);
      expect(row).toMatchObject({
        answers: handedIn.filter((a) => !a.task.isGold).length,
        seconds: sum(handedIn),
        people: new Set([...handedIn.map((a) => a.userId), ...reviews.map((r) => r.reviewerId)])
          .size,
      });
    }
    const done = await prisma.task.count({
      where: { status: 'COMPLETE', isGold: false, completedAt: { not: null }, importedFrom: null },
    });
    expect(months.reduce((s, m) => s + m.tasks, 0)).toBeGreaterThanOrEqual(done);
  }, 60_000);

  it('links what needs attention to a page of the project that opens', async () => {
    const { rows } = await page(cookie);
    const notes = rows.flatMap((row) => row.attention);
    const pathsOf = (kind: string) => notes.filter((n) => n.kind === kind).map((n) => n.path);
    expect(new Set(pathsOf('proposals'))).toEqual(new Set(['/automations']));
    expect(new Set(pathsOf('stale-reviews'))).toEqual(new Set(['/review']));
    expect(new Set(pathsOf('low-gold'))).toEqual(new Set(['/quality']));
    // one batch leads to it, several to the list
    const stuck = rows.find((row) => row.attention.some((n) => n.kind === 'stuck-batch'))!;
    const [note] = stuck.attention.filter((n) => n.kind === 'stuck-batch');
    const batch = await prisma.batch.findFirst({
      where: { projectId: stuck.id, id: note.path.replace('/batches/', '') },
    });
    expect(note.count === 1 ? batch !== null : note.path === '/batches').toBe(true);
  });

  it('filters, and says in the API what it says on the page', async () => {
    const { rows } = await page(cookie, '?label=support&sort=pace&dir=desc');
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.every((r) => r.ownLabels.includes('support'))).toBe(true);
    const paces = rows.map((r) => r.pace);
    expect(paces).toEqual([...paces].sort((a, b) => b - a));

    const { token } = await createApiToken(orgId, pm.id, {
      name: 'numbers',
      scopes: ['MANAGE'],
      expiresInDays: null,
    });
    const { json, status } = await callApi('projectNumbers', { token });
    expect(status).toBe(200);
    const all = (await page(cookie)).rows;
    expect(json.projects).toMatchObject(
      all.map((r) => ({
        id: r.id,
        client: r.clientName || null,
        answersLast7Days: r.pace,
        agreement: { measure: r.agreement.kind, value: r.agreement.value },
        money: r.money,
      })),
    );
  });
});

describe('who sees what', () => {
  beforeEach(resetDb);

  async function world() {
    const org = await createOrg();
    const project = await createTestProject(org.id, { name: 'Ours' });
    await prisma.project.update({
      where: { id: project.id },
      data: { clientName: 'Acme', budgetCents: 99_900 },
    });
    const people = {
      ADMIN: await createMember(org.id, 'ADMIN'),
      PROJECT_MANAGER: await createMember(org.id, 'PROJECT_MANAGER'),
      REVIEWER: await createMember(org.id, 'REVIEWER'),
      ANNOTATOR: await createMember(org.id, 'ANNOTATOR'),
      CLIENT: await createMember(org.id, 'CLIENT'),
    };
    await addToProject(project.id, people.REVIEWER, people.ANNOTATOR);
    await prisma.projectClient.create({
      data: { projectId: project.id, userId: people.CLIENT.id },
    });
    return { org, project, people };
  }

  it('opens for admins and managers, and for nobody else, the files too', async () => {
    const { org, people } = await world();
    for (const [role, person] of Object.entries(people)) {
      const cookie = await cookieFor(person, org.id);
      const allowed = role === 'ADMIN' || role === 'PROJECT_MANAGER';
      const requests = [PATH, `${PATH}?by=month`].map((path) => makeRequest(path, { cookie }));
      for (const request of requests) {
        expect(statusOf(await run(loader, request)), role).toBe(allowed ? 200 : 403);
      }
      for (const query of ['', '?by=month', '?status=all']) {
        const got = await run(csvLoader, makeRequest(`/projects/numbers.csv${query}`, { cookie }));
        expect(statusOf(got), `${role} ${query}`).toBe(allowed ? 200 : 403);
        if (!allowed) expect(await (got as Response).text()).not.toContain('Ours');
      }
      const save = makeRequest(PATH, { cookie, form: { intent: 'columns', column: 'pace' } });
      expect(statusOf(await run(action, save)), role).toBe(allowed ? 302 : 403);
    }
    // three files each, and nothing for those who were refused
    expect(await prisma.activity.count({ where: { action: 'export.numbers' } })).toBe(6);
  });

  it('sends somebody who is not signed in to the sign-in', async () => {
    expect(locationOf(await run(loader, makeRequest(PATH)))).toMatch(/^\/login/);
    expect(locationOf(await run(csvLoader, makeRequest('/projects/numbers.csv')))).toMatch(
      /^\/login/,
    );
  });

  it('has no money for a role without the pay report', async () => {
    const { org, project } = await world();
    // no such role has the page today; the numbers do not rely on that
    const { numbersOf } = await import('~/models/all-projects.server');
    const viewer = { userId: 'x', orgId: org.id, money: false };
    const fresh = await prisma.project.findMany({ where: { id: project.id } });
    const [row] = await numbersOf(fresh, viewer);
    expect(row.money).toBeNull();
    await prisma.payLine.create({ data: line(org.id, 500, new Date()) });
    const [month] = await monthNumbers(org.id, { money: false });
    expect(month === undefined || month.costCents === null).toBe(true);
  });

  it('knows nothing of another organisation', async () => {
    const { org, project, people } = await world();
    const other = await createOrg('Other');
    const theirs = await createTestProject(other.id, { name: 'Theirs', reviewRequired: false });
    await prisma.project.update({
      where: { id: theirs.id },
      data: { clientName: 'Secret client', ownLabels: ['secret'], rateCents: 100 },
    });
    const ann = await createMember(other.id, 'ANNOTATOR');
    await addToProject(theirs.id, ann);
    await createTasks(theirs.id, [{ text: 'a' }]);
    await submitWork(theirs, ann.id, { labels: ['positive'] });
    await prisma.payLine.create({ data: line(other.id, 500, new Date()) });

    const cookie = await cookieFor(people.ADMIN, org.id);
    const table = await page(cookie, '?status=all');
    expect(table.rows.map((r) => r.id)).toEqual([project.id]);
    expect(JSON.stringify(table)).not.toMatch(/secret/i);
    expect((await page<Months>(cookie, '?by=month&months=all')).months).toEqual([]);
    const settings = await run(settingsLoader, makeRequest('/settings', { cookie }), {
      projectId: project.id,
    });
    expect(JSON.stringify(settings)).not.toMatch(/secret/i);
    const admin = await cookieFor(await createMember(other.id, 'ADMIN'), other.id);
    expect((await page<Months>(admin, '?by=month')).months).toMatchObject([
      { tasks: 1, answers: 1, people: 1, costCents: 600 },
    ]);
  });
});

/** A bonus or a correction that counts from a moment on. */
function line(orgId: string, amountCents: number, payableAt: Date) {
  return {
    orgId,
    userId: 'u',
    userName: 'U',
    userEmail: 'u@example.test',
    amountCents,
    reason: 'test',
    day: payableAt,
    requestKey: `${amountCents} ${payableAt.getTime()}`,
    madeById: 'm',
    madeByName: 'M',
    state: 'COUNTS' as const,
    payableAt,
  };
}

describe('the months', () => {
  beforeEach(resetDb);

  it('are in UTC, have no gaps, and leave out what a run carried over', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id, { reviewRequired: false });
    await prisma.project.update({ where: { id: project.id }, data: { rateCents: 10 } });
    const ann = await createMember(org.id, 'ANNOTATOR');
    await addToProject(project.id, ann);
    const tasks = await createTasks(project.id, [{ text: 'a' }, { text: 'b' }, { text: 'c' }]);
    const give = (i: number, at: string) => {
      const when = new Date(at);
      return prisma.assignment.create({
        data: {
          projectId: project.id,
          taskId: tasks[i].id,
          userId: ann.id,
          status: 'SUBMITTED',
          answer: { labels: ['positive'] },
          activeSeconds: 3600,
          expiresAt: when,
          submittedAt: when,
          reviewStatus: 'APPROVED',
          payableAt: when,
          rateCents: 10,
          payMode: 'PER_TASK',
        },
      });
    };
    await give(0, '2026-08-31T23:59:59.999Z');
    await give(1, '2026-09-01T00:00:00Z');
    await give(2, '2026-11-15T12:00:00Z');
    await prisma.task.update({
      where: { id: tasks[1].id },
      data: { status: 'COMPLETE', completedAt: new Date('2026-09-01T00:00:00Z') },
    });
    // finished in another tool, and settled here
    await prisma.task.updateMany({
      where: { id: { in: [tasks[0].id, tasks[2].id] } },
      data: {
        status: 'COMPLETE',
        completedAt: new Date('2026-11-15T12:00:00Z'),
        importedFrom: 'other-tool',
      },
    });
    await prisma.task.update({
      where: { id: tasks[2].id },
      data: { adjudicatedAt: new Date('2026-11-15T12:00:00Z') },
    });
    // before the month is closed: nothing can be put into a closed one
    await prisma.payLine.create({
      data: line(org.id, -25, new Date('2026-11-30T23:59:59Z')),
    });
    // practice that is paid by the hour: half an hour at 10
    const practice = await prisma.practiceTask.create({
      data: {
        projectId: project.id,
        position: 1,
        data: { text: 'p' },
        answer: { labels: ['positive'] },
      },
    });
    await prisma.practicePay.create({
      data: {
        practiceTaskId: practice.id,
        projectId: project.id,
        userId: ann.id,
        payMode: 'HOURLY',
        rateCents: 10,
        seconds: 1800,
        payableAt: new Date('2026-10-02T08:00:00Z'),
      },
    });
    const payRun = await prisma.payRun.create({
      data: {
        orgId: org.id,
        periodStart: new Date('2026-11-01T00:00:00Z'),
        periodEnd: new Date('2026-12-01T00:00:00Z'),
        closedById: 'm',
        closedByName: 'M',
        totalCents: 0,
      },
    });
    await prisma.payLine.create({
      data: {
        ...line(org.id, -999, new Date('2026-12-01T00:00:00Z')),
        kind: 'CARRY',
        carriedFromRunId: payRun.id,
      },
    });
    const now = new Date('2026-12-01T00:30:00Z');
    const months = await monthNumbers(org.id, { money: true }, now);
    expect(months).toEqual([
      { month: '2026-12', tasks: 0, answers: 0, seconds: 0, costCents: 0, people: 0 },
      { month: '2026-11', tasks: 1, answers: 1, seconds: 3600, costCents: -15, people: 1 },
      { month: '2026-10', tasks: 0, answers: 0, seconds: 0, costCents: 5, people: 0 },
      { month: '2026-09', tasks: 1, answers: 1, seconds: 3600, costCents: 10, people: 1 },
      { month: '2026-08', tasks: 0, answers: 1, seconds: 3600, costCents: 10, people: 1 },
    ]);
    const late = await monthNumbers(org.id, { from: '2026-09', money: true }, now);
    expect(late.map((m) => m.month)).toEqual(['2026-12', '2026-11', '2026-10', '2026-09']);
  });
});

describe('what a person and a project keep', () => {
  beforeEach(resetDb);

  it('keeps the columns for one person, and goes back to the same view', async () => {
    const org = await createOrg();
    await createTestProject(org.id);
    const [ann, bea] = [
      await createMember(org.id, 'PROJECT_MANAGER'),
      await createMember(org.id, 'ADMIN'),
    ];
    const [hers, other] = [await cookieFor(ann, org.id), await cookieFor(bea, org.id)];
    const save = (column: string[]) =>
      run(
        action,
        makeRequest(`${PATH}?group=client&evil=1`, {
          cookie: hers,
          form: { intent: 'columns', column },
        }),
      );
    expect(locationOf(await save(['waiting', 'pace', 'made-up']))).toBe(`${PATH}?group=client`);
    expect((await page(hers)).columns).toEqual(['pace', 'waiting']);
    expect((await page(other)).columns).toEqual(offeredColumns(true));
    // all of them is no choice, so a column that is added later shows up
    await save(offeredColumns(true));
    expect(await prisma.membership.count({ where: { numbersColumns: { isEmpty: false } } })).toBe(
      0,
    );
    const wrong = makeRequest(PATH, { cookie: hers, form: { intent: 'other' } });
    expect(statusOf(await run(action, wrong))).toBe(400);
  });

  it('saves the client and the labels, in the spelling that is there, and says so', async () => {
    const org = await createOrg();
    const first = await createTestProject(org.id, { name: 'First' });
    const second = await createTestProject(org.id, { name: 'Second' });
    const cookie = await cookieFor(await createMember(org.id, 'PROJECT_MANAGER'), org.id);
    const save = (projectId: string, clientName: string, ownLabels: string) =>
      run(
        settingsAction,
        makeRequest('/settings', {
          cookie,
          form: { intent: 'sorting', clientName, ownLabels },
        }),
        { projectId },
      );
    expect(statusOf(await save(first.id, 'Acme', 'pilot'))).toBe(302);
    await save(second.id, ' ACME ', 'Pilot, medical');
    await save(second.id, 'Acme', 'medical, pilot');
    expect(await prisma.project.findUnique({ where: { id: second.id } })).toMatchObject({
      clientName: 'Acme',
      ownLabels: ['medical', 'pilot'],
    });
    const entries = await prisma.activity.findMany({ where: { projectId: second.id } });
    // the same again is no change
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'project.sorting',
      detail: { client: ['', 'Acme'], labels: [[], ['medical', 'pilot']] },
    });
    expect(statusOf(await save(second.id, 'x'.repeat(200), ''))).toBe(400);

    // a duplicate is most likely for the same client
    const copied = await run(
      settingsAction,
      makeRequest('/settings', { cookie, form: { intent: 'duplicate' } }),
      { projectId: second.id },
    );
    expect(statusOf(copied)).toBe(302);
    const { rows } = await page(cookie, '?client=Acme&label=medical');
    expect(rows).toHaveLength(2);
  });

  it('refuses the client and the labels to a reviewer', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id);
    const reviewer = await createMember(org.id, 'REVIEWER');
    await addToProject(project.id, reviewer);
    const request = makeRequest('/settings', {
      cookie: await cookieFor(reviewer, org.id),
      form: { intent: 'sorting', clientName: 'Mine', ownLabels: '' },
    });
    expect(statusOf(await run(settingsAction, request, { projectId: project.id }))).toBe(403);
    expect((await prisma.project.findFirstOrThrow()).clientName).toBe('');
  });
});

describe('the answers that count', () => {
  beforeEach(resetDb);

  it('are the ones finalAnswer picks: fixes, sent back after, and overturned', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id, {
      overlap: 2,
      schema: SCHEMA_TEMPLATES.text_classification,
    });
    const schema = projectSchema(project);
    if (schema.kind !== 'text_classification' || !Array.isArray(schema.labels)) throw new Error();
    const [a, b] = schema.labels.map((label) => ({ labels: [label] }));
    const people = [
      await createMember(org.id, 'ANNOTATOR'),
      await createMember(org.id, 'REVIEWER'),
    ];
    type Step = { decision: 'FIX' | 'SEND_BACK' | 'APPROVE'; fix?: object | null; over?: boolean };
    const cases: Step[][] = [
      [],
      [{ decision: 'FIX', fix: b }],
      [{ decision: 'FIX', fix: b, over: true }],
      [{ decision: 'FIX', fix: b }, { decision: 'SEND_BACK' }],
      [
        { decision: 'FIX', fix: b },
        { decision: 'SEND_BACK', over: true },
      ],
      [
        { decision: 'FIX', fix: b },
        { decision: 'FIX', fix: a },
      ],
      [
        { decision: 'FIX', fix: a },
        { decision: 'FIX', fix: b, over: true },
      ],
      [{ decision: 'SEND_BACK' }, { decision: 'FIX', fix: b }, { decision: 'APPROVE' }],
    ];
    const tasks = await createTasks(
      project.id,
      cases.map((_, i) => ({ text: `t${i}` })),
    );
    const at = (minutes: number) => new Date(Date.UTC(2026, 10, 1, 0, minutes));
    const items: string[][] = [];
    for (const [i, steps] of cases.entries()) {
      const values: string[] = [];
      for (const [n, person] of people.entries()) {
        const { id } = await prisma.assignment.create({
          data: {
            projectId: project.id,
            taskId: tasks[i].id,
            userId: person.id,
            status: 'SUBMITTED',
            answer: a,
            expiresAt: at(0),
            submittedAt: at(0),
            rateCents: 0,
            payMode: 'PER_TASK',
            reviewStatus: 'PENDING',
          },
        });
        if (n === 0) {
          for (const [k, { decision, fix, over }] of steps.entries()) {
            await prisma.review.create({
              data: {
                assignmentId: id,
                reviewerId: people[1].id,
                decision,
                createdAt: at(k + 1),
                ...(fix ? { correctedAnswer: fix } : {}),
                overturnedAt: over ? at(60) : null,
              },
            });
          }
        }
        const reviews = await prisma.review.findMany({ where: { assignmentId: id } });
        const answer = finalAnswer<Answer>(
          a as unknown as Answer,
          reviews.map((r) => ({
            ...r,
            correctedAnswer: (r.correctedAnswer ?? null) as unknown as Answer | null,
          })),
        );
        values.push(categoricalValue(schema, answer)!);
      }
      items.push(values);
    }
    // both answers are there, or every rule would give the same kappa
    expect(new Set(items.map((v) => v[0])).size).toBe(2);
    const kappa = round(fleissKappa(items, null)!, 3);
    expect((await projectAgreements([project])).get(project.id)!.fleiss).toBe(kappa);
  });
});

describe('with 50 projects, one of them large', () => {
  it('has the page and the months in under a second', async () => {
    await resetDb();
    const large = await createLargeProject();
    await addManyProjects(large);
    const user = await createMember(large.org.id, 'PROJECT_MANAGER');
    const current = {
      user,
      membership: { orgId: large.org.id, role: 'PROJECT_MANAGER' },
    } as unknown as CurrentUser;
    // the best of a few: other work on the machine is not what is measured
    const best = async (what: () => Promise<unknown>) => {
      let ms = Infinity;
      for (let i = 0; i < 5; i += 1) {
        const start = performance.now();
        await what();
        ms = Math.min(ms, performance.now() - start);
      }
      return ms;
    };
    const { rows } = await allProjects(current, readNumbersView(new URLSearchParams()));
    expect(rows).toHaveLength(50);
    expect(rows.every((r) => r.tasks > 0 && r.money !== null)).toBe(true);
    expect(
      await best(() => allProjects(current, readNumbersView(new URLSearchParams()))),
    ).toBeLessThan(1000);
    expect(await best(() => monthNumbers(large.org.id, { money: true }))).toBeLessThan(1000);
  }, 180_000);
});
