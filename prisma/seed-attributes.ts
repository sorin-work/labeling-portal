/**
 * The street project asks about its boxes: the paint of every car, and, when
 * there is something to say, whether it is half hidden and what the plate
 * reads. One picture has a known answer, so the quality page has numbers for
 * what is said about the boxes beside those for their places.
 */
import type { Prisma, PrismaClient } from '@prisma/client';

import type { Answer } from '../app/domain/answers';
import { scoreAgainstGold } from '../app/domain/gold';
import { parseTaskSchema } from '../app/domain/task-schema';

import { submit } from './seed-activity';

const HIDDEN = { key: 'half_hidden', label: 'Half hidden', type: 'yes_no' };

export const STREET_ATTRIBUTES = {
  car: [
    {
      key: 'paint',
      label: 'Paint',
      type: 'single_choice',
      choices: ['blue', 'orange', 'green', 'red'],
      required: true,
    },
    HIDDEN,
    { key: 'plate', label: 'Plate', type: 'short_text' },
  ],
  person: [HIDDEN],
};

const DAY = 24 * 60 * 60 * 1000;

export async function seedStreetGold(
  prisma: PrismaClient,
  projectId: string,
  annotators: string[],
) {
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
  const schema = parseTaskSchema(project.schema);
  if (!schema.ok) return;
  // the second car stands in front of the first
  const answer = (firstHidden: boolean, lastPaint: string): Answer => ({
    imageWidth: 640,
    imageHeight: 400,
    boxes: [
      {
        x: 440,
        y: 278,
        w: 110,
        h: 71,
        label: 'car',
        attributes: { paint: 'green', half_hidden: firstHidden },
      },
      {
        x: 386,
        y: 274,
        w: 110,
        h: 71,
        label: 'car',
        attributes: { paint: 'green', half_hidden: false },
      },
      { x: 31, y: 310, w: 110, h: 71, label: 'car', attributes: { paint: lastPaint } },
      { x: 193, y: 210, w: 18, h: 71, label: 'person' },
      { x: 140, y: 206, w: 18, h: 71, label: 'person' },
    ],
  });
  const expected = answer(true, 'orange');
  const task = await prisma.task.findFirstOrThrow({ where: { projectId, externalId: 'street-6' } });
  await prisma.task.update({
    where: { id: task.id },
    data: { isGold: true, goldAnswer: expected as Prisma.InputJsonValue },
  });
  for (const [i, given] of [answer(false, 'orange'), answer(true, 'red')].entries()) {
    await submit(prisma, {
      projectId,
      taskId: task.id,
      userId: annotators[i + 1],
      answer: given,
      submittedAt: new Date(Date.now() - (3 + i) * DAY),
      seconds: 110 + 15 * i,
      reviewStatus: 'NOT_REQUIRED',
      goldScore: scoreAgainstGold(schema.schema, given, expected),
    });
  }
}
