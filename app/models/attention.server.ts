import type { Prisma } from '@prisma/client';

import { coverageProblem } from '~/domain/audience';
import { backupAttention, type BackupAttention } from '~/domain/backups';
import { isGoldFlagged } from '~/domain/gold';
import { prisma } from '~/lib/db.server';

import { batchCoverage } from './audience.server';
import { WAITING } from './review-state.server';
import { openSigns } from './work-signs.server';

const DAY = 24 * 60 * 60 * 1000;

export type AttentionItem =
  | { kind: 'stale-reviews'; projectId: string; projectName: string; count: number }
  | {
      kind: 'low-gold';
      projectId: string;
      projectName: string;
      userName: string;
      accuracy: number;
      attempts: number;
    }
  | {
      /** a batch the people it is for cannot finish; `problem` says why */
      kind: 'stuck-batch';
      projectId: string;
      projectName: string;
      batchId: string;
      batchName: string;
      problem: string;
    }
  | { kind: 'proposals'; projectId: string; projectName: string; count: number }
  | {
      /** signs of careless work nobody has looked at (`openSigns`) */
      kind: 'work-signs';
      projectId: string;
      projectName: string;
      userId: string;
      /** one person, or the two a sign is about */
      names: string[];
      count: number;
    }
  | BackupAttention;

/** The newest dump that worked, for the line under the admin's list. */
export type LastBackup = { file: string | null; finishedAt: Date } | null;

/**
 * The backup items of the needs-attention list and the newest good dump.
 * `null` when the backup service has never written a row, so a stack that
 * does not run it hears nothing.
 */
export async function backupStatus(
  now = new Date(),
  db: Prisma.TransactionClient = prisma,
): Promise<{ items: BackupAttention[]; lastGood: LastBackup } | null> {
  const select = {
    finishedAt: true,
    ok: true,
    file: true,
    message: true,
    intervalSeconds: true,
  } as const;
  const [latest, lastGood] = await Promise.all([
    // newest by when it was written, not by the backup container's clock:
    // one row from a clock that ran ahead would hide every later one
    db.backupRun.findFirst({ orderBy: { id: 'desc' }, select }),
    db.backupRun.findFirst({ where: { ok: true }, orderBy: { id: 'desc' }, select }),
  ]);
  if (!latest) return null;
  return {
    items: backupAttention(latest, lastGood, now),
    lastGood: lastGood ? { file: lastGood.file, finishedAt: lastGood.finishedAt } : null,
  };
}

/**
 * Things a manager should look at across the organisation's active projects:
 * proposals of automations that wait for a decision, submissions waiting for
 * review for more than a day, annotators whose gold accuracy is below the pass
 * score, batches that hand work out and that the people they are for cannot
 * finish, and signs of careless work, but none about `viewerId`.
 * Backups are in `backupStatus`, for admins only.
 */
export async function needsAttention(
  orgId: string,
  now = new Date(),
  viewerId?: string,
): Promise<AttentionItem[]> {
  const projects = await prisma.project.findMany({
    where: { orgId, status: 'ACTIVE' },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true },
  });
  if (projects.length === 0) return [];
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const ids = projects.map((p) => p.id);
  // by the name of the project: the database groups in any order it likes
  const inOrder = <T extends { projectId: string; userId?: string }>(rows: T[]) => {
    const place = new Map(ids.map((id, i) => [id, i]));
    return rows.sort(
      (a, b) =>
        place.get(a.projectId)! - place.get(b.projectId)! ||
        (a.userId ?? '').localeCompare(b.userId ?? ''),
    );
  };

  const [proposals, stale, gold, coverage, signs] = await Promise.all([
    prisma.automationProposal.groupBy({
      by: ['projectId'],
      where: { projectId: { in: ids }, state: 'OPEN' },
      _count: { _all: true },
    }),
    prisma.assignment.groupBy({
      by: ['projectId'],
      where: {
        projectId: { in: ids },
        ...WAITING,
        submittedAt: { lt: new Date(now.getTime() - DAY) },
      },
      _count: { _all: true },
    }),
    prisma.assignment.groupBy({
      by: ['projectId', 'userId'],
      where: {
        projectId: { in: ids },
        status: 'SUBMITTED',
        goldScore: { not: null },
        task: { isGold: true, goldRetiredAt: null },
      },
      _avg: { goldScore: true },
      _count: { _all: true },
    }),
    batchCoverage({ activeInOrg: orgId }),
    openSigns(orgId, ids, viewerId),
  ]);
  const problems = new Map(
    [...coverage].flatMap(([id, c]) => {
      // a project nobody was added to yet is still being set up
      if (c.everyone && c.onProject === 0) return [];
      const problem = coverageProblem(c);
      return problem ? [[id, problem] as const] : [];
    }),
  );
  const stuck = await prisma.batch.findMany({
    where: { id: { in: [...problems.keys()] } },
    orderBy: [{ projectId: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, projectId: true },
  });

  const lowGold = gold.filter((g) => isGoldFlagged(g._avg.goldScore, g._count._all));
  const users = await prisma.user.findMany({
    where: { id: { in: lowGold.map((g) => g.userId) } },
    select: { id: true, name: true },
  });
  const userNames = new Map(users.map((u) => [u.id, u.name]));

  return [
    ...inOrder(proposals).map((p) => ({
      kind: 'proposals' as const,
      projectId: p.projectId,
      projectName: names.get(p.projectId) ?? '',
      count: p._count._all,
    })),
    ...inOrder(stale).map((s) => ({
      kind: 'stale-reviews' as const,
      projectId: s.projectId,
      projectName: names.get(s.projectId) ?? '',
      count: s._count._all,
    })),
    ...inOrder(lowGold).map((g) => ({
      kind: 'low-gold' as const,
      projectId: g.projectId,
      projectName: names.get(g.projectId) ?? '',
      userName: userNames.get(g.userId) ?? '',
      accuracy: Math.round((g._avg.goldScore ?? 0) * 100) / 100,
      attempts: g._count._all,
    })),
    ...stuck.map((batch) => ({
      kind: 'stuck-batch' as const,
      projectId: batch.projectId,
      projectName: names.get(batch.projectId) ?? '',
      batchId: batch.id,
      batchName: batch.name,
      problem: problems.get(batch.id) ?? '',
    })),
    ...signs.map((sign) => ({
      kind: 'work-signs' as const,
      projectName: names.get(sign.projectId) ?? '',
      ...sign,
    })),
  ];
}
