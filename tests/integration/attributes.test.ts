import { beforeEach, describe, expect, it } from 'vitest';

import { claimNextTask } from '~/models/queue.server';
import { action as workAction } from '~/routes/work';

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
} from './helpers';

describe('handing in boxes with attributes', () => {
  beforeEach(resetDb);

  it('is refused while a required one is open, and the message names the box', async () => {
    const org = await createOrg();
    const project = await createTestProject(org.id, {
      reviewRequired: false,
      schema: {
        kind: 'bbox',
        imageField: 'image',
        labels: ['car', 'person'],
        attributes: {
          car: [
            {
              key: 'paint',
              label: 'Paint',
              type: 'single_choice',
              choices: ['red', 'blue'],
              required: true,
            },
            { key: 'hidden', label: 'Half hidden', type: 'yes_no' },
          ],
        },
      },
    });
    await createTasks(project.id, [{ image: '/demo/street-1.svg' }]);
    const ann = await createMember(org.id, 'ANNOTATOR');
    await addToProject(project.id, ann);
    const cookie = await cookieFor(ann, org.id);
    const claim = await claimNextTask(project, ann.id);
    if (!claim.ok) throw new Error('nothing to claim');
    const { id } = claim.assignment;
    const box = { x: 10, y: 10, w: 50, h: 40 };
    const submit = (attributes?: object) =>
      run(
        workAction,
        makeRequest(`/work/${id}`, {
          cookie,
          form: {
            intent: 'submit',
            activeSeconds: '5',
            answer: JSON.stringify({
              imageWidth: 640,
              imageHeight: 400,
              boxes: [
                { ...box, label: 'person' },
                { ...box, label: 'car', attributes },
              ],
            }),
          },
        }),
        { assignmentId: id },
      );

    const refused = await submit({ hidden: false });
    expect(statusOf(refused)).toBe(400);
    expect(payload<{ error: string }>(refused).error).toBe('Box 2, car: answer “Paint”');
    expect((await prisma.assignment.findUniqueOrThrow({ where: { id } })).status).toBe('ACTIVE');

    expect(statusOf(await submit({ paint: 'red' }))).toBeLessThan(400);
    const stored = await prisma.assignment.findUniqueOrThrow({ where: { id } });
    expect(stored).toMatchObject({
      status: 'SUBMITTED',
      answer: { boxes: [{ label: 'person' }, { label: 'car', attributes: { paint: 'red' } }] },
    });
  });
});
