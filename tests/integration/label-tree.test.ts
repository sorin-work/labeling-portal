import { beforeEach, describe, expect, it } from 'vitest';

import { action as importAction } from '~/routes/batch-new';
import { loader as downloadLoader } from '~/routes/project-download';
import { loader as qualityLoader } from '~/routes/project-quality';
import { loader as qualityCsvLoader } from '~/routes/project-quality-export';
import { action as settingsAction } from '~/routes/project-settings';
import { loader as tasksLoader } from '~/routes/project-tasks';
import { loader as taskLoader } from '~/routes/task-detail';

import { pick, TREE, treeSchema } from '../unit/label-tree-fixture';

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
  submitWork,
} from './helpers';

const SCHEMA = treeSchema({ stopAtBranch: true });

/** Two annotators on four tasks: the same, half right, right branch only, and nothing in common. */
async function world() {
  const org = await createOrg();
  const pm = await createMember(org.id, 'PROJECT_MANAGER');
  const ann = await createMember(org.id, 'ANNOTATOR', { name: 'Ann' });
  const ben = await createMember(org.id, 'ANNOTATOR', { name: 'Ben' });
  const project = await createTestProject(org.id, {
    schema: SCHEMA,
    overlap: 2,
    reviewRequired: false,
  });
  const params = { projectId: project.id };
  await addToProject(project.id, ann, ben);
  const tasks = await createTasks(project.id, [
    { text: 'elastic sides' },
    { text: 'open at the heel' },
    { text: 'size 42' },
    { text: 'canvas' },
  ]);
  await prisma.task.update({
    where: { id: tasks[1].id },
    data: { isGold: true, goldAnswer: pick('sandals') },
  });
  const answers = [
    ['chelsea', 'chelsea'],
    ['sandals', 'shoes_other'],
    ['shoes', 'sandals'],
    ['totes', 'none'],
  ];
  for (const [first, second] of answers) {
    await submitWork(project, ann.id, pick(first));
    await submitWork(project, ben.id, pick(second));
  }
  const cookie = await cookieFor(pm, org.id);
  const get = (path: string) => makeRequest(`/projects/${project.id}/${path}`, { cookie });
  return { org, pm, project, params, tasks, cookie, get };
}

const text = async (result: unknown) => (result as Response).text();

describe('a project with labels in a tree', () => {
  beforeEach(resetDb);

  it('counts the right branch in part, with the exact match next to it', async () => {
    const { tasks, params, get } = await world();
    const stored = await prisma.task.findMany({ orderBy: { position: 'asc' } });
    expect(stored.map((t) => [t.consensus, t.agreement])).toEqual([
      [pick('chelsea'), 1],
      // a gold task has its answer already
      [null, null],
      // Shoes against Shoes > Sandals share 2/3, so the best guess is 5/6 right
      [null, 0.8333],
      [null, 0.5],
    ]);

    const { annotators, agreement } = payload<{
      annotators: Array<{ name: string; goldAccuracy: number; goldExact: number }>;
      agreement: {
        fleiss: number;
        exactFleiss: number;
        pairs: Array<{ kappa: number; exact: number }>;
      };
    }>(await run(qualityLoader, get('quality'), params));
    expect(annotators.map((a) => [a.name, a.goldAccuracy, a.goldExact]).sort()).toEqual([
      ['Ann', 1, 1],
      ['Ben', 0.5, 0],
    ]);
    expect(agreement.fleiss).toBeGreaterThan(agreement.exactFleiss);
    expect(agreement.pairs[0].kappa).toBeGreaterThan(agreement.pairs[0].exact);

    const csv = await text(await run(qualityCsvLoader, get('quality/export'), params));
    expect(csv.split('\r\n')[0]).toContain('gold_accuracy,gold_exact,');

    const page = payload<{ exactly: unknown }>(
      await run(taskLoader, get(`tasks/${tasks[0].id}`), { ...params, taskId: tasks[0].id }),
    );
    expect(page.exactly).toEqual({ same: 2, of: 2 });
  });

  it('finds tasks by a label and by a branch with everything in it', async () => {
    const { params, get, tasks } = await world();
    await prisma.task.update({ where: { id: tasks[3].id }, data: { consensus: pick('totes') } });
    const found = async (label: string) => {
      const page = payload<{ rows: Array<{ id: string }>; labelPaths: Record<string, string> }>(
        await run(tasksLoader, get(`tasks?label=${label}`), params),
      );
      expect(page.labelPaths.chelsea).toBe('Shoes > Boots > Chelsea');
      return page.rows.map((row) => tasks.findIndex((task) => task.id === row.id));
    };
    expect(await found('chelsea')).toEqual([0]);
    expect(await found('shoes')).toEqual([0]);
    expect(await found('bags')).toEqual([3]);
    expect(await found('sandals')).toEqual([]);
  });

  it.each(['jsonl', 'csv'])('exports %s that another project takes in again', async (format) => {
    const { org, params, get, cookie } = await world();
    const file = await text(await run(downloadLoader, get(`download?format=${format}`), params));
    expect(file).toContain(
      format === 'csv' ? 'Shoes > Boots > Chelsea' : '["Shoes","Boots","Chelsea"]',
    );

    const next = await createTestProject(org.id, { name: 'Next', schema: SCHEMA });
    const form = new FormData();
    form.set('name', 'Again');
    form.set('file', new File([file], `labels.${format}`));
    await run(
      importAction,
      makeRequest(`/projects/${next.id}/batches/new`, { cookie, body: form }),
      { projectId: next.id },
    );
    const [task] = await prisma.task.findMany({
      where: { projectId: next.id, externalId: 't1' },
    });
    expect(task).toMatchObject({ isGold: true, goldAnswer: pick('chelsea') });
  });

  it('renames labels under stored answers, and keeps those that are used', async () => {
    const { project, params, cookie } = await world();
    const save = async (labels: unknown) =>
      payload<{ saved: boolean; errors?: Record<string, string> }>(
        await run(
          settingsAction,
          makeRequest(`/projects/${project.id}/settings`, {
            cookie,
            form: {
              name: project.name,
              description: '',
              instructions: '',
              overlap: '2',
              timeLimitMinutes: '30',
              goldFeedback: 'on',
              schema: JSON.stringify({ ...SCHEMA, labels }),
            },
          }),
          params,
        ),
      );
    const renamed = JSON.parse(JSON.stringify(TREE).replaceAll('"Shoes"', '"Footwear"'));
    expect(await save(renamed)).toMatchObject({ saved: true });

    const refused = await save(renamed.slice(1));
    expect(refused.saved).toBe(false);
    expect(refused.errors?.schema).toMatch(/“Footwear > Boots > Chelsea” \(id chelsea\)/);
    const stored = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    expect(stored.schema).toMatchObject({ labels: renamed });
  });
});
