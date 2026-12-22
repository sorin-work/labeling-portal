/**
 * Comment threads for the demo: a question waiting for an answer, one that
 * was answered, one about an entity span, and one between reviewers.
 */
import type { Prisma, PrismaClient } from '@prisma/client';

import { parseAnchor } from '../app/domain/comments';

import { CHAT_SCHEMA } from './seed-conversation';

type Ids = { reviewer: string; manager: string; annotators: string[] };
type Say = [author: string, body: string, minutesAgo: number, mentions?: Prisma.InputJsonValue];

let made = 0;

async function thread(
  prisma: PrismaClient,
  about: { projectId: string; taskId: string; assignmentId?: string },
  comments: Say[],
  more: { anchor?: Prisma.InputJsonValue; resolvedById?: string } = {},
) {
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);
  const last = at(comments[comments.length - 1][2]);
  await prisma.commentThread.create({
    data: {
      ...about,
      openedById: comments[0][0],
      anchor: more.anchor ?? { on: 'task' },
      createdAt: at(comments[0][2]),
      lastCommentAt: last,
      ...(more.resolvedById
        ? { status: 'RESOLVED', resolvedById: more.resolvedById, resolvedAt: last }
        : {}),
      comments: {
        create: comments.map(([authorId, body, minutesAgo, mentions]) => ({
          authorId,
          body,
          mentions: mentions ?? [],
          clientKey: `demo-comment-${String((made += 1)).padStart(6, '0')}`,
          createdAt: at(minutesAgo),
        })),
      },
    },
  });
}

export async function seedComments(prisma: PrismaClient, projectId: string, ids: Ids) {
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
  const handedIn = (userId: string, isGold = false) =>
    prisma.assignment.findFirst({
      where: { projectId, userId, status: 'SUBMITTED', task: { isGold } },
      orderBy: { submittedAt: 'desc' },
      include: { task: true },
    });
  const [ana, ben, chen] = ids.annotators;

  if (project.kind === 'TEXT_CLASSIFICATION') {
    const asked = await handedIn(ben);
    if (asked) {
      await thread(prisma, { projectId, taskId: asked.taskId, assignmentId: asked.id }, [
        [ben, 'The customer likes the product but not the delivery. Which one counts here?', 190],
        [
          ids.reviewer,
          'The product. The instructions have an example: https://example.com/guide#delivery',
          160,
        ],
        [ben, 'Thanks. And when the review is only about the delivery?', 35],
      ]);
    }
    // looks to Chen like any other question; the reviewer sees that it is gold
    const gold = await handedIn(chen, true);
    if (gold) {
      await thread(prisma, { projectId, taskId: gold.taskId, assignmentId: gold.id }, [
        [chen, 'Is sarcasm negative even when the words are positive?', 80],
      ]);
    }
  }

  if (project.kind === 'NER') {
    const work = await handedIn(ana);
    const span = (work?.answer as { spans?: Array<{ start: number; end: number; label: string }> })
      ?.spans?.[0];
    if (work && span) {
      const text = String((work.task.data as { text?: unknown }).text ?? '');
      const quote = text.slice(span.start, span.end);
      await thread(
        prisma,
        { projectId, taskId: work.taskId, assignmentId: work.id },
        [
          [
            ids.reviewer,
            'Is there a title in front of this name? The instructions count those in.',
            300,
          ],
          [ana, 'No title here, only the name.', 280],
        ],
        { anchor: { on: 'span', field: 'text', ...span, quote }, resolvedById: ids.reviewer },
      );
    }
  }

  if (project.kind === 'PAIRWISE') {
    const work = await handedIn(ben);
    if (work) {
      await thread(prisma, { projectId, taskId: work.taskId }, [
        [
          ids.reviewer,
          '@Priya Natarajan both answers are wrong here. Do we keep such tasks in the project?',
          50,
          [{ id: ids.manager, text: 'Priya Natarajan' }],
        ],
      ]);
    }
  }

  if (project.kind === 'CONVERSATION') {
    const work = await handedIn(ana);
    const anchor =
      work && parseAnchor(CHAT_SCHEMA, work.task.data as never, '{"on":"turn","turn":2}');
    if (work && anchor?.ok) {
      await thread(
        prisma,
        { projectId, taskId: work.taskId, assignmentId: work.id },
        [
          [ana, 'It puts its mistake right later. Does this still count as gone wrong?', 95],
          [ids.reviewer, 'Yes: the changes were gone by then. Mark the turn that did it.', 70],
        ],
        { anchor: anchor.anchor },
      );
    }
  }
}
