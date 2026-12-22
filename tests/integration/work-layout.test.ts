import { beforeEach, describe, expect, it } from 'vitest';

import type { WorkViewData } from '~/domain/work-layout';
import { action as layoutAction } from '~/routes/layout-choice';
import { loader as reviseLoader } from '~/routes/my-work-revise';
import { action as settingsAction } from '~/routes/project-settings';
import { loader as workLoader } from '~/routes/work';
import { claimNextTask } from '~/models/queue.server';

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

const NONE = { layout: null, textSize: 'NORMAL', density: 'COMFORTABLE' };
const choice = (values: Record<string, string> = {}) => ({
  kind: 'text_classification',
  layout: '',
  textSize: 'NORMAL',
  density: 'COMFORTABLE',
  ...values,
});

async function setup() {
  const org = await createOrg();
  const project = await createTestProject(org.id, { instructions: 'Read **all** of it.' });
  await createTasks(project.id, [{ text: 'one' }, { text: 'two' }, { text: 'three' }]);
  const ann = await createMember(org.id, 'ANNOTATOR');
  await addToProject(project.id, ann);
  const cookie = await cookieFor(ann, org.id);
  const save = (form: Record<string, string>, headers?: Record<string, string>) =>
    run(layoutAction, makeRequest('/layout-choice', { cookie, form, headers }));
  return { org, project, ann, cookie, save };
}

async function viewOf(assignmentId: string, cookie: string): Promise<WorkViewData> {
  const result = await run(workLoader, makeRequest(`/work/${assignmentId}`, { cookie }), {
    assignmentId,
  });
  return payload<{ view: WorkViewData }>(result).view;
}

describe('the view of the labeling page', () => {
  beforeEach(resetDb);

  it('comes with the page: the project default first, then the own choice for the kind', async () => {
    const { project, ann, cookie, save } = await setup();
    const claim = await claimNextTask(project, ann.id);
    if (!claim.ok) throw new Error(claim.reason);
    const id = claim.assignment.id;
    expect(await viewOf(id, cookie)).toEqual({
      project: { layout: 'STANDARD', locked: false },
      choice: NONE,
    });

    // a choice for another kind says nothing about this one
    await save(choice({ kind: 'ner', layout: 'FOCUS' }));
    expect((await viewOf(id, cookie)).choice).toEqual(NONE);

    const saved = await save(choice({ layout: 'WIDE', textSize: 'LARGE', density: 'COMPACT' }));
    expect(statusOf(saved)).toBe(200);
    const own = { layout: 'WIDE', textSize: 'LARGE', density: 'COMPACT' };
    expect((await viewOf(id, cookie)).choice).toEqual(own);

    // chosen again: the row is changed, not added; no layout follows the project again
    await save(choice({ textSize: 'LARGEST' }));
    expect((await viewOf(id, cookie)).choice).toEqual({ ...NONE, textSize: 'LARGEST' });
    expect(await prisma.layoutChoice.count({ where: { userId: ann.id } })).toBe(2);

    await prisma.project.update({
      where: { id: project.id },
      data: { workLayout: 'SPLIT', workLayoutLocked: true },
    });
    expect((await viewOf(id, cookie)).project).toEqual({ layout: 'SPLIT', locked: true });
  });

  it('is the own choice of whoever is signed in, and of nobody else', async () => {
    const { org, project, ann, save } = await setup();
    const other = await createMember(org.id, 'ANNOTATOR');
    await addToProject(project.id, other);
    await save({ ...choice({ layout: 'FOCUS' }), userId: other.id });
    expect(await prisma.layoutChoice.findMany({ select: { userId: true } })).toEqual([
      { userId: ann.id },
    ]);
    const claim = await claimNextTask(project, other.id);
    if (!claim.ok) throw new Error(claim.reason);
    const cookie = await cookieFor(other, org.id);
    expect((await viewOf(claim.assignment.id, cookie)).choice).toEqual(NONE);
  });

  it('keeps one row when the same choice is posted twice at once', async () => {
    const { ann, save } = await setup();
    const results = await Promise.all([
      save(choice({ layout: 'WIDE' })),
      save(choice({ layout: 'WIDE' })),
    ]);
    expect(results.map(statusOf)).toEqual([200, 200]);
    expect(await prisma.layoutChoice.count({ where: { userId: ann.id } })).toBe(1);
  });

  it('refuses unknown values, another site and nobody', async () => {
    const { save } = await setup();
    expect(statusOf(await save(choice({ layout: 'MOSAIC' })))).toBe(400);
    expect(statusOf(await save(choice({ kind: 'poem' })))).toBe(400);
    expect(statusOf(await save(choice(), { Origin: 'https://elsewhere.test' }))).toBe(403);
    const nobody = await run(layoutAction, makeRequest('/layout-choice', { form: choice() }));
    expect(locationOf(nobody)).toMatch(/^\/login/);
    expect(await prisma.layoutChoice.count()).toBe(0);
  });

  it('says when nothing has been handed in yet, so the instructions open', async () => {
    const { project, ann, cookie } = await setup();
    const load = async () => {
      const claim = await claimNextTask(project, ann.id);
      if (!claim.ok) throw new Error(claim.reason);
      const assignmentId = claim.assignment.id;
      const url = `/work/${assignmentId}`;
      const page = await run(workLoader, makeRequest(url, { cookie }), { assignmentId });
      return payload<{ firstTask: boolean }>(page).firstTask;
    };
    expect(await load()).toBe(true);
    await prisma.assignment.updateMany({ data: { status: 'RELEASED' } });
    await submitWork(project, ann.id, { labels: ['positive'] });
    expect(await load()).toBe(false);
  });

  it('comes with the revise page too, with the instructions and whether they changed', async () => {
    const { project, ann, cookie, save } = await setup();
    const work = await submitWork(project, ann.id, { labels: ['positive'] });
    await prisma.assignment.update({
      where: { id: work.id },
      data: { reviewStatus: 'SENT_BACK' },
    });
    await save(choice({ layout: 'WIDE' }));
    const load = async () =>
      payload<{ view: WorkViewData; instructionsHtml: string; instructionsChanged: boolean }>(
        await run(reviseLoader, makeRequest(`/my-work/${work.id}`, { cookie }), {
          assignmentId: work.id,
        }),
      );
    const page = await load();
    expect(page.view.choice.layout).toBe('WIDE');
    expect(page.instructionsHtml).toContain('<strong>all</strong>');
    expect(page.instructionsChanged).toBe(false);
    await prisma.project.update({
      where: { id: project.id },
      data: { instructionsUpdatedAt: new Date() },
    });
    expect((await load()).instructionsChanged).toBe(true);
  });
});

describe('the layout of a project', () => {
  beforeEach(resetDb);

  it('is saved with the settings, is in the audit trail and goes into a copy', async () => {
    const { org, project } = await setup();
    const pm = await createMember(org.id, 'PROJECT_MANAGER');
    const cookie = await cookieFor(pm, org.id);
    const params = { projectId: project.id };
    const path = `/projects/${project.id}/settings`;
    const form = {
      name: project.name,
      schema: JSON.stringify(project.schema),
      reviewRequired: 'on',
      goldFeedback: 'on',
      workLayout: 'SPLIT',
      workLayoutLocked: 'on',
    };
    await run(settingsAction, makeRequest(path, { cookie, form }), params);
    const saved = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    expect(saved).toMatchObject({ workLayout: 'SPLIT', workLayoutLocked: true });
    const entry = await prisma.activity.findFirstOrThrow({ where: { action: 'project.settings' } });
    expect(entry.detail).toMatchObject({
      changes: { workLayout: ['STANDARD', 'SPLIT'], workLayoutLocked: [false, true] },
    });

    const bad = await run(
      settingsAction,
      makeRequest(path, { cookie, form: { ...form, workLayout: 'MOSAIC' } }),
      params,
    );
    expect(statusOf(bad)).toBe(400);

    await run(settingsAction, makeRequest(path, { cookie, form: { intent: 'duplicate' } }), params);
    const copy = await prisma.project.findFirstOrThrow({ where: { id: { not: project.id } } });
    expect(copy).toMatchObject({ workLayout: 'SPLIT', workLayoutLocked: true });
  });
});
