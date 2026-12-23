import type { Project } from '@prisma/client';

import type { Answer } from '~/domain/answers';
import {
  addTallies,
  compareAttributes,
  hasAttributes,
  labelsWithAttributes,
  type AttributeTally,
} from '~/domain/attributes';
import { matchedObjects } from '~/domain/consensus';
import { scoreAttributes } from '~/domain/gold';
import { finalAnswer } from '~/domain/outcome';
import { prisma } from '~/lib/db.server';

import { projectSchema } from './projects.server';
import { ACCEPTED } from './review-state.server';

/** The latest tasks of either sort that are read: every answer of theirs is taken apart. */
export const ATTRIBUTE_TASKS = 1000;

type Share = { same: number; total: number };

export type AttributeQuality = {
  rows: Array<{
    label: string;
    key: string;
    name: string;
    /** between two people who both have the box or entity */
    agreement: Share | null;
    /** against the expected answer, on the boxes or entities it has too */
    gold: Share | null;
  }>;
  /** there are more tasks than were read, so these are the latest ones */
  capped: boolean;
};

/**
 * How far people agree on what they say about a box or an entity, and how
 * often it is what the gold answer says: a count beside the scores of the
 * page, which are about places and labels only. Worked out when the page is
 * opened and stored nowhere. Null for a project without attributes.
 *
 * As the scores beside it, agreement is between the accepted answers of
 * ordinary tasks, with the corrections of reviewers, and gold is what was
 * handed in, on gold tasks that are not retired.
 */
export async function attributeQuality(
  project: Pick<Project, 'id' | 'schema'>,
): Promise<AttributeQuality | null> {
  const schema = projectSchema(project);
  if (!hasAttributes(schema)) return null;

  const [tasks, gold] = await Promise.all([
    prisma.task.findMany({
      where: {
        projectId: project.id,
        status: 'COMPLETE',
        isGold: false,
        isQualification: false,
      },
      orderBy: [{ completedAt: 'desc' }, { id: 'asc' }],
      take: ATTRIBUTE_TASKS + 1,
      select: {
        assignments: {
          where: ACCEPTED,
          select: {
            answer: true,
            reviews: {
              where: { decision: { in: ['FIX', 'SEND_BACK'] } },
              select: {
                decision: true,
                correctedAnswer: true,
                createdAt: true,
                overturnedAt: true,
              },
            },
          },
        },
      },
    }),
    prisma.assignment.findMany({
      where: {
        projectId: project.id,
        status: 'SUBMITTED',
        goldScore: { not: null },
        task: { isGold: true, goldRetiredAt: null },
      },
      orderBy: [{ submittedAt: 'desc' }, { id: 'asc' }],
      take: ATTRIBUTE_TASKS + 1,
      select: { answer: true, task: { select: { goldAnswer: true } } },
    }),
  ]);

  const agreed: AttributeTally[] = tasks.slice(0, ATTRIBUTE_TASKS).flatMap((task) => {
    const answers = task.assignments.flatMap((a) =>
      a.answer ? [finalAnswer<Answer>(a.answer, a.reviews)] : [],
    );
    return answers.flatMap((one, i) =>
      answers
        .slice(i + 1)
        .flatMap((other) => compareAttributes(schema, matchedObjects(schema, one, other))),
    );
  });
  const right: AttributeTally[] = gold
    .slice(0, ATTRIBUTE_TASKS)
    .flatMap(({ answer, task }) =>
      answer && task.goldAnswer
        ? scoreAttributes(schema, answer as unknown as Answer, task.goldAnswer as unknown as Answer)
        : [],
    );

  const [byAgreement, byGold] = [addTallies(schema, agreed), addTallies(schema, right)];
  const share = (tallies: AttributeTally[], label: string, key: string): Share | null => {
    const found = tallies.find((t) => t.label === label && t.key === key);
    return found ? { same: found.same, total: found.total } : null;
  };
  return {
    rows: labelsWithAttributes(schema).flatMap(({ label, attributes }) =>
      attributes.map(({ key, label: name }) => ({
        label,
        key,
        name,
        agreement: share(byAgreement, label, key),
        gold: share(byGold, label, key),
      })),
    ),
    capped: tasks.length > ATTRIBUTE_TASKS || gold.length > ATTRIBUTE_TASKS,
  };
}
