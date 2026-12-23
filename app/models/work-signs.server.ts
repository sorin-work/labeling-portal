import { Prisma, type Project, type WorkSignKind } from '@prisma/client';

import type { Answer } from '~/domain/answers';
import { standingFix } from '~/domain/outcome';
import {
  searchSigns,
  type Decided,
  type Finding,
  type Work,
  type WorkTask,
} from '~/domain/sign-statistics';
import type { TaskSchema } from '~/domain/task-schema';
import {
  conversationLength,
  countedAnswer,
  describeSign,
  HONEST_REASONS,
  readingFields,
  rightLabels,
  SIGN_TITLES,
  wrongAnswer,
  type AnySign,
} from '~/domain/work-signs';
import { scoreAgainstGold } from '~/domain/gold';
import { prisma } from '~/lib/db.server';
import { enqueueJob, wakeJobs, type JobHandler } from '~/lib/jobs.server';

import { logActivity } from './activity.server';
import { projectSchema } from './projects.server';

/**
 * Signs of careless work (docs/architecture.md): the daily job that finds
 * them, and what a manager does with one. A sign does nothing by itself.
 */

type ProjectRef = Pick<Project, 'id' | 'orgId'>;

const DAY = 24 * 3600_000;
/** Work handed in longer ago is not looked at. */
export const WINDOW_DAYS = 90;
/** The last tasks of a person that are looked at. */
export const TASKS_PER_PERSON = 400;
/** Signs somebody decided about are removed after this; the audit trail keeps the decision. */
export const KEEP_DECIDED_DAYS = 180;
/** Tasks read at a time, with everything handed in on them. */
const SLICE = 250;
/** Tasks next to each other in a batch that count as one place. */
const PLACE = 25;

// Reading the work -------------------------------------------------------------------

type TaskRow = {
  id: string;
  batchId: string;
  position: number;
  isGold: boolean;
  right: unknown;
  /** the result came from somebody other than the annotators */
  settled: boolean;
  suggested: boolean;
  length: number | null;
  turns: unknown;
};

/** How many characters there are to read, counted by the database so that the texts stay there. */
function lengthSql(schema: TaskSchema): Prisma.Sql {
  const fields = readingFields(schema);
  if (fields === null || fields === 'turns') return Prisma.sql`NULL::int`;
  return Prisma.join(
    fields.map((field) => Prisma.sql`COALESCE(length(t.data->>${field}::text), 0)`),
    ' + ',
  );
}

function readTasks(schema: TaskSchema, ids: string[]): Promise<TaskRow[]> {
  const turns =
    schema.kind === 'conversation'
      ? Prisma.sql`t.data->${schema.turnsField}::text`
      : Prisma.sql`NULL::jsonb`;
  return prisma.$queryRaw<TaskRow[]>`
    SELECT t.id, t."batchId", t.position, t."isGold",
           CASE WHEN t."isGold" THEN
                  CASE WHEN t."goldRetiredAt" IS NULL THEN t."goldAnswer" END
                ELSE t.consensus END AS "right",
           (t."isGold" OR t."adjudicatedAt" IS NOT NULL) AS settled,
           t.suggestion IS NOT NULL AS suggested,
           (${lengthSql(schema)})::int AS length, ${turns} AS turns
    FROM "Task" t WHERE t.id IN (${Prisma.join(ids)})`;
}

/** The answer a reviewer put in place of a wrong one, for tasks where one did. */
async function corrections(taskIds: string[]): Promise<Map<string, unknown>> {
  const fixed = await prisma.assignment.findMany({
    where: { taskId: { in: taskIds }, status: 'SUBMITTED', reviews: { some: { decision: 'FIX' } } },
    select: {
      taskId: true,
      reviews: {
        select: { decision: true, correctedAnswer: true, createdAt: true, overturnedAt: true },
      },
    },
    orderBy: { id: 'asc' },
  });
  return new Map(
    fixed.flatMap(({ taskId, reviews }) => {
      const answer = standingFix(reviews)?.correctedAnswer;
      return answer == null ? [] : [[taskId, answer] as const];
    }),
  );
}

/**
 * The last work of everybody in the project, and what others handed in on the
 * same tasks. It is read person by person and then a few hundred tasks at a
 * time; of every answer only what is counted stays in memory.
 */
export async function readWork(
  project: Pick<Project, 'id' | 'schema' | 'kind'>,
  now: Date,
): Promise<{ work: Work[]; tasks: Map<string, WorkTask> }> {
  const schema = projectSchema(project);
  const since = new Date(now.getTime() - WINDOW_DAYS * DAY);
  const handedIn = {
    projectId: project.id,
    status: 'SUBMITTED',
    submittedAt: { gte: since },
    task: { isQualification: false },
  } satisfies Prisma.AssignmentWhereInput;

  const people = await prisma.assignment.groupBy({ by: ['userId'], where: handedIn });
  const recent = new Set<string>();
  const taskIds = new Set<string>();
  for (const { userId } of people) {
    const last = await prisma.assignment.findMany({
      where: { ...handedIn, userId },
      orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
      take: TASKS_PER_PERSON,
      select: { id: true, taskId: true },
    });
    for (const { id, taskId } of last) {
      recent.add(id);
      taskIds.add(taskId);
    }
  }

  const work: Work[] = [];
  const tasks = new Map<string, WorkTask>();
  const ids = [...taskIds];
  for (let from = 0; from < ids.length; from += SLICE) {
    const slice = ids.slice(from, from + SLICE);
    const [rows, fixed, answers] = await Promise.all([
      readTasks(schema, slice),
      corrections(slice),
      prisma.assignment.findMany({
        where: { ...handedIn, taskId: { in: slice } },
        select: {
          id: true,
          taskId: true,
          userId: true,
          claimedAt: true,
          submittedAt: true,
          activeSeconds: true,
          answer: true,
        },
      }),
    ]);
    const truths = new Map<string, { right: Answer; settled: boolean }>();
    for (const row of rows) {
      const right = row.settled ? row.right : (fixed.get(row.id) ?? row.right);
      const settled = row.settled || fixed.has(row.id);
      if (right != null) truths.set(row.id, { right: right as Answer, settled });
      tasks.set(row.id, {
        // everybody gets the gold tasks, so they say nothing about a place
        place: row.isGold ? null : `${row.batchId}:${Math.floor(row.position / PLACE)}`,
        length:
          schema.kind === 'conversation'
            ? conversationLength(schema, { [schema.turnsField]: row.turns })
            : row.length,
        right: settled ? rightLabels(schema, right) : null,
        // two people who both kept a wrong suggestion did not copy
        judged: right != null && !row.suggested,
      });
    }
    for (const a of answers) {
      if (a.answer === null) continue;
      const answer = a.answer as Answer;
      const counted = countedAnswer(schema, answer);
      const truth = truths.get(a.taskId);
      // Less than a second is no measured time. The time since the claim is
      // then the most it can have been.
      const since = (Number(a.submittedAt) - Number(a.claimedAt)) / 1000;
      work.push({
        person: a.userId,
        task: a.taskId,
        at: a.claimedAt.getTime(),
        answer: counted?.value ?? null,
        labels: counted?.labels ?? [],
        seconds: a.activeSeconds || Math.max(1, Math.round(since)),
        wrong:
          truth && tasks.get(a.taskId)?.judged ? wrongAnswer(schema, answer, truth.right) : null,
        score: truth?.settled ? scoreAgainstGold(schema, answer, truth.right) : null,
        recent: recent.has(a.id),
      });
    }
  }
  return { work, tasks };
}

// The job ----------------------------------------------------------------------------

export const WORK_SIGNS_DAY_JOB = 'work-signs-day';
export const WORK_SIGNS_JOB = 'work-signs';

/** One job for each project that hands out work, so that a large one holds up nobody else. */
export const workSignsDayJob: JobHandler = {
  daily: true,
  async run(payload, run) {
    const { day } = payload as { day: string };
    const projects = await prisma.project.findMany({
      where: {
        status: 'ACTIVE',
        OR: [
          {
            assignments: {
              some: { submittedAt: { gte: new Date(run.now().getTime() - WINDOW_DAYS * DAY) } },
            },
          },
          { workSigns: { some: {} } },
        ],
      },
      select: { id: true },
    });
    for (const { id } of projects) {
      await enqueueJob(prisma, {
        kind: WORK_SIGNS_JOB,
        payload: { projectId: id },
        key: `${WORK_SIGNS_JOB}:${id}:${day}`,
        once: true,
        runAt: run.now(),
        maxAttempts: 3,
      });
    }
    await prisma.workSign.deleteMany({
      where: { decidedAt: { lt: new Date(run.now().getTime() - KEEP_DECIDED_DAYS * DAY) } },
    });
    await prisma.job.deleteMany({
      where: { kind: WORK_SIGNS_JOB, createdAt: { lt: new Date(run.now().getTime() - 7 * DAY) } },
    });
    wakeJobs();
  },
};

export const workSignsJob: JobHandler = {
  async run(payload, run) {
    const { projectId } = payload as { projectId: string };
    await lookForSigns(projectId, run.now(), run.holds);
  },
};

/** Runs a search without keeping the pages of the same process waiting. */
async function inSteps<T>(search: Generator<void, T>): Promise<T> {
  let since = performance.now();
  for (;;) {
    const step = search.next();
    if (step.done) return step.value;
    if (performance.now() - since < 15) continue;
    await new Promise((resolve) => setImmediate(resolve));
    since = performance.now();
  }
}

const openKey = (projectId: string, f: Finding) =>
  [projectId, f.kind, f.person, f.other ?? '', 'label' in f.facts ? f.facts.label : ''].join(':');

/**
 * Looks at the work of a project and brings its open signs up to date: new
 * ones are added, those that still hold get today's numbers, and those that
 * hold no longer are removed. Nothing is kept about anybody else.
 */
export async function lookForSigns(
  projectId: string,
  now = new Date(),
  holds: (tx: Prisma.TransactionClient) => Promise<boolean> = async () => true,
): Promise<{ comparisons: number }> {
  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project || project.status !== 'ACTIVE') return { comparisons: 0 };
  const decided = await prisma.workSign.findMany({
    where: { projectId, state: { not: 'OPEN' } },
    select: { id: true, kind: true, userId: true, otherId: true, until: true, tasks: true },
  });
  const { work, tasks } = await readWork(project, now);
  const { findings, comparisons } = await inSteps(
    searchSigns(
      work,
      tasks,
      decided.map((d): Decided => ({
        kind: d.kind,
        person: d.userId,
        other: d.otherId,
        until: d.until.getTime(),
        tasks: d.tasks,
      })),
    ),
  );

  await prisma.$transaction(async (tx) => {
    if (!(await holds(tx))) return;
    const open = await tx.workSign.findMany({
      where: { projectId, state: 'OPEN' },
      select: { id: true, openKey: true },
    });
    const idOf = new Map(open.map((sign) => [sign.openKey, sign.id]));
    // decided while this job was reading: what it found rests on the same work
    const meanwhile = await tx.workSign.findMany({
      where: { projectId, state: { not: 'OPEN' }, id: { notIn: decided.map((d) => d.id) } },
      select: { userId: true, otherId: true },
    });
    const busy = new Set(meanwhile.flatMap((d) => [d.userId, d.otherId ?? d.userId]));
    // nobody looks at the work of people who are not in the organisation any more
    const members = await tx.membership.findMany({
      where: {
        orgId: project.orgId,
        userId: { in: findings.flatMap((f) => [f.person, f.other ?? f.person]) },
      },
      select: { userId: true },
    });
    const here = new Set(members.map((m) => m.userId));
    const still = new Set<string>();
    for (const finding of findings) {
      if (!here.has(finding.person) || (finding.other && !here.has(finding.other))) continue;
      const key = openKey(projectId, finding);
      const id = idOf.get(key);
      const data = {
        facts: finding.facts as Prisma.InputJsonObject,
        taskIds: finding.evidence,
        tasks: finding.tasks,
        until: new Date(finding.until),
      };
      if (id) {
        still.add(id);
        await tx.workSign.updateMany({ where: { id, state: 'OPEN' }, data });
      } else if (finding.sure && !busy.has(finding.person) && !busy.has(finding.other ?? '')) {
        await tx.workSign.createMany({
          data: [
            {
              projectId,
              kind: finding.kind,
              userId: finding.person,
              otherId: finding.other,
              openKey: key,
              foundAt: now,
              ...data,
            },
          ],
          skipDuplicates: true,
        });
      }
    }
    await tx.workSign.deleteMany({
      where: {
        state: 'OPEN',
        id: { in: open.map((sign) => sign.id).filter((id) => !still.has(id)) },
      },
    });
  });
  return { comparisons };
}

// What managers see and do -------------------------------------------------------------

/** Nobody is shown a sign about themselves, managers who label included. */
const notAbout = (viewerId: string) =>
  ({
    userId: { not: viewerId },
    OR: [{ otherId: null }, { otherId: { not: viewerId } }],
  }) satisfies Prisma.WorkSignWhereInput;

const about = (userId: string) =>
  ({ OR: [{ userId }, { otherId: userId }] }) satisfies Prisma.WorkSignWhereInput;

const DECIDED_SHOWN = 10;

const asSign = (row: { kind: WorkSignKind; facts: Prisma.JsonValue }) =>
  ({ kind: row.kind, facts: row.facts }) as unknown as AnySign;

/** The signs about a person in a project, for its managers: open ones, and the last decided. */
export async function signsAbout(projectId: string, userId: string, viewerId: string) {
  const include = {
    user: { select: { id: true, name: true } },
    other: { select: { id: true, name: true } },
  } as const;
  const where = { projectId, AND: [notAbout(viewerId), about(userId)] };
  const [open, decided, hold] = await Promise.all([
    prisma.workSign.findMany({
      where: { ...where, state: 'OPEN' },
      orderBy: [{ foundAt: 'asc' }, { id: 'asc' }],
      include,
    }),
    prisma.workSign.findMany({
      where: { ...where, state: { not: 'OPEN' } },
      orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }],
      take: DECIDED_SHOWN,
      include,
    }),
    prisma.annotatorHold.findUnique({
      where: { projectId_userId: { projectId, userId } },
      select: { reviewAllAt: true },
    }),
  ]);
  const view = (row: (typeof open)[number]) => {
    const [person, other] =
      row.otherId === userId && row.other ? [row.other, row.user] : [row.user, row.other];
    return {
      id: row.id,
      title: SIGN_TITLES[row.kind],
      sentence: describeSign(asSign(row), { person: person.name, other: other?.name }),
      honest: HONEST_REASONS[row.kind],
      other,
      foundAt: row.foundAt,
      evidence: row.taskIds.length,
    };
  };
  return {
    open: open.map(view),
    decided: decided.map((row) => ({
      ...view(row),
      reviews: row.state === 'REVIEWS',
      reason: row.reason,
      decidedAt: row.decidedAt,
      decidedByName: row.decidedByName,
    })),
    reviewAllAt: hold?.reviewAllAt ?? null,
  };
}

/** The tasks behind a sign about this person, or null when it is not there for the viewer. */
export async function signEvidence(
  projectId: string,
  userId: string,
  viewerId: string,
  signId: string,
) {
  const sign = await prisma.workSign.findFirst({
    where: { id: signId, projectId, AND: [notAbout(viewerId), about(userId)] },
    select: { id: true, kind: true, taskIds: true },
  });
  return sign && { id: sign.id, title: SIGN_TITLES[sign.kind], taskIds: sign.taskIds };
}

/** Whose work has open signs, by project and person, for the needs-attention list. */
export async function openSigns(orgId: string, projectIds: string[], viewerId?: string) {
  const rows = await prisma.workSign.findMany({
    where: {
      projectId: { in: projectIds },
      state: 'OPEN',
      // the page of somebody who left is gone; the next job removes the sign
      user: { memberships: { some: { orgId } } },
      ...(viewerId ? notAbout(viewerId) : {}),
    },
    orderBy: [{ foundAt: 'asc' }, { id: 'asc' }],
    select: {
      projectId: true,
      userId: true,
      user: { select: { name: true } },
      other: { select: { name: true } },
    },
  });
  const people = new Map<
    string,
    { projectId: string; userId: string; names: string[]; count: number }
  >();
  for (const row of rows) {
    const names = [row.user.name, ...(row.other ? [row.other.name] : [])];
    // a sign about two people has a line of its own: it is on the page of both
    const key = [row.projectId, row.userId, ...names].join(' ');
    const line = people.get(key);
    if (line) line.count += 1;
    else people.set(key, { projectId: row.projectId, userId: row.userId, names, count: 1 });
  }
  return [...people.values()];
}

export type SignDecision = { reviews: true } | { reviews: false; reason: string };

/**
 * A manager has further work reviewed, or puts the sign aside and says why.
 * Neither changes work that was handed in, its review or its pay. The write
 * names the state it expects, so of two managers one decides. A sign about
 * the manager is "not found", like one that is not there.
 */
export async function decideSign(
  project: ProjectRef,
  signId: string,
  decision: SignDecision,
  actorId: string,
  now = new Date(),
): Promise<{ ok: true; names: string[] } | { ok: false; error: 'not_found' | 'decided' }> {
  return prisma.$transaction(async (tx) => {
    const sign = await tx.workSign.findFirst({
      where: { id: signId, projectId: project.id, ...notAbout(actorId) },
      include: {
        user: { select: { id: true, name: true } },
        other: { select: { id: true, name: true } },
      },
    });
    if (!sign) return { ok: false, error: 'not_found' };
    const actor = await tx.user.findUniqueOrThrow({
      where: { id: actorId },
      select: { name: true },
    });
    const decided = await tx.workSign.updateMany({
      where: { id: signId, state: 'OPEN' },
      data: {
        state: decision.reviews ? 'REVIEWS' : 'ASIDE',
        openKey: null,
        reason: decision.reviews ? null : decision.reason,
        decidedAt: now,
        decidedById: actorId,
        decidedByName: actor.name,
      },
    });
    if (decided.count === 0) return { ok: false, error: 'decided' };
    const people = [sign.user, ...(sign.other ? [sign.other] : [])];
    if (decision.reviews) {
      for (const { id: userId } of [...people].sort((a, b) => (a.id < b.id ? -1 : 1))) {
        await tx.annotatorHold.createMany({
          data: [{ projectId: project.id, userId }],
          skipDuplicates: true,
        });
        // one that is in force keeps its date
        await tx.annotatorHold.updateMany({
          where: { projectId: project.id, userId, reviewAllAt: null },
          data: { reviewAllAt: now },
        });
      }
    }
    await logActivity(tx, {
      orgId: project.orgId,
      projectId: project.id,
      actorId,
      action: decision.reviews ? 'sign.reviews' : 'sign.put_aside',
      detail: {
        signId,
        kind: sign.kind,
        userId: sign.userId,
        userName: sign.user.name,
        ...(sign.other ? { otherId: sign.other.id, otherName: sign.other.name } : {}),
        ...(decision.reviews ? {} : { reason: decision.reason }),
      },
      createdAt: now,
    });
    return { ok: true, names: people.map((p) => p.name) };
  });
}
