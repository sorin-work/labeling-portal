import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { parseCsv } from '~/domain/csv';
import { toDay } from '~/lib/dates';
import { openDispute, resolveDispute } from '~/models/disputes.server';
import { projectForecast, projectMoney } from '~/models/forecast.server';
import { decidePayLine, makePayLine, setPayLineLimit } from '~/models/pay-lines.server';
import { openBefore, payReport } from '~/models/pay-report.server';
import { closePayRun } from '~/models/pay-runs.server';
import { removePerson } from '~/models/people.server';
import { duplicateProject } from '~/models/projects.server';
import { recordReview, recordSpotCheck, type ReviewInput } from '~/models/reviews.server';
import { findTemplate, saveAsTemplate } from '~/models/templates.server';
import { loader as earningsLoader } from '~/routes/earnings';
import { action as linesAction, loader as linesLoader } from '~/routes/pay-lines';
import { loader as payoutsLoader } from '~/routes/payouts';
import { loader as exportLoader } from '~/routes/payouts-export';
import { loader as runExportLoader } from '~/routes/payouts-run-export';
import { action as settingsAction } from '~/routes/project-settings';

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

const MARCH = { from: '2026-03-01', to: '2026-03-31' };
const APRIL = { from: '2026-04-01', to: '2026-04-30' };
const MAY = { from: '2026-05-01', to: '2026-05-31' };
const AFTER = new Date('2026-06-02T10:00:00Z');

const APPROVE: ReviewInput = { decision: 'APPROVE', qaScore: 5, feedback: '' };
const SEND_BACK: ReviewInput = { decision: 'SEND_BACK', qaScore: 1, feedback: 'No' };

const at = (day: string, hour = 9) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00Z`);
const query = (range: { from: string; to: string }) => new URLSearchParams(range).toString();

/** Two admins, a manager, a reviewer, and Ann with one task of 35 cents accepted in March. */
async function setup() {
  const org = await createOrg();
  const ada = await createMember(org.id, 'ADMIN', { name: 'Ada' });
  const grace = await createMember(org.id, 'ADMIN', { name: 'Grace' });
  const pm = await createMember(org.id, 'PROJECT_MANAGER', { name: 'Priya' });
  const rita = await createMember(org.id, 'REVIEWER', { name: 'Rita' });
  const ann = await createMember(org.id, 'ANNOTATOR', { name: 'Ann' });
  const project = await createTestProject(org.id, { reviewRequired: false });
  await prisma.project.update({ where: { id: project.id }, data: { rateCents: 35 } });
  await addToProject(project.id, rita, ann);
  await createTasks(project.id, [{ text: 'a' }, { text: 'b' }, { text: 'c' }, { text: 'd' }]);
  const work = await submitWork(
    project,
    ann.id,
    { labels: ['positive'] },
    { now: at('2026-03-05') },
  );
  return { org, ada, grace, pm, rita, ann, project, work };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const line = (userId: string, amountCents: number, day: string, more: object = {}) => ({
  userId,
  amountCents,
  reason: 'A batch was counted twice',
  projectId: null,
  day,
  requestKey: randomUUID() as string,
  ...more,
});

/** Makes a line as Ada and hands it back. */
async function made(s: Setup, amountCents: number, day: string, more: object = {}) {
  const result = await makePayLine(
    s.org.id,
    s.ada.id,
    line(s.ann.id, amountCents, day, more),
    AFTER,
  );
  if (!result.ok) throw new Error(result.error);
  return result.line;
}

async function closed(s: Setup, range: { from: string; to: string }, now = AFTER) {
  const result = await closePayRun(s.org.id, s.ada.id, range, '', now);
  if (!result.ok) throw new Error(result.error);
  return result;
}

const lineRow = (id: string) => prisma.payLine.findUniqueOrThrow({ where: { id } });

/** Ann's balance in the pay report of a period; 0 without a row. */
async function balance(s: Setup, range: { from: string; to: string }) {
  const { statements } = await payReport(s.org.id, range);
  return statements.find((p) => p.userId === s.ann.id)?.balanceCents ?? 0;
}

type Posted = { error?: string; errors?: Record<string, string>; limitError?: string };

async function post(s: Setup, who: { id: string }, form: Record<string, string>) {
  return run(
    linesAction,
    makeRequest('/payouts/lines', { cookie: await cookieFor(who, s.org.id), form }),
  );
}

const formFor = (userId: string, more: Record<string, string> = {}) => ({
  intent: 'make',
  userId,
  direction: 'add',
  amount: '5.00',
  reason: 'Helped train the new people',
  requestKey: randomUUID() as string,
  ...more,
});

beforeEach(resetDb);

describe('making a pay line', () => {
  it('is in the report, on the earnings page, in the trail, and its person is told', async () => {
    const s = await setup();
    const result = await post(s, s.ada, formFor(s.ann.id, { projectId: s.project.id }));
    expect(locationOf(result)).toBe('/payouts/lines');

    const row = await prisma.payLine.findFirstOrThrow();
    expect(row).toMatchObject({
      amountCents: 500,
      state: 'COUNTS',
      madeByName: 'Ada',
      userName: 'Ann',
      projectName: 'Sentiment',
      needsSecond: false,
    });
    const today = { from: toDay(new Date()), to: toDay(new Date()) };
    const report = payload<{ totalCents: number; lines: Array<{ entries: object[] }> }>(
      await run(
        payoutsLoader,
        makeRequest(`/payouts?${query(today)}`, { cookie: await cookieFor(s.pm, s.org.id) }),
      ),
    );
    expect(report.totalCents).toBe(500);
    expect(report.lines[0].entries).toMatchObject([
      { kind: 'line', amountCents: 500, reason: 'Helped train the new people', madeBy: 'Ada' },
    ]);
    const earnings = payload<{ extras: { entryCents: number; entries: object[] } }>(
      await run(
        earningsLoader,
        makeRequest(`/earnings?${query(today)}`, { cookie: await cookieFor(s.ann, s.org.id) }),
      ),
    );
    expect(earnings.extras).toMatchObject({ entryCents: 500, entries: [{ closedAt: null }] });

    const [entry] = await prisma.activity.findMany({ where: { action: 'payline.made' } });
    expect(entry).toMatchObject({ actorName: 'Ada', projectId: s.project.id });
    // the trail points at the line and leaves the reason there
    expect(JSON.stringify(entry.detail)).not.toContain('Helped');
    const told = await prisma.notification.findMany();
    expect(told).toMatchObject([{ userId: s.ann.id, kind: 'pay.line' }]);
    expect(JSON.stringify(told[0].detail)).not.toMatch(/500|Helped/);
  });

  it('makes one line of a form that is posted twice, one after the other or at once', async () => {
    const s = await setup();
    const form = formFor(s.ann.id);
    expect(statusOf(await post(s, s.ada, form))).toBe(302);
    expect(statusOf(await post(s, s.ada, form))).toBe(302);
    expect(await prisma.payLine.count()).toBe(1);

    const input = line(s.ann.id, 300, '2026-06-02');
    const results = await Promise.all(
      Array.from({ length: 5 }, () => makePayLine(s.org.id, s.ada.id, input, AFTER)),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && !r.repeated)).toHaveLength(1);
    expect(await prisma.payLine.count()).toBe(2);
    expect(await prisma.activity.count({ where: { action: 'payline.made' } })).toBe(2);

    // the same form with another amount is no repeat, and it is said
    const other = await post(s, s.ada, { ...form, amount: '50.00' });
    expect(statusOf(other)).toBe(409);
    expect(payload<Posted>(other).error).toMatch(/already made a line/);
    expect(await prisma.payLine.count()).toBe(2);
  });

  it('is refused for oneself, by the app and by the database', async () => {
    const s = await setup();
    const result = await post(s, s.ada, formFor(s.ada.id));
    expect(statusOf(result)).toBe(400);
    expect(payload<Posted>(result).error).toMatch(/own pay/);
    const row = await made(s, 100, '2026-06-01');
    const { id: _, ...copy } = row;
    await expect(
      prisma.payLine.create({ data: { ...copy, requestKey: 'x', userId: s.ada.id } }),
    ).rejects.toThrow(/PayLine_not_for_oneself/);
    expect(await prisma.payLine.count()).toBe(1);
  });

  it('is for admins; managers read, and nobody else gets in', async () => {
    const s = await setup();
    for (const who of [s.pm, s.rita, s.ann]) {
      expect(statusOf(await post(s, who, formFor(s.ann.id)))).toBe(403);
    }
    expect(await prisma.payLine.count()).toBe(0);
    const open = async (who: { id: string }) =>
      run(linesLoader, makeRequest('/payouts/lines', { cookie: await cookieFor(who, s.org.id) }));
    expect(payload<{ form: unknown }>(await open(s.pm)).form).toBeNull();
    expect(payload<{ form: unknown }>(await open(s.ada)).form).not.toBeNull();
    expect(statusOf(await open(s.rita))).toBe(403);
    expect(statusOf(await open(s.ann))).toBe(403);
    // whoever stopped being an admin after the page was opened
    await prisma.membership.updateMany({
      where: { userId: s.ada.id },
      data: { role: 'ANNOTATOR' },
    });
    expect(await makePayLine(s.org.id, s.ada.id, line(s.ann.id, 5, '2026-06-01'), AFTER)).toEqual({
      ok: false,
      error: 'not_admin',
    });
  });

  it('knows nothing of another organisation', async () => {
    const s = await setup();
    const other = await createOrg('Other');
    const stranger = await createMember(other.id, 'ANNOTATOR');
    const boss = await createMember(other.id, 'ADMIN');
    const theirs = await createTestProject(other.id);
    const by = (input: ReturnType<typeof line>) => makePayLine(s.org.id, s.ada.id, input, AFTER);
    expect(await by(line(stranger.id, 5, '2026-06-01'))).toEqual({ ok: false, error: 'person' });
    expect(await by(line(s.ann.id, 5, '2026-06-01', { projectId: theirs.id }))).toEqual({
      ok: false,
      error: 'project',
    });
    await setPayLineLimit(s.org.id, s.ada.id, 0);
    const waiting = await made(s, 100, '2026-06-01');
    expect(await decidePayLine(other.id, boss.id, waiting.id, 'approve')).toEqual({
      ok: false,
      error: 'not_found',
    });
    const page = payload<{ lines: object[]; waiting: object[] }>(
      await run(
        linesLoader,
        makeRequest('/payouts/lines', { cookie: await cookieFor(boss, other.id) }),
      ),
    );
    expect(page).toMatchObject({ lines: [], waiting: [] });
  });

  it('can be about somebody who left, who keeps what was carried over', async () => {
    const s = await setup();
    await removePerson(s.org.id, s.ada.id, s.ann.id);
    await made(s, -1000, '2026-03-10');
    expect(await closed(s, MARCH)).toMatchObject({ totalCents: 0 });
    expect(await balance(s, APRIL)).toBe(-965);
    // nobody is told who cannot open the page any more
    expect(await prisma.notification.count({ where: { userId: s.ann.id } })).toBe(0);
  });

  it('is never changed or removed', async () => {
    const s = await setup();
    const row = await made(s, 100, '2026-06-01');
    for (const data of [
      { amountCents: 200 },
      { reason: 'Another' },
      { userId: s.pm.id },
      { projectId: s.project.id },
      { state: 'DECLINED' as const, payableAt: null, decidedById: s.grace.id },
      { payableAt: AFTER },
    ]) {
      await expect(prisma.payLine.update({ where: { id: row.id }, data })).rejects.toThrow();
    }
    await expect(prisma.payLine.delete({ where: { id: row.id } })).rejects.toThrow();
    await expect(prisma.$executeRaw`TRUNCATE "PayLine" CASCADE`).rejects.toThrow();
    expect(await lineRow(row.id)).toEqual(row);
  });

  it('goes away with the whole organisation, the run that has it as well', async () => {
    const s = await setup();
    await prisma.project.update({
      where: { id: s.project.id },
      data: { reviewRequired: true, reviewRateCents: 5 },
    });
    const work = await submitWork(
      s.project,
      s.ann.id,
      { labels: ['positive'] },
      { now: at('2026-04-06') },
    );
    await recordReview(work.id, s.rita.id, APPROVE, at('2026-04-07'));
    // a run of lines only: May has no work
    await made(s, -1000, '2026-05-10');
    await closed(s, MAY);
    expect(await prisma.payLine.count({ where: { payRunId: { not: null } } })).toBe(1);
    expect(await prisma.payLine.count({ where: { kind: 'CARRY' } })).toBe(1);
    await prisma.organization.delete({ where: { id: s.org.id } });
    expect(await prisma.payLine.count()).toBe(0);
    expect(await prisma.payRun.count()).toBe(0);
    expect(await prisma.reviewPay.count()).toBe(0);
  });
});

describe('a line over the amount', () => {
  it('counts for nothing until a second admin approves it', async () => {
    const s = await setup();
    const row = await made(s, 10_001, '2026-05-20');
    expect(row).toMatchObject({ state: 'WAITING', payableAt: null, needsSecond: true });
    // exactly the amount needs nobody
    expect((await made(s, -10_000, '2026-05-20')).state).toBe('COUNTS');
    expect(await balance(s, MAY)).toBe(-10_000);
    // the person hears nothing of a line that waits
    expect(
      await prisma.notification.findMany({ where: { kind: 'pay.line_waiting' } }),
    ).toMatchObject([{ userId: s.grace.id }]);
    expect(await prisma.notification.count({ where: { userId: s.ann.id } })).toBe(1);

    expect(statusOf(await post(s, s.ada, { intent: 'approve', lineId: row.id }))).toBe(400);
    expect((await lineRow(row.id)).state).toBe('WAITING');
    // the database does not take the maker as the second one either
    await expect(
      prisma.payLine.update({
        where: { id: row.id },
        data: { state: 'COUNTS', payableAt: AFTER, decidedById: s.ada.id },
      }),
    ).rejects.toThrow(/PayLine_decided_by_another/);

    expect(statusOf(await post(s, s.grace, { intent: 'approve', lineId: row.id }))).toBe(302);
    expect(await lineRow(row.id)).toMatchObject({
      state: 'COUNTS',
      decidedByName: 'Grace',
      payableAt: at('2026-05-20', 12),
    });
    expect(await balance(s, MAY)).toBe(1);
    expect(await prisma.notification.count({ where: { userId: s.ann.id } })).toBe(2);
    expect(
      await prisma.notification.findMany({ where: { kind: 'pay.line_decided' } }),
    ).toMatchObject([{ userId: s.ada.id }]);
  });

  it('is decided once, whoever is first', async () => {
    const s = await setup();
    const third = await createMember(s.org.id, 'ADMIN', { name: 'Edsger' });
    const row = await made(s, 20_000, '2026-05-20');
    const results = await Promise.all([
      decidePayLine(s.org.id, s.grace.id, row.id, 'approve', AFTER),
      decidePayLine(s.org.id, third.id, row.id, 'decline', AFTER),
      decidePayLine(s.org.id, s.ada.id, row.id, 'withdraw', AFTER),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).map((r) => !r.ok && r.error)).toEqual([
      'not_waiting',
      'not_waiting',
    ]);
    expect(await prisma.activity.count({ where: { action: 'payline.decided' } })).toBe(1);
  });

  it('is not approved by the admin it is for', async () => {
    const s = await setup();
    const third = await createMember(s.org.id, 'ADMIN', { name: 'Edsger' });
    const input = line(s.grace.id, 20_000, '2026-05-20');
    const result = await makePayLine(s.org.id, s.ada.id, input, AFTER);
    if (!result.ok) throw new Error(result.error);
    expect(await prisma.notification.findMany()).toMatchObject([{ userId: third.id }]);
    const { id } = result.line;
    expect(await decidePayLine(s.org.id, s.grace.id, id, 'approve')).toEqual({
      ok: false,
      error: 'own_decision',
    });
    expect((await decidePayLine(s.org.id, third.id, id, 'decline')).ok).toBe(true);
    // declined and withdrawn lines are never money
    expect((await payReport(s.org.id, MAY)).statements).toEqual([]);
  });

  it('cannot be made where nobody could approve it, and the page says so', async () => {
    const s = await setup();
    // Grace is the only other admin, and the line would be for her
    expect(
      await makePayLine(s.org.id, s.ada.id, line(s.grace.id, 20_000, '2026-05-20'), AFTER),
    ).toEqual({ ok: false, error: 'nobody' });
    await removePerson(s.org.id, s.ada.id, s.grace.id);
    const alone = await post(s, s.ada, formFor(s.ann.id, { amount: '100.01' }));
    expect(statusOf(alone)).toBe(400);
    expect(payload<Posted>(alone).error).toMatch(/no other admin.*Nothing was saved/s);
    expect(await prisma.payLine.count()).toBe(0);
    const page = payload<{ form: { otherAdmins: number } }>(
      await run(
        linesLoader,
        makeRequest('/payouts/lines', { cookie: await cookieFor(s.ada, s.org.id) }),
      ),
    );
    expect(page.form.otherAdmins).toBe(0);
    // up to the amount one admin is enough
    expect(statusOf(await post(s, s.ada, formFor(s.ann.id, { amount: '100.00' })))).toBe(302);
  });

  it('goes on waiting when the amount is raised, which the others hear of', async () => {
    const s = await setup();
    const row = await made(s, 20_000, '2026-05-20');
    expect(statusOf(await post(s, s.ada, { intent: 'limit', limit: '' }))).toBe(302);
    expect((await lineRow(row.id)).state).toBe('WAITING');
    expect((await made(s, 20_000, '2026-05-20')).state).toBe('COUNTS');
    expect(
      await prisma.activity.findMany({ where: { action: 'org.pay_line_limit' } }),
    ).toMatchObject([{ actorName: 'Ada', detail: { from: 10_000, to: null } }]);
    expect(await prisma.notification.findMany({ where: { kind: 'pay.limit' } })).toMatchObject([
      { userId: s.grace.id },
    ]);
    // saving the same again is no event
    await post(s, s.ada, { intent: 'limit', limit: '' });
    expect(await prisma.activity.count({ where: { action: 'org.pay_line_limit' } })).toBe(1);
    expect(statusOf(await post(s, s.ada, { intent: 'limit', limit: '-5' }))).toBe(400);
    expect(statusOf(await post(s, s.pm, { intent: 'limit', limit: '5' }))).toBe(403);
  });
});

describe('pay lines and closed runs', () => {
  it('puts a line into the run of its day, and an open one into none', async () => {
    const s = await setup();
    const march = await made(s, 100, '2026-03-20');
    const april = await made(s, 7, '2026-04-20');
    const waiting = await made(s, 90_000, '2026-03-20');
    const result = await closed(s, MARCH);
    expect(result.totalCents).toBe(135);
    expect((await lineRow(march.id)).payRunId).toBe(result.runId);
    expect((await lineRow(april.id)).payRunId).toBeNull();
    expect((await lineRow(waiting.id)).payRunId).toBeNull();
    // the run is closed: approved after it, the line counts from then on
    const approved = await decidePayLine(s.org.id, s.grace.id, waiting.id, 'approve');
    expect(approved.ok && approved.line.payableAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
    // and so does a new line for a day in it
    const late = await made(s, 50, '2026-03-20');
    expect(late.payableAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(late.payRunId).toBeNull();
    // a line in a run stays in it
    await expect(
      prisma.payLine.update({ where: { id: march.id }, data: { payRunId: null } }),
    ).rejects.toThrow();
  });

  it('waits for a close that is on its way, and then counts in the next period', async () => {
    const s = await setup();
    let commit = () => {};
    const go = new Promise<void>((resolve) => (commit = resolve));
    let locked = () => {};
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const closing = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pay-run:${s.org.id}`}))`;
      await tx.payRun.create({
        data: {
          orgId: s.org.id,
          periodStart: at('2026-03-01', 0),
          periodEnd: at('2026-04-01', 0),
          closedById: s.ada.id,
          closedByName: 'Ada',
          totalCents: 0,
        },
      });
      locked();
      await go;
    });
    await isLocked;
    const making = made(s, 100, '2026-03-20');
    const first = await Promise.race([
      making.then(() => 'made'),
      new Promise((resolve) => setTimeout(() => resolve('waiting'), 300)),
    ]);
    expect(first).toBe('waiting');
    commit();
    await closing;
    expect((await making).payableAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('is waited for by a close, which then has it', async () => {
    const s = await setup();
    const { id: _, ...row } = await made(s, 1, '2026-04-20');
    let commit = () => {};
    const go = new Promise<void>((resolve) => (commit = resolve));
    let written = () => {};
    const isWritten = new Promise<void>((resolve) => (written = resolve));
    const making = prisma.$transaction(async (tx) => {
      await tx.payLine.create({
        data: { ...row, requestKey: 'x', amountCents: 100, payableAt: at('2026-03-20') },
      });
      written();
      await go;
    });
    await isWritten;
    const closing = closed(s, MARCH);
    const first = await Promise.race([
      closing.then(() => 'closed'),
      new Promise((resolve) => setTimeout(() => resolve('waiting'), 300)),
    ]);
    expect(first).toBe('waiting');
    commit();
    await making;
    expect(await closing).toMatchObject({ totalCents: 135 });
  });

  it('lands in exactly one place when lines, approvals and a close come at once', async () => {
    for (let round = 0; round < 5; round++) {
      const s = await setup();
      const waiting = await made(s, 20_000, '2026-03-15');
      const [run1, ...lines] = await Promise.all([
        closed(s, MARCH),
        made(s, 100, '2026-03-20'),
        made(s, 200, '2026-03-21'),
        decidePayLine(s.org.id, s.grace.id, waiting.id, 'approve', AFTER).then((r) => {
          if (!r.ok) throw new Error(r.error);
          return r.line;
        }),
      ]);
      const rows = await Promise.all(lines.map((l) => lineRow(l.id)));
      const inRun = rows.filter((l) => l.payRunId === run1.runId);
      const later = rows.filter((l) => l.payRunId === null);
      expect(inRun.length + later.length).toBe(3);
      // whatever is not in the run is dated after it, so the next one has it
      expect(later.every((l) => l.payableAt! >= at('2026-04-01', 0))).toBe(true);
      expect(run1.totalCents).toBe(35 + inRun.reduce((sum, l) => sum + l.amountCents, 0));
    }
  });
});

describe('a total below zero', () => {
  it('pays nothing, carries over, and is taken off the next period', async () => {
    const s = await setup();
    await made(s, -500, '2026-03-20');
    await submitWork(s.project, s.ann.id, { labels: ['positive'] }, { now: at('2026-05-05') });
    await made(s, 1000, '2026-05-06');
    expect(await balance(s, MARCH)).toBe(-465);

    // March: 35 cents of work, 5 dollars off
    const march = await closed(s, MARCH);
    expect(march.totalCents).toBe(0);
    const [carried] = await prisma.payLine.findMany({ where: { kind: 'CARRY' } });
    expect(carried).toMatchObject({
      amountCents: -465,
      payableAt: at('2026-04-01', 0),
      carriedFromRunId: march.runId,
      payRunId: null,
    });
    expect(await prisma.notification.findMany({ where: { kind: 'pay.carried' } })).toMatchObject([
      { userId: s.ann.id, link: '/earnings?from=2026-03-01&to=2026-03-31' },
    ]);
    // a closed month is even, the next one starts with it, and both together are what is left
    expect(await balance(s, MARCH)).toBe(0);
    expect(await balance(s, APRIL)).toBe(-465);
    expect(await balance(s, { from: MARCH.from, to: APRIL.to })).toBe(-465);

    // April has nothing, so it goes on to May, where there is enough
    const april = await closed(s, APRIL);
    expect(april.totalCents).toBe(0);
    expect(await balance(s, MAY)).toBe(-465 + 35 + 1000);
    const may = await closed(s, MAY);
    expect(may.totalCents).toBe(570);
    expect(await prisma.payLine.count({ where: { kind: 'CARRY', payRunId: null } })).toBe(0);
    // in all: two tasks, ten dollars up and five down
    expect(march.totalCents + april.totalCents + may.totalCents).toBe(35 + 35 + 1000 - 500);
  });

  it('does not take one person’s minus off what others get', async () => {
    const s = await setup();
    await made(s, -500, '2026-03-20');
    await makePayLine(s.org.id, s.ada.id, line(s.rita.id, 700, '2026-03-20'), AFTER);
    const report = payload<{ totalCents: number; carriedCents: number }>(
      await run(
        payoutsLoader,
        makeRequest(`/payouts?${query(MARCH)}`, { cookie: await cookieFor(s.ada, s.org.id) }),
      ),
    );
    expect(report).toMatchObject({ totalCents: 700, carriedCents: -465 });
    expect(await closed(s, MARCH)).toMatchObject({ totalCents: 700 });
  });

  it('counts from now when the next period was closed first', async () => {
    const s = await setup();
    await made(s, -500, '2026-03-20');
    await closed(s, APRIL);
    await closed(s, MARCH);
    const [carried] = await prisma.payLine.findMany({ where: { kind: 'CARRY' } });
    expect(carried.payableAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(await balance(s, APRIL)).toBe(0);
  });

  it('shows on the earnings page as such, in both periods', async () => {
    const s = await setup();
    await made(s, -500, '2026-03-20');
    await closed(s, MARCH);
    type Page = {
      payable: { totalCents: number };
      extras: { entryCents: number; entries: Array<Record<string, unknown>> };
    };
    const open = async (range: { from: string; to: string }) =>
      payload<Page>(
        await run(
          earningsLoader,
          makeRequest(`/earnings?${query(range)}`, { cookie: await cookieFor(s.ann, s.org.id) }),
        ),
      );
    const march = await open(MARCH);
    expect(march.payable.totalCents + march.extras.entryCents).toBe(0);
    expect(march.extras.entries).toMatchObject([
      { kind: 'line', amountCents: -500, closedAt: AFTER },
      { kind: 'carried_out', amountCents: 465, closedAt: AFTER, day: '2026-03-31' },
    ]);
    const april = await open(APRIL);
    expect(april.extras.entries).toMatchObject([
      {
        kind: 'carried_in',
        amountCents: -465,
        closedAt: null,
        madeBy: null,
        reason: 'Carried over from 2026-03-01 to 2026-03-31, which came out below zero',
      },
    ]);
  });

  it('is found again when periods are closed with a gap between them', async () => {
    const s = await setup();
    await made(s, -500, '2026-03-20');
    expect(await openBefore(s.org.id, '2026-05-01')).toBeNull();
    await closed(s, MARCH);
    // May is closed next and April never is: the carried amount would be in no report
    expect(await openBefore(s.org.id, '2026-05-01')).toEqual({ count: 1, from: '2026-04-01' });
    expect(await openBefore(s.org.id, '2026-04-01')).toBeNull();
  });
});

describe('the files', () => {
  const cells = async (response: unknown) => {
    const { header, rows } = parseCsv(await (response as Response).text());
    return rows.map((r) => Object.fromEntries(header.map((name, i) => [name, r.values[i]])));
  };
  const sum = (rows: Array<Record<string, string>>) =>
    rows.reduce((total, r) => total + Math.round(Number(r.amount_usd) * 100), 0);

  it('hold every row with its reason, add up to what is paid, and stay as they are', async () => {
    const s = await setup();
    await prisma.project.update({ where: { id: s.project.id }, data: { reviewRequired: true } });
    await prisma.project.update({ where: { id: s.project.id }, data: { reviewRateCents: 5 } });
    const work = await submitWork(
      s.project,
      s.ann.id,
      { labels: ['positive'] },
      { now: at('2026-03-06') },
    );
    await recordReview(work.id, s.rita.id, APPROVE, at('2026-03-07'));
    await made(s, -500, '2026-03-20', { projectId: s.project.id });
    const cookie = await cookieFor(s.pm, s.org.id);

    const live = await cells(
      await run(exportLoader, makeRequest(`/payouts/export?${query(MARCH)}`, { cookie })),
    );
    expect(live.map((r) => [r.name, r.type, r.amount_usd, r.reason])).toEqual([
      ['Ann', 'work', '0.70', ''],
      ['Ann', 'adjustment', '-5.00', 'A batch was counted twice'],
      ['Rita', 'review', '0.05', ''],
    ]);

    const result = await closed(s, MARCH);
    const file = async () =>
      (await run(runExportLoader, makeRequest(`/payouts/runs/${result.runId}/export`, { cookie }), {
        runId: result.runId,
      })) as Response;
    const before = await (await file()).text();
    const rows = await cells(await file());
    expect(rows.map((r) => [r.name, r.type, r.amount_usd])).toEqual([
      ['Ann', 'work', '0.70'],
      ['Ann', 'adjustment', '-5.00'],
      ['Ann', 'carried over to the next period', '4.30'],
      ['Rita', 'review', '0.05'],
    ]);
    expect(sum(rows)).toBe(result.totalCents);
    expect(result.totalCents).toBe(5);

    // the next run takes the carried amount, names change: this file does not
    await prisma.project.update({ where: { id: s.project.id }, data: { name: 'Renamed' } });
    await prisma.user.update({ where: { id: s.ann.id }, data: { name: 'Anna' } });
    await closed(s, APRIL);
    expect(await (await file()).text()).toBe(before);
  });
});

describe('pay for reviews', () => {
  /** Review is on and pays 5 cents a decision; `submit` hands in one more task. */
  async function paying(rate: number | null = 5) {
    const s = await setup();
    const sam = await createMember(s.org.id, 'REVIEWER', { name: 'Sam' });
    await addToProject(s.project.id, sam);
    const set = (data: object) => prisma.project.update({ where: { id: s.project.id }, data });
    await set({ reviewRequired: true, reviewRateCents: rate });
    const submit = (day: string) =>
      submitWork(s.project, s.ann.id, { labels: ['positive'] }, { now: at(day) });
    const pays = () =>
      prisma.reviewPay.findMany({
        orderBy: { payableAt: 'asc' },
        select: { userId: true, rateCents: true, payRunId: true, payableAt: true },
      });
    return { ...s, sam, set, submit, pays };
  }

  it('is off unless the project has a rate', async () => {
    const s = await paying(null);
    const work = await s.submit('2026-03-06');
    expect((await recordReview(work.id, s.rita.id, APPROVE, at('2026-03-07'))).ok).toBe(true);
    expect(await s.pays()).toEqual([]);
    // switched on, it counts from then on and not for what was decided
    await s.set({ reviewRateCents: 5 });
    expect(await s.pays()).toEqual([]);
  });

  it('is frozen when the decision is made, for every decision', async () => {
    const s = await paying();
    const one = await s.submit('2026-03-06');
    const two = await s.submit('2026-03-06');
    await recordReview(one.id, s.rita.id, APPROVE, at('2026-03-07'));
    await s.set({ reviewRateCents: 8 });
    await recordReview(two.id, s.rita.id, SEND_BACK, at('2026-03-08'));
    await s.set({ reviewRateCents: null });
    expect(await s.pays()).toMatchObject([
      { userId: s.rita.id, rateCents: 5, payableAt: at('2026-03-07') },
      { userId: s.rita.id, rateCents: 8, payableAt: at('2026-03-08') },
    ]);
    const { statements } = await payReport(s.org.id, MARCH);
    const rita = statements.find((p) => p.userId === s.rita.id);
    expect(rita).toMatchObject({ decisions: 2, reviewCents: 13, amountCents: 0, tasks: 0 });
    expect(rita?.reviews.map((r) => r.rateCents)).toEqual([5, 8]);
    // the annotator's pay is what it was, and the work report does not know of any of it
    expect(await balance(s, MARCH)).toBe(70);
  });

  it('pays one decision when two are sent at the same moment', async () => {
    const s = await paying();
    const work = await s.submit('2026-03-06');
    const results = await Promise.all([
      recordReview(work.id, s.rita.id, APPROVE, at('2026-03-07')),
      recordReview(work.id, s.sam.id, SEND_BACK, at('2026-03-07')),
      recordReview(work.id, s.rita.id, APPROVE, at('2026-03-07')),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await s.pays()).toHaveLength(1);
  });

  it('stays paid when a dispute overturns the decision, also after the run is closed', async () => {
    const s = await paying();
    const work = await s.submit('2026-03-06');
    await recordReview(work.id, s.rita.id, SEND_BACK, at('2026-03-07'));
    expect((await openDispute(work.id, s.ann.id, 'It is right', at('2026-03-08'))).ok).toBe(true);
    const march = await closed(s, MARCH);
    // Ann's first task, and Rita's decision
    expect(march.totalCents).toBe(40);

    const dispute = await prisma.dispute.findFirstOrThrow();
    const settled = await resolveDispute(
      dispute.id,
      s.sam.id,
      { outcome: 'OVERTURNED', resolution: 'The annotator is right' },
      at('2026-04-02'),
    );
    expect(settled.ok).toBe(true);
    // Rita keeps hers, Sam is not paid for settling, and Ann's work is April's
    expect(await s.pays()).toMatchObject([{ userId: s.rita.id, payRunId: march.runId }]);
    expect(await closed(s, APRIL)).toMatchObject({ totalCents: 35 });
    // what it paid never changes
    await expect(prisma.reviewPay.updateMany({ data: { rateCents: 500 } })).rejects.toThrow();
    await expect(prisma.reviewPay.updateMany({ data: { payRunId: null } })).rejects.toThrow();
    await expect(prisma.reviewPay.deleteMany()).rejects.toThrow();
  });

  it('pays the decision of every stage, also one that returns the work', async () => {
    const s = await paying();
    const stage = (key: string, sendBack: string) => ({
      key,
      name: key,
      who: { kind: 'reviewers' },
      share: 100,
      sendBack,
    });
    await s.set({ reviewStages: [stage('first', 'annotator'), stage('expert', 'previous')] });
    const work = await s.submit('2026-03-06');
    for (const [who, input, day] of [
      [s.rita, APPROVE, '2026-03-07'],
      [s.sam, SEND_BACK, '2026-03-08'],
      [s.rita, APPROVE, '2026-03-09'],
      [s.sam, APPROVE, '2026-03-10'],
    ] as const) {
      const result = await recordReview(work.id, who.id, input, at(day));
      expect(result.ok).toBe(true);
    }
    const { statements } = await payReport(s.org.id, MARCH);
    expect(statements.map((p) => [p.name, p.amountCents, p.decisions, p.reviewCents])).toEqual([
      ['Ann', 70, 0, 0],
      ['Rita', 0, 2, 10],
      ['Sam', 0, 2, 10],
    ]);
  });

  it('pays no admin or manager, and no spot check', async () => {
    const s = await paying();
    const work = await s.submit('2026-03-06');
    // the task from before the review was switched on, which nobody looked at
    const spot = await recordSpotCheck(s.work.id, s.rita.id, {
      verdict: 'APPROVE',
      qaScore: 5,
      feedback: '',
    });
    expect(spot.ok).toBe(true);
    // whoever can set the rate is not paid by it
    expect((await recordReview(work.id, s.pm.id, APPROVE, at('2026-03-07'))).ok).toBe(true);
    expect(await s.pays()).toEqual([]);
  });

  it('is only on the reviewer’s own earnings page, with the run that paid it', async () => {
    const s = await paying();
    const work = await s.submit('2026-03-06');
    await recordReview(work.id, s.rita.id, APPROVE, at('2026-03-07'));
    await closed(s, MARCH);
    const open = async (who: { id: string }) =>
      payload<{ extras: { reviewCents: number; reviews: object[] } }>(
        await run(
          earningsLoader,
          makeRequest(`/earnings?${query(MARCH)}&user=${s.rita.id}`, {
            cookie: await cookieFor(who, s.org.id),
          }),
        ),
      ).extras;
    expect(await open(s.rita)).toMatchObject({
      reviewCents: 5,
      reviews: [{ projectName: 'Sentiment', tasks: 1, rateCents: 5, closedAt: AFTER }],
    });
    expect(await open(s.ann)).toMatchObject({ reviewCents: 0, reviews: [] });
  });

  it('is a setting that is saved, traced, and taken along by copies and templates', async () => {
    const s = await paying(null);
    const save = async (extra: Record<string, string>) =>
      run(
        settingsAction,
        makeRequest(`/projects/${s.project.id}/settings`, {
          cookie: await cookieFor(s.pm, s.org.id),
          form: {
            name: s.project.name,
            overlap: '1',
            timeLimitMinutes: '30',
            rate: '0.35',
            schema: JSON.stringify(s.project.schema),
            ...extra,
          },
        }),
        { projectId: s.project.id },
      );
    const fresh = () => prisma.project.findUniqueOrThrow({ where: { id: s.project.id } });
    await save({ reviewRate: '0.05' });
    expect((await fresh()).reviewRateCents).toBe(5);
    const entries = await prisma.activity.findMany({ where: { action: 'project.settings' } });
    expect(entries[0].detail).toMatchObject({ changes: { reviewRateCents: [null, 5] } });
    // a form without the field, from a page opened before it was there, changes nothing
    await save({});
    expect((await fresh()).reviewRateCents).toBe(5);
    expect(statusOf(await save({ reviewRate: 'much' }))).toBe(400);

    expect((await duplicateProject(await fresh(), s.pm.id)).reviewRateCents).toBe(5);
    const template = await saveAsTemplate(
      await fresh(),
      { name: 'With reviews', description: '' },
      s.pm.id,
    );
    if (!template.ok) throw new Error('not saved');
    expect(await findTemplate(s.org.id, template.id)).toMatchObject({
      pay: { rateCents: 35, reviewRateCents: 5 },
    });
    await save({ reviewRate: '' });
    expect((await fresh()).reviewRateCents).toBeNull();
  });
});

describe('the cost of a project', () => {
  it('has the reviews and the lines that name it, against the budget too', async () => {
    const s = await setup();
    await prisma.project.update({
      where: { id: s.project.id },
      data: { reviewRequired: true, reviewRateCents: 5, budgetCents: 500 },
    });
    const work = await submitWork(
      s.project,
      s.ann.id,
      { labels: ['positive'] },
      { now: at('2026-05-06') },
    );
    await recordReview(work.id, s.rita.id, APPROVE, at('2026-05-07'));
    const money = async () => {
      const project = await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } });
      return projectMoney(project, await projectForecast(project, AFTER));
    };
    // two tasks are left, at 35 cents and a review of 5 each
    expect(await money()).toMatchObject({
      soFarCents: 75,
      workCents: 70,
      reviewCents: 5,
      lineCents: 0,
      toFinish: { kind: 'range', lowCents: 80, highCents: 80 },
      reviewsToFinish: { lowCents: 10, highCents: 10 },
      budget: 'within',
    });
    await made(s, 1000, '2026-05-20', { projectId: s.project.id });
    await made(s, -200, '2026-05-20', { projectId: s.project.id });
    // no project, or not approved: in no project's cost
    await made(s, 3000, '2026-05-20');
    await made(s, 20_000, '2026-05-20', { projectId: s.project.id });
    expect(await money()).toMatchObject({ soFarCents: 875, lineCents: 800, budget: 'past' });
  });
});
