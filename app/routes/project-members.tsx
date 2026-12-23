import type { Role } from '@prisma/client';
import { data, Form, Link } from 'react-router';

import { ClientsCard } from '~/components/client/clients-card';
import { MemberTags } from '~/components/member-tags';
import { PracticeSummary } from '~/components/practice/links';
import { Alert, Badge, Button, Card, EmptyState } from '~/components/ui';
import { parseTags } from '~/domain/audience';
import { describeConfirmation, mustReadFirst } from '~/domain/instructions';
import { describePractice, mostGetItWrong } from '~/domain/practice';
import { requireUser } from '~/lib/auth.server';
import { projectTitle } from '~/lib/meta';
import { prisma } from '~/lib/db.server';
import { formatRelative } from '~/lib/format';
import { badRequest } from '~/lib/http';
import { can, ROLE_LABELS } from '~/lib/permissions';
import { logActivity } from '~/models/activity.server';
import {
  addClient,
  clientSettings,
  removeClient,
  setClientsMayExport,
} from '~/models/client-access.server';
import { listHolds } from '~/models/annotator-holds.server';
import { setMemberTags } from '~/models/audience.server';
import { confirmations } from '~/models/instructions.server';
import { practiceReport } from '~/models/practice.server';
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
  const reading = await confirmations(project.id);
  const readingOf = (userId: string, role: Role) => {
    if (!reading || !can(role, 'annotate')) return null;
    const last = reading.byUser.get(userId);
    const standing = { ...reading, confirmed: last?.number ?? null };
    return {
      text: describeConfirmation(standing),
      at: last?.readAt ?? null,
      waits: mustReadFirst(standing),
    };
  };
  const holds = await listHolds(project.id);
  const practice = await practiceReport(project);
  const practised = (userId: string) => {
    const person = practice.people.find((p) => p.userId === userId);
    return person ? describePractice({ ...person, of: practice.of }) : null;
  };
  return {
    projectId: project.id,
    qualificationRequired: project.qualificationRequired,
    clients: await clientSettings(project),
    practice: practice.tasks.length > 0 && {
      practised: practice.people.length,
      hard: practice.tasks
        .filter((t) => t.notReady !== 'removed' && mostGetItWrong(t))
        .map(({ id, position, tried, wrong }) => ({ id, position, tried, wrong })),
    },
    members: members.map((m) => ({
      id: m.id,
      userId: m.userId,
      name: m.user.name,
      email: m.user.email,
      role: m.user.memberships[0]?.role ?? 'ANNOTATOR',
      addedAt: m.createdAt,
      tags: m.tags,
      qualifiedAt: m.qualifiedAt,
      lastSubmittedAt: lastWork.find((w) => w.userId === m.userId)?._max.submittedAt ?? null,
      attempts: attempts.find((a) => a.userId === m.userId)?._count._all ?? 0,
      reading: readingOf(m.userId, m.user.memberships[0]?.role ?? 'ANNOTATOR'),
      practice: practised(m.userId),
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
    if (membership.role === 'CLIENT') throw badRequest('Clients are added under Clients');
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
  if (intent === 'client-add') {
    const added = await addClient(project, userId, current.user.id);
    if (!added.ok) return data({ error: 'That person is no client here.' }, { status: 400 });
    return { ok: true };
  }
  if (intent === 'client-remove') {
    await removeClient(project, userId, current.user.id);
    return { ok: true };
  }
  if (intent === 'client-export') {
    await setClientsMayExport(project, form.get('allowed') === 'yes', current.user.id);
    return { ok: true };
  }
  if (intent === 'tags') {
    const parsed = parseTags(String(form.get('tags') ?? ''));
    if (!parsed.ok) return data({ error: parsed.error, userId }, { status: 400 });
    const saved = await setMemberTags(project, userId, parsed.tags, current.user.id);
    if (!saved.ok) {
      return data({ error: 'That person is not on this project.', userId }, { status: 404 });
    }
    return { ok: true, message: `Saved the tags of ${saved.name}.` };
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

export default function ProjectMembers({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, members, candidates, qualificationRequired } = loaderData;
  const result = actionData as { error?: string; message?: string } | undefined;
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="min-w-0 space-y-3 lg:col-span-2">
        {result?.error && <Alert>{result.error}</Alert>}
        {result?.message && <Alert tone="success">{result.message}</Alert>}
        {members.length === 0 ? (
          <EmptyState title="Nobody on this project yet">
            Add annotators and reviewers so they can see the project.
          </EmptyState>
        ) : (
          <ul className="divide-y divide-slate-200 rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
            {members.map((member) => (
              <li key={member.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1 basis-48">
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
                  {member.reading && (
                    <div className="text-xs text-slate-600">
                      {member.reading.text}
                      {member.reading.at && (
                        <span suppressHydrationWarning> · {formatRelative(member.reading.at)}</span>
                      )}
                      {member.reading.waits && (
                        <span className="text-amber-800"> · gets no new task until then</span>
                      )}
                    </div>
                  )}
                  {member.practice && (
                    <div className="text-xs text-slate-600">{member.practice}</div>
                  )}
                  {can(member.role, 'annotate') && (
                    <MemberTags userId={member.userId} name={member.name} tags={member.tags} />
                  )}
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
      <div className="space-y-6">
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
        {loaderData.practice && <PracticeSummary projectId={projectId} {...loaderData.practice} />}
        <ClientsCard settings={loaderData.clients} />
      </div>
    </div>
  );
}
