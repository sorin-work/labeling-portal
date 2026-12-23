import { useEffect, useRef } from 'react';
import { Link } from 'react-router';

import { describeDuplicates, duplicatesIn, type DuplicateReport } from '~/domain/duplicates';

import { Alert, Button } from './ui';

const n = (count: number) => count.toLocaleString('en');
const rows = (count: number) => (count === 1 ? '1 row' : `${n(count)} rows`);

/**
 * What the import page asks when rows of the file are there already. It takes
 * the place of the Import button, inside the same form: the browser still has
 * the file, so the answer sends it again. The heading gets the focus, which
 * also has it read out, because the button that was pressed is gone.
 */
export function DuplicateQuestion({
  report,
  projectId,
  busy,
  again = 'is labeled and paid again',
  onStop,
}: {
  report: DuplicateReport;
  projectId: string;
  busy: boolean;
  /** what happens to a row that is taken in a second time */
  again?: string;
  onStop: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), [report]);
  const found = duplicatesIn(report);
  const left = report.rows - found;
  return (
    <section
      aria-labelledby="duplicates-title"
      className="rounded-lg bg-amber-50 p-4 text-sm text-slate-800 ring-1 ring-amber-300"
    >
      <h2
        id="duplicates-title"
        ref={heading}
        tabIndex={-1}
        className="text-base font-semibold focus:outline-none"
      >
        {found === report.rows
          ? found === 1
            ? 'The row of this file is there already'
            : `All ${n(found)} rows of this file are there already`
          : `${n(found)} of ${rows(report.rows)} ${found === 1 ? 'is' : 'are'} there already`}
      </h2>
      <p className="mt-1">
        {describeDuplicates(report)} Nothing has been imported yet. What is taken in again {again}.
      </p>
      {!report.complete && (
        <p className="mt-2 font-medium">
          Only a part of the project could be compared so far, so there can be more of them.
        </p>
      )}
      <Examples report={report} projectId={projectId} />
      <div className="mt-4 flex flex-wrap gap-2">
        {left > 0 && (
          <Button type="submit" name="duplicates" value="skip" disabled={busy}>
            Leave them out, import {rows(left)}
          </Button>
        )}
        <Button type="submit" name="duplicates" value="import" variant="secondary" disabled={busy}>
          Take them in, import {report.rows === 1 ? 'the row' : `all ${rows(report.rows)}`}
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={() => {
            onStop();
            // the button goes away with the question
            document.getElementById('file')?.focus();
          }}
        >
          Stop, import nothing
        </Button>
      </div>
      <p role="status" className={busy ? 'mt-2' : 'sr-only'}>
        {busy ? 'Importing…' : ''}
      </p>
    </section>
  );
}

function Examples({ report, projectId }: { report: DuplicateReport; projectId: string }) {
  const { examples, unit } = report;
  const more = duplicatesIn(report) - examples.length;
  return (
    <ul className="mt-3 space-y-2">
      {examples.map((example) => (
        <li key={example.line} className="border-l-2 border-amber-300 pl-3">
          <span className="block text-xs text-slate-600">
            <span className="capitalize">{unit}</span> {example.line}:{' '}
            {'task' in example ? (
              <>
                in the project as{' '}
                <Link
                  to={`/projects/${projectId}/tasks/${example.task.id}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-indigo-700 underline"
                >
                  task #{example.task.position}
                  <span className="sr-only"> (opens in a new tab)</span>
                </Link>
                , batch “{example.task.batch}”
              </>
            ) : (
              <>
                the same as {unit} {example.sameAsLine}
              </>
            )}
          </span>
          <span className="block break-words">{example.preview}</span>
        </li>
      ))}
      {more > 0 && <li className="pl-3 text-slate-600">and {n(more)} more</li>}
    </ul>
  );
}

/** Shown until every task from before the comparison can be compared. */
export function PartlyCompared({ done, tasks }: { done: number; tasks: number }) {
  return (
    <Alert tone="info">
      Rows that are in the project already are only noticed in a part of it for now: {n(done)} of{' '}
      {n(tasks)} tasks can be compared. The rest is being prepared in the background. Load the page
      again to see how far it is.
    </Alert>
  );
}
