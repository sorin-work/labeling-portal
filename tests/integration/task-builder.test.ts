import { beforeEach, describe, expect, it } from 'vitest';

import {
  addComponent,
  readDraft,
  renameComponent,
  setCondition,
  setLabel,
  updateComponent,
  writeDraft,
  type FormDraft,
} from '~/domain/task-builder';
import { action as newProjectAction } from '~/routes/project-new';
import { action as settingsAction, loader as settingsLoader } from '~/routes/project-settings';

import {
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

const fields = { name: 'Answer checks', description: '', instructions: '' };

/** What a manager puts together: an answer, a question, and a comment for a "no". */
function built(): FormDraft {
  let draft: FormDraft = { kind: 'form', components: [] };
  draft = addComponent(draft, 'field', 0).draft;
  draft = updateComponent(draft, 0, { field: 'response' });
  draft = addComponent(draft, 'yes_no', 1).draft;
  draft = setLabel(draft, 1, 'Is it right?', true);
  draft = addComponent(draft, 'long_text', 2).draft;
  draft = setLabel(draft, 2, 'What is wrong?', true);
  draft = setCondition(draft, 2, 'is_it_right');
  return updateComponent(draft, 2, { showWhen: { input: 'is_it_right', equals: false } });
}

type Settings = {
  project: { schema: string };
  previewTasks: Array<{ id: string; name: string; data: Record<string, unknown> }>;
};

describe('the task builder', () => {
  beforeEach(resetDb);

  it('builds a schema that creates a project, and reads it back from the settings', async () => {
    const org = await createOrg();
    const pm = await createMember(org.id, 'PROJECT_MANAGER');
    const cookie = await cookieFor(pm, org.id);
    const schema = writeDraft(built());

    const created = await run(
      newProjectAction,
      makeRequest('/projects/new', { cookie, form: { ...fields, schema } }),
    );
    const project = await prisma.project.findFirstOrThrow();
    expect(locationOf(created)).toBe(`/projects/${project.id}`);
    expect(project.kind).toBe('FORM');

    const params = { projectId: project.id };
    const path = `/projects/${project.id}/settings`;
    const loaded = payload<Settings>(
      await run(settingsLoader, makeRequest(path, { cookie }), params),
    );
    expect(loaded.previewTasks).toEqual([]);
    const read = readDraft(loaded.project.schema);
    if (!read.ok || read.draft.kind !== 'form') throw new Error('not a form');
    expect(read.draft.components.map((c) => c.id)).toEqual([
      'task_data',
      'is_it_right',
      'what_is_wrong',
    ]);

    // the unfinished schema is refused with the component's place in the message
    const unfinished = writeDraft(setLabel(read.draft, 1, '', false));
    const refused = await run(
      settingsAction,
      makeRequest(path, { cookie, form: { ...fields, schema: unfinished } }),
      params,
    );
    expect(statusOf(refused)).toBe(400);
    expect(payload<{ errors: { schema: string } }>(refused).errors.schema).toMatch(
      /^components\.1\.label: /,
    );
  });

  it('is held to the rules for safe edits like any other post', async () => {
    const org = await createOrg();
    const pm = await createMember(org.id, 'PROJECT_MANAGER');
    const ann = await createMember(org.id, 'ANNOTATOR');
    const cookie = await cookieFor(pm, org.id);
    const saved = built();
    const project = await createTestProject(org.id, { schema: saved as never });
    await createTasks(project.id, [{ response: 'Seven.' }]);
    await submitWork(project, ann.id, { values: { is_it_right: true } });

    const renamed = renameComponent(saved, 1, 'correct');
    if (!renamed.ok) throw new Error(renamed.error);
    const result = await run(
      settingsAction,
      makeRequest(`/projects/${project.id}/settings`, {
        cookie,
        form: { ...fields, schema: writeDraft(renamed.draft) },
      }),
      { projectId: project.id },
    );
    expect(statusOf(result)).toBe(400);
    expect(payload<{ errors: { schema: string } }>(result).errors.schema).toMatch(/Is it right\?/);
  });

  it('offers a few tasks of the project to the preview, and only to its managers', async () => {
    const org = await createOrg();
    const pm = await createMember(org.id, 'PROJECT_MANAGER');
    const project = await createTestProject(org.id);
    const other = await createTestProject(org.id);
    await createTasks(project.id, [
      { text: 'x'.repeat(60_000) }, // too long to send along
      ...Array.from({ length: 7 }, (_, i) => ({ text: `row ${i}` })),
    ]);
    await createTasks(other.id, [{ text: 'elsewhere' }]);
    const path = `/projects/${project.id}/settings`;
    const params = { projectId: project.id };

    const cookie = await cookieFor(pm, org.id);
    const { previewTasks } = payload<Settings>(
      await run(settingsLoader, makeRequest(path, { cookie }), params),
    );
    expect(previewTasks.map((t) => t.data.text)).toEqual(['row 0', 'row 1', 'row 2', 'row 3']);
    expect(Object.keys(previewTasks[0]).sort()).toEqual(['data', 'id', 'name']);

    const reviewer = await createMember(org.id, 'REVIEWER');
    await prisma.projectMember.create({ data: { projectId: project.id, userId: reviewer.id } });
    const denied = await run(
      settingsLoader,
      makeRequest(path, { cookie: await cookieFor(reviewer, org.id) }),
      params,
    );
    expect(statusOf(denied)).toBe(403);

    const elsewhere = await createOrg();
    const stranger = await createMember(elsewhere.id, 'ADMIN');
    const hidden = await run(
      settingsLoader,
      makeRequest(path, { cookie: await cookieFor(stranger, elsewhere.id) }),
      params,
    );
    expect(statusOf(hidden)).toBe(404);
  });
});
