import type { Project } from '@prisma/client';

import { viewWithoutModels } from '~/domain/model-columns';
import { canonicalQuery, mayChangeView, readTaskView, writeTaskView } from '~/domain/task-filters';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { can } from '~/lib/permissions';

import { logActivity } from './activity.server';

/**
 * Saved views of a project's tasks. Everyone who may open the tasks can keep
 * views for themselves. Sharing one with the project, and changing or
 * deleting a shared one whoever made it, takes a manager (`mayChangeView`).
 */

/** Views one person can keep in one project. */
export const MAX_OWN_VIEWS = 50;

/** The person's own views and the shared ones. Someone else's private view is not mentioned. */
export async function listTaskViews(project: Project, current: CurrentUser) {
  const manages = can(current.membership.role, 'manageProjects');
  const views = await prisma.taskView.findMany({
    where: { projectId: project.id, OR: [{ ownerId: current.user.id }, { shared: true }] },
    orderBy: [{ shared: 'desc' }, { name: 'asc' }, { id: 'asc' }],
    include: { owner: { select: { name: true } } },
  });
  return views.map((view) => {
    const mine = view.ownerId === current.user.id;
    return {
      id: view.id,
      name: view.name,
      // a manager's shared view can ask for a model by name, which is not for reviewers
      query: manages
        ? canonicalQuery(view.query)
        : writeTaskView(
            viewWithoutModels(project, readTaskView(new URLSearchParams(view.query))),
          ).toString(),
      shared: view.shared,
      mine,
      owner: view.owner.name,
      /** sent back with a change, which is refused when someone else changed it since */
      version: view.updatedAt.toISOString(),
      mayChange: mayChangeView({ mine, shared: view.shared }, manages),
    };
  });
}

export type ListedView = Awaited<ReturnType<typeof listTaskViews>>[number];

export type ViewRefusal = 'not_found' | 'forbidden' | 'changed' | 'too_many';
type ViewResult = { ok: true; id: string } | { ok: false; error: ViewRefusal };

type SharedChange = 'shared' | 'changed' | 'unshared' | 'deleted';

function entry(project: Project, current: CurrentUser, name: string, change: SharedChange) {
  return {
    orgId: project.orgId,
    projectId: project.id,
    actorId: current.user.id,
    action: 'view.shared' as const,
    detail: { name, change },
  };
}

export async function createTaskView(
  project: Project,
  current: CurrentUser,
  input: { name: string; query: string; shared: boolean },
): Promise<ViewResult> {
  if (input.shared && !can(current.membership.role, 'manageProjects')) {
    return { ok: false, error: 'forbidden' };
  }
  return prisma.$transaction(async (tx) => {
    const own = await tx.taskView.count({
      where: { projectId: project.id, ownerId: current.user.id },
    });
    if (own >= MAX_OWN_VIEWS) return { ok: false, error: 'too_many' };
    const view = await tx.taskView.create({
      data: {
        projectId: project.id,
        ownerId: current.user.id,
        name: input.name,
        query: canonicalQuery(input.query),
        shared: input.shared,
      },
    });
    if (view.shared) await logActivity(tx, entry(project, current, view.name, 'shared'));
    return { ok: true, id: view.id };
  });
}

/** The view, if this person may change it; someone else's private view does not exist for them. */
async function changeable(project: Project, current: CurrentUser, viewId: string) {
  const view = await prisma.taskView.findFirst({ where: { id: viewId, projectId: project.id } });
  const mine = view?.ownerId === current.user.id;
  if (!view || (!view.shared && !mine)) return { ok: false as const, error: 'not_found' as const };
  const manages = can(current.membership.role, 'manageProjects');
  if (!mayChangeView({ mine, shared: view.shared }, manages)) {
    return { ok: false as const, error: 'forbidden' as const };
  }
  return { ok: true as const, view, manages };
}

/**
 * Changes a view: its name, whether it is shared, or what it shows. The write
 * names the version the person saw, so of two managers saving over the same
 * shared view the second one is told instead of undoing the first.
 */
export async function updateTaskView(
  project: Project,
  current: CurrentUser,
  viewId: string,
  version: string,
  change: { name?: string; query?: string; shared?: boolean },
): Promise<ViewResult> {
  const found = await changeable(project, current, viewId);
  if (!found.ok) return found;
  const { view, manages } = found;
  const shared = change.shared ?? view.shared;
  if (shared && !manages) return { ok: false, error: 'forbidden' };
  const seen = new Date(version);
  if (Number.isNaN(seen.getTime())) return { ok: false, error: 'changed' };
  return prisma.$transaction(async (tx) => {
    const written = await tx.taskView.updateMany({
      where: { id: view.id, updatedAt: seen, shared: view.shared },
      data: {
        name: change.name ?? view.name,
        query: change.query === undefined ? view.query : canonicalQuery(change.query),
        shared,
      },
    });
    if (written.count === 0) return { ok: false, error: 'changed' };
    if (shared || view.shared) {
      const what = !shared ? 'unshared' : !view.shared ? 'shared' : 'changed';
      await logActivity(tx, entry(project, current, change.name ?? view.name, what));
    }
    return { ok: true, id: view.id };
  });
}

export async function deleteTaskView(
  project: Project,
  current: CurrentUser,
  viewId: string,
): Promise<ViewResult> {
  const found = await changeable(project, current, viewId);
  if (!found.ok) return found;
  const { view } = found;
  return prisma.$transaction(async (tx) => {
    // still as it was read: not shared, or taken back, in the meantime
    const gone = await tx.taskView.deleteMany({ where: { id: view.id, shared: view.shared } });
    if (gone.count === 0) return { ok: false, error: 'changed' };
    if (view.shared) await logActivity(tx, entry(project, current, view.name, 'deleted'));
    return { ok: true, id: view.id };
  });
}
