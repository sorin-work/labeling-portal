import { beforeEach, describe, expect, it } from 'vitest';

import type { FormSchema } from '~/domain/form-schema';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';
import { promoteToGold } from '~/models/gold.server';
import { schemaUsage } from '~/models/projects.server';
import { action as importAction } from '~/routes/batch-new';
import { loader as downloadLoader } from '~/routes/project-download';
import { loader as qualityLoader } from '~/routes/project-quality';
import { action as settingsAction } from '~/routes/project-settings';
import { action as claimAction } from '~/routes/project-work';
import { action as workAction, loader as workLoader } from '~/routes/work';
import { action as draftAction } from '~/routes/work-draft';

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

const schema = SCHEMA_TEMPLATES.form;
const row = (n: number) => ({ prompt: `Question ${n}`, response: `Answer **${n}**` });

async function world(overlap = 2) {
  const org = await createOrg();
  const pm = await createMember(org.id, 'PROJECT_MANAGER');
  const ann = await createMember(org.id, 'ANNOTATOR', { name: 'Ann' });
  const ben = await createMember(org.id, 'ANNOTATOR', { name: 'Ben' });
  const project = await createTestProject(org.id, {
    name: 'Replies',
    schema,
    overlap,
    reviewRequired: false,
  });
  await addToProject(project.id, ann, ben);
  const managerCookie = await cookieFor(pm, org.id);
  const upload = (lines: object[]) =>
    run(
      importAction,
      makeRequest(`/projects/${project.id}/batches/new`, {
        cookie: managerCookie,
        form: {
          file: new File([lines.map((l) => JSON.stringify(l)).join('\n')], 'replies.jsonl'),
          name: 'Replies',
        },
      }),
      { projectId: project.id },
    );
  const download = async (format: string) => {
    const response = (await run(
      downloadLoader,
      makeRequest(`/projects/${project.id}/download?format=${format}&scope=all`, {
        cookie: managerCookie,
      }),
      { projectId: project.id },
    )) as Response;
    return response.text();
  };
  return { org, pm, ann, ben, project, managerCookie, upload, download };
}

async function claim(projectId: string, cookie: string) {
  const at = locationOf(
    await run(claimAction, makeRequest(`/projects/${projectId}/work`, { cookie, form: {} }), {
      projectId,
    }),
  );
  return at!.split('/').pop()!;
}

const submit = (id: string, cookie: string, values: object) =>
  run(
    workAction,
    makeRequest(`/work/${id}`, {
      cookie,
      form: { intent: 'submit', answer: JSON.stringify({ values }) },
    }),
    { assignmentId: id },
  );

describe('a custom form project', () => {
  beforeEach(resetDb);

  it('goes from import to export and back in', async () => {
    const { org, ann, ben, project, upload, download } = await world();
    const refused = await upload([
      { id: 'a', ...row(1) },
      { id: 'b', prompt: 'No response' },
      { id: 'c', ...row(3), _gold: { values: { verdit: 'yes' } } },
    ]);
    expect(JSON.stringify(payload(refused))).toContain('Missing response');
    expect(JSON.stringify(payload(refused))).toContain('The form has no input');
    expect(await prisma.task.count()).toBe(0);
    expect(locationOf(await upload([{ id: 'a', ...row(1) }]))).toMatch(/\/batches\//);

    const people = [
      { user: ann, values: { verdict: 'partly', missing: 'The second half', quality: 4 } },
      { user: ben, values: { verdict: 'partly', missing: 'It stops early', quality: 5 } },
    ];
    for (const { user, values } of people) {
      const cookie = await cookieFor(user, org.id);
      const id = await claim(project.id, cookie);
      // the follow-up question is required now that it is asked
      const { missing: _, ...open } = values;
      const early = await submit(id, cookie, open);
      expect(statusOf(early)).toBe(400);
      expect(JSON.stringify(payload(early))).toContain('Still to answer: “What is missing?”');
      await submit(id, cookie, { ...values, comment: '  ', unknown: 1 });
    }

    const task = await prisma.task.findFirstOrThrow();
    expect(task.status).toBe('COMPLETE');
    // no text is merged; two of the same verdict and ratings next to each other
    expect(task.consensus).toEqual({ values: { verdict: 'partly', quality: 4 } });
    expect(task.agreement).toBe(0.875);

    const line = JSON.parse(await download('jsonl'));
    expect(line.annotations.map((a: { answer: unknown }) => a.answer)).toEqual(
      expect.arrayContaining(people.map(({ values }) => ({ values }))),
    );
    const csv = await download('csv');
    expect(csv.split('\r\n')[0]).toContain(
      'input_verdict,input_missing,input_quality,input_comment',
    );
    expect(csv).toContain('partly,The second half,4,');

    // the export is an import file: the consensus comes back as the gold answer
    expect(locationOf(await upload([line]))).toMatch(/\/batches\//);
    const again = await prisma.task.findFirstOrThrow({ where: { isGold: true } });
    expect(again.goldAnswer).toEqual({ values: { verdict: 'partly', quality: 4 } });
  });

  it('keeps an unfinished answer as a draft', async () => {
    const { org, ann, project } = await world();
    await createTasks(project.id, [row(1)]);
    const cookie = await cookieFor(ann, org.id);
    const id = await claim(project.id, cookie);
    const draft = { values: { verdict: 'partly', missing: 'Too' } };
    await run(
      draftAction,
      makeRequest(`/work/${id}/draft`, {
        cookie,
        form: { draft: JSON.stringify(draft), seconds: '3' },
      }),
      { assignmentId: id },
    );
    const page = payload<{ assignment: { draft: unknown; draftNote: unknown } }>(
      await run(workLoader, makeRequest(`/work/${id}`, { cookie }), { assignmentId: id }),
    );
    expect(page.assignment).toMatchObject({ draft, draftNote: null });
  });

  it('scores gold tasks, also one copied from a consensus', async () => {
    const { ann, pm, project } = await world(1);
    const [first] = await createTasks(project.id, [row(1), row(2), row(3)]);
    await prisma.task.update({
      where: { id: first.id },
      data: { isGold: true, goldAnswer: { values: { verdict: 'yes', quality: 5 } } },
    });
    const scored = await submitWork(project, ann.id, { values: { verdict: 'yes', quality: 4 } });
    const stored = await prisma.assignment.findUniqueOrThrow({ where: { id: scored.id } });
    expect(stored.taskId).toBe(first.id);
    expect(stored.goldScore).toBe(0.5);

    const values = { verdict: 'no', quality: 1, comment: 'A text that is not scored' };
    const work = await submitWork(project, ann.id, { values });
    const outcome = await promoteToGold(project, [work.taskId], pm.id);
    expect(outcome.skipped).toEqual([]);
    const copy = await prisma.task.findUniqueOrThrow({ where: { id: outcome.created[0] } });
    expect(copy.goldAnswer).toEqual({ values });
  });

  it('gets kappa from its main question', async () => {
    const { ann, ben, project, managerCookie } = await world();
    await createTasks(project.id, [1, 2, 3, 4].map(row));
    const verdicts = [
      ['yes', 'yes'],
      ['no', 'no'],
      ['yes', 'yes'],
      ['no', 'yes'],
    ];
    const start = Date.now() - 60 * 60_000;
    for (const [i, [a, b]] of verdicts.entries()) {
      const now = new Date(start + i * 10 * 60_000);
      await submitWork(project, ann.id, { values: { verdict: a, quality: 1 } }, { now });
      await submitWork(project, ben.id, { values: { verdict: b, quality: 5 } }, { now });
    }
    const quality = async () =>
      payload<{ agreement: { categorical: boolean; pairs: Array<{ kappa: number | null }> } }>(
        await run(
          qualityLoader,
          makeRequest(`/projects/${project.id}/quality`, { cookie: managerCookie }),
          { projectId: project.id },
        ),
      ).agreement;
    // the ratings are as far apart as they can be and play no part
    expect((await quality()).pairs).toEqual([expect.objectContaining({ kappa: 0.5 })]);
    await prisma.project.update({
      where: { id: project.id },
      data: { schema: { ...schema, mainInput: undefined } },
    });
    expect(await quality()).toMatchObject({ categorical: false, pairs: [] });
  });

  it('counts what stored answers use, and refuses the edit that would break them', async () => {
    const { ann, project, managerCookie } = await world(1);
    await createTasks(project.id, [row(1), row(2)]);
    await submitWork(project, ann.id, {
      values: { verdict: 'partly', missing: 'The second half', quality: 4 },
    });
    await submitWork(project, ann.id, { values: { verdict: 'yes', quality: 4 } });

    const usage = await schemaUsage(project.id);
    const each = (n: number) => ({ submission: n, consensus: n });
    expect(usage.answers).toEqual(each(2));
    expect(usage.inputs).toEqual(
      new Map([
        ['verdict', each(2)],
        ['missing', each(1)],
        ['quality', each(2)],
      ]),
    );
    // texts are not listed one by one
    expect(usage.options).toEqual(
      new Map([
        ['verdict:partly', each(1)],
        ['verdict:yes', each(1)],
        ['quality:4', each(2)],
      ]),
    );

    const save = (next: FormSchema) =>
      run(
        settingsAction,
        makeRequest(`/projects/${project.id}/settings`, {
          cookie: managerCookie,
          form: {
            intent: 'save',
            name: project.name,
            description: '',
            instructions: '',
            schema: JSON.stringify(next),
            overlap: '1',
            timeLimitMinutes: '30',
            reviewSamplePercent: '100',
            payMode: 'PER_TASK',
            rate: '0',
          },
        }),
        { projectId: project.id },
      );
    const drop = (id: string) => ({
      ...schema,
      components: schema.components.filter((c) => c.id !== id),
    });
    const refused = await save(drop('missing'));
    expect(statusOf(refused)).toBe(400);
    expect(JSON.stringify(payload(refused))).toContain('the question “What is missing?” cannot be');
    // nobody used the comment
    expect(payload<{ saved: boolean }>(await save(drop('comment')))).toMatchObject({ saved: true });
  });
});
