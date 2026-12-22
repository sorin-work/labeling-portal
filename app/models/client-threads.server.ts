import { shownAnchor } from './comments.server';
import type { Prisma, Project, ThreadStatus } from '@prisma/client';

import { withoutNames, type Named } from '~/domain/client-access';
import { cut, describeAnchor, readMentions } from '~/domain/comments';
import { taskPreview } from '~/domain/preview';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { paginate } from '~/lib/pagination';

import { CLIENT_TASKS, clientNames } from './client-access.server';
import { projectSchema } from './projects.server';

/**
 * The comment threads a manager opened to the clients of a project, as clients
 * read them. Which ones those are is decided where all threads are
 * (`threadScope`), and so is a reply; only the reading is separate, because
 * nothing of what the comment panel gets may reach a client.
 */

const openedWhere = (projectId: string) =>
  ({
    projectId,
    clientSeesAt: { not: null },
    task: CLIENT_TASKS,
  }) satisfies Prisma.CommentThreadWhereInput;

export function countClientThreads(projectId: string, status: ThreadStatus): Promise<number> {
  return prisma.commentThread.count({ where: { ...openedWhere(projectId), status } });
}

/**
 * Gives a function that takes the names of people out of a text: everyone of
 * the organisation who is not a client by their full name and mail address,
 * and those who take part here by their first name too, with what the client
 * knows them as. Someone who takes no part becomes "someone".
 */
export async function namedPeople(
  project: Pick<Project, 'id' | 'orgId'>,
  here: { annotators: readonly string[]; reviewers: readonly string[] },
): Promise<(text: string, mentions?: unknown) => string> {
  const ids = [...new Set([...here.annotators, ...here.reviewers])];
  const [people, name] = await Promise.all([
    prisma.user.findMany({
      where: {
        OR: [
          { memberships: { some: { orgId: project.orgId, role: { not: 'CLIENT' } } } },
          // someone who has left the organisation is still named in what was written
          { id: { in: ids } },
          { projects: { some: { projectId: project.id } } },
          { assignments: { some: { projectId: project.id } } },
        ],
      },
      select: { id: true, name: true, email: true },
    }),
    clientNames(project.id, { ANNOTATOR: here.annotators, REVIEWER: here.reviewers }),
  ]);
  const label = (id: string) =>
    here.annotators.includes(id)
      ? name('ANNOTATOR', id)
      : here.reviewers.includes(id)
        ? name('REVIEWER', id)
        : 'someone';
  const known: Named[] = people.map((p) => ({
    name: p.name,
    email: p.email,
    label: label(p.id),
    close: ids.includes(p.id),
  }));
  return (text, mentions) =>
    withoutNames(
      text,
      known,
      readMentions(mentions).map((m) => ({ text: m.text, label: label(m.id) })),
    );
}

const PLACE = {
  id: true,
  status: true,
  anchor: true,
  lastCommentAt: true,
  task: { select: { id: true, externalId: true, data: true, status: true } },
  assignment: { select: { userId: true } },
} satisfies Prisma.CommentThreadSelect;

/** A page of the threads that are open to the clients of the project. */
export async function listClientThreads(
  project: Project,
  status: ThreadStatus,
  requestedPage: number,
) {
  const where = { ...openedWhere(project.id), status };
  const page = paginate(await prisma.commentThread.count({ where }), requestedPage);
  const rows = await prisma.commentThread.findMany({
    where,
    orderBy: [{ lastCommentAt: 'desc' }, { id: 'desc' }],
    skip: page.skip,
    take: page.take,
    select: {
      ...PLACE,
      _count: { select: { comments: true } },
      comments: {
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 1,
        select: { authorId: true, body: true, mentions: true, removedAt: true, byClient: true },
      },
    },
  });
  const schema = projectSchema(project);
  const threads = await Promise.all(
    rows.map(async (row) => {
      const last = row.comments.at(0);
      const owner = row.assignment?.userId;
      const hide = await namedPeople(project, {
        annotators: owner ? [owner] : [],
        reviewers: last && !last.byClient && last.authorId !== owner ? [last.authorId] : [],
      });
      return {
        id: row.id,
        externalId: row.task.externalId,
        preview: taskPreview(schema, row.task.data, 90),
        comments: row._count.comments,
        lastAt: row.lastCommentAt,
        last: last && !last.removedAt ? cut(hide(last.body, last.mentions), 140) : null,
        /** nobody of the clients had the last word in an open thread */
        waiting: row.status === 'OPEN' && last?.byClient !== true,
      };
    }),
  );
  return { page, threads };
}

/** One thread with all of its comments, or null when it is not open to clients. */
export async function clientThread(current: CurrentUser, project: Project, threadId: string) {
  const thread = await prisma.commentThread.findFirst({
    where: { ...openedWhere(project.id), id: threadId },
    select: {
      ...PLACE,
      openedById: true,
      comments: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          authorId: true,
          body: true,
          mentions: true,
          byClient: true,
          createdAt: true,
          removedAt: true,
          author: { select: { name: true } },
        },
      },
    },
  });
  if (!thread) return null;
  const owner = thread.assignment?.userId ?? null;
  const reviewers = thread.comments
    .filter((c) => !c.byClient && c.authorId !== owner)
    .map((c) => c.authorId);
  const people = { annotators: owner ? [owner] : [], reviewers: [...new Set(reviewers)] };
  const [name, hide] = await Promise.all([
    clientNames(project.id, { ANNOTATOR: people.annotators, REVIEWER: people.reviewers }),
    namedPeople(project, people),
  ]);
  return {
    id: thread.id,
    status: thread.status,
    about: describeAnchor(shownAnchor(project, thread.anchor)),
    externalId: thread.task.externalId,
    preview: taskPreview(projectSchema(project), thread.task.data, 400),
    /** the page of the task, once it has a result to show */
    taskId: thread.task.status === 'COMPLETE' ? thread.task.id : null,
    comments: thread.comments.map((c) => ({
      id: c.id,
      author: c.byClient
        ? c.author.name
        : c.authorId === owner
          ? name('ANNOTATOR', c.authorId)
          : name('REVIEWER', c.authorId),
      mine: c.authorId === current.user.id,
      body: c.removedAt ? null : c.byClient ? c.body : hide(c.body, c.mentions),
      createdAt: c.createdAt,
    })),
  };
}
