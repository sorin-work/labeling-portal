import { Prisma, type Role } from '@prisma/client';
import { beforeEach, describe, expect, it } from 'vitest';

import { describeActivity } from '~/domain/activity';
import { categoriesFor, categoriesText, type ErrorCategory } from '~/domain/error-categories';
import { openDispute, resolveDispute } from '~/models/disputes.server';
import { projectCategories } from '~/models/error-categories.server';
import { duplicateProject } from '~/models/projects.server';
import { createQualityAudit, closeQualityAudit } from '~/models/quality-audits.server';
import { action as reviseAction, loader as reviseLoader } from '~/routes/my-work-revise';
import { loader as myWorkLoader } from '~/routes/my-work';
import { loader as disputeLoader } from '~/routes/project-dispute';
import { loader as qualityLoader } from '~/routes/project-quality';
import { loader as qualityCsvLoader } from '~/routes/project-quality-export';
import { action as settingsAction, loader as settingsLoader } from '~/routes/project-settings';
import { loader as auditLoader } from '~/routes/quality-audit';
import { loader as auditCsvLoader } from '~/routes/quality-audit-export';
import { action as auditItemAction, loader as auditItemLoader } from '~/routes/quality-audit-item';
import { action as reviewAction, loader as reviewLoader } from '~/routes/review';
import { loader as taskLoader } from '~/routes/task-detail';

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

type User = { id: string };

async function setup(tasks = 6) {
  const org = await createOrg();
  const project = await createTestProject(org.id);
  await createTasks(
    project.id,
    Array.from({ length: tasks }, (_, i) => ({ text: `text ${i + 1}` })),
  );
  const [ann, ben, rita, omar, pm] = await Promise.all(
    (
      [
        ['ANNOTATOR', 'Ann'],
        ['ANNOTATOR', 'Ben'],
        ['REVIEWER', 'Rita'],
        ['REVIEWER', 'Omar'],
        ['PROJECT_MANAGER', 'Paula'],
      ] as Array<[Role, string]>
    ).map(([role, name]) => createMember(org.id, role, { name })),
  );
  await addToProject(project.id, ann, ben, rita, omar);
  return { org, project, ann, ben, rita, omar, pm };
}
type World = Awaited<ReturnType<typeof setup>>;

const fresh = (w: World) => prisma.project.findUniqueOrThrow({ where: { id: w.project.id } });
const label = (name: string) => ({ labels: [name] });

/** Posts the editor as the page would, from the list there is now. */
async function edit(
  w: World,
  rows: Array<{ key?: string; label: string; needsNote?: boolean }>,
  more: { required?: boolean; seen?: ErrorCategory[]; as?: User } = {},
) {
  const seen = more.seen ?? projectCategories(await fresh(w));
  return run(
    settingsAction,
    makeRequest(`/projects/${w.project.id}/settings`, {
      cookie: await cookieFor(more.as ?? w.pm, w.org.id),
      form: {
        intent: 'error-categories',
        categories: JSON.stringify(rows),
        seen: categoriesText(seen),
        ...(more.required ? { categoryRequired: 'on' } : {}),
      },
    }),
    { projectId: w.project.id },
  );
}

async function decide(
  w: World,
  id: string,
  form: Record<string, string | string[]>,
  as: User = w.rita,
) {
  return run(
    reviewAction,
    makeRequest(`/review/${id}`, { cookie: await cookieFor(as, w.org.id), form }),
    { assignmentId: id },
  );
}
const sendBack = (w: World, id: string, category: string | string[] = []) =>
  decide(w, id, { intent: 'send_back', feedback: 'Look again.', category });

async function get<T>(w: World, loader: never, path: string, as: User, params: object) {
  return payload<T>(
    await run(
      loader,
      makeRequest(path, { cookie: await cookieFor(as, w.org.id) }),
      params as Record<string, string>,
    ),
  );
}
const quality = async (w: World) =>
  (
    await get<Awaited<ReturnType<typeof qualityLoader>>>(
      w,
      qualityLoader as never,
      `/projects/${w.project.id}/quality`,
      w.pm,
      { projectId: w.project.id },
    )
  ).wrong;
const myWork = (w: World, as: User) =>
  get<Awaited<ReturnType<typeof myWorkLoader>>>(w, myWorkLoader as never, '/my-work', as, {});

const picked = async (id: string) =>
  (await prisma.review.findMany({ where: { assignmentId: id }, orderBy: { id: 'asc' } })).map(
    (r) => r.categories,
  );

beforeEach(resetDb);

describe('the list of a project', () => {
  it('is the standard one until somebody edits it, and is saved with an entry in the trail', async () => {
    const w = await setup();
    const loaded = await get<Awaited<ReturnType<typeof settingsLoader>>>(
      w,
      settingsLoader as never,
      `/projects/${w.project.id}/settings`,
      w.pm,
      { projectId: w.project.id },
    );
    expect(loaded.errorCategories).toEqual({
      list: categoriesFor('text_classification'),
      required: false,
    });

    const done = await edit(w, [{ key: 'missed', label: 'Missed tone' }, { label: 'Sarcasm' }], {
      required: true,
    });
    expect(statusOf(done)).toBe(302);
    const project = await fresh(w);
    expect(project.errorCategoryRequired).toBe(true);
    expect(projectCategories(project).slice(0, 2)).toEqual([
      { key: 'missed', label: 'Missed tone' },
      { key: 'sarcasm', label: 'Sarcasm' },
    ]);
    // the others are hidden, not gone
    expect(
      projectCategories(project)
        .slice(2)
        .every((c) => c.removed),
    ).toBe(true);
    const entries = await prisma.activity.findMany({ where: { projectId: project.id } });
    expect(entries).toHaveLength(1);
    expect(describeActivity(entries[0].action, entries[0].detail)).toBe(
      'changed the categories for what was wrong: added “Sarcasm”; removed “Wrong label or choice”, “Something extra”, “Instructions not followed”, “Something else”; renamed “Something was missed” to “Missed tone”; required one on work that is sent back or fixed',
    );
  });

  it('takes a form that is posted twice once, and stores nothing when nothing changed', async () => {
    const w = await setup();
    const same = categoriesFor('text_classification');
    await edit(w, same);
    expect((await fresh(w)).errorCategories).toBeNull();
    expect(await prisma.activity.count()).toBe(0);

    const rows = [...same, { label: 'Sarcasm' }];
    await edit(w, rows, { seen: same });
    const again = await edit(w, rows, { seen: same });
    expect(statusOf(again)).toBe(302);
    expect(projectCategories(await fresh(w)).filter((c) => c.label === 'Sarcasm')).toHaveLength(1);
    expect(await prisma.activity.count()).toBe(1);
  });

  it('refuses a save that started from a list somebody changed since', async () => {
    const w = await setup();
    const before = projectCategories(await fresh(w));
    await edit(w, [...before, { label: 'Sarcasm' }]);
    const late = await edit(w, [...before, { label: 'Irony' }], { seen: before });
    expect(statusOf(late)).toBe(409);
    expect(projectCategories(await fresh(w)).map((c) => c.label)).not.toContain('Irony');
  });

  it('keeps one of two saves that come at the same moment', async () => {
    const w = await setup();
    const before = projectCategories(await fresh(w));
    const results = await Promise.all(
      ['Sarcasm', 'Irony'].map((name) => edit(w, [...before, { label: name }], { seen: before })),
    );
    expect(results.map(statusOf).sort()).toEqual([302, 409]);
    expect(await prisma.activity.count()).toBe(1);
  });

  it('is for the managers of the organisation only', async () => {
    const w = await setup();
    for (const as of [w.rita, w.ann]) {
      expect(statusOf(await edit(w, [{ label: 'Mine' }], { as }))).toBe(403);
    }
    const other = await createOrg('Other');
    const stranger = await createMember(other.id, 'ADMIN');
    const result = await run(
      settingsAction,
      makeRequest(`/projects/${w.project.id}/settings`, {
        cookie: await cookieFor(stranger, other.id),
        form: { intent: 'error-categories', categories: '[]', seen: '' },
      }),
      { projectId: w.project.id },
    );
    expect(statusOf(result)).toBe(404);
    expect((await fresh(w)).errorCategories).toBeNull();
  });

  it('goes with a copy of the project, without what was removed', async () => {
    const w = await setup();
    await edit(w, [{ key: 'missed', label: 'Missed tone' }], { required: true });
    const copy = await duplicateProject(await fresh(w), w.pm.id);
    expect(copy.errorCategories).toEqual([{ key: 'missed', label: 'Missed tone' }]);
    expect(copy.errorCategoryRequired).toBe(true);
    const plain = await createTestProject(w.org.id);
    expect((await duplicateProject(plain, w.pm.id)).errorCategories).toBeNull();
  });
});

describe('picking on a review', () => {
  it('stores them on a send-back and on a fix, and never on an approval', async () => {
    const w = await setup();
    const [one, two, three] = [
      await submitWork(w.project, w.ann.id, label('positive')),
      await submitWork(w.project, w.ann.id, label('positive')),
      await submitWork(w.project, w.ann.id, label('positive')),
    ];
    await sendBack(w, one.id, ['missed', 'wrong_choice']);
    await decide(w, two.id, {
      intent: 'fix',
      corrected: JSON.stringify(label('negative')),
      category: 'wrong_choice',
    });
    await decide(w, three.id, { intent: 'approve', category: 'missed' });
    expect(await picked(one.id)).toEqual([[{ category: 'wrong_choice' }, { category: 'missed' }]]);
    expect(await picked(two.id)).toEqual([[{ category: 'wrong_choice' }]]);
    expect(await picked(three.id)).toEqual([[]]);
  });

  it('is optional unless the project says otherwise', async () => {
    const w = await setup();
    const one = await submitWork(w.project, w.ann.id, label('positive'));
    expect(statusOf(await sendBack(w, one.id))).toBe(302);

    await edit(w, categoriesFor('text_classification'), { required: true });
    const two = await submitWork(w.project, w.ann.id, label('positive'));
    const refused = await sendBack(w, two.id);
    expect(statusOf(refused)).toBe(400);
    expect(payload<{ error: string }>(refused).error).toMatch(/at least one category/);
    expect(await picked(two.id)).toEqual([]);
    const fix = { intent: 'fix', corrected: JSON.stringify(label('negative')) };
    expect(statusOf(await decide(w, two.id, fix))).toBe(400);
    expect(statusOf(await decide(w, two.id, { intent: 'approve' }))).toBe(302);
  });

  it('refuses one the project does not have, and takes one that was just removed', async () => {
    const w = await setup();
    const work = await submitWork(w.project, w.ann.id, label('positive'));
    expect(statusOf(await sendBack(w, work.id, 'boundary'))).toBe(400);
    await edit(w, [{ key: 'other', label: 'Something else' }]);
    expect(statusOf(await sendBack(w, work.id, 'missed'))).toBe(302);
    expect(await picked(work.id)).toEqual([[{ category: 'missed' }]]);
  });

  it('is there for a spot check that found something wrong', async () => {
    const w = await setup();
    await prisma.project.update({
      where: { id: w.project.id },
      data: { reviewRequired: false, errorCategoryRequired: true },
    });
    const one = await submitWork(w.project, w.ann.id, label('positive'));
    const two = await submitWork(w.project, w.ann.id, label('positive'));
    const wrong = { intent: 'spot_send_back', qaScore: '2', feedback: 'Sarcasm.' };
    expect(statusOf(await decide(w, one.id, wrong))).toBe(400);
    expect(statusOf(await decide(w, one.id, { ...wrong, category: 'missed' }))).toBe(302);
    await decide(w, two.id, { intent: 'spot_fine', qaScore: '5', category: 'missed' });
    expect(await picked(one.id)).toEqual([[{ category: 'missed' }]]);
    expect(await picked(two.id)).toEqual([[]]);
    expect(await quality(w)).toMatchObject({ decisions: 1, named: 1, spotChecks: 1 });
    // it changed nothing about the work
    const after = await prisma.assignment.findUniqueOrThrow({ where: { id: one.id } });
    expect(after.reviewStatus).toBe('NOT_REQUIRED');
    expect(after.payableAt).toEqual(one.payableAt);
  });

  it('shows on the pages that show the feedback, under the name of today', async () => {
    const w = await setup();
    const work = await submitWork(w.project, w.ann.id, label('positive'));
    await sendBack(w, work.id, ['missed', 'extra']);
    // one renamed, one removed
    await edit(w, [{ key: 'missed', label: 'Missed tone' }]);
    const names = ['Missed tone', 'Something extra'];

    const mine = await myWork(w, w.ann);
    expect(mine.items[0].categories).toEqual(names);
    expect(mine.found).toEqual([
      {
        projectId: w.project.id,
        projectName: 'Sentiment',
        categories: [
          { key: 'missed', label: 'Missed tone', count: 1 },
          { key: 'extra', label: 'Something extra', count: 1 },
        ],
      },
    ]);
    const revise = await get<Awaited<ReturnType<typeof reviseLoader>>>(
      w,
      reviseLoader as never,
      `/my-work/${work.id}`,
      w.ann,
      { assignmentId: work.id },
    );
    expect(revise.categories).toEqual(names);
    const page = await get<Awaited<ReturnType<typeof reviewLoader>>>(
      w,
      reviewLoader as never,
      `/review/${work.id}`,
      w.rita,
      { assignmentId: work.id },
    );
    expect(page.history[0].categories).toEqual(names);
    expect(page.categories).toEqual([{ key: 'missed', label: 'Missed tone' }]);
    const task = await get<Awaited<ReturnType<typeof taskLoader>>>(
      w,
      taskLoader as never,
      `/projects/${w.project.id}/tasks/${work.taskId}`,
      w.pm,
      { projectId: w.project.id, taskId: work.taskId },
    );
    expect(JSON.stringify(task)).toContain('Something extra');
    // and nobody else's work is added up
    expect((await myWork(w, w.ben)).found).toEqual([]);
  });

  it('leaves a decision that a dispute overturned out of every count', async () => {
    const w = await setup();
    const work = await submitWork(w.project, w.ann.id, label('positive'));
    await sendBack(w, work.id, 'missed');
    const opened = await openDispute(work.id, w.ann.id, 'It is right.');
    if (!opened.ok) throw new Error(opened.error);
    const { id: disputeId } = await prisma.dispute.findFirstOrThrow();
    const open = await get<Awaited<ReturnType<typeof disputeLoader>>>(
      w,
      disputeLoader as never,
      `/projects/${w.project.id}/disputes/${disputeId}`,
      w.omar,
      { projectId: w.project.id, disputeId },
    );
    expect(open.review.categories).toEqual(['Something was missed']);
    expect((await quality(w)).named).toBe(1);
    await resolveDispute(disputeId, w.omar.id, { outcome: 'OVERTURNED', resolution: 'Right.' });
    expect(await quality(w)).toMatchObject({ decisions: 0, named: 0, table: { annotators: [] } });
    const mine = await myWork(w, w.ann);
    expect(mine.found).toEqual([]);
    expect(mine.items[0].categories).toEqual([]);
    // the row itself is as it was
    expect(await picked(work.id)).toEqual([[{ category: 'missed' }]]);
  });
});

describe('the counts on the quality page', () => {
  it('are by annotator and by week, each decision on the same work on its own', async () => {
    const w = await setup();
    const work = await submitWork(w.project, w.ann.id, label('positive'));
    await sendBack(w, work.id, 'missed');
    await run(
      reviseAction,
      makeRequest(`/my-work/${work.id}`, {
        cookie: await cookieFor(w.ann, w.org.id),
        form: { answer: JSON.stringify(label('negative')), activeSeconds: '10' },
      }),
      { assignmentId: work.id },
    );
    await sendBack(w, work.id, ['missed', 'extra']);
    const bens = await submitWork(w.project, w.ben.id, label('positive'));
    await sendBack(w, bens.id, 'extra');
    // no category: counted as a decision, and nowhere else
    const more = await submitWork(w.project, w.ben.id, label('positive'));
    await sendBack(w, more.id);
    // one of them long ago, on a Sunday just before midnight UTC
    await prisma.review.updateMany({
      where: { assignmentId: bens.id },
      data: { createdAt: new Date('2026-03-01T23:30:00Z') },
    });

    const { table, decisions, named } = await quality(w);
    expect({ decisions, named }).toEqual({ decisions: 4, named: 3 });
    expect(table.columns.map((c) => c.key)).toEqual(['missed', 'extra']);
    expect(table.annotators.map((a) => [a.name, a.counts])).toEqual([
      ['Ann', [2, 1]],
      ['Ben', [0, 1]],
    ]);
    expect(table.weeks.reduce((sum, week) => sum + week.total, 0)).toBe(3);

    const csv = (await run(
      qualityCsvLoader,
      makeRequest(`/projects/${w.project.id}/quality.csv`, {
        cookie: await cookieFor(w.pm, w.org.id),
      }),
      { projectId: w.project.id },
    )) as Response;
    const lines = (await csv.text()).trimEnd().split('\r\n');
    expect(lines[0]).toMatch(/,what_was_wrong$/);
    expect(lines.find((l) => l.startsWith('Ann'))).toMatch(
      /,Something was missed: 2 \| Something extra: 1$/,
    );
  });

  it('put a decision in the week it was made in UTC', async () => {
    const w = await setup();
    const { categoryCounts } = await import('~/models/error-categories.server');
    const work = await submitWork(w.project, w.ann.id, label('positive'));
    await sendBack(w, work.id, 'missed');
    for (const [at, week] of [
      ['2026-03-01T23:30:00Z', '2026-02-23'],
      ['2026-03-02T00:30:00Z', '2026-03-02'],
    ]) {
      await prisma.review.updateMany({ data: { createdAt: new Date(at) } });
      expect((await categoryCounts(w.project.id)).counts[0].week).toBe(week);
    }
  });
});

describe('quality audits', () => {
  async function audited(w: World, form: Record<string, string>) {
    const made = await createQualityAudit(await fresh(w), w.pm.id, {
      name: 'May',
      size: 10,
      scope: { batchId: null, annotatorId: null, reviewerId: null, from: null, to: null },
      requestKey: `key-${Math.random()}`,
      auditorIds: [],
    });
    if (!made.ok) throw new Error(made.error);
    return { id: made.auditId, save: await record(w, made.auditId, form) };
  }
  async function record(w: World, auditId: string, form: Record<string, string>) {
    const item = await prisma.qualityAuditItem.findFirstOrThrow({ where: { auditId } });
    return run(
      auditItemAction,
      makeRequest(`/projects/${w.project.id}/audits/${auditId}/items/${item.id}`, {
        cookie: await cookieFor(w.pm, w.org.id),
        form: {
          intent: 'save',
          verdict: 'WRONG',
          findingSeverity: 'MAJOR',
          findingNote: '',
          note: '',
          revision: '0',
          ...form,
        },
      }),
      { projectId: w.project.id, auditId, itemId: item.id },
    );
  }
  /** Everything the pages of the audit say about its findings. */
  async function reads(w: World, auditId: string) {
    const params = { projectId: w.project.id, auditId };
    const base = `/projects/${w.project.id}/audits/${auditId}`;
    const page = await get<Awaited<ReturnType<typeof auditLoader>>>(
      w,
      auditLoader as never,
      base,
      w.pm,
      params,
    );
    const itemId = page.items[0].id;
    const item = await get<Awaited<ReturnType<typeof auditItemLoader>>>(
      w,
      auditItemLoader as never,
      `${base}/items/${itemId}`,
      w.pm,
      { ...params, itemId },
    );
    const csv = (await run(
      auditCsvLoader,
      makeRequest(`${base}/results.csv`, { cookie: await cookieFor(w.pm, w.org.id) }),
      params,
    )) as Response;
    return {
      results: page.results,
      findings: page.items[0].findings,
      choices: item.categories.map((c) => c.label),
      csv: await csv.text(),
    };
  }
  async function accepted(w: World) {
    const work = await submitWork(w.project, w.ann.id, label('positive'));
    await decide(w, work.id, { intent: 'approve' });
  }

  it('use the list of the project, and keep the one they were made with', async () => {
    const w = await setup();
    await accepted(w);
    await edit(w, [{ label: 'Sarcasm' }, { key: 'missed', label: 'Missed tone' }]);
    const audit = await audited(w, { findingCategory: 'sarcasm' });
    expect(statusOf(audit.save)).toBe(302);
    const open = await reads(w, audit.id);
    expect(open.findings).toEqual(['Sarcasm']);
    expect(open.choices).toEqual(['Sarcasm', 'Missed tone']);
    expect(open.results?.categories[0]).toMatchObject({ category: 'sarcasm', label: 'Sarcasm' });

    await closeQualityAudit(await fresh(w), audit.id, w.pm.id, { partial: false });
    const closed = await reads(w, audit.id);
    expect(closed).toEqual(open);
    // renamed and removed afterwards: the audit says what it said
    await edit(w, [{ key: 'missed', label: 'No tone' }, { label: 'Irony' }]);
    await edit(w, [{ key: 'sarcasm', label: 'Joke' }]);
    expect(await reads(w, audit.id)).toEqual(closed);
  });

  it('do not take a category that is not in their own list', async () => {
    const w = await setup();
    await accepted(w);
    await edit(w, [{ label: 'Sarcasm' }]);
    expect(statusOf((await audited(w, { findingCategory: 'missed' })).save)).toBe(400);
  });

  it('from before projects had lists read the standard one, whatever the project says now', async () => {
    const w = await setup();
    await accepted(w);
    const audit = await audited(w, { findingCategory: 'missed' });
    // as an audit from before the migration is stored
    await prisma.qualityAudit.update({
      where: { id: audit.id },
      data: { categories: Prisma.DbNull },
    });
    const before = await reads(w, audit.id);
    expect(before.findings).toEqual(['Something was missed']);
    expect(before.csv).toContain('Something was missed (major)');
    expect(before.choices).toEqual(categoriesFor('text_classification').map((c) => c.label));
    await edit(w, [{ key: 'missed', label: 'Missed tone' }]);
    expect(await reads(w, audit.id)).toEqual(before);
  });

  it('get the standard list where the project has none to pick from', async () => {
    const w = await setup();
    await accepted(w);
    await edit(w, []);
    const audit = await audited(w, { findingCategory: 'missed' });
    expect(statusOf(audit.save)).toBe(302);
  });
});
