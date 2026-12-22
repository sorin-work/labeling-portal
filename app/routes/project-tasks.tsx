import { useEffect, useRef, useState } from 'react';
import { data, Link } from 'react-router';

import { BulkActions, type BulkReply } from '~/components/task-table/bulk-actions';
import { TaskFilters } from '~/components/task-table/filters';
import { TaskTable } from '~/components/task-table/table';
import { ViewsBar } from '~/components/task-table/views-bar';
import { Alert, cx, EmptyState } from '~/components/ui';
import { exportFormatsFor } from '~/domain/export';
import {
  filterParams,
  isFiltered,
  MAX_PICKED,
  parseViewName,
  readCursor,
  readSelection,
  readTaskView,
  writeCursor,
  writeTaskView,
  type TaskView,
} from '~/domain/task-filters';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { badRequest, forbidden, notFound } from '~/lib/http';
import { projectTitle } from '~/lib/meta';
import { can } from '~/lib/permissions';
import { openBatches } from '~/models/gold.server';
import { projectSchema, requireProject, requireTaskViewer } from '~/models/projects.server';
import {
  moveTargets,
  moveTasks,
  planExport,
  planGold,
  planMove,
  makeGoldCopies,
  type GoldPlan,
  type MovePlan,
} from '~/models/task-bulk.server';
import {
  countTasks,
  listTaskAnnotators,
  listTaskBatches,
  resultLabels,
  taskFields,
  taskPage,
  taskRows,
  taskWhere,
} from '~/models/task-query.server';
import {
  createTaskView,
  deleteTaskView,
  listTaskViews,
  updateTaskView,
  type ViewRefusal,
} from '~/models/task-views.server';

import type { Route } from './+types/project-tasks';

const PAGE_SIZE = 50;

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Tasks');
}

/**
 * Who may open it: whoever may open the tasks one by one (managers and
 * reviewers), and the rows say no more than the task page tells the same
 * people. That a task is gold is among it; the expected answer and the scores
 * are not.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireTaskViewer(current, params.projectId);
  const role = current.membership.role;
  const manages = can(role, 'manageProjects');
  const query = new URL(request.url).searchParams;
  const view = readTaskView(query);
  const { filter, sort, columns } = view;
  const before = readCursor(sort, query.get('before'));
  const after = before ? null : readCursor(sort, query.get('after'));
  const now = new Date();
  const where = taskWhere(project, filter, now);

  const [page, count, known, batches, annotators, views] = await Promise.all([
    taskPage(where, sort, { before, after }, PAGE_SIZE),
    countTasks(where),
    taskFields(project),
    listTaskBatches(project.id),
    listTaskAnnotators(project.id),
    listTaskViews(project, current),
  ]);
  const shown = columns.filter((c) => c.startsWith('data.')).map((c) => c.slice(5));
  const schema = projectSchema(project);
  return {
    projectId: project.id,
    view,
    views,
    viewId: views.find((v) => v.id === query.get('view'))?.id ?? null,
    rows: await taskRows(project, page.ids, shown, now),
    count,
    next: page.next ? writeCursor(sort, page.next) : null,
    previous: page.previous ? writeCursor(sort, page.previous) : null,
    first: !before && !after,
    // fields the address names are listed too, so applying the form keeps them
    fields: [...new Set([...known, ...shown, ...filter.fields.map((f) => f.field)])],
    batches,
    annotators,
    labels: resultLabels(schema),
    manages,
    actions: {
      move: manages ? await moveTargets(project.id) : null,
      gold: manages ? await openBatches(project.id) : null,
      export: can(role, 'exportLabels')
        ? exportFormatsFor(schema.kind).map(({ name, label, hint }) => ({ name, label, hint }))
        : null,
    },
  };
}

const VIEW_REFUSALS: Record<Exclude<ViewRefusal, 'not_found' | 'forbidden'>, string> = {
  changed:
    'Someone else changed this view after you opened the page. Look at it as it is now and try again.',
  too_many: 'You have as many views in this project as one person can keep. Delete one first.',
};

function formParams(form: FormData): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of form) if (typeof value === 'string') params.append(key, value);
  return params;
}

const movePlan = ({ ids, from, leftOut, notes, target, digest }: MovePlan) => ({
  tasks: ids.length,
  target: target.name,
  from: from.map(({ name, tasks }) => ({ name, tasks })),
  leftOut,
  notes,
  digest,
});
const goldPlan = ({ ids, leftOut, notes, target, digest }: GoldPlan) => ({
  tasks: ids.length,
  target: target.name,
  from: [],
  leftOut,
  notes,
  digest,
});

/**
 * POST. `view-*` keeps, changes and deletes saved views, for everyone who may
 * open the page by the rules of `task-views.server.ts`. `plan-*` says what an
 * action on the selected tasks would do; `move` and `gold` do it, if it is
 * still what was confirmed. Those need `manageProjects`, and `plan-export`
 * needs `exportLabels` like the download it leads to.
 */
export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireTaskViewer(current, params.projectId);
  const form = formParams(await request.formData());
  const intent = form.get('intent') ?? '';
  const here = `/projects/${project.id}/tasks`;

  if (intent.startsWith('view-')) {
    const query = form.get('query') ?? '';
    const viewId = form.get('viewId') ?? '';
    const name = parseViewName(form.get('name'));
    let result;
    let message;
    if (intent === 'view-create') {
      if (!name.ok) return data({ error: name.error }, { status: 400 });
      const shared = form.get('shared') === 'on';
      result = await createTaskView(project, current, { name: name.name, query, shared });
      message = shared ? 'View saved and shared with the project.' : 'View saved.';
    } else if (intent === 'view-update') {
      result = await updateTaskView(project, current, viewId, form.get('version') ?? '', { query });
      message = 'The view now shows this.';
    } else if (intent === 'view-details') {
      if (!name.ok) return data({ error: name.error }, { status: 400 });
      const shared = form.get('shared') === 'on';
      const change = { name: name.name, shared };
      result = await updateTaskView(project, current, viewId, form.get('version') ?? '', change);
      message = 'View changed.';
    } else if (intent === 'view-delete') {
      result = await deleteTaskView(project, current, viewId);
      message = 'View deleted. The tasks are as they were.';
    } else throw badRequest('Unknown action');
    if (!result.ok) {
      if (result.error === 'not_found') throw notFound('View not found');
      if (result.error === 'forbidden') {
        throw forbidden('Only the managers of the project share views and change shared ones.');
      }
      return data({ error: VIEW_REFUSALS[result.error] }, { status: 409 });
    }
    const address = writeTaskView(readTaskView(new URLSearchParams(query)));
    if (intent !== 'view-delete') address.set('view', result.id);
    return redirectWithFlash(request, `${here}?${address}`, message);
  }

  const reply = (value: BulkReply, status = 200) => data(value, { status });
  const asksExport = intent === 'plan-export';
  await requireProject(current, project.id, asksExport ? 'exportLabels' : 'manageProjects');
  const selection = readSelection(form);
  if (!selection) return reply({ error: 'Tick the tasks first.' }, 400);
  const target = form.get('target') ?? '';
  const digest = form.get('digest') ?? '';

  switch (intent) {
    case 'plan-export': {
      const { tasks, leftOut } = await planExport(project, selection);
      return reply({ plan: { tasks, target: '', from: [], leftOut, notes: [], digest: '' } });
    }
    case 'plan-move': {
      const planned = await planMove(project, selection, target);
      if (!planned.ok) return reply({ error: planned.message }, 409);
      return reply({ plan: movePlan(planned.plan) });
    }
    case 'plan-gold': {
      const planned = await planGold(project, selection, target);
      if (!planned.ok) return reply({ error: planned.message }, 409);
      return reply({ plan: goldPlan(planned.plan) });
    }
    case 'move': {
      const moved = await moveTasks(project, selection, target, digest, current.user.id);
      if (!moved.ok && moved.error === 'changed') {
        return reply({ plan: movePlan(moved.plan), changed: true }, 409);
      }
      if (!moved.ok) return reply({ error: moved.message }, 409);
      const n = moved.plan.ids.length;
      return reply({
        done: `Moved ${n} task${n === 1 ? '' : 's'} to “${moved.plan.target.name}”.`,
      });
    }
    case 'gold': {
      const made = await makeGoldCopies(project, selection, target, digest, current.user.id);
      if (!made.ok && made.error === 'changed') {
        return reply({ plan: goldPlan(made.plan), changed: true }, 409);
      }
      if (!made.ok) return reply({ error: made.message }, 409);
      const n = made.outcome.created.length;
      const skipped = made.outcome.skipped;
      return reply({
        done: `Made ${n} gold task${n === 1 ? '' : 's'} in “${made.plan.target.name}”.${
          skipped.length
            ? ` Skipped ${skipped.length}: ${[...new Set(skipped.map((s) => s.why))].join('; ')}.`
            : ''
        }`,
      });
    }
    default:
      throw badRequest('Unknown action');
  }
}

export default function ProjectTasks({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, view, viewId, rows, count, next, previous, first, manages } = loaderData;
  const filters = filterParams(view.filter).toString();
  const selectable = loaderData.actions.move !== null || loaderData.actions.export !== null;

  // Picked tasks stay picked from page to page, and are let go when the
  // filter changes: nobody should act on rows they no longer see listed.
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [everything, setEverything] = useState(false);
  const [pickedFor, setPickedFor] = useState(filters);
  const [done, setDone] = useState<string | null>(null);
  if (pickedFor !== filters) {
    setPickedFor(filters);
    setPicked(new Set());
    setEverything(false);
    setDone(null);
  }
  const doneRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

  /** The address of the page with another filter, sort or place in the list. */
  const href = (change: Partial<TaskView>, place: Record<string, string> = {}) => {
    const params = writeTaskView({ ...view, ...change });
    if (viewId) params.set('view', viewId);
    for (const [key, value] of Object.entries(place)) params.set(key, value);
    return `?${params}`;
  };
  const total = `${count.more ? 'more than ' : ''}${count.count.toLocaleString('en-US')} task${
    count.count === 1 && !count.more ? '' : 's'
  }`;
  const placeLink = 'rounded-md bg-white px-3 py-1.5 ring-1 ring-slate-300 hover:bg-slate-50';

  return (
    <div>
      <h2 className="sr-only">Tasks</h2>
      <ViewsBar
        views={loaderData.views}
        activeId={viewId}
        query={writeTaskView(view).toString()}
        mayShare={manages}
      />
      {actionData && 'error' in actionData && actionData.error && (
        <div className="mb-4">
          <Alert>{actionData.error}</Alert>
        </div>
      )}
      <TaskFilters
        view={view}
        viewId={viewId}
        batches={loaderData.batches}
        annotators={loaderData.annotators}
        labels={loaderData.labels}
        fields={loaderData.fields}
        href={href}
      />
      {done && (
        <div ref={doneRef} tabIndex={-1} className="mb-3">
          <Alert tone="success">{done}</Alert>
        </div>
      )}
      <div className="mb-2 flex min-h-10 flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <p className="text-slate-600" role="status">
          {total}
          {isFiltered(view.filter)
            ? count.count === 1 && !count.more
              ? ' matches'
              : ' match'
            : ''}
        </p>
        {selectable && rows.length > 0 && (
          <BulkActions
            projectId={projectId}
            selection={
              everything
                ? { kind: 'filter', filter: view.filter }
                : { kind: 'picked', ids: [...picked] }
            }
            total={total}
            filtered={isFiltered(view.filter)}
            targets={loaderData.actions}
            onEverything={() => {
              setDone(null);
              setEverything(true);
            }}
            onClear={() => {
              setPicked(new Set());
              setEverything(false);
            }}
            onDone={(message) => {
              setPicked(new Set());
              setEverything(false);
              setDone(message);
            }}
          />
        )}
      </div>
      {rows.length === 0 ? (
        <EmptyState
          title={
            !first
              ? 'Nothing left on this page'
              : isFiltered(view.filter)
                ? 'No tasks match these filters'
                : 'No tasks yet'
          }
          action={
            !first ? (
              <Link to={href({})} className="text-sm text-indigo-700 hover:underline">
                Go to the first page
              </Link>
            ) : undefined
          }
        >
          {first && !isFiltered(view.filter) && manages
            ? 'Import a file under Batches, and its rows appear here.'
            : null}
        </EmptyState>
      ) : (
        <TaskTable
          projectId={projectId}
          rows={rows}
          columns={view.columns}
          sort={view.sort}
          sortHref={(sort) => href({ sort })}
          selection={
            selectable
              ? {
                  picked,
                  everything,
                  max: MAX_PICKED,
                  onChange: (ids) => {
                    setDone(null);
                    setPicked(ids);
                  },
                }
              : null
          }
        />
      )}
      {(previous || next || !first) && (
        <nav className="mt-4 flex justify-end gap-2 text-sm" aria-label="Pages of tasks">
          {!first && (
            <Link to={href({})} className={placeLink}>
              First
            </Link>
          )}
          {previous && (
            <Link to={href({}, { before: previous })} className={placeLink}>
              Previous
            </Link>
          )}
          {next && (
            <Link to={href({}, { after: next })} className={cx(placeLink, 'font-medium')}>
              Next
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}
