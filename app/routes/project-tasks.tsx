import { useEffect, useRef, useState } from 'react';
import { data, Link } from 'react-router';

import { TaskBoard, type BoardData } from '~/components/task-table/board';
import { BulkActions, NEW_BATCH, type BulkReply } from '~/components/task-table/bulk-actions';
import { TaskFilters } from '~/components/task-table/filters';
import { TaskGallery } from '~/components/task-table/gallery';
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
  type TaskDisplay,
  type TaskFilter,
  type TaskView,
} from '~/domain/task-filters';
import { isModelColumn, savedColumns, viewWithoutModels } from '~/domain/model-columns';
import { pictureFields } from '~/domain/task-picture';
import { mainField } from '~/domain/task-schema';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { badRequest, forbidden, notFound } from '~/lib/http';
import { projectTitle } from '~/lib/meta';
import { can } from '~/lib/permissions';
import { openBatches } from '~/models/gold.server';
import { openRunFilter } from '~/models/model-runs.server';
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
  type MoveTarget,
} from '~/models/task-bulk.server';
import { makePracticeCopies, planPractice, type PracticePlan } from '~/models/practice-make.server';
import {
  countTasks,
  listTaskAnnotators,
  listTaskBatches,
  resultLabelPaths,
  resultLabels,
  taskFields,
  taskPage,
  taskRows,
  taskWhere,
} from '~/models/task-query.server';
import { taskPictures } from '~/models/task-pictures.server';
import { taskBoard } from '~/models/task-stage.server';
import {
  createTaskView,
  deleteTaskView,
  listTaskViews,
  updateTaskView,
  type ViewRefusal,
} from '~/models/task-views.server';

import type { Route } from './+types/project-tasks';

const PAGE_SIZE = 50;
/** Every card loads a whole picture: fewer than rows, in full lines of two, three and four. */
const GALLERY_PAGE_SIZE = 24;
/** Tasks on top of each column of the board. */
const BOARD_TASKS = 5;

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Tasks');
}

/**
 * Who may open it: whoever may open the tasks one by one (managers and
 * reviewers), and the rows say no more than the task page tells the same
 * people. That a task is gold is among it; the expected answer and the scores
 * are not. Table, board and gallery show the same tasks by the same filters.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireTaskViewer(current, params.projectId);
  const role = current.membership.role;
  const manages = can(role, 'manageProjects');
  const query = new URL(request.url).searchParams;
  const schema = projectSchema(project);
  const pictures = pictureFields(schema);
  const displays: TaskDisplay[] = pictures.length
    ? ['table', 'board', 'gallery']
    : ['table', 'board'];
  // reviewers judge without knowing which model wrote what, and a condition would tell them
  const asked = manages ? readTaskView(query) : viewWithoutModels(project, readTaskView(query));
  // a link or a saved view from before the schema lost its picture
  const view = displays.includes(asked.show) ? asked : { ...asked, show: displays[0] };
  const { show, filter, sort, columns } = view;
  const before = readCursor(sort, query.get('before'));
  const after = before ? null : readCursor(sort, query.get('after'));
  // the numbers behind a model run follow the results; the list has to be as new
  const run = filter.run ? await openRunFilter(project, filter.run) : null;
  const now = new Date();
  const where = taskWhere(project, filter, now);

  // the board has no pages, and counts its columns itself
  const list = show === 'board' ? null : { before, after };
  const pageSize = show === 'gallery' ? GALLERY_PAGE_SIZE : PAGE_SIZE;
  const [page, counted, stages, known, batches, annotators, views] = await Promise.all([
    list ? taskPage(where, sort, list, pageSize) : { ids: [], next: null, previous: null },
    list ? countTasks(where) : null,
    list ? null : taskBoard(project, where, BOARD_TASKS, now),
    taskFields(project),
    listTaskBatches(project.id),
    listTaskAnnotators(project.id),
    listTaskViews(project, current),
  ]);
  const shown = columns.filter((c) => c.startsWith('data.')).map((c) => c.slice(5));
  const onBoard = stages?.columns.flatMap((c) => c.first.map((task) => task.id)) ?? [];
  const [rows, cards, shownPictures] = await Promise.all([
    taskRows(project, page.ids, shown, now),
    taskRows(project, onBoard, [], now),
    show === 'gallery' ? taskPictures(current.user.id, project, page.ids) : null,
  ]);
  const cardOf = new Map(cards.map((row) => [row.id, row]));
  const board: BoardData | null = stages && {
    columns: stages.columns.map(({ stage, count, first }) => ({
      stage,
      count,
      first: first.flatMap(({ id, since }) => {
        const row = cardOf.get(id);
        return row ? [{ row, since }] : [];
      }),
    })),
    unstaged: stages.unstaged,
  };
  return {
    projectId: project.id,
    view,
    views,
    viewId: views.find((v) => v.id === query.get('view'))?.id ?? null,
    displays,
    rows,
    board,
    gallery: shownPictures && {
      pictures: shownPictures,
      // the main field of an image kind is the address of its picture
      captions: !pictures.includes(mainField(schema)),
    },
    now,
    count: counted ?? { count: stages?.count ?? 0, more: false },
    next: page.next ? writeCursor(sort, page.next) : null,
    previous: page.previous ? writeCursor(sort, page.previous) : null,
    first: list === null || (!before && !after),
    // fields the address names are listed too, so applying the form keeps them
    fields: [...new Set([...known, ...shown, ...filter.fields.map((f) => f.field)])].filter(
      (field) => manages || !isModelColumn(savedColumns(project), field),
    ),
    batches,
    annotators,
    run,
    labels: resultLabels(schema),
    labelPaths: resultLabelPaths(schema),
    manages,
    actions: {
      move: manages ? await moveTargets(project.id) : null,
      gold: manages ? await openBatches(project.id) : null,
      practice: manages && project.status !== 'ARCHIVED',
      export: can(role, 'exportLabels')
        ? exportFormatsFor(schema).map(({ name, label, hint }) => ({ name, label, hint }))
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

const practicePlan = ({ ids, ...plan }: PracticePlan) => ({
  ...plan,
  tasks: ids.length,
  target: '',
  from: [],
});

/**
 * POST. `view-*` keeps, changes and deletes saved views, for everyone who may
 * open the page by the rules of `task-views.server.ts`. `plan-*` says what an
 * action on the selected tasks would do; `move`, `gold` and `practice` do it,
 * if it is still what was confirmed. Those need `manageProjects`, and `plan-export`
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
  const moveTo: MoveTarget =
    target === NEW_BATCH ? { name: (form.get('newBatch') ?? '').trim().slice(0, 200) } : target;
  const digest = form.get('digest') ?? '';

  switch (intent) {
    case 'plan-export': {
      const { tasks, leftOut } = await planExport(project, selection);
      return reply({ plan: { tasks, target: '', from: [], leftOut, notes: [], digest: '' } });
    }
    case 'plan-move': {
      const planned = await planMove(project, selection, moveTo);
      if (!planned.ok) return reply({ error: planned.message }, 409);
      return reply({ plan: movePlan(planned.plan) });
    }
    case 'plan-gold': {
      const planned = await planGold(project, selection, target);
      if (!planned.ok) return reply({ error: planned.message }, 409);
      return reply({ plan: goldPlan(planned.plan) });
    }
    case 'plan-practice': {
      const planned = await planPractice(project, selection);
      if (!planned.ok) return reply({ error: planned.message }, 409);
      return reply({ plan: practicePlan(planned.plan) });
    }
    case 'practice': {
      const made = await makePracticeCopies(project, selection, digest, current.user.id);
      if (!made.ok && made.error === 'changed') {
        return reply({ plan: practicePlan(made.plan), changed: true }, 409);
      }
      if (!made.ok) return reply({ error: made.message }, 409);
      const n = made.created;
      return reply({
        done: `Made ${n} practice task${n === 1 ? '' : 's'}. Write why ${n === 1 ? 'its answer is' : 'their answers are'} right under Practice tasks in the settings, and people get ${n === 1 ? 'it' : 'them'}.`,
      });
    }
    case 'move': {
      const moved = await moveTasks(project, selection, moveTo, digest, current.user.id);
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

/** The kinds of tasks without a stage, as far as the filter wants them. */
function neverDone(purpose: TaskFilter['purpose']): TaskFilter['purpose'] {
  const without = purpose.filter((p) => p !== 'regular');
  return without.length ? without : ['gold', 'retired', 'qualification'];
}

export default function ProjectTasks({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, view, viewId, rows, count, next, previous, first, manages } = loaderData;
  const filters = filterParams(view.filter).toString();
  const { board, gallery } = loaderData;
  const selectable = loaderData.actions.move !== null || loaderData.actions.export !== null;
  const nothing = board ? count.count === 0 : rows.length === 0;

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
  const selection = selectable
    ? {
        picked,
        everything,
        max: MAX_PICKED,
        onChange: (ids: ReadonlySet<string>) => {
          setDone(null);
          setPicked(ids);
        },
      }
    : null;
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
        run={loaderData.run}
        labelPaths={loaderData.labelPaths}
        fields={loaderData.fields}
        displays={loaderData.displays}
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
      {board && board.unstaged > 0 && (
        <p className="mb-3 text-sm text-slate-600">
          {`${board.unstaged.toLocaleString('en-US')} gold task${board.unstaged === 1 ? '' : 's'} or test question${board.unstaged === 1 ? ' is' : 's are'} not on the board, since they are never done. `}
          <Link
            to={href({
              show: 'table',
              filter: { ...view.filter, purpose: neverDone(view.filter.purpose) },
            })}
            className="text-indigo-700 hover:underline"
          >
            See them in the table
          </Link>
        </p>
      )}
      {nothing ? (
        <EmptyState
          title={
            !first
              ? 'Nothing left on this page'
              : isFiltered(view.filter)
                ? board?.unstaged
                  ? 'Nothing for the board'
                  : 'No tasks match these filters'
                : board?.unstaged
                  ? 'Nothing for the board yet'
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
          {first && !isFiltered(view.filter) && manages && !board?.unstaged
            ? 'Import a file under Batches, and its rows appear here.'
            : null}
        </EmptyState>
      ) : board ? (
        <TaskBoard
          projectId={projectId}
          board={board}
          now={loaderData.now}
          stageHref={(stage) =>
            href({ show: 'table', filter: { ...view.filter, stages: [stage] } })
          }
        />
      ) : gallery ? (
        <TaskGallery
          projectId={projectId}
          rows={rows}
          pictures={gallery.pictures}
          captions={gallery.captions}
          labels={loaderData.labels}
          selection={selection}
        />
      ) : (
        <TaskTable
          projectId={projectId}
          rows={rows}
          columns={view.columns}
          sort={view.sort}
          sortHref={(sort) => href({ sort })}
          selection={selection}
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
