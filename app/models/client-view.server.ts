import { pageTaskData } from './files.server';
import { withoutModels } from '~/domain/model-columns';
import type { Prisma, Project } from '@prisma/client';

import type { Answer } from '~/domain/answers';
import { describeSharedScope, shareAuditRefusal } from '~/domain/client-access';
import { labelsIn, readCategories } from '~/domain/error-categories';
import { describeGoldAnswer } from '~/domain/gold';
import { withoutImportId } from '~/domain/import';
import { finalAnswer } from '~/domain/outcome';
import { taskPreview } from '~/domain/preview';
import { auditResults } from '~/domain/quality-audit';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { paginate } from '~/lib/pagination';

import { logActivity } from './activity.server';
import { clientNames, clientProjectsWhere, FINISHED_TASKS } from './client-access.server';
import { countClientThreads, namedPeople } from './client-threads.server';
import { clientBatches, type ClientBatch } from './client-events.server';
import { projectSchema } from './projects.server';
import { asAudited, auditItems } from './quality-audits.server';
import { ACCEPTED } from './review-state.server';

/**
 * What the pages of the clients show. Every function here picks what goes out
 * field by field: whatever it returns can be read in the page's source. No
 * names or ids of people who did the work, no task numbers (a gap in them is a
 * gold task), no dates of single tasks (they are somebody's pace), no money.
 */

const sum = (batches: ClientBatch[], of: 'total' | 'finished') =>
  batches.reduce((n, b) => n + b[of], 0);

/** The projects of a client with how far each is and what waits for them. */
export async function listClientProjects(current: CurrentUser) {
  const projects = await prisma.project.findMany({
    where: clientProjectsWhere(current),
    orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    select: { id: true, name: true, kind: true, status: true },
  });
  return Promise.all(
    projects.map(async (project) => {
      const batches = await clientBatches(project.id);
      return {
        ...project,
        total: sum(batches, 'total'),
        finished: sum(batches, 'finished'),
        ready: batches.filter((b) => b.decision === null && b.finished === b.total).length,
      };
    }),
  );
}

/** What the frame of a project's pages needs. */
export async function clientProjectFrame(project: Project) {
  return {
    project: {
      id: project.id,
      name: project.name,
      status: project.status,
      kind: project.kind,
    },
    audits: await sharedAuditCount(project.id),
    openQuestions: await countClientThreads(project.id, 'OPEN'),
    mayExport: project.clientsMayExport,
  };
}

/** Progress of the whole project and of each batch. */
export async function clientProgress(projectId: string) {
  const batches = await clientBatches(projectId);
  return {
    total: sum(batches, 'total'),
    finished: sum(batches, 'finished'),
    batches: batches.map((b) => ({
      id: b.id,
      name: b.name,
      total: b.total,
      finished: b.finished,
      decision: b.decision,
      changed: b.changed,
    })),
  };
}

export const CLIENT_TASK_VIEWS = ['all', 'marked', 'returned', 'changed'] as const;
export type ClientTaskView = (typeof CLIENT_TASK_VIEWS)[number];

export function readTaskView(value: string | null): ClientTaskView {
  return CLIENT_TASK_VIEWS.find((v) => v === value) ?? 'all';
}

/** Marked as wrong and not sent back yet. */
const MARKED = { verdictId: null, resolvedAt: null } satisfies Prisma.ClientReturnWhereInput;

function viewWhere(batch: ClientBatch, view: ClientTaskView): Prisma.TaskWhereInput {
  switch (view) {
    case 'all':
      return {};
    case 'marked':
      return { clientReturns: { some: MARKED } };
    case 'returned':
      return { clientReturns: { some: { verdictId: { not: null } } } };
    case 'changed':
      return {
        clientChanges: { some: { verdict: { batchId: batch.id, round: batch.round } } },
      };
  }
}

/** One page of the finished tasks of a batch, each with its result in a few words. */
export async function clientTasks(
  project: Project,
  batch: ClientBatch,
  view: ClientTaskView,
  requestedPage: number,
) {
  const where: Prisma.TaskWhereInput = {
    batchId: batch.id,
    ...FINISHED_TASKS,
    ...viewWhere(batch, view),
  };
  const page = paginate(await prisma.task.count({ where }), requestedPage, 50);
  const rows = await prisma.task.findMany({
    where,
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
    skip: page.skip,
    take: page.take,
    select: {
      id: true,
      externalId: true,
      data: true,
      consensus: true,
      clientReturns: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { note: true, verdictId: true, resolvedAt: true, outcome: true },
      },
    },
  });
  const schema = projectSchema(project);
  return {
    page,
    tasks: rows.map((task) => {
      const last = task.clientReturns.at(0);
      return {
        id: task.id,
        externalId: task.externalId,
        preview: taskPreview(schema, task.data, 90),
        result: task.consensus ? describeGoldAnswer(schema, task.consensus as Answer) : null,
        mark: last && {
          note: last.note,
          state: markState(last),
        },
      };
    }),
  };
}

export type MarkState = 'marked' | 'with_reviewers' | 'kept' | 'corrected';

function markState(row: {
  verdictId: string | null;
  resolvedAt: Date | null;
  outcome: 'KEPT' | 'CORRECTED' | null;
}): MarkState {
  if (row.resolvedAt) return row.outcome === 'CORRECTED' ? 'corrected' : 'kept';
  return row.verdictId ? 'with_reviewers' : 'marked';
}

/** What the client decided about a batch so far, the latest first. */
export async function clientVerdicts(batchId: string) {
  const rows = await prisma.clientVerdict.findMany({
    where: { batchId },
    orderBy: { round: 'desc' },
    select: {
      id: true,
      decision: true,
      comment: true,
      tasks: true,
      createdAt: true,
      // clients know each other; nobody else decides here
      decidedBy: { select: { name: true } },
    },
  });
  return rows.map(({ decidedBy, ...v }) => ({ ...v, by: decidedBy?.name ?? 'Someone' }));
}

/**
 * One finished task: the row, its result, the answers it was made from when
 * there are several, and what came of it when it was sent back. Null for every
 * other task, so a gold task answers the same as one that does not exist.
 */
export async function clientTask(current: CurrentUser, project: Project, taskId: string) {
  const task = await prisma.task.findFirst({
    where: { id: taskId, projectId: project.id, ...FINISHED_TASKS },
    select: {
      id: true,
      externalId: true,
      position: true,
      data: true,
      consensus: true,
      batch: {
        select: { id: true, name: true, clientDecision: true, clientRound: true },
      },
      assignments: {
        where: ACCEPTED,
        orderBy: { id: 'asc' },
        select: {
          userId: true,
          answer: true,
          reviews: {
            select: {
              decision: true,
              correctedAnswer: true,
              createdAt: true,
              overturnedAt: true,
              reviewerId: true,
            },
          },
        },
      },
      clientReturns: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          note: true,
          createdAt: true,
          verdictId: true,
          resolvedAt: true,
          resolvedById: true,
          outcome: true,
          reply: true,
        },
      },
      clientChanges: {
        select: { before: true, verdict: { select: { batchId: true, round: true } } },
      },
    },
  });
  if (!task) return null;
  const { batch } = task;
  const answers = task.assignments.map((a) => ({
    userId: a.userId,
    answer: finalAnswer<Answer | null>(a.answer, a.reviews),
  }));
  const annotators = answers.map((a) => a.userId);
  const reviewers = [
    ...task.assignments.flatMap((a) => a.reviews.map((r) => r.reviewerId)),
    ...task.clientReturns.flatMap((r) => (r.resolvedById ? [r.resolvedById] : [])),
  ];
  const [name, hide, before, after] = await Promise.all([
    clientNames(project.id, { ANNOTATOR: annotators }),
    namedPeople(project, { annotators, reviewers }),
    neighbour(batch.id, task, 'before'),
    neighbour(batch.id, task, 'after'),
  ]);
  const change = task.clientChanges.find(
    (c) => c.verdict.batchId === batch.id && c.verdict.round === batch.clientRound,
  );
  return {
    id: task.id,
    externalId: task.externalId,
    // the row as whoever labeled it had it: without the id column of the import, and
    // without which model wrote an answer, since a client judges the result here
    data: withoutImportId(
      withoutModels(project, await pageTaskData(current.user.id, project, task)),
    ),
    result: task.consensus as Answer | null,
    batch: { id: batch.id, name: batch.name },
    // one answer is the result already
    answers:
      answers.length > 1
        ? answers
            .map((a) => ({ by: name('ANNOTATOR', a.userId), answer: a.answer }))
            .sort((a, b) => a.by.localeCompare(b.by, 'en', { numeric: true }))
        : [],
    /** a mark can be made or changed: the reviewers are not on the batch */
    canMark: batch.clientDecision !== 'SENT_BACK',
    mark: task.clientReturns.find((r) => !r.verdictId && !r.resolvedAt)?.note ?? null,
    /** what was accepted, when the result changed after that */
    acceptedAs:
      change && batch.clientDecision === 'ACCEPTED'
        ? { answer: change.before as Answer | null }
        : null,
    history: task.clientReturns
      .filter((r) => r.verdictId)
      .map((r) => ({
        id: r.id,
        note: r.note,
        state: markState(r),
        // what a reviewer writes to a client may still name a colleague
        reply: hide(r.reply),
      })),
    before,
    after,
  };
}

/** The finished task before or after this one in its batch, to walk through examples. */
async function neighbour(
  batchId: string,
  task: { id: string; position: number },
  side: 'before' | 'after',
): Promise<string | null> {
  const [op, order] = side === 'after' ? (['gt', 'asc'] as const) : (['lt', 'desc'] as const);
  const found = await prisma.task.findFirst({
    where: {
      batchId,
      ...FINISHED_TASKS,
      OR: [
        { position: { [op]: task.position } },
        { position: task.position, id: { [op]: task.id } },
      ],
    },
    orderBy: [{ position: order }, { id: order }],
    select: { id: true },
  });
  return found?.id ?? null;
}

// ---------- quality audits ----------

/** The audits a manager opened to clients. The rule is asked again: a scope cannot change, but still. */
async function sharedAudits(projectId: string) {
  const audits = await prisma.qualityAudit.findMany({
    where: { projectId, clientSeesAt: { not: null }, closedAt: { not: null } },
    orderBy: [{ closedAt: 'desc' }, { id: 'desc' }],
  });
  return audits.filter((audit) => shareAuditRefusal(audit) === null);
}

/** How many: without any there is no page about quality. */
export async function sharedAuditCount(projectId: string): Promise<number> {
  return (await sharedAudits(projectId)).length;
}

/** The results of those audits: how much was wrong and what, never by whom. */
export async function clientAudits(project: Project) {
  return Promise.all(
    (await sharedAudits(project.id)).map(async (audit) => {
      const labelOf = labelsIn(readCategories(audit.categories, projectSchema(audit).kind));
      const results = auditResults((await auditItems(audit.id)).map(asAudited), audit.population);
      return {
        id: audit.id,
        scope: describeSharedScope(audit.scope),
        closedAt: audit.closedAt,
        population: audit.population,
        drawn: results.drawn,
        audited: results.audited,
        wrong: results.wrong,
        rate: results.rate,
        interval: results.interval,
        few: results.few,
        census: results.census,
        categories: results.categories.map((c) => ({
          label: labelOf(c.category),
          items: c.items,
          bySeverity: c.bySeverity,
        })),
      };
    }),
  );
}

export type ClientAudit = Awaited<ReturnType<typeof clientAudits>>[number];

/** A manager shows the result of a closed audit to the clients, or hides it again. */
export async function setAuditForClients(
  project: Pick<Project, 'id' | 'orgId'>,
  auditId: string,
  open: boolean,
  actorId: string,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; error: 'not_found' | 'open' | 'about_a_person' }> {
  return prisma.$transaction(async (tx) => {
    const audit = await tx.qualityAudit.findFirst({
      where: { id: auditId, projectId: project.id },
    });
    if (!audit) return { ok: false, error: 'not_found' };
    const refusal = open ? shareAuditRefusal(audit) : null;
    if (refusal) return { ok: false, error: refusal };
    const changed = await tx.qualityAudit.updateMany({
      where: { id: auditId, clientSeesAt: open ? null : { not: null } },
      data: { clientSeesAt: open ? now : null },
    });
    if (changed.count > 0) {
      await logActivity(tx, {
        orgId: project.orgId,
        projectId: project.id,
        actorId,
        action: 'client.audit',
        detail: { auditId, name: audit.name, open },
        createdAt: now,
      });
    }
    return { ok: true };
  });
}
