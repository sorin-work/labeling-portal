import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';

import { useRefreshWhile } from '~/components/dataset-versions';
import { tasksWord, truthNote } from '~/components/model-runs/common';
import { TaskImage, useImageFailed } from '~/components/labeling/task-image';
import { DiffView } from '~/components/review/diff-view';
import { BulkActions } from '~/components/task-table/bulk-actions';
import { PageCheckbox } from '~/components/task-table/page-checkbox';
import { useRowPicks } from '~/components/task-table/use-row-picks';
import { Alert, Badge, EmptyState } from '~/components/ui';
import { diffAnswers } from '~/domain/answer-diff';
import { exportFormatsFor } from '~/domain/export';
import { describeGoldAnswer } from '~/domain/gold';
import { otherRuns, readSlice, sliceWords } from '~/domain/model-run-slices';
import { runParts } from '~/domain/model-runs';
import { taskPreview } from '~/domain/preview';
import {
  filterParams,
  MAX_PICKED,
  readCursor,
  readTaskView,
  writeCursor,
} from '~/domain/task-filters';
import { pictureFields } from '~/domain/task-picture';
import { requireUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { notFound } from '~/lib/http';
import { projectTitle } from '~/lib/meta';
import { can } from '~/lib/permissions';
import { pageData } from '~/models/files.server';
import { openBatches } from '~/models/gold.server';
import {
  answersTo,
  openRuns,
  readyRuns,
  requireRun,
  resultsOf,
  runSchema,
  truthOf,
} from '~/models/model-runs.server';
import { projectSchema, requireProject } from '~/models/projects.server';
import { moveTargets } from '~/models/task-bulk.server';
import { countTasks, taskPage, taskWhere } from '~/models/task-query.server';

import type { Route } from './+types/model-run-tasks';

/** Each comes with its text and both answers. */
const PAGE_SIZE = 20;
const PREVIEW = 600;

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Tasks of a model run');
}

/**
 * The tasks behind one number of a run (`of`, domain/model-run-slices.ts),
 * with the result and the model's answer next to each other. What is done with
 * them goes to the action of the task table, which knows the same slice.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'exportLabels');
  const run = await requireRun(project.id, params.modelRunId);
  const query = new URL(request.url).searchParams;
  const slice = readSlice(query.get('of') ?? '["wrong"]');
  if (!slice || run.state !== 'READY') throw notFound('This run has no such tasks.');

  const others = (await readyRuns(project.id, otherRuns(slice))).filter(({ id }) => id !== run.id);
  const behind = await openRuns(project, [run, ...others]);
  const schema = runSchema(run, project);

  const { filter, sort } = readTaskView(new URLSearchParams());
  const inSlice = { ...filter, run: { run: run.id, slice } };
  const where = taskWhere(project, inSlice, new Date());
  const before = readCursor(sort, query.get('before'));
  const after = before ? null : readCursor(sort, query.get('after'));
  const [page, count] = await Promise.all([
    taskPage(where, sort, { before, after }, PAGE_SIZE),
    countTasks(where),
  ]);

  const [found, results, answers] = await Promise.all([
    prisma.task.findMany({
      where: { id: { in: page.ids }, projectId: project.id },
      select: { id: true, position: true, data: true, batch: { select: { name: true } } },
    }),
    resultsOf(run, page.ids),
    answersTo([run.id, ...others.map((other) => other.id)], page.ids),
  ]);
  const tasks = page.ids.flatMap((id) => found.find((task) => task.id === id) ?? []);
  const shown = await pageData(current.user.id, project, tasks);
  const [picture] = schema.kind === 'image_classification' ? pictureFields(schema) : [];

  const manages = can(current.membership.role, 'manageProjects');
  return {
    projectId: project.id,
    run: { id: run.id, name: run.name },
    truth: truthOf(run),
    behind,
    words: sliceWords(
      slice,
      runParts(schema),
      (id) => others.find((other) => other.id === id)?.name ?? 'a deleted run',
    ),
    /** the filter of the task table that finds the same tasks */
    filter: filterParams(inSlice).toString(),
    of: query.get('of'),
    count,
    rows: tasks.map((task, i) => {
      const data = shown[i];
      const result = results.get(task.id);
      const answer = answers.get(`${task.id}:${run.id}`);
      const diff = result && answer && diffAnswers(schema, data, result.answer, answer.answer);
      return {
        id: task.id,
        number: task.position,
        batch: task.batch.name,
        // the differences of entities are marked in the text itself
        preview:
          picture || (schema.kind === 'ner' && diff?.entries.length)
            ? ''
            : taskPreview(schema, task.data as Record<string, unknown>, PREVIEW),
        picture: picture ? String(data[picture] ?? '') : null,
        people: result?.people ?? 0,
        agreed: result !== undefined && result.people > 1 && result.agreement === 1,
        right: answer?.score === undefined || answer.score === null ? null : answer.score === 1,
        // only entities and boxes are drawn, in the text or the picture
        diff: diff
          ? { ...diff, data: schema.kind === 'ner' || schema.kind === 'bbox' ? data : {} }
          : null,
        // one of the two is missing, or the version that held the result is
        result: result && !answer ? describeGoldAnswer(schema, result.answer) : null,
        model: answer && !result ? describeGoldAnswer(schema, answer.answer) : null,
        others: others.flatMap((other) => {
          const said = answers.get(`${task.id}:${other.id}`);
          if (!said) return [];
          const text = describeGoldAnswer(schema, said.answer);
          return [{ id: other.id, name: other.name, right: said.score === 1, text }];
        }),
      };
    }),
    schema,
    next: page.next ? writeCursor(sort, page.next) : null,
    previous: page.previous ? writeCursor(sort, page.previous) : null,
    first: !before && !after,
    actions: {
      move: manages ? await moveTargets(project.id) : null,
      gold: manages ? await openBatches(project.id) : null,
      practice: manages && project.status !== 'ARCHIVED',
      export: exportFormatsFor(projectSchema(project).kind).map(({ name, label, hint }) => ({
        name,
        label,
        hint,
      })),
    },
  };
}

type Row = Route.ComponentProps['loaderData']['rows'][number];

function Picture({ src }: { src: string }) {
  const image = useImageFailed(src);
  return (
    <TaskImage image={image} alt="" loading="lazy" className="max-h-48 rounded-md bg-slate-50" />
  );
}

function TaskRow({
  projectId,
  row,
  schema,
}: {
  projectId: string;
  row: Row;
  schema: Route.ComponentProps['loaderData']['schema'];
}) {
  return (
    <div className="min-w-0 flex-1 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Link
          to={`/projects/${projectId}/tasks/${row.id}`}
          className="font-medium text-indigo-700 hover:underline"
        >
          Task #{row.number}
        </Link>
        <span className="min-w-0 break-words text-slate-500">{row.batch}</span>
        {row.right !== null && (
          <Badge tone={row.right ? 'emerald' : 'rose'}>{row.right ? 'Right' : 'Wrong'}</Badge>
        )}
        {row.agreed && <Badge>{row.people} people agreed</Badge>}
      </div>
      {row.picture ? (
        <Picture src={row.picture} />
      ) : (
        row.preview && <p className="max-w-3xl break-words text-slate-700">{row.preview}</p>
      )}
      {row.diff && (
        <DiffView
          schema={schema}
          data={row.diff.data}
          diff={{ entries: row.diff.entries, same: row.diff.same }}
          kind="model"
        />
      )}
      {row.result !== null && (
        <p className="break-words">
          <span className="font-semibold">Result:</span> {row.result}
        </p>
      )}
      {row.model !== null && (
        <p className="break-words">
          <span className="font-semibold">The model:</span> {row.model}
        </p>
      )}
      {row.others.map((other) => (
        <p key={other.id} className="break-words">
          <span className="font-semibold">{other.name}</span>, {other.right ? 'right' : 'wrong'}:{' '}
          {other.text}
        </p>
      ))}
    </div>
  );
}

export default function ModelRunTasks({ loaderData }: Route.ComponentProps) {
  const { projectId, run, truth, words, rows, count, filter, of } = loaderData;
  useRefreshWhile(loaderData.behind);
  const base = `/projects/${projectId}/quality/runs/${run.id}`;

  // what is ticked belongs to one slice; from page to page of it, it stays
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [everything, setEverything] = useState(false);
  const [pickedFor, setPickedFor] = useState(filter);
  const [done, setDone] = useState<string | null>(null);
  if (pickedFor !== filter) {
    setPickedFor(filter);
    setPicked(new Set());
    setEverything(false);
    setDone(null);
  }
  const doneRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);
  const clear = () => {
    setPicked(new Set());
    setEverything(false);
  };
  const picks = useRowPicks<HTMLUListElement>(rows, {
    picked,
    everything,
    max: MAX_PICKED,
    onChange: (ids) => {
      setDone(null);
      setPicked(ids);
    },
  });

  const total = `${count.more ? 'more than ' : ''}${tasksWord(count.count)}`;
  const place = (at: Record<string, string>) =>
    `?${new URLSearchParams({ ...(of === null ? {} : { of }), ...at })}`;
  const placeLink = 'rounded-md bg-white px-3 py-1.5 ring-1 ring-slate-300 hover:bg-slate-50';
  return (
    <div className="space-y-4">
      <Link to={base} className="text-sm break-words text-indigo-700 hover:underline">
        ← {run.name}
      </Link>
      <div className="max-w-3xl">
        <h2 className="text-lg font-semibold break-words">Tasks {words}</h2>
        <p className="text-sm text-slate-600">
          {truthNote(truth)} What a model said is for managers: do not pass it on to the people who
          label or review these tasks.
        </p>
      </div>
      {loaderData.behind && (
        <Alert tone="info">
          Many results changed since this run was looked at last. They are being compared again, and
          this list follows.
        </Alert>
      )}
      {done && (
        <div ref={doneRef} tabIndex={-1}>
          <Alert tone="success">{done}</Alert>
        </div>
      )}
      <div className="flex min-h-10 flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        {rows.length > 0 && (
          <PageCheckbox
            state={picks.page.state}
            disabled={everything}
            onChange={picks.page.onChange}
          />
        )}
        <p role="status" className="text-slate-600">
          {total}
        </p>
        {rows.length > 0 && (
          <>
            <BulkActions
              projectId={projectId}
              selection={
                everything
                  ? {
                      kind: 'filter',
                      filter: readTaskView(new URLSearchParams(filter)).filter,
                    }
                  : { kind: 'picked', ids: [...picked] }
              }
              total={total}
              filtered
              targets={loaderData.actions}
              onEverything={() => {
                setDone(null);
                setEverything(true);
              }}
              onClear={clear}
              onDone={(message) => {
                clear();
                setDone(message);
              }}
            />
            <Link
              to={`/projects/${projectId}/tasks?${filter}`}
              className="text-indigo-700 hover:underline"
            >
              Open in the task table
            </Link>
          </>
        )}
      </div>
      {rows.length === 0 ? (
        <EmptyState
          title={loaderData.first ? 'No tasks' : 'Nothing left on this page'}
          action={
            loaderData.first ? undefined : (
              <Link to={place({})} className="text-sm text-indigo-700 hover:underline">
                Go to the first page
              </Link>
            )
          }
        >
          {loaderData.first ? 'The results may have changed since you followed the link.' : null}
        </EmptyState>
      ) : (
        <ul
          ref={picks.list}
          onKeyDown={picks.onKeyDown}
          className="divide-y divide-slate-100 rounded-lg bg-white text-sm shadow-sm ring-1 ring-slate-200"
        >
          {rows.map((row, i) => (
            <li key={row.id} className="flex items-start gap-3 px-4 py-4">
              <input
                type="checkbox"
                className="mt-1"
                checked={picks.isPicked(row.id)}
                disabled={everything}
                onChange={picks.onRow(i)}
                aria-label={`Select task ${row.number}`}
              />
              <TaskRow projectId={projectId} row={row} schema={loaderData.schema} />
            </li>
          ))}
        </ul>
      )}
      {(loaderData.previous || loaderData.next || !loaderData.first) && (
        <nav className="flex justify-end gap-2 text-sm" aria-label="Pages of tasks">
          {!loaderData.first && (
            <Link to={place({})} className={placeLink}>
              First
            </Link>
          )}
          {loaderData.previous && (
            <Link to={place({ before: loaderData.previous })} className={placeLink}>
              Previous
            </Link>
          )}
          {loaderData.next && (
            <Link to={place({ after: loaderData.next })} className={placeLink}>
              Next
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}
