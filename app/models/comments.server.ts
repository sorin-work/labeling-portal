import { Prisma, type Project, type Role, type ThreadStatus } from '@prisma/client';

import type { Answer } from '~/domain/answers';
import {
  anchorChange,
  COMMENT_WINDOW_MINUTES,
  COMMENTS_PER_WINDOW,
  cut,
  blindFields,
  describeAnchor,
  editRefusal,
  editUntil,
  findMentions,
  isCommentKey,
  MAX_COMMENTS_PER_THREAD,
  MAX_OPEN_THREADS,
  mayResolve,
  maySeeGold,
  maySeeThread,
  parseAnchor,
  parseCommentBody,
  readAnchor,
  readMentions,
  threadScope,
  type Anchor,
  type EditRefusal,
  type Mention,
  type Person,
  type ThreadPlace,
  type Viewer,
} from '~/domain/comments';
import { isModelColumn, savedColumns, withoutModels } from '~/domain/model-columns';
import type { NotificationKind } from '~/domain/notifications';
import { finalAnswer, isWaitingForReview } from '~/domain/outcome';
import { taskPreview } from '~/domain/preview';
import { assignmentRef } from '~/domain/reference';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { paginate } from '~/lib/pagination';
import { can, ROLE_LABELS, ROLES } from '~/lib/permissions';
import { RateLimiter } from '~/lib/rate-limit.server';

import { logActivity } from './activity.server';
import { CLIENT_TASKS, clientsToTell, hasClients } from './client-access.server';
import { notify, type NotificationInput } from './notifications.server';
import { projectSchema, visibleProjectsWhere } from './projects.server';

type Db = typeof prisma | Prisma.TransactionClient;
type ThreadProject = Pick<Project, 'id' | 'orgId' | 'name' | 'status' | 'schema' | 'modelColumns'>;

/** Comments and edits per person, over all their projects. */
export const commentLimiter = new RateLimiter(
  'comment',
  COMMENTS_PER_WINDOW,
  COMMENT_WINDOW_MINUTES * 60_000,
);

// ---------- who sees what: every read and write below goes through these ----------

function viewerOf(member: {
  userId: string;
  orgId: string;
  role: Role;
  onProject: boolean;
  clientHere: boolean;
}): Viewer {
  return {
    userId: member.userId,
    orgId: member.orgId,
    manages: can(member.role, 'manageProjects'),
    reviews: can(member.role, 'review'),
    onProject: member.onProject,
    client: can(member.role, 'followProjects') && member.clientHere,
  };
}

/** The signed-in person as a viewer of one project's threads. */
async function viewerIn(db: Db, current: CurrentUser, projectId: string): Promise<Viewer> {
  const userId = current.user.id;
  return viewerOf({
    userId,
    orgId: current.membership.orgId,
    role: current.membership.role,
    onProject: (await db.projectMember.count({ where: { projectId, userId } })) > 0,
    clientHere: (await db.projectClient.count({ where: { projectId, userId } })) > 0,
  });
}

/** `threadScope` as a filter, for the queries that list or count a project's threads. */
function visibleWhere(viewer: Viewer, project: ThreadProject): Prisma.CommentThreadWhereInput {
  const scope = threadScope(viewer, project);
  if (scope === 'none') return { id: { in: [] } };
  return {
    projectId: project.id,
    ...(scope === 'own' ? { assignment: { userId: viewer.userId } } : {}),
    ...(scope === 'opened' ? { clientSeesAt: { not: null }, task: CLIENT_TASKS } : {}),
  };
}

type AudienceMember = Person & { role: Role; viewer: Viewer };

/**
 * Everyone who may see a thread about the work of any of `ownerIds`: the
 * project's reviewers and managers, and those annotators themselves. It
 * decides the names offered after "@", who a mention reaches and who hears of
 * a reply, each time through `maySeeThread` for the thread in question. No
 * other annotator is ever in it, and the clients of the project only for a
 * thread that is open to them (`toClients`).
 */
async function audience(
  db: Db,
  project: ThreadProject,
  ownerIds: string[],
  toClients = false,
): Promise<AudienceMember[]> {
  const rows = await db.membership.findMany({
    where: {
      orgId: project.orgId,
      OR: [
        { role: { in: ROLES.filter((role) => can(role, 'review')) } },
        { userId: { in: ownerIds } },
        ...(toClients
          ? [
              {
                role: { in: ROLES.filter((role) => can(role, 'followProjects')) },
                user: { clientOf: { some: { projectId: project.id } } },
              },
            ]
          : []),
      ],
    },
    orderBy: { user: { name: 'asc' } },
    select: {
      role: true,
      user: {
        select: {
          id: true,
          name: true,
          projects: { where: { projectId: project.id }, select: { id: true } },
          clientOf: { where: { projectId: project.id }, select: { id: true } },
        },
      },
    },
  });
  return rows.map(({ role, user }) => ({
    id: user.id,
    name: user.name,
    role,
    viewer: viewerOf({
      userId: user.id,
      orgId: project.orgId,
      role,
      onProject: user.projects.length > 0,
      clientHere: user.clientOf.length > 0,
    }),
  }));
}

const whoSee = (people: AudienceMember[], project: ThreadProject, thread: ThreadPlace) =>
  people.filter((p) => maySeeThread(p.viewer, project, thread));

/** The names a comment can use after an "@": of colleagues, never of a client. */
const whoToName = (people: AudienceMember[], project: ThreadProject, thread: ThreadPlace) =>
  whoSee(people, project, thread).filter((p) => !p.viewer.client);

/**
 * The task, the task it was copied from and that task's other copies: one
 * item for whoever labels it (see `eligibleFor`). An annotator who let a task
 * go can be given it again, or its gold copy. Their own earlier question
 * shows up next to either, or a missing one would tell the copy apart.
 */
async function sameItem(db: Db, task: { id: string; goldSourceId: string | null }) {
  const root = task.goldSourceId ?? task.id;
  const rows = await db.task.findMany({
    where: { OR: [{ id: root }, { goldSourceId: root }] },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

// ---------- reading ----------

const threadSelect = {
  id: true,
  taskId: true,
  assignmentId: true,
  openedById: true,
  anchor: true,
  status: true,
  resolvedAt: true,
  clientSeesAt: true,
  lastCommentAt: true,
  openedBy: { select: { name: true } },
  resolvedBy: { select: { name: true } },
  task: { select: { data: true, isGold: true, isQualification: true } },
  assignment: {
    select: {
      id: true,
      userId: true,
      status: true,
      reviewStatus: true,
      answer: true,
      draft: true,
      user: { select: { name: true } },
      reviews: {
        select: { decision: true, correctedAnswer: true, createdAt: true, overturnedAt: true },
      },
    },
  },
  comments: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      authorId: true,
      body: true,
      mentions: true,
      byClient: true,
      createdAt: true,
      editedAt: true,
      removedAt: true,
      author: { select: { name: true } },
    },
  },
} satisfies Prisma.CommentThreadSelect;

type ThreadRow = Prisma.CommentThreadGetPayload<{ select: typeof threadSelect }>;

const ownerOf = (thread: {
  assignment: { userId: string } | null;
  clientSeesAt: Date | null;
}): ThreadPlace => ({
  ownerId: thread.assignment?.userId ?? null,
  toClients: thread.clientSeesAt !== null,
});

/** What annotators read for a client: whose labels these are is not theirs to know. */
const A_CLIENT = 'The client';

/** The answer a thread's anchor is compared with, or null when there is none to show. */
function answerNow(assignment: ThreadRow['assignment'], own: boolean): Answer | null {
  if (!assignment) return null;
  // the annotator's unsaved work is theirs: a reviewer compares with what was handed in
  if (own && assignment.draft) return assignment.draft as Answer;
  if (assignment.status !== 'SUBMITTED' || !assignment.answer) return null;
  // a correction one review stage made is for the next one until the work is accepted
  if (own && isWaitingForReview(assignment.reviewStatus)) return assignment.answer as Answer;
  return finalAnswer<Answer>(assignment.answer, assignment.reviews);
}

/**
 * What a thread points at. One that was opened on a column before the project
 * named it as the one with the models quotes a model: it is on the whole task.
 */
export function shownAnchor(project: Pick<Project, 'modelColumns'>, stored: unknown): Anchor {
  const anchor = readAnchor(stored);
  return anchor.on === 'field' && isModelColumn(savedColumns(project), anchor.field)
    ? { on: 'task' }
    : anchor;
}

/**
 * A thread as the viewer's page gets it. There are no ids of tasks in it, and
 * nothing in it, or missing from it, differs between a gold task and any
 * other.
 */
function threadView(
  thread: ThreadRow,
  viewer: Viewer,
  project: ThreadProject,
  sees: boolean,
  now: Date,
  /** the project has clients */
  clients: boolean,
) {
  const place = ownerOf(thread);
  const own = place.ownerId === viewer.userId;
  const anchor = shownAnchor(project, thread.anchor);
  return {
    id: thread.id,
    status: thread.status,
    own,
    /** the reference of the claim it was asked on, as the work page shows it */
    ref: thread.assignmentId ? assignmentRef(thread.assignmentId) : null,
    assignmentId: thread.assignmentId,
    /** whose work it is about; null: the task, for reviewers and managers */
    annotator: own ? null : (thread.assignment?.user.name ?? null),
    /** false when that annotator can no longer open the project */
    annotatorSees: sees,
    openedBy: thread.openedBy.name,
    openedByMe: thread.openedById === viewer.userId,
    anchor,
    anchorText: describeAnchor(anchor, own ? blindFields(projectSchema(project)) : []),
    anchorChange: anchorChange(
      anchor,
      thread.task.data as Record<string, unknown>,
      answerNow(thread.assignment, own),
    ),
    resolvedBy: thread.status === 'RESOLVED' ? (thread.resolvedBy?.name ?? 'Someone') : null,
    resolvedAt: thread.resolvedAt?.toISOString() ?? null,
    mayResolve: mayResolve(viewer, project, { ...place, openedById: thread.openedById }),
    full: thread.comments.length >= MAX_COMMENTS_PER_THREAD,
    /** the clients of the project read it too */
    ...(place.toClients ? { toClients: true } : {}),
    // Whether a manager can open it to them. Not said on their own work, where
    // a button that is missing on some tasks would tell which ones are gold.
    ...(viewer.manages && !own && clients && !thread.task.isGold && !thread.task.isQualification
      ? { canOpenToClients: true }
      : {}),
    ...(viewer.manages && !own && place.toClients ? { canCloseToClients: true } : {}),
    comments: thread.comments.map((c) => ({
      id: c.id,
      author: c.byClient && own && !viewer.manages ? A_CLIENT : c.author.name,
      ...(c.byClient ? { byClient: true } : {}),
      mine: c.authorId === viewer.userId,
      byAnnotator: c.authorId === place.ownerId,
      removed: c.removedAt !== null,
      body: c.removedAt ? '' : c.body,
      mentions: c.removedAt ? [] : readMentions(c.mentions).map((m) => m.text),
      createdAt: c.createdAt.toISOString(),
      edited: c.editedAt !== null,
      editableUntil:
        editRefusal(c, viewer.userId, now) === null ? editUntil(c.createdAt).toISOString() : null,
      mayRemove: viewer.manages && c.removedAt === null,
    })),
  };
}

export type ThreadView = ReturnType<typeof threadView>;

/** Where a panel stands: at one claim or submission, at a task, or at a single thread. */
export type PanelPlace = { assignmentId: string } | { taskId: string } | { threadId: string };

export type PanelView = {
  /** the viewer looks at their own work, as an annotator, whatever their role is */
  own: boolean;
  /** only for reviewers and managers looking at someone else's work; left out otherwise */
  gold?: boolean;
  /** the reviewers and managers an "@" can name; the annotator comes from the thread */
  people: Array<{ name: string; role: string }>;
  /** the submissions a new thread can be about */
  subjects: Array<{ assignmentId: string; annotator: string | null; sees: boolean }>;
  /** the task, for a thread that only reviewers and managers see; left out on one's own work */
  taskId?: string;
  threads: ThreadView[];
};

const placeTask = {
  id: true,
  goldSourceId: true,
  isGold: true,
  project: {
    select: { id: true, orgId: true, name: true, status: true, schema: true, modelColumns: true },
  },
  assignments: {
    where: { status: 'SUBMITTED' },
    orderBy: { claimedAt: 'asc' },
    select: { id: true, userId: true, user: { select: { name: true } } },
  },
} satisfies Prisma.TaskSelect;

/**
 * Everything the panel of a page shows, or null when the viewer may not see
 * it, which reads the same as when it does not exist. On their own work
 * someone gets the threads on that work. On anyone else's, a reviewer also
 * gets the threads on the task itself; the task page has those of every
 * submission.
 */
export async function panelView(
  current: CurrentUser,
  place: PanelPlace,
  now = new Date(),
): Promise<PanelView | null> {
  let taskId: string;
  let assignment: { id: string; userId: string } | null = null;
  if ('threadId' in place) {
    const thread = await prisma.commentThread.findUnique({
      where: { id: place.threadId },
      select: { taskId: true, assignment: { select: { id: true, userId: true } } },
    });
    if (!thread) return null;
    ({ taskId, assignment } = thread);
  } else if ('assignmentId' in place) {
    const found = await prisma.assignment.findUnique({
      where: { id: place.assignmentId },
      select: { id: true, userId: true, taskId: true },
    });
    if (!found) return null;
    taskId = found.taskId;
    assignment = found;
  } else {
    taskId = place.taskId;
  }
  const task = await prisma.task.findUnique({ where: { id: taskId }, select: placeTask });
  if (!task) return null;
  const { project } = task;
  const viewer = await viewerIn(prisma, current, project.id);
  const about: ThreadPlace = { ownerId: assignment?.userId ?? null };
  if (!maySeeThread(viewer, project, about)) return null;
  const own = about.ownerId === viewer.userId;

  let here: Prisma.CommentThreadWhereInput;
  if ('threadId' in place) here = { id: place.threadId };
  else if (own) {
    here = {
      taskId: { in: await sameItem(prisma, task) },
      assignment: { userId: viewer.userId },
    };
  } else if (assignment) {
    here = { taskId, OR: [{ assignmentId: assignment.id }, { assignmentId: null }] };
  } else here = { taskId };

  const threads = await prisma.commentThread.findMany({
    where: { AND: [visibleWhere(viewer, project), here] },
    // open ones first, each group in the order they were opened
    orderBy: [{ status: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: threadSelect,
  });
  // on their own work the only submission there is to ask about is that one
  const subjects = own
    ? [{ id: assignment!.id, userId: viewer.userId, user: { name: '' } }]
    : task.assignments.filter((a) => !assignment || a.id === assignment.id);
  const people = await audience(prisma, project, [
    ...subjects.map((s) => s.userId),
    ...threads.flatMap((t) => (t.assignment ? [t.assignment.userId] : [])),
  ]);
  const clients = await hasClients(prisma, project.id);
  const ownerSees = (ownerId: string | null) =>
    ownerId !== null && whoSee(people, project, { ownerId }).some((p) => p.id === ownerId);

  return {
    own,
    ...(maySeeGold(viewer, project, about) ? { gold: task.isGold } : {}),
    people: whoSee(people, project, { ownerId: null })
      .filter((p) => p.id !== viewer.userId)
      .map((p) => ({ name: p.name, role: ROLE_LABELS[p.role] })),
    subjects:
      'threadId' in place
        ? []
        : subjects.map((s) => ({
            assignmentId: s.id,
            annotator: own ? null : s.user.name,
            sees: ownerSees(s.userId),
          })),
    ...(own ? {} : { taskId: task.id }),
    threads: threads.map((t) =>
      threadView(t, viewer, project, ownerSees(ownerOf(t).ownerId), now, clients),
    ),
  };
}

/** One thread for the answer to a post. The caller has checked that they may see it. */
async function viewOf(db: Db, current: CurrentUser, threadId: string, now: Date) {
  const row = await db.commentThread.findUniqueOrThrow({
    where: { id: threadId },
    select: { ...threadSelect, project: { select: placeTask.project.select } },
  });
  const viewer = await viewerIn(db, current, row.project.id);
  const place = ownerOf(row);
  const sees =
    place.ownerId !== null &&
    whoSee(await audience(db, row.project, [place.ownerId]), row.project, place).some(
      (p) => p.id === place.ownerId,
    );
  return threadView(row, viewer, row.project, sees, now, await hasClients(db, row.project.id));
}

// ---------- writing ----------

export type CommentError =
  'not_found' | 'forbidden' | 'invalid' | 'limited' | 'full' | 'not_submitted' | EditRefusal;

export type CommentResult =
  | {
      ok: true;
      thread: ThreadView;
      /** words after an "@" that name nobody who can see the thread */
      unknown: string[];
    }
  | { ok: false; error: CommentError; message?: string; retryAfterSeconds?: number };

const refuse = (error: CommentError, message?: string) => ({ ok: false as const, error, message });

/** Carries a refusal out of a transaction, which rolls it back. */
class Refused extends Error {
  constructor(readonly result: ReturnType<typeof refuse>) {
    super(result.error);
  }
}

async function transact<T>(run: (tx: Prisma.TransactionClient) => Promise<T>) {
  try {
    return { ok: true as const, value: await prisma.$transaction(run) };
  } catch (error) {
    if (error instanceof Refused) return error.result;
    throw error;
  }
}

const isRepeat = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/**
 * Runs what posts a comment, once per key. A post that is sent again (a
 * double click, or a page that never got the answer) finds the comment of the
 * first one and gives it back, tells nobody a second time and does not count
 * towards the limit. Two at the same moment meet at the unique index
 * `(authorId, clientKey)`: the second is rolled back, thread and notices
 * included, and answers with the first.
 */
async function postOnce(
  current: CurrentUser,
  key: unknown,
  now: Date,
  post: (key: string) => Promise<CommentResult>,
): Promise<CommentResult> {
  if (!isCommentKey(key)) return refuse('invalid', 'The page sent no key for this comment.');
  const earlier = async (): Promise<CommentResult | null> => {
    const comment = await prisma.comment.findUnique({
      where: { authorId_clientKey: { authorId: current.user.id, clientKey: key } },
      select: { threadId: true },
    });
    if (!comment) return null;
    const seen = await visibleThread(prisma, current, comment.threadId);
    if (!seen) return refuse('not_found');
    return { ok: true, thread: await viewOf(prisma, current, comment.threadId, now), unknown: [] };
  };
  const before = await earlier();
  if (before) return before;
  const limited = await overLimit(current, now);
  if (limited) return limited;
  try {
    return await post(key);
  } catch (error) {
    const first = isRepeat(error) ? await earlier() : null;
    if (first) return first;
    throw error;
  }
}

async function overLimit(current: CurrentUser, now: Date): Promise<CommentResult | null> {
  const hit = await commentLimiter.hit(current.user.id, now.getTime());
  if (hit.allowed) return null;
  const minutes = Math.ceil(hit.retryAfterSeconds / 60);
  return {
    ok: false,
    error: 'limited',
    message: `That is a lot of comments in a short time. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
    retryAfterSeconds: hit.retryAfterSeconds,
  };
}

/** A thread the person may see, with what the writes need; null for any other. */
async function visibleThread(db: Db, current: CurrentUser, threadId: string) {
  const thread = await db.commentThread.findUnique({
    where: { id: threadId },
    select: {
      id: true,
      openedById: true,
      status: true,
      clientSeesAt: true,
      assignment: { select: { id: true, userId: true } },
      task: { select: { position: true, isGold: true, isQualification: true } },
      project: { select: placeTask.project.select },
    },
  });
  if (!thread) return null;
  const viewer = await viewerIn(db, current, thread.project.id);
  if (!maySeeThread(viewer, thread.project, ownerOf(thread))) return null;
  if (viewer.client && (thread.task.isGold || thread.task.isQualification)) return null;
  return { ...thread, viewer };
}

/**
 * Tells people about a comment: those it names, and with `others` those the
 * comment concerns anyway (who took part so far). Only people who may see the
 * thread, each of them once, never the author. The notice says who wrote and
 * where, not what. On their own work people get the reference the work page
 * shows, which they can look for and which says nothing about the task.
 * Clients hear of every reply in a thread that is open to them, by a notice of
 * their own that names nobody.
 */
async function tell(
  tx: Prisma.TransactionClient,
  input: {
    threadId: string;
    project: ThreadProject;
    owner: { id: string; userId: string } | null;
    position: number;
    people: AudienceMember[];
    author: { id: string; name: string };
    mentioned: string[];
    others: { ids: string[]; kind: NotificationKind };
    now: Date;
    toClients?: boolean;
    byClient?: boolean;
  },
) {
  const { project, owner } = input;
  const place = { ownerId: owner?.userId ?? null, toClients: input.toClients };
  const rows = whoSee(input.people, project, place).flatMap((person) => {
    if (person.viewer.client) {
      // an edit concerns nobody but those it names, and clients are not named
      return input.others.ids.length > 0
        ? [clientNotice(project, input.threadId, person.id, input.now)]
        : [];
    }
    const kind: NotificationKind | null = input.mentioned.includes(person.id)
      ? 'comment.mention'
      : input.others.ids.includes(person.id)
        ? input.others.kind
        : null;
    if (!kind) return [];
    const own = owner !== null && owner.userId === person.id;
    return [
      {
        userId: person.id,
        orgId: project.orgId,
        projectId: project.id,
        kind,
        link: `/comments/${input.threadId}`,
        detail: {
          projectName: project.name,
          actorName: own && input.byClient ? A_CLIENT : input.author.name,
          ...(own ? { ref: assignmentRef(owner.id) } : { position: input.position }),
        },
        createdAt: input.now,
      },
    ];
  });
  await notify(tx, rows, input.author.id);
}

const clientNotice = (
  project: ThreadProject,
  threadId: string,
  userId: string,
  createdAt: Date,
): NotificationInput => ({
  userId,
  orgId: project.orgId,
  projectId: project.id,
  kind: 'client.comment',
  link: `/client/projects/${project.id}/questions/${threadId}`,
  detail: { projectName: project.name },
  createdAt,
});

export type NewThread = {
  /** the claim or submission it is about, or the task for one that only reviewers see */
  about: { assignmentId: string } | { taskId: string };
  body: unknown;
  anchor: unknown;
  key: unknown;
};

/**
 * Starts a thread. On their own work anyone may, whatever became of the
 * claim. A reviewer or manager starts one about a submission, which its
 * annotator then sees, or about the task, which no annotator does. The claim
 * is not touched: asking neither ends it nor adds time to it.
 */
export async function openThread(
  current: CurrentUser,
  input: NewThread,
  now = new Date(),
): Promise<CommentResult> {
  const { about } = input;
  const assignment =
    'assignmentId' in about
      ? await prisma.assignment.findUnique({
          where: { id: about.assignmentId },
          select: { id: true, userId: true, taskId: true, status: true },
        })
      : null;
  if ('assignmentId' in about && !assignment) return refuse('not_found');
  const task = await prisma.task.findUnique({
    where: { id: assignment?.taskId ?? ('taskId' in about ? about.taskId : '') },
    select: { id: true, position: true, data: true, project: placeTask.project },
  });
  if (!task) return refuse('not_found');
  const { project } = task;
  const viewer = await viewerIn(prisma, current, project.id);
  const place: ThreadPlace = { ownerId: assignment?.userId ?? null };
  if (!maySeeThread(viewer, project, place)) return refuse('not_found');
  const own = place.ownerId === viewer.userId;
  if (assignment && !own && assignment.status !== 'SUBMITTED') return refuse('not_submitted');

  const body = parseCommentBody(input.body);
  if (!body.ok) return refuse('invalid', body.error);
  const anchor = parseAnchor(
    projectSchema(project),
    // or the quote of a thread would tell the model behind an answer
    withoutModels(project, task.data),
    input.anchor,
  );
  if (!anchor.ok) return refuse('invalid', anchor.error);

  return postOnce(current, input.key, now, async (key) => {
    let unknown: string[] = [];
    const done = await transact(async (tx) => {
      const open = await tx.commentThread.count({
        where: { taskId: task.id, assignmentId: assignment?.id ?? null, status: 'OPEN' },
      });
      if (open >= MAX_OPEN_THREADS) {
        throw new Refused(
          refuse('full', 'There are many open threads here already. Reply in one of them.'),
        );
      }
      const people = await audience(tx, project, place.ownerId ? [place.ownerId] : []);
      const named = findMentions(body.body, whoSee(people, project, place));
      unknown = named.unknown;
      const thread = await tx.commentThread.create({
        data: {
          projectId: project.id,
          taskId: task.id,
          assignmentId: assignment?.id ?? null,
          openedById: viewer.userId,
          anchor: anchor.anchor satisfies Anchor,
          createdAt: now,
          lastCommentAt: now,
          comments: {
            create: {
              authorId: viewer.userId,
              body: body.body,
              mentions: named.mentions satisfies Mention[],
              clientKey: key,
              createdAt: now,
            },
          },
        },
      });
      // a remark on someone's work reaches them; a question about a decision
      // on it reaches the reviewer who made the decision
      const decided =
        own && assignment
          ? await tx.review.findFirst({
              where: { assignmentId: assignment.id, spotCheck: false },
              orderBy: { createdAt: 'desc' },
              select: { reviewerId: true },
            })
          : null;
      const concerned = own ? decided?.reviewerId : place.ownerId;
      await tell(tx, {
        threadId: thread.id,
        project,
        owner: assignment,
        position: task.position,
        people,
        author: current.user,
        mentioned: named.mentions.map((m) => m.id),
        others: { ids: concerned ? [concerned] : [], kind: 'comment.opened' },
        now,
      });
      return thread.id;
    });
    if (!done.ok) return done;
    return { ok: true, thread: await viewOf(prisma, current, done.value, now), unknown };
  });
}

/** Holds a thread until the transaction ends, so its comments and status change one at a time. */
async function lockThread(tx: Prisma.TransactionClient, threadId: string) {
  await tx.$queryRaw`SELECT id FROM "CommentThread" WHERE id = ${threadId} FOR UPDATE`;
}

/**
 * Adds a comment to a thread. A reply to a resolved thread opens it again:
 * there is something new to read, and nobody would find it otherwise.
 */
export async function replyToThread(
  current: CurrentUser,
  threadId: string,
  input: { body: unknown; key: unknown },
  now = new Date(),
): Promise<CommentResult> {
  if (!(await visibleThread(prisma, current, threadId))) return refuse('not_found');
  const body = parseCommentBody(input.body);
  if (!body.ok) return refuse('invalid', body.error);
  return postOnce(current, input.key, now, async (key) => {
    let unknown: string[] = [];
    const done = await transact(async (tx) => {
      await lockThread(tx, threadId);
      const thread = await visibleThread(tx, current, threadId);
      if (!thread) throw new Refused(refuse('not_found'));
      const written = await tx.comment.findMany({
        where: { threadId },
        select: { authorId: true },
      });
      if (written.length >= MAX_COMMENTS_PER_THREAD) {
        throw new Refused(refuse('full', 'This thread is full. Start a new one.'));
      }
      const place = ownerOf(thread);
      const people = await audience(
        tx,
        thread.project,
        place.ownerId ? [place.ownerId] : [],
        place.toClients,
      );
      const byClient = thread.viewer.client === true;
      // whom a client names, or tries to, is nobody they can know of
      const named = byClient
        ? { mentions: [], unknown: [] }
        : findMentions(body.body, whoToName(people, thread.project, place));
      unknown = named.unknown;
      await tx.comment.create({
        data: {
          threadId,
          authorId: current.user.id,
          body: body.body,
          mentions: named.mentions satisfies Mention[],
          clientKey: key,
          byClient,
          createdAt: now,
        },
      });
      await tx.commentThread.update({
        where: { id: threadId },
        data: { status: 'OPEN', resolvedById: null, resolvedAt: null, lastCommentAt: now },
      });
      await tell(tx, {
        threadId,
        project: thread.project,
        owner: thread.assignment,
        position: thread.task.position,
        people,
        author: current.user,
        mentioned: named.mentions.map((m) => m.id),
        others: {
          ids: [
            thread.openedById,
            ...written.map((c) => c.authorId),
            ...(place.ownerId ? [place.ownerId] : []),
          ],
          kind: 'comment.reply',
        },
        now,
        toClients: place.toClients,
        byClient,
      });
    });
    if (!done.ok) return done;
    return { ok: true, thread: await viewOf(prisma, current, threadId, now), unknown };
  });
}

/** The thread of a comment the person may see. */
async function threadOfComment(db: Db, current: CurrentUser, commentId: string) {
  const comment = await db.comment.findUnique({
    where: { id: commentId },
    select: { threadId: true },
  });
  return comment ? visibleThread(db, current, comment.threadId) : null;
}

/**
 * Changes the text of one's own comment, for `COMMENT_EDIT_MINUTES`. Someone
 * the new text names for the first time is told; nobody is told twice.
 */
export async function editComment(
  current: CurrentUser,
  commentId: string,
  input: { body: unknown },
  now = new Date(),
): Promise<CommentResult> {
  const found = await threadOfComment(prisma, current, commentId);
  if (!found) return refuse('not_found');
  const body = parseCommentBody(input.body);
  if (!body.ok) return refuse('invalid', body.error);
  const limited = await overLimit(current, now);
  if (limited) return limited;
  let unknown: string[] = [];
  const done = await transact(async (tx) => {
    await lockThread(tx, found.id);
    const thread = await visibleThread(tx, current, found.id);
    const comment = await tx.comment.findUnique({ where: { id: commentId } });
    if (!thread || !comment) throw new Refused(refuse('not_found'));
    const refusal = editRefusal(comment, current.user.id, now);
    if (refusal) throw new Refused(refuse(refusal));
    const place = ownerOf(thread);
    const people = await audience(tx, thread.project, place.ownerId ? [place.ownerId] : []);
    const named = findMentions(body.body, whoToName(people, thread.project, place));
    unknown = named.unknown;
    if (comment.body === body.body) return;
    const changed = await tx.comment.updateMany({
      where: { id: commentId, authorId: current.user.id, removedAt: null },
      data: { body: body.body, mentions: named.mentions satisfies Mention[], editedAt: now },
    });
    if (changed.count === 0) throw new Refused(refuse('removed'));
    const before = readMentions(comment.mentions).map((m) => m.id);
    await tell(tx, {
      threadId: thread.id,
      project: thread.project,
      owner: thread.assignment,
      position: thread.task.position,
      people,
      author: current.user,
      mentioned: named.mentions.map((m) => m.id).filter((id) => !before.includes(id)),
      others: { ids: [], kind: 'comment.reply' },
      now,
    });
  });
  if (!done.ok) return done;
  return { ok: true, thread: await viewOf(prisma, current, found.id, now), unknown };
}

/** Resolves a thread or opens it again. Doing it twice changes nothing. */
export async function setThreadResolved(
  current: CurrentUser,
  threadId: string,
  resolved: boolean,
  now = new Date(),
): Promise<CommentResult> {
  const thread = await visibleThread(prisma, current, threadId);
  if (!thread) return refuse('not_found');
  // clients read and reply; a reply of theirs opens it again
  if (thread.viewer.client) return refuse('forbidden');
  const place = { ...ownerOf(thread), openedById: thread.openedById };
  if (resolved && !mayResolve(thread.viewer, thread.project, place)) return refuse('forbidden');
  await prisma.commentThread.updateMany({
    where: { id: threadId, status: resolved ? 'OPEN' : 'RESOLVED' },
    data: resolved
      ? { status: 'RESOLVED', resolvedById: current.user.id, resolvedAt: now }
      : { status: 'OPEN', resolvedById: null, resolvedAt: null },
  });
  return { ok: true, thread: await viewOf(prisma, current, threadId, now), unknown: [] };
}

/**
 * A manager opens a thread to the clients of the project, or closes it again.
 * They read all of it from then on, what was written before too, with
 * "Annotator 1" for the people in it (`client-threads.server.ts`). Never one
 * about a gold task, or on the manager's own work, where the refusal would
 * tell them that it is gold.
 */
export async function setThreadForClients(
  current: CurrentUser,
  threadId: string,
  open: boolean,
  now = new Date(),
): Promise<CommentResult> {
  const thread = await visibleThread(prisma, current, threadId);
  if (!thread) return refuse('not_found');
  if (!thread.viewer.manages) return refuse('forbidden');
  if (open) {
    if (ownerOf(thread).ownerId === thread.viewer.userId) {
      return refuse('forbidden', 'It is about your own work, so another manager has to open it.');
    }
    if (thread.task.isGold || thread.task.isQualification) {
      return refuse('forbidden', 'A thread about a gold task cannot be opened to clients.');
    }
    if (!(await hasClients(prisma, thread.project.id))) {
      return refuse('forbidden', 'This project has no clients. Add them on the Members tab.');
    }
  }
  await prisma.$transaction(async (tx) => {
    const changed = await tx.commentThread.updateMany({
      where: { id: threadId, clientSeesAt: open ? null : { not: null } },
      data: { clientSeesAt: open ? now : null },
    });
    if (changed.count === 0) return;
    await logActivity(tx, {
      orgId: thread.project.orgId,
      projectId: thread.project.id,
      actorId: current.user.id,
      action: 'client.thread',
      detail: { threadId, position: thread.task.position, open },
      createdAt: now,
    });
    if (!open) return;
    const clients = await clientsToTell(tx, thread.project.id);
    await notify(
      tx,
      clients.map((id) => clientNotice(thread.project, threadId, id, now)),
    );
  });
  return { ok: true, thread: await viewOf(prisma, current, threadId, now), unknown: [] };
}

/**
 * A manager takes a comment out. The row stays and reads as removed; its text
 * is deleted, since what has to go (someone's personal data, a remark that
 * gives an answer away) should be gone. The audit trail says whose comment it
 * was and on which task, not what it said.
 */
export async function removeComment(
  current: CurrentUser,
  commentId: string,
  now = new Date(),
): Promise<CommentResult> {
  const thread = await threadOfComment(prisma, current, commentId);
  if (!thread) return refuse('not_found');
  if (!thread.viewer.manages) return refuse('forbidden');
  await prisma.$transaction(async (tx) => {
    const removed = await tx.comment.updateMany({
      where: { id: commentId, removedAt: null },
      data: { body: '', mentions: [], removedAt: now, removedById: current.user.id },
    });
    if (removed.count === 0) return;
    const comment = await tx.comment.findUniqueOrThrow({
      where: { id: commentId },
      select: { authorId: true, author: { select: { name: true } } },
    });
    await logActivity(tx, {
      projectId: thread.project.id,
      actorId: current.user.id,
      action: 'comment.removed',
      detail: {
        threadId: thread.id,
        commentId,
        userId: comment.authorId,
        userName: comment.author.name,
        position: thread.task.position,
      },
      createdAt: now,
    });
  });
  return { ok: true, thread: await viewOf(prisma, current, thread.id, now), unknown: [] };
}

// ---------- lists ----------

/** The number on the project's Comments tab, for someone who sees all of its threads. */
export async function countOpenThreads(current: CurrentUser, project: ThreadProject) {
  const viewer = await viewerIn(prisma, current, project.id);
  return prisma.commentThread.count({
    where: { AND: [visibleWhere(viewer, project), { status: 'OPEN' }] },
  });
}

const listSelect = {
  id: true,
  status: true,
  anchor: true,
  assignmentId: true,
  clientSeesAt: true,
  lastCommentAt: true,
  resolvedAt: true,
  resolvedBy: { select: { name: true } },
  assignment: { select: { userId: true, user: { select: { name: true } } } },
  task: {
    select: {
      position: true,
      externalId: true,
      data: true,
      isGold: true,
      batch: { select: { name: true } },
    },
  },
  project: { select: placeTask.project.select },
  _count: { select: { comments: true } },
  comments: {
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 1,
    select: {
      authorId: true,
      body: true,
      byClient: true,
      removedAt: true,
      author: { select: { name: true } },
    },
  },
} satisfies Prisma.CommentThreadSelect;

type ListRow = Prisma.CommentThreadGetPayload<{ select: typeof listSelect }>;

function listed(row: ListRow, viewer: { userId: string }) {
  const last = row.comments.at(0);
  return {
    id: row.id,
    status: row.status,
    preview: taskPreview(projectSchema(row.project), row.task.data, 90),
    anchorText: describeAnchor(
      shownAnchor(row.project, row.anchor),
      row.assignment?.userId === viewer.userId ? blindFields(projectSchema(row.project)) : [],
    ),
    comments: row._count.comments,
    lastAt: row.lastCommentAt,
    ...(row.clientSeesAt ? { toClients: true } : {}),
    resolvedBy: row.resolvedBy?.name ?? null,
    last: last && {
      author:
        last.authorId === viewer.userId
          ? 'You'
          : last.byClient && row.assignment?.userId === viewer.userId
            ? A_CLIENT
            : last.author.name,
      text: last.removedAt ? null : cut(last.body, 140),
    },
  };
}

const listOrder = (status: ThreadStatus): Prisma.CommentThreadOrderByWithRelationInput[] =>
  // open ones wait, the longest first; resolved ones are a look back
  status === 'OPEN'
    ? [{ lastCommentAt: 'asc' }, { id: 'asc' }]
    : [{ resolvedAt: 'desc' }, { id: 'desc' }];

/** A page of a project's threads, for reviewers and managers. */
export async function listProjectThreads(
  current: CurrentUser,
  project: ThreadProject,
  status: ThreadStatus,
  requestedPage: number,
) {
  const viewer = await viewerIn(prisma, current, project.id);
  const where = { AND: [visibleWhere(viewer, project), { status }] };
  const page = paginate(await prisma.commentThread.count({ where }), requestedPage);
  const rows = await prisma.commentThread.findMany({
    where,
    orderBy: listOrder(status),
    skip: page.skip,
    take: page.take,
    select: listSelect,
  });
  return {
    page,
    threads: rows.map((row) => {
      const place = ownerOf(row);
      const own = place.ownerId === viewer.userId;
      return {
        ...listed(row, viewer),
        // A gold copy has no import id and can sit in another batch, so on
        // their own work a reviewer gets the reference, as an annotator does.
        task: own
          ? null
          : {
              position: row.task.position,
              externalId: row.task.externalId,
              batch: row.task.batch.name,
            },
        ref: row.assignmentId ? assignmentRef(row.assignmentId) : null,
        annotator: own ? null : (row.assignment?.user.name ?? null),
        gold: maySeeGold(viewer, row.project, place) && row.task.isGold,
        // the annotator or a client said something last, so an answer is due
        waiting:
          row.comments.at(0)?.byClient === true ||
          (place.ownerId !== null && row.comments.at(0)?.authorId === place.ownerId),
      };
    }),
  };
}

/** A page of the threads on someone's own work, over the projects they can open. */
export async function listOwnThreads(
  current: CurrentUser,
  status: ThreadStatus,
  requestedPage: number,
) {
  const viewer = { userId: current.user.id };
  const where: Prisma.CommentThreadWhereInput = {
    assignment: { userId: viewer.userId },
    // the project half of `threadScope`, for all of the person's projects at once
    project: visibleProjectsWhere(current),
    status,
  };
  const page = paginate(await prisma.commentThread.count({ where }), requestedPage);
  const rows = await prisma.commentThread.findMany({
    where,
    orderBy: [{ lastCommentAt: 'desc' }, { id: 'desc' }],
    skip: page.skip,
    take: page.take,
    select: listSelect,
  });
  return {
    page,
    threads: rows.map((row) => ({
      ...listed(row, viewer),
      projectName: row.project.name,
      ref: row.assignmentId ? assignmentRef(row.assignmentId) : '',
      answered: row.comments.at(0)?.authorId !== viewer.userId,
    })),
  };
}

/** What the page of a single thread shows around it, or null when the viewer may not see it. */
export async function threadHeader(current: CurrentUser, threadId: string, now = new Date()) {
  const seen = await visibleThread(prisma, current, threadId);
  if (!seen) return null;
  const { task, assignment } = await prisma.commentThread.findUniqueOrThrow({
    where: { id: threadId },
    select: {
      task: { select: { id: true, position: true, data: true } },
      assignment: { select: { id: true, status: true, reviewStatus: true, expiresAt: true } },
    },
  });
  const own = ownerOf(seen).ownerId === current.user.id;
  const schema = projectSchema(seen.project);
  return {
    threadId,
    projectId: seen.project.id,
    projectName: seen.project.name,
    schema,
    preview: taskPreview(schema, task.data, 400),
    // on their own work: the reference and the page the work is on, if it is
    // still in their hands; a reviewer gets the task
    ...(own && assignment
      ? {
          own: true as const,
          ref: assignmentRef(assignment.id),
          workLink:
            assignment.status === 'ACTIVE' && assignment.expiresAt > now
              ? `/work/${assignment.id}`
              : assignment.status === 'SUBMITTED' && assignment.reviewStatus === 'SENT_BACK'
                ? `/my-work/${assignment.id}`
                : null,
        }
      : {
          own: false as const,
          position: task.position,
          taskLink: `/projects/${seen.project.id}/tasks/${task.id}`,
        }),
  };
}
