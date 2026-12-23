import { Link, useSearchParams } from 'react-router';

import { CompareForm, formatCount, tasksWord } from '~/components/dataset-versions';
import { Pagination } from '~/components/pagination';
import { Card, cx } from '~/components/ui';
import {
  answersSideBySide,
  CHANGE_LABELS,
  DATASET_CHANGES,
  detailChanges,
  readChange,
  type DatasetChange,
  type SideBySide,
} from '~/domain/dataset-versions';
import { labelsOfBoth } from '~/domain/label-tree';
import { taskPreview } from '~/domain/preview';
import { describeSchemaChange } from '~/domain/schema-diff';
import { isClassification } from '~/domain/task-schema';
import { requireUser } from '~/lib/auth.server';
import { formatDateTime } from '~/lib/format';
import { badRequest } from '~/lib/http';
import { projectTitle } from '~/lib/meta';
import { paginate, readPage } from '~/lib/pagination';
import {
  comparableVersions,
  countDifferences,
  listDifferences,
  requireVersion,
} from '~/models/dataset-versions.server';
import { projectSchema, requireProject } from '~/models/projects.server';

import type { Route } from './+types/dataset-compare';

const PAGE_SIZE = 25;
/** More lines of one task than this are counted, not listed: an image can have hundreds of boxes. */
const MAX_LINES = 40;

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Compare versions');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'exportLabels');
  const url = new URL(request.url);
  const [from, to] = await Promise.all(
    ['from', 'to'].map((name) =>
      requireVersion(project.id, url.searchParams.get(name) ?? undefined),
    ),
  );
  for (const version of [from, to]) {
    if (version.state !== 'READY') throw badRequest(`Version ${version.number} is not ready.`);
  }
  const [counts, comparable] = await Promise.all([
    countDifferences(from, to),
    comparableVersions(project.id),
  ]);
  const show: DatasetChange =
    readChange(url.searchParams.get('show')) ??
    DATASET_CHANGES.find((change) => counts.changes[change] > 0) ??
    'changed';
  const page = paginate(counts.changes[show], readPage(url), PAGE_SIZE);
  const rows = page.total > 0 ? await listDifferences(from, to, show, page) : [];
  // a label can be gone from the newer schema, but what is there is named by it
  const [newer, older] = [from, to]
    .sort((a, b) => b.number - a.number)
    .map((version) => projectSchema(version));
  const schema =
    isClassification(newer) && isClassification(older)
      ? { ...newer, labels: labelsOfBoth(newer.labels, older.labels) }
      : newer;
  const about = (version: typeof from) => ({
    number: version.number,
    name: version.name,
    takenAt: version.takenAt,
    total: version.total,
    filter: version.filter,
  });
  return {
    projectId: project.id,
    from: about(from),
    to: about(to),
    counts,
    show,
    page,
    comparable,
    schemaChanges: describeSchemaChange([from.schema, to.schema]),
    rows: rows.map((row) => {
      const lines = row.data
        ? answersSideBySide(schema, row.data, row.before?.label ?? null, row.after?.label ?? null)
        : [];
      return {
        taskId: row.taskId,
        position: row.position,
        externalId: row.externalId,
        preview: row.data && taskPreview(schema, row.data, 120),
        lines: lines.slice(0, MAX_LINES),
        more: Math.max(0, lines.length - MAX_LINES),
        labelled: { from: row.before?.label != null, to: row.after?.label != null },
        details:
          show === 'details' && row.before && row.after
            ? detailChanges(row.before.facts, row.after.facts)
            : [],
      };
    }),
  };
}

const EMPTY: Record<DatasetChange, string> = {
  changed: 'No task has another label.',
  added: 'No task was added.',
  gone: 'No task is gone.',
  details: 'No task has the same label with other details.',
};

const HINTS: Record<DatasetChange, string> = {
  changed: 'The label is the consensus, or the only accepted answer.',
  added: 'In the second version and not in the first.',
  gone: 'In the first version and not in the second.',
  details:
    'The label is the same. The answers of single annotators, the agreement, a review or the batch are not.',
};

/** One side of a line. A sign says what the colour says, and a word says it aloud. */
function Side({ text, line, side }: { text: string; line: SideBySide; side: 'before' | 'after' }) {
  if (!text) return <span className="text-slate-500">–</span>;
  return (
    <span className={cx('break-words whitespace-pre-wrap', !line.same && 'font-medium')}>
      {!line.same && (
        <span
          aria-hidden
          className={cx('mr-1 font-mono', side === 'before' ? 'text-rose-700' : 'text-emerald-700')}
        >
          {side === 'before' ? '−' : '+'}
        </span>
      )}
      {text}
    </span>
  );
}

export default function DatasetCompare({ loaderData }: Route.ComponentProps) {
  const { projectId, from, to, counts, show, page, rows, schemaChanges, comparable } = loaderData;
  const [params] = useSearchParams();
  const hrefFor = (change: DatasetChange) => {
    const next = new URLSearchParams(params);
    next.set('show', change);
    next.delete('page');
    return `?${next}`;
  };
  const swapped = new URLSearchParams({ from: String(to.number), to: String(from.number) });
  const versions = [from, to];
  return (
    <div className="space-y-4">
      <Link
        to={`/projects/${projectId}/export`}
        className="text-sm text-indigo-700 hover:underline"
      >
        ← Export
      </Link>
      <h2 className="text-lg font-semibold">
        From version {from.number} to version {to.number}
      </h2>
      <Card className="space-y-4">
        <CompareForm
          projectId={projectId}
          versions={comparable}
          from={from.number}
          to={to.number}
        />
        <ul className="space-y-1 text-sm">
          {versions.map((version, i) => (
            <li key={i} className="break-words">
              <Link
                to={`/projects/${projectId}/export/versions/${version.number}`}
                className="font-medium text-indigo-700 hover:underline"
              >
                Version {version.number}: {version.name}
              </Link>
              , {tasksWord(version.total)}
              {version.takenAt && `, as of ${formatDateTime(version.takenAt)}`}
              {version.filter && `. ${version.filter}`}
            </li>
          ))}
        </ul>
        {from.filter !== to.filter && (
          <p className="text-sm text-slate-600">
            The two were made with different filters, so a task can be added or gone because of the
            filter alone.
          </p>
        )}
        {from.number > to.number && (
          <p className="text-sm text-slate-600">
            This goes from the newer version to the older one.{' '}
            <Link to={`?${swapped}`} className="text-indigo-700 underline">
              Turn it round
            </Link>
          </p>
        )}
        {schemaChanges.length > 0 && (
          <div className="text-sm">
            <h3 className="font-medium">The schema changed</h3>
            <ul className="list-disc pl-5 break-words">
              {schemaChanges.map((change) => (
                <li key={change}>{change}</li>
              ))}
            </ul>
          </div>
        )}
      </Card>
      <nav aria-label="What changed" className="flex flex-wrap gap-2 text-sm">
        {DATASET_CHANGES.map((change) => (
          <Link
            key={change}
            to={hrefFor(change)}
            aria-current={change === show ? 'page' : undefined}
            className={cx(
              'rounded-md px-3 py-1.5 ring-1',
              change === show
                ? 'bg-indigo-50 font-medium text-indigo-800 ring-indigo-300'
                : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50',
            )}
          >
            {CHANGE_LABELS[change]} ({formatCount(counts.changes[change])})
          </Link>
        ))}
      </nav>
      <p className="text-sm text-slate-600">
        {tasksWord(counts.same)} {counts.same === 1 ? 'is' : 'are'} the same in both.
        {counts.gaps > 0 &&
          ` ${tasksWord(counts.gaps)} in both ${counts.gaps === 1 ? 'was' : 'were'} deleted since and cannot be compared.`}{' '}
        {HINTS[show]}
      </p>
      {rows.length === 0 ? (
        <p className="rounded-lg border-2 border-dashed border-slate-200 px-4 py-8 text-center text-sm text-slate-600">
          {EMPTY[show]}
        </p>
      ) : (
        <ol className="space-y-3">
          {rows.map((row) => (
            <li
              key={row.taskId}
              className="rounded-lg bg-white p-4 text-sm shadow-sm ring-1 ring-slate-200"
            >
              {row.preview === null ? (
                <p className="text-slate-600">
                  <span className="font-medium">Task #{row.position}</span> was deleted since, with
                  its answers.
                </p>
              ) : (
                <>
                  <p className="break-words">
                    <Link
                      to={`/projects/${projectId}/tasks/${row.taskId}`}
                      className="font-medium text-indigo-700 hover:underline"
                    >
                      Task #{row.position}
                    </Link>
                    {row.externalId && <span className="text-slate-500"> {row.externalId}</span>}{' '}
                    {row.preview}
                  </p>
                  {row.details.length > 0 && (
                    <ul className="mt-2 list-disc pl-5 break-words text-slate-700">
                      {row.details.map((detail) => (
                        <li key={detail}>{detail}</li>
                      ))}
                    </ul>
                  )}
                  <table className="mt-2 w-full table-fixed">
                    <caption className="sr-only">Task #{row.position} in both versions</caption>
                    <thead className="text-left text-xs text-slate-500">
                      <tr>
                        <th scope="col" className="py-1 pr-3 font-medium">
                          Version {from.number}
                        </th>
                        <th scope="col" className="py-1 font-medium">
                          Version {to.number}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 align-top">
                      {row.lines.map((line, i) => (
                        <tr key={i}>
                          <td className="py-1 pr-3">
                            {line.what && line.before && (
                              <span className="block break-words text-slate-600">{line.what}</span>
                            )}
                            <Side text={line.before} line={line} side="before" />
                          </td>
                          <td className="py-1">
                            {line.what && line.after && (
                              <span className="block break-words text-slate-600">{line.what}</span>
                            )}
                            <Side text={line.after} line={line} side="after" />
                          </td>
                        </tr>
                      ))}
                      {row.lines.length === 0 && (
                        <tr>
                          {[row.labelled.from, row.labelled.to].map((labelled, i) => (
                            <td key={i} className="py-1 pr-3 text-slate-600">
                              {labelled
                                ? 'Nothing marked'
                                : show === (i === 0 ? 'added' : 'gone')
                                  ? 'Not in it'
                                  : 'No single label'}
                            </td>
                          ))}
                        </tr>
                      )}
                    </tbody>
                  </table>
                  {row.more > 0 && (
                    <p className="mt-1 text-slate-600">and {formatCount(row.more)} more lines</p>
                  )}
                </>
              )}
            </li>
          ))}
        </ol>
      )}
      <Pagination info={page} />
    </div>
  );
}
