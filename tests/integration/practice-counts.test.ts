import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { exportTasks } from '~/models/export.server';
import { importPractice } from '~/models/practice-make.server';
import { answerPractice, setPracticeRemoved } from '~/models/practice.server';
import { claimNextTask } from '~/models/queue.server';
import { recordReview } from '~/models/reviews.server';
import { lookForSigns } from '~/models/work-signs.server';
import { loader as annotatorLoader } from '~/routes/project-annotator';
import { loader as auditsLoader } from '~/routes/quality-audits';
import { loader as batchesLoader } from '~/routes/project-batches';
import { loader as costLoader } from '~/routes/payouts';
import { loader as dashboardLoader } from '~/routes/dashboard';
import { loader as earningsLoader } from '~/routes/earnings';
import { loader as linesLoader } from '~/routes/pay-lines';
import { loader as membersLoader } from '~/routes/project-members';
import { loader as myWorkLoader } from '~/routes/my-work';
import { loader as overviewLoader } from '~/routes/project-overview';
import { loader as progressLoader } from '~/routes/project-progress';
import { loader as projectsLoader } from '~/routes/projects';
import { loader as qualityLoader } from '~/routes/project-quality';
import { loader as reviewLoader } from '~/routes/project-review';
import { loader as tasksLoader } from '~/routes/project-tasks';

import { signedIn } from './client-world';
import {
  addToProject,
  cookieFor,
  createMember,
  createOrg,
  createTasks,
  createTestProject,
  makeRequest,
  payload,
  prisma,
  resetDb,
  run,
  statusOf,
  submitWork,
} from './helpers';

beforeEach(resetDb);
afterEach(() => {
  vi.useRealTimers();
});

/**
 * Practice is no work: whatever people do in it, no page that counts tasks,
 * submissions, time, quality or money shows another number than before.
 */
describe('what counts work', () => {
  /** Two annotators, a reviewer, gold, money, an open claim, something waiting and an extra annotator. */
  async function busyProject() {
    const org = await createOrg();
    const created = await createTestProject(org.id, { overlap: 2, reviewSamplePercent: 100 });
    const [admin, pm, rita, ann, ben, client] = [
      await createMember(org.id, 'ADMIN'),
      await createMember(org.id, 'PROJECT_MANAGER'),
      await createMember(org.id, 'REVIEWER'),
      await createMember(org.id, 'ANNOTATOR'),
      await createMember(org.id, 'ANNOTATOR'),
      await createMember(org.id, 'CLIENT'),
    ];
    const project = await prisma.project.update({
      where: { id: created.id },
      data: {
        rateCents: 25,
        reviewRateCents: 5,
        budgetCents: 100_000,
        agreementThreshold: 0.9,
        maxExtraAnnotators: 1,
        dailyTaskLimit: 50,
      },
    });
    await addToProject(project.id, rita, ann, ben);
    await prisma.projectClient.create({ data: { projectId: project.id, userId: client.id } });
    const tasks = await createTasks(
      project.id,
      Array.from({ length: 12 }, (_, i) => ({ text: `text number ${i}` })),
    );
    await prisma.task.update({
      where: { id: tasks[0].id },
      data: { isGold: true, goldAnswer: { labels: ['positive'] } },
    });
    const done: string[] = [];
    for (let i = 0; i < 9; i++) {
      for (const [who, label] of [
        [ann, 'positive'],
        [ben, i % 4 ? 'positive' : 'negative'],
      ] as const) {
        const work = await submitWork(project, who.id, { labels: [label] });
        done.push(work.id);
      }
    }
    // answers to gold tasks need no review; three of the others stay waiting
    const waiting = await prisma.assignment.findMany({
      where: { id: { in: done }, reviewStatus: 'PENDING' },
      orderBy: { id: 'asc' },
    });
    expect(waiting.length).toBeGreaterThan(5);
    for (const { id } of waiting.slice(0, -3)) {
      const review = await recordReview(id, rita.id, {
        decision: 'APPROVE',
        qaScore: 4,
        feedback: '',
      });
      if (!review.ok) throw new Error(review.error);
    }
    // the work of two weeks, so that there is a pace, a forecast and pay that is due
    for (const [i, id] of done.entries()) {
      const back = `${(i % 14) + 1} days`;
      await prisma.$executeRaw`
        UPDATE "Assignment" SET "claimedAt" = "claimedAt" - ${back}::interval,
          "submittedAt" = "submittedAt" - ${back}::interval,
          "reviewedAt" = "reviewedAt" - ${back}::interval,
          "payableAt" = "payableAt" - ${back}::interval, "activeSeconds" = ${30 + i}
        WHERE id = ${id}`;
      await prisma.$executeRaw`
        UPDATE "Review" SET "createdAt" = "createdAt" - ${back}::interval
        WHERE "assignmentId" = ${id}`;
    }
    // and somebody is in the middle of a task
    expect((await claimNextTask(project, ann.id)).ok).toBe(true);
    return { org, project, admin, pm, rita, ann, ben, client };
  }

  /** Every page that shows a number about people, work, time or money, for who sees it. */
  async function numbers(w: Awaited<ReturnType<typeof busyProject>>) {
    const id = { projectId: w.project.id };
    const pages: Array<[string, unknown]> = [];
    const open = async (
      name: string,
      who: { id: string },
      page: Parameters<typeof run>[0],
      params: Record<string, string> = {},
    ) => {
      const cookie = await cookieFor(who, w.org.id);
      const result = await run(page, makeRequest('/x', { cookie }), params);
      expect(statusOf(result), name).toBe(200);
      pages.push([name, JSON.parse(JSON.stringify(payload(result)))]);
    };
    await open('dashboard, admin', w.admin, dashboardLoader);
    await open('dashboard, manager', w.pm, dashboardLoader);
    await open('dashboard, reviewer', w.rita, dashboardLoader);
    await open('dashboard, annotator', w.ann, dashboardLoader);
    await open('payouts', w.admin, costLoader);
    await open('pay lines', w.admin, linesLoader);
    await open('earnings', w.ann, earningsLoader);
    await open('earnings, reviewer', w.rita, earningsLoader);
    await open('my work', w.ann, myWorkLoader);
    await open('overview', w.pm, overviewLoader, id);
    await open('progress, admin', w.admin, progressLoader, id);
    await open('quality', w.pm, qualityLoader, id);
    await open('members', w.pm, membersLoader, id);
    await open('review', w.rita, reviewLoader, id);
    await open('audits', w.pm, auditsLoader, id);
    await open('projects', w.ann, projectsLoader);
    await open('tasks', w.pm, tasksLoader, id);
    await open('batches', w.pm, batchesLoader, id);
    await open('annotator', w.pm, annotatorLoader, { ...id, userId: w.ann.id });
    await open('annotator, second', w.pm, annotatorLoader, { ...id, userId: w.ben.id });
    return Object.fromEntries(pages);
  }

  /** The places at which two values differ, as paths. */
  function differences(a: unknown, b: unknown, at = ''): string[] {
    if (Object.is(a, b)) return [];
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return [at];
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].flatMap((key) =>
      differences(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
        at ? `${at}.${key}` : key,
      ),
    );
  }

  /** Every row of every table, as one hash per table. */
  async function fingerprint() {
    const tables = await prisma.$queryRaw<Array<{ name: string }>>`
      SELECT tablename AS name FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY 1`;
    const prints: Record<string, string> = {};
    for (const { name } of tables) {
      const [row] = await prisma.$queryRawUnsafe<Array<{ hash: string }>>(
        `SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS hash FROM "${name}" t`,
      );
      prints[name] = row.hash;
    }
    return prints;
  }

  it('is the same before and after people practise', async () => {
    const w = await busyProject();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60 * 60_000 });
    const lines = async () => {
      const rows: unknown[] = [];
      for await (const task of exportTasks(w.project, { needs: 'annotations' } as never)) {
        rows.push(task);
      }
      return JSON.stringify(rows);
    };
    const [before, exported, tables] = [await numbers(w), await lines(), await fingerprint()];
    expect(before['progress, admin']).toMatchObject({ forecast: { kind: 'range' } });

    const right = { labels: ['positive'] };
    const rows = Array.from({ length: 20 }, (_, i) =>
      JSON.stringify({ text: `to learn ${i}`, _answer: right, _explanation: 'So' }),
    );
    const made = await importPractice(await signedIn(w.org.id, w.pm.id), w.project, {
      bytes: new TextEncoder().encode(rows.join('\n')),
      filename: 'practice.jsonl',
    });
    expect(made).toEqual({ ok: true, tasks: 20 });
    const practice = await prisma.practiceTask.findMany({ orderBy: { position: 'asc' } });
    for (const who of [w.ann, w.ben, w.rita, w.pm]) {
      const current = await signedIn(w.org.id, who.id);
      for (const [i, { id }] of practice.entries()) {
        for (const tries of [0, 1]) {
          // fast, and always the same: what the careless-work signs look for
          const answer = { labels: [i % 2 ? 'negative' : 'positive'] };
          const input = { answer, tries, activeSeconds: 1, opened: '' };
          expect(await answerPractice(current, w.project, id, input)).toEqual({ ok: true });
        }
      }
    }
    await setPracticeRemoved(w.project, practice[0].id, w.pm.id, true);

    const now = await fingerprint();
    expect(Object.keys(now).filter((name) => now[name] !== tables[name])).toEqual([
      'Activity',
      'PracticeAnswer',
      'PracticeTask',
    ]);
    expect(await lines()).toBe(exported);
    const after = await numbers(w);
    const moved = Object.keys(before).flatMap((page) =>
      differences(before[page], after[page])
        // a form has a new key each time it is opened
        .filter((place) => place !== 'form.requestKey')
        .map((place) => `${page}: ${place}`),
    );
    // only what says how practice went
    expect(moved.filter((place) => !/^members: (members\.\d+\.)?practice/.test(place))).toEqual([]);
    expect(moved.length).toBeGreaterThan(0);

    // and looking for careless work finds what it found before
    await lookForSigns(w.project.id, new Date());
    const signs = JSON.stringify(await prisma.workSign.findMany());
    for (const { id } of practice) expect(signs).not.toContain(id);
  }, 240_000);
});
