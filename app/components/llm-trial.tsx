import { Link } from 'react-router';

import {
  compareWithReviewers,
  llmModelName,
  verdictSummary,
  type RuleVerdict,
} from '~/domain/llm-check';
import { formatDateTime } from '~/lib/format';

import { VerdictList } from './llm-check-panel';
import { Badge, Card } from './ui';

type Row = {
  id: string;
  taskId: string;
  position: number;
  preview: string;
  answer: string | null;
  reviewer: 'APPROVE' | 'SEND_BACK' | 'FIX';
  feedback: string;
  check: {
    state: 'NONE' | 'WAITING' | 'DONE' | 'NOT_CHECKED';
    note: string | null;
    verdicts: RuleVerdict[];
  };
};

const REVIEWER = {
  APPROVE: { label: 'Approved', tone: 'emerald' },
  SEND_BACK: { label: 'Sent back', tone: 'amber' },
  FIX: { label: 'Corrected', tone: 'sky' },
} as const;

/** The last try: what the model says beside what the reviewer decided. */
export function LlmTrialResults({
  projectId,
  trial,
}: {
  projectId: string;
  trial: {
    createdAt: Date | string;
    model: string;
    rules: string[];
    running: boolean;
    rows: Row[];
  };
}) {
  const left = trial.rows.filter((row) => row.check.state === 'WAITING').length;
  const counts = compareWithReviewers(
    trial.rows.map((row) => ({
      reviewer: row.reviewer,
      verdicts: row.check.state === 'DONE' ? row.check.verdicts : null,
    })),
  );
  const wrong = counts.caught + counts.missed;
  const right = counts.falseAlarms + counts.quiet;
  return (
    <Card>
      <section aria-labelledby="llm-trial" className="space-y-3">
        <h2 id="llm-trial" className="text-lg font-semibold">
          The last try
        </h2>
        <p className="text-sm text-slate-600">
          {formatDateTime(trial.createdAt)}, {llmModelName(trial.model)}, {trial.rules.length} rule
          {trial.rules.length === 1 ? '' : 's'} over {trial.rows.length} reviewed submission
          {trial.rows.length === 1 ? '' : 's'}.
        </p>
        <p className="text-sm font-medium text-slate-800" role="status">
          {trial.running
            ? `Running: ${trial.rows.length - left} of ${trial.rows.length} done.`
            : counts.checked === 0
              ? 'No submission could be checked. The reasons are below.'
              : `A rule failed on ${counts.caught} of ${wrong} submission${wrong === 1 ? '' : 's'} the reviewers sent back or corrected, and on ${counts.falseAlarms} of ${right} they approved.`}
        </p>
        <ul className="divide-y divide-slate-100">
          {trial.rows.map((row) => {
            const decision = REVIEWER[row.reviewer];
            return (
              <li key={row.id} className="grid gap-3 py-3 md:grid-cols-2">
                <div className="min-w-0 space-y-1 text-sm">
                  <Link
                    to={`/projects/${projectId}/tasks/${row.taskId}`}
                    className="font-medium break-words text-indigo-700 hover:underline"
                  >
                    #{row.position} {row.preview}
                  </Link>
                  {row.answer && (
                    <p className="line-clamp-3 break-words text-slate-600">Answer: {row.answer}</p>
                  )}
                  <p className="break-words text-slate-600">
                    Reviewer: <Badge tone={decision.tone}>{decision.label}</Badge>{' '}
                    {row.feedback && `“${row.feedback}”`}
                  </p>
                </div>
                <div className="min-w-0 space-y-2 text-sm">
                  {row.check.state === 'DONE' ? (
                    <>
                      <p className="font-medium text-slate-800">
                        {verdictSummary(row.check.verdicts)}
                      </p>
                      <VerdictList verdicts={row.check.verdicts} />
                    </>
                  ) : row.check.state === 'WAITING' ? (
                    <p className="text-slate-600">Waiting for the service…</p>
                  ) : (
                    <p className="text-slate-600">Not checked. {row.check.note}</p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    </Card>
  );
}
