import { Prisma, type Project } from '@prisma/client';

import type { Answer } from '~/domain/answers';
import {
  checkTitle,
  describeCheck,
  lastAnswersNeeded,
  mayHandIn,
  parseChecks,
  readChecks,
  runChecks,
  type CheckErrors,
  type Finding,
  type IgnoredWarning,
  type Severity,
} from '~/domain/checks';
import { prisma } from '~/lib/db.server';

import { logActivity } from './activity.server';
import { projectSchema } from './projects.server';

/**
 * Saves the project's rule checks, read against its schema and time limit as
 * they are now. They apply to everything handed in from then on; what was
 * handed in before is not looked at again. A save that changes nothing is no
 * event in the audit trail.
 */
export async function setProjectChecks(
  projectId: string,
  text: string,
  actorId: string,
): Promise<{ ok: true } | { ok: false; errors: CheckErrors }> {
  return prisma.$transaction(async (tx) => {
    // one save at a time, and not between a settings save's check and write
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR NO KEY UPDATE`;
    const before = await tx.project.findUniqueOrThrow({ where: { id: projectId } });
    const parsed = parseChecks(text, {
      schema: projectSchema(before),
      timeLimitMinutes: before.timeLimitMinutes,
    });
    if (!parsed.ok) return parsed;
    const project = await tx.project.update({
      where: { id: projectId },
      data: { checks: parsed.checks as Prisma.InputJsonValue },
    });
    // both as the database gives them back, so the order of keys is the same
    if (JSON.stringify(before.checks) === JSON.stringify(project.checks)) return { ok: true };
    const count = (severity: Severity) =>
      parsed.checks.filter((c) => c.severity === severity).length;
    await logActivity(tx, {
      projectId,
      actorId,
      action: 'project.checks',
      detail: {
        blocks: count('block'),
        warnings: count('warning'),
        rules: [...new Set(parsed.checks.map((c) => c.rule))],
      },
    });
    return { ok: true };
  });
}

/** What the work page and the revise page need to run the same checks themselves. */
export function checksForPage(assignment: {
  activeSeconds: number;
  project: Pick<Project, 'schema' | 'checks' | 'timeLimitMinutes'>;
}) {
  return {
    list: readChecks(assignment.project.checks, projectSchema(assignment.project)).active,
    timeLimitMinutes: assignment.project.timeLimitMinutes,
    // what a revision was credited before; nothing on a first submission
    secondsBefore: assignment.activeSeconds,
  };
}

/**
 * Runs the project's checks over an answer that is about to be stored, inside
 * the transaction that stores it. The caller holds the person's work clock
 * and the task row and has seen that the work can still be handed in, so two
 * pieces of one person's work are compared one after the other.
 *
 * Every check that found something is noted (`CheckFiring`), once for each
 * assignment. That is the only write of a refusal: the claim, its draft and
 * its time stay as they were. It touches the assignment row only as a foreign
 * key does, after the task row, so the lock order holds.
 *
 * Nothing in here knows whether the task is gold, and nothing should.
 */
export async function checkBeforeStoring(
  tx: Prisma.TransactionClient,
  input: {
    assignmentId: string;
    projectId: string;
    userId: string;
    project: Pick<Project, 'schema' | 'checks' | 'timeLimitMinutes'>;
    answer: Prisma.InputJsonValue;
    seconds: number;
    /** keys of the warnings the annotator saw and handed the work in over */
    confirmed: readonly string[];
  },
  now: Date,
): Promise<{ ok: true; ignored: IgnoredWarning[] } | { ok: false; findings: Finding[] }> {
  const { assignmentId, projectId, userId, project } = input;
  const schema = projectSchema(project);
  const checks = readChecks(project.checks, schema).active;
  if (checks.length === 0) return { ok: true, ignored: [] };
  const wanted = lastAnswersNeeded(checks);
  const last =
    wanted > 0
      ? // read from the end of the index on (projectId, userId, submittedAt);
        // claims that were never handed in have no date and are passed by
        await tx.assignment.findMany({
          where: {
            projectId,
            userId,
            status: 'SUBMITTED',
            submittedAt: { not: null },
            id: { not: assignmentId },
          },
          orderBy: { submittedAt: 'desc' },
          take: wanted,
          select: { answer: true },
        })
      : [];
  const findings = runChecks(checks, {
    schema,
    answer: input.answer as unknown as Answer,
    seconds: input.seconds,
    timeLimitMinutes: project.timeLimitMinutes,
    lastAnswers: last.map((a) => a.answer as Answer),
  });
  if (findings.length === 0) return { ok: true, ignored: [] };

  const fired = [...new Map(findings.map((f) => [f.id, f.rule]))];
  await tx.checkFiring.createMany({
    data: fired.map(([checkId, rule]) => ({
      projectId,
      assignmentId,
      checkId,
      rule,
      firedAt: now,
    })),
    skipDuplicates: true,
  });
  if (!mayHandIn(findings, input.confirmed)) return { ok: false, findings };
  await tx.checkFiring.updateMany({
    where: { assignmentId, checkId: { in: fired.map(([id]) => id) }, ignoredAt: null },
    data: { ignoredAt: now },
  });
  return { ok: true, ignored: findings.map(({ id, rule, message }) => ({ id, rule, message })) };
}

export type CheckCount = {
  id: string;
  title: string;
  /** its settings in a few words; empty for a check that was removed */
  about: string;
  severity: Severity | null;
  /** pieces of work on which it found something, each counted once */
  fired: number;
  /** of those, how many were handed in over the warning */
  ignored: number;
};

/** How often each check of the project fired and was ignored, removed checks last. */
export async function checkCounts(
  project: Pick<Project, 'id' | 'schema' | 'checks'>,
): Promise<CheckCount[]> {
  const schema = projectSchema(project);
  const { all, idle } = readChecks(project.checks, schema);
  const reasons = new Map(idle.map(({ check, reason }) => [check.id, reason]));
  const rows = await prisma.checkFiring.groupBy({
    by: ['checkId', 'rule'],
    where: { projectId: project.id },
    _count: { _all: true, ignoredAt: true },
  });
  const current = all.map((check) => {
    const reason = reasons.get(check.id);
    return { check, about: reason ? `not running: ${reason}` : describeCheck(check, schema) };
  });
  const known = new Set(current.map(({ check }) => check.id));
  return [
    ...current.map(({ check, about }) => {
      const mine = rows.filter((r) => r.checkId === check.id);
      return {
        id: check.id,
        title: checkTitle(check.rule),
        about,
        severity: check.severity,
        fired: mine.reduce((sum, r) => sum + r._count._all, 0),
        ignored: mine.reduce((sum, r) => sum + r._count.ignoredAt, 0),
      };
    }),
    ...rows
      .filter((r) => !known.has(r.checkId))
      .map((r) => ({
        id: r.checkId,
        title: checkTitle(r.rule),
        about: '',
        severity: null,
        fired: r._count._all,
        ignored: r._count.ignoredAt,
      })),
  ];
}
