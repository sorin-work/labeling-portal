import { Form, Link } from 'react-router';

import { Badge, Button, Card, EmptyState } from '~/components/ui';
import { requireUser } from '~/lib/auth.server';
import { projectTitle } from '~/lib/meta';
import { prisma } from '~/lib/db.server';
import { formatRelative } from '~/lib/format';
import { badRequest } from '~/lib/http';
import { ROLE_LABELS } from '~/lib/permissions';
import { logActivity } from '~/models/activity.server';
import { listHolds } from '~/models/annotator-holds.server';
import { requireProject } from '~/models/projects.server';

import type { Route } from './+types/project-members';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Members');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const [members, orgMembers] = await Promise.all([
    prisma.projectMember.findMany({
      where: { projectId: project.id },
      orderBy: { createdAt: 'asc' },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            memberships: { where: { orgId: project.orgId }, select: { role: true } },
          },
        },
      },
    }),
    prisma.membership.findMany({
      where: { orgId: project.orgId, role: { in: ['ANNOTATOR', 'REVIEWER'] } },
      include: { user: { select: { id: true, name: true, email: true } } },
      orderBy: { user: { name: 'asc' } },
    }),
  ]);
  const memberIds = new Set(members.map((m) => m.userId));
  const lastWork = await prisma.assignment.groupBy({
    by: ['userId'],
    where: { projectId: project.id, status: 'SUBMITTED' },
    _max: { submittedAt: true },
  });
  const attempts = await prisma.qualificationAttempt.groupBy({
    by: ['userId'],
    where: { projectId: project.id },
    _count: { _all: true },
    _max: { scorePercent: true },
  });
  const holds = await listHolds(project.id);
  return {
    projectId: project.id,
    qualificationRequired: project.qualificationRequired,
    members: members.map((m) => ({
      id: m.id,
      userId: m.userId,
      name: m.user.name,
      email: m.user.email,
      role: m.user.memberships[0]?.role ?? 'ANNOTATOR',
      addedAt: m.createdAt,
      qualifiedAt: m.qualifiedAt,
      lastSubmittedAt: lastWork.find((w) => w.userId === m.userId)?._max.submittedAt ?? null,
      attempts: attempts.find((a) => a.userId === m.userId)?._count._all ?? 0,
      held: holds.some((h) => h.userId === m.userId),
      bestScore: attempts.find((a) => a.userId === m.userId)?._max.scorePercent ?? null,
    })),
    candidates: orgMembers
      .filter((m) => !memberIds.has(m.userId))
      .map((m) => ({ id: m.userId, name: m.user.name, email: m.user.email, role: m.role })),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const form = await request.formData();
  const intent = form.get('intent');
  const userId = String(form.get('userId') ?? '');

  if (intent === 'add') {
    const membership = await prisma.membership.findUnique({
      where: { orgId_userId: { orgId: project.orgId, userId } },
      include: { user: { select: { name: true } } },
    });
    if (!membership) throw badRequest('That person is not in this organisation');
    await prisma.$transaction(async (tx) => {
      // logged only when the person was not on the project yet
      const added = await tx.projectMember.createMany({
        data: [{ projectId: project.id, userId }],
        skipDuplicates: true,
      });
      if (added.count === 0) return;
      await logActivity(tx, {
        orgId: project.orgId,
        projectId: project.id,
        actorId: current.user.id,
        action: 'member.added',
        detail: { userId, userName: membership.user.name },
      });
    });
    return { ok: true };
  }
  if (intent === 'reset-qualification') {
    await prisma.$transaction(async (tx) => {
      const member = await tx.projectMember.findUnique({
        where: { projectId_userId: { projectId: project.id, userId } },
        include: { user: { select: { name: true } } },
      });
      if (!member) return;
      const removed = await tx.qualificationAttempt.deleteMany({
        where: { projectId: project.id, userId },
      });
      await tx.projectMember.update({ where: { id: member.id }, data: { qualifiedAt: null } });
      if (removed.count === 0 && member.qualifiedAt === null) return;
      await logActivity(tx, {
        orgId: project.orgId,
        projectId: project.id,
        actorId: current.user.id,
        action: 'qualification.reset',
        detail: { userId, userName: member.user.name, attempts: removed.count },
      });
    });
    return { ok: true };
  }
  if (intent === 'remove') {
    await prisma.$transaction(async (tx) => {
      const member = await tx.projectMember.findUnique({
        where: { projectId_userId: { projectId: project.id, userId } },
        include: { user: { select: { name: true } } },
      });
      if (!member) return;
      await tx.projectMember.delete({ where: { id: member.id } });
      await logActivity(tx, {
        orgId: project.orgId,
        projectId: project.id,
        actorId: current.user.id,
        action: 'member.removed',
        detail: { userId, userName: member.user.name },
      });
    });
    return { ok: true };
  }
  throw badRequest('Unknown action');
}

export default function ProjectMembers({ loaderData }: Route.ComponentProps) {
  const { projectId, members, candidates, qualificationRequired } = loaderData;
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="lg:col-span-2">
        {members.length === 0 ? (
          <EmptyState title="Nobody on this project yet">
            Add annotators and reviewers so they can see the project.
          </EmptyState>
        ) : (
          <ul className="divide-y divide-slate-200 rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
            {members.map((member) => (
              <li key={member.id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{member.name}</div>
                  <div className="text-xs text-slate-500">
                    {member.email}
                    {member.lastSubmittedAt && (
                      <span suppressHydrationWarning>
                        {' '}
                        · last submission {formatRelative(member.lastSubmittedAt)}
                      </span>
                    )}
                  </div>
                </div>
                {qualificationRequired && member.role === 'ANNOTATOR' && (
                  <span className="text-xs text-slate-500">
                    {member.qualifiedAt
                      ? 'Qualified'
                      : member.attempts
                        ? `${member.attempts} attempt${member.attempts === 1 ? '' : 's'}, best ${member.bestScore}%`
                        : 'Not tested'}
                  </span>
                )}
                {qualificationRequired && member.attempts > 0 && (
                  <Form method="post">
                    <input type="hidden" name="userId" value={member.userId} />
                    <Button
                      name="intent"
                      value="reset-qualification"
                      variant="ghost"
                      className="text-xs"
                    >
                      Reset test
                    </Button>
                  </Form>
                )}
                {member.held && (
                  <Link
                    to={`/projects/${projectId}/automations#measures`}
                    className="text-xs text-indigo-700 hover:underline"
                  >
                    Measures in force
                  </Link>
                )}
                <Badge tone={member.role === 'REVIEWER' ? 'sky' : 'slate'}>
                  {ROLE_LABELS[member.role]}
                </Badge>
                <Form method="post">
                  <input type="hidden" name="userId" value={member.userId} />
                  <Button name="intent" value="remove" variant="ghost" className="text-rose-700">
                    Remove
                  </Button>
                </Form>
              </li>
            ))}
          </ul>
        )}
      </div>
      <Card className="h-fit">
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">
          Add people
        </h2>
        {candidates.length === 0 ? (
          <p className="text-sm text-slate-500">Everyone in the organisation is already here.</p>
        ) : (
          <Form method="post" className="space-y-3">
            <select
              name="userId"
              className="block w-full rounded-md border-0 px-3 py-2 text-sm ring-1 ring-slate-300"
              aria-label="Person to add"
            >
              {candidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({ROLE_LABELS[c.role]})
                </option>
              ))}
            </select>
            <Button name="intent" value="add" className="w-full">
              Add to project
            </Button>
          </Form>
        )}
      </Card>
    </div>
  );
}
