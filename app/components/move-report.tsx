import {
  plural,
  toolName,
  type LineUnit,
  type Loss,
  type MoveProblem,
  type MoveReport,
} from '~/domain/moving/common';

const LOSSES: Record<Loss, string> = {
  left_out: 'not taken in',
  no_answer: 'without its answer',
  part: 'in part',
};

const BECAME: Record<MoveReport['as'], string> = {
  done: 'The answers from there count as results, and not for pay, speed or anybody’s scores.',
  review: 'An answer from there becomes a result once a reviewer has settled the task.',
  suggestion: 'The answers from there are suggestions.',
  gold: 'The answers from there are the expected answers of gold tasks.',
};

/** Every line that did not come over whole, with what happened to it and why. */
export function MoveProblems({
  problems,
  more,
  unit,
}: {
  problems: MoveProblem[];
  more: number;
  unit: LineUnit;
}) {
  return (
    <ul className="max-h-72 space-y-1 overflow-y-auto text-xs" tabIndex={0} aria-label="Problems">
      {problems.map((problem, i) => (
        <li key={i} className="break-words">
          <span className="font-mono text-slate-500">
            {problem.where ?? (problem.line > 0 ? `${unit} ${problem.line}` : 'the file')}
          </span>{' '}
          <span className="text-slate-600">({LOSSES[problem.loss]}):</span> {problem.message}
        </li>
      ))}
      {more > 0 && <li className="text-slate-500">and {more.toLocaleString('en')} more</li>}
    </ul>
  );
}

/** On the page of a batch: where its work was done, and what did not come over. */
export function MovedFrom({ tool, report }: { tool: string; report: MoveReport | null }) {
  const problems = report ? report.problems.length + report.more : 0;
  return (
    <div className="mb-4 text-sm text-slate-600">
      <p>
        Moved over from {toolName(tool)}
        {report &&
          `: ${plural(report.answered, 'task')} with an answer from there${report.open > 0 ? `, ${report.open.toLocaleString('en')} without one` : ''}`}
        .{report && ` ${BECAME[report.as]}`}
      </p>
      {report && problems > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-indigo-700">
            What did not come over ({problems.toLocaleString('en')})
          </summary>
          <div className="mt-2 rounded-md bg-white p-3 ring-1 ring-slate-200">
            <MoveProblems problems={report.problems} more={report.more} unit={report.unit} />
          </div>
        </details>
      )}
    </div>
  );
}
