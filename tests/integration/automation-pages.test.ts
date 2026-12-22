import type { Role } from '@prisma/client';
import { beforeEach, describe, expect, it } from 'vitest';

import { createAutomation } from '~/models/automations.server';
import { needsAttention } from '~/models/attention.server';
import { action as oneAction, loader as oneLoader } from '~/routes/project-automation';
import { action as newAction, loader as newLoader } from '~/routes/project-automation-new';
import { action as listAction, loader as listLoader } from '~/routes/project-automations';
import { loader as membersLoader } from '~/routes/project-members';
import { action as workAction } from '~/routes/project-work';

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
} from './helpers';

const RULE = {
  trigger: { kind: 'batch.completed' },
  conditions: [],
  actions: [{ kind: 'notify', to: 'managers', message: '' }],
};

async function setup() {
  const org = await createOrg();
  const project = await createTestProject(org.id);
  const pm = await createMember(org.id, 'PROJECT_MANAGER');
  const ann = await createMember(org.id, 'ANNOTATOR', { name: 'Ann' });
  await addToProject(project.id, ann);
  const cookie = await cookieFor(pm, org.id);
  const params = { projectId: project.id };
  const post = (fn: typeof newAction | typeof listAction, form: Record<string, string>) =>
    run(fn, makeRequest('/x', { cookie, form }), params);
  return { org, project, pm, ann, cookie, params, post };
}

const form = (rule: unknown = RULE, more: Record<string, string> = {}) => ({
  intent: 'save',
  name: 'Mine',
  rule: JSON.stringify(rule),
  requestKey: 'k1',
  enabled: 'on',
  ...more,
});

/** A proposal about someone, as an automation would leave it. */
function propose(projectId: string, userId: string) {
  return prisma.automationProposal.create({
    data: {
      projectId,
      automationName: 'Gold',
      kind: 'take_off_queue',
      userId,
      trigger: 'gold.accuracy',
      facts: { userId, userName: 'Ann', accuracy: 0.5, scored: 4, under: 70 },
      openKey: `${projectId}:take_off_queue:${userId}`,
    },
  });
}

beforeEach(resetDb);

describe('who may', () => {
  it.each(['ANNOTATOR', 'REVIEWER'] as Role[])('not a %s', async (role) => {
    const { org, project, pm } = await setup();
    const person = await createMember(org.id, role);
    await addToProject(project.id, person);
    const cookie = await cookieFor(person, org.id);
    const { id } = await createAutomation(
      project,
      { name: 'x', rule: RULE as never, enabled: true, requestKey: 'k' },
      pm.id,
    );
    const params = { projectId: project.id, automationId: id };
    for (const loader of [listLoader, newLoader, oneLoader]) {
      expect(statusOf(await run(loader, makeRequest('/x', { cookie }), params))).toBe(403);
    }
    for (const [action, fields] of [
      [newAction, form()],
      [oneAction, form()],
      [oneAction, { intent: 'remove' }],
      [listAction, { intent: 'off', automationId: id }],
    ] as const) {
      const request = makeRequest('/x', { cookie, form: fields });
      expect(statusOf(await run(action, request, params))).toBe(403);
    }
    expect(await prisma.automation.findMany()).toMatchObject([{ enabled: true, name: 'x' }]);
  });

  it('not a manager of another organisation', async () => {
    const { project } = await setup();
    const elsewhere = await createOrg();
    const stranger = await createMember(elsewhere.id, 'ADMIN');
    const cookie = await cookieFor(stranger, elsewhere.id);
    const result = await run(listLoader, makeRequest('/x', { cookie }), { projectId: project.id });
    expect(statusOf(result)).toBe(404);
  });
});

describe('the pages', () => {
  it('makes one, shows it, changes it and removes it', async () => {
    const { project, cookie, params, post } = await setup();
    const made = await post(newAction, form());
    expect(locationOf(made)).toBe(`/projects/${project.id}/automations`);
    // the back button and Save again
    await post(newAction, form());
    const list = payload<Awaited<ReturnType<typeof listLoader>>>(
      await run(listLoader, makeRequest('/x', { cookie }), params),
    );
    expect(list.automations).toMatchObject([
      { name: 'Mine', enabled: true, lastRun: null, sentence: expect.stringContaining('When a') },
    ]);
    const one = { ...params, automationId: list.automations[0].id };
    const save = (fields: Record<string, string>) =>
      run(oneAction, makeRequest('/x', { cookie, form: fields }), one);
    await save(form(RULE, { name: 'Renamed' }));
    const page = payload<Awaited<ReturnType<typeof oneLoader>>>(
      await run(oneLoader, makeRequest('/x', { cookie }), one),
    );
    expect(page.automation).toMatchObject({ name: 'Renamed' });
    expect(locationOf(await save({ intent: 'remove' }))).toBe(
      `/projects/${project.id}/automations`,
    );
    expect(statusOf(await save({ intent: 'remove' }))).toBe(404);
    expect(statusOf(await run(oneLoader, makeRequest('/x', { cookie }), one))).toBe(404);
  });

  it('refuses a rule that names what is not in the project', async () => {
    const { org, post, ann } = await setup();
    const [task] = await createTasks((await createTestProject(org.id)).id, [{ text: 'a' }]);
    const foreign = {
      ...RULE,
      actions: [
        { kind: 'batch_pause', batch: task.batchId },
        { kind: 'notify', to: `person:${ann.id}`, message: '' },
      ],
    };
    const result = await post(newAction, form(foreign));
    expect(statusOf(result)).toBe(400);
    const { errors } = payload<{ errors: { actions: Record<string, string> } }>(result);
    expect(Object.keys(errors.actions)).toEqual(['0', '1']);
    expect(statusOf(await post(newAction, form('no rule')))).toBe(400);
    expect(await prisma.automation.count()).toBe(0);
  });

  it('decides on a proposal once, and the annotator is only told that there are no tasks', async () => {
    const { org, project, ann, cookie, params, post } = await setup();
    await createTasks(project.id, [{ text: 'a' }]);
    const { id: proposalId } = await propose(project.id, ann.id);
    expect(await needsAttention(org.id)).toMatchObject([{ kind: 'proposals', count: 1 }]);
    await post(listAction, { intent: 'accept', proposalId });
    await post(listAction, { intent: 'decline', proposalId });
    expect(await prisma.automationProposal.findMany()).toMatchObject([{ state: 'ACCEPTED' }]);
    expect(await needsAttention(org.id)).toEqual([]);

    const members = payload<Awaited<ReturnType<typeof membersLoader>>>(
      await run(membersLoader, makeRequest('/x', { cookie }), params),
    );
    expect(members.members).toMatchObject([{ name: 'Ann', held: true }]);

    const annCookie = await cookieFor(ann, org.id);
    const work = await run(workAction, makeRequest('/x', { cookie: annCookie, form: {} }), params);
    expect(locationOf(work)).toBe(`/projects/${project.id}?queue=held`);
    expect(await prisma.notification.count({ where: { userId: ann.id } })).toBe(0);

    await post(listAction, { intent: 'end-hold', userId: ann.id, kind: 'take_off_queue' });
    expect(await prisma.annotatorHold.findMany()).toMatchObject([{ offQueueAt: null }]);
    expect(
      statusOf(await post(listAction, { intent: 'end-hold', userId: ann.id, kind: 'pay' })),
    ).toBe(400);
  });
});
