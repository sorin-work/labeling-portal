import { data, Link } from 'react-router';

import { useRefreshWhile } from '~/components/dataset-versions';
import {
  cellClass,
  CountLink,
  formatCount,
  rangeText,
  tableClass,
  tasksWord,
  truthName,
} from '~/components/model-runs/common';
import { Alert, cx, EmptyState } from '~/components/ui';
import { MAX_COMPARED, shareText, type PartResult } from '~/domain/model-runs';
import { requireUser } from '~/lib/auth.server';
import { projectTitle } from '~/lib/meta';
import { compareRuns, openRuns, readyRuns } from '~/models/model-runs.server';
import { projectSchema, requireProject } from '~/models/projects.server';

import type { Route } from './+types/model-run-compare';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Model runs side by side');
}

/** `?run=` two to four times, the ids of runs of this project. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'exportLabels');
  const asked = [...new Set(new URL(request.url).searchParams.getAll('run'))].slice(
    0,
    MAX_COMPARED,
  );
  const runs = await readyRuns(project.id, asked);
  if (runs.length < 2) {
    return data({ projectId: project.id, behind: false, compared: null }, { status: 400 });
  }
  const behind = await openRuns(project, runs);
  return data({
    projectId: project.id,
    behind,
    compared: await compareRuns(runs, projectSchema(project)),
  });
}

type Compared = NonNullable<Route.ComponentProps['loaderData']['compared']>;

const headClass = 'max-w-56 min-w-24 px-3 py-2 text-right font-medium break-words';
const rowHead = 'max-w-60 min-w-28 px-3 py-2 text-left font-medium break-words';

function Heads({ first, compared }: { first: string; compared: Compared }) {
  return (
    <thead className="bg-slate-50 text-slate-600">
      <tr>
        <th scope="col" className="px-3 py-2 text-left font-medium">
          {first}
        </th>
        {compared.runs.map((run) => (
          <th key={run.id} scope="col" className={headClass}>
            {run.name}
          </th>
        ))}
      </tr>
    </thead>
  );
}

/** The best of a row stands out by its weight and a word for those who do not see it. */
function Shares({ values }: { values: Array<number | null> }) {
  const known = values.flatMap((value) => value ?? []);
  const best = Math.max(...known);
  const differ = new Set(known).size > 1;
  return values.map((value, i) => (
    <td key={i} className={cx(cellClass, differ && value === best && 'font-semibold')}>
      {shareText(value)}
      {differ && value === best && <span className="sr-only"> (best)</span>}
    </td>
  ));
}

const EMPTY = { found: 0, missed: 0, extra: 0, f1: null };

/** The same part of every run: F1 per label, or the share that is the same. */
function PartComparison({ compared, index }: { compared: Compared; index: number }) {
  const parts: PartResult[] = compared.runs.map((run) => run.parts[index]);
  const { part } = parts[0];
  const values = part.values.filter(({ value }) =>
    parts.some((result) => result.labels.some((label) => label.value === value)),
  );
  // a value that only another run has, because it left the schema since
  const more = parts.flatMap((result) =>
    result.part.values.filter((v) => !part.values.some((known) => known.value === v.value)),
  );
  const rows = [
    ...values,
    ...more.filter((v, i) => more.findIndex((o) => o.value === v.value) === i),
  ];
  const byLabel = part.type !== 'rating' && part.type !== 'value';
  const whole = part.type === 'many' || part.type === 'spans' || part.type === 'boxes';
  return (
    <div className={tableClass}>
      <table className="w-full">
        <caption className="px-3 py-2 text-left font-medium">{part.title}</caption>
        <Heads first={byLabel ? 'F1 by label' : 'Measure'} compared={compared} />
        <tbody className="divide-y divide-slate-100">
          <tr>
            <th scope="row" className={rowHead}>
              {whole ? 'All labels' : 'The same as the result'}
            </th>
            <Shares values={parts.map((result) => (whole ? result.f1 : result.recall))} />
          </tr>
          {part.type === 'rating' && (
            <tr>
              <th scope="row" className={rowHead}>
                At most one step away
              </th>
              <Shares values={parts.map((result) => result.withinOne)} />
            </tr>
          )}
          {byLabel &&
            rows.map(({ value, label }) => (
              <tr key={value}>
                <th scope="row" className={cx(rowHead, 'font-normal')}>
                  {label}
                </th>
                <Shares
                  values={parts.map(
                    (result) => (result.labels.find((l) => l.value === value) ?? EMPTY).f1,
                  )}
                />
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}

export default function ModelRunCompare({ loaderData }: Route.ComponentProps) {
  const { projectId, compared, behind } = loaderData;
  useRefreshWhile(behind);
  const list = `/projects/${projectId}/quality/runs`;
  const back = (
    <Link to={list} className="text-sm text-indigo-700 hover:underline">
      ← Model runs
    </Link>
  );
  if (!compared) {
    return (
      <div className="space-y-4">
        {back}
        <EmptyState title="Choose the runs first">
          Tick two to {MAX_COMPARED} runs that are ready in the list. One that was deleted or is
          still being read cannot be compared.
        </EmptyState>
      </div>
    );
  }
  const { runs, tasks, differing, beats, allRight, allWrong } = compared;
  const ids = runs.map((run) => run.id);
  const base = (id: string) => `${list}/${id}`;
  return (
    <div className="space-y-6">
      {back}
      <div className="max-w-3xl space-y-1">
        <h2 className="text-lg font-semibold">Model runs side by side</h2>
        <p className="text-sm text-slate-600">
          Compared on the <strong className="font-semibold">{tasksWord(tasks)}</strong> that{' '}
          {runs.length === 2 ? 'both' : 'all of them'} have an answer to. On its own page a run
          counts all of its tasks, so its numbers there can be others.
        </p>
        {differing > 0 && (
          <p className="text-sm text-slate-600">
            {tasksWord(differing)} more {differing === 1 ? 'is' : 'are'} left out: the runs met
            different results for {differing === 1 ? 'it' : 'them'}, because they are compared with
            different things.
          </p>
        )}
      </div>
      {behind && (
        <Alert tone="info">
          Many results changed since these runs were looked at last. They are being compared again,
          and the numbers follow.
        </Alert>
      )}
      {tasks === 0 ? (
        <EmptyState title="No task in common">
          There is no task that every one of these runs answered and that has a result.
        </EmptyState>
      ) : (
        <>
          <div className={tableClass}>
            <table className="w-full">
              <caption className="sr-only">Tasks right, by run</caption>
              <Heads first="All tasks" compared={compared} />
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <th scope="row" className={rowHead}>
                    Tasks right
                  </th>
                  <Shares values={runs.map((run) => run.right / tasks)} />
                </tr>
                <tr>
                  <th scope="row" className={rowHead}>
                    Range at 95% confidence
                  </th>
                  {runs.map((run) => (
                    <td key={run.id} className={cellClass}>
                      {rangeText(run.right, tasks)}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row" className={rowHead}>
                    Mean score, as for gold
                  </th>
                  <Shares values={runs.map((run) => run.score)} />
                </tr>
                <tr>
                  <th scope="row" className={rowHead}>
                    Compared on its own page
                  </th>
                  {runs.map((run) => (
                    <td key={run.id} className={cellClass}>
                      <Link to={base(run.id)} className="text-indigo-700 underline">
                        {tasksWord(run.judged)}
                      </Link>
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row" className={rowHead}>
                    With
                  </th>
                  {runs.map((run) => (
                    <td key={run.id} className="max-w-56 px-3 py-2 text-right break-words">
                      {truthName(run.truth)}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          <section aria-labelledby="differences" className="space-y-3">
            <h3 id="differences" className="font-semibold">
              Where they differ
            </h3>
            <div className={tableClass}>
              <table className="w-full">
                <caption className="px-3 py-2 text-left text-slate-600">
                  Tasks that the run of the line got right and the run of the column got wrong
                </caption>
                <Heads first="Right" compared={compared} />
                <tbody className="divide-y divide-slate-100">
                  {runs.map((run, i) => (
                    <tr key={run.id}>
                      <th scope="row" className={rowHead}>
                        {run.name}
                      </th>
                      {runs.map((other, j) => (
                        <td key={other.id} className={cellClass}>
                          {i === j ? (
                            <span className="text-slate-500">–</span>
                          ) : (
                            <CountLink
                              n={beats[i][j]}
                              base={base(run.id)}
                              slice={{ of: 'than', other: other.id, among: ids }}
                              label={`right by ${run.name} and wrong by ${other.name}`}
                            />
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-sm text-slate-600">
              {runs.length === 2 ? 'Both' : 'All of them'} got{' '}
              <CountLink
                n={allRight}
                base={base(ids[0])}
                slice={{ of: 'all', right: true, among: ids }}
                label="tasks every run got right"
              />{' '}
              right, and none of them{' '}
              <CountLink
                n={allWrong}
                base={base(ids[0])}
                slice={{ of: 'all', right: false, among: ids }}
                label="tasks every run got wrong"
              />
              {allWrong > 0 && ', which are worth a look: the task is hard, or its result is wrong'}
              .
            </p>
          </section>
          <section aria-labelledby="by-part" className="space-y-4">
            <h3 id="by-part" className="font-semibold">
              Part by part, on the same {formatCount(tasks)} tasks
            </h3>
            {runs[0].parts.map((part, i) => (
              <PartComparison key={part.part.key} compared={compared} index={i} />
            ))}
          </section>
        </>
      )}
    </div>
  );
}
