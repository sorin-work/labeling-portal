import { Link } from 'react-router';

import {
  llmModelName,
  VERDICT_LABELS,
  verdictSummary,
  type RuleVerdict,
  type Verdict,
} from '~/domain/llm-check';
import { formatRelative } from '~/lib/format';

import { Badge, Card, cx } from './ui';

const TONES: Record<Verdict, 'emerald' | 'rose' | 'amber'> = {
  pass: 'emerald',
  fail: 'rose',
  unclear: 'amber',
};
const ORDER: Verdict[] = ['fail', 'unclear', 'pass'];

/** Each rule with its verdict and reason, the failed ones first. */
export function VerdictList({ verdicts }: { verdicts: readonly RuleVerdict[] }) {
  const sorted = [...verdicts].sort((a, b) => ORDER.indexOf(a.verdict) - ORDER.indexOf(b.verdict));
  return (
    <ul className="space-y-2 text-sm">
      {sorted.map((v) => (
        <li key={v.rule} className="min-w-0 break-words">
          <Badge tone={TONES[v.verdict]}>{VERDICT_LABELS[v.verdict]}</Badge>{' '}
          <span className="font-medium text-slate-800">{v.rule}</span>
          <p className="mt-0.5 text-slate-600">{v.reason}</p>
        </li>
      ))}
    </ul>
  );
}

type Check = {
  state: 'NONE' | 'WAITING' | 'DONE' | 'NOT_CHECKED';
  note: string | null;
  verdicts: RuleVerdict[];
  model: string | null;
  finishedAt: Date | string | null;
};

/**
 * What the language model check says about one submission, on the review page
 * and the task page. Nothing when the project has no check. An answer that
 * was not checked says so and why: silence would read as a pass.
 */
export function LlmCheckPanel({
  check,
  inCard = false,
}: {
  check: Check | null;
  /** already inside a card: a divider instead of a frame of its own */
  inCard?: boolean;
}) {
  if (!check) return null;
  const body = (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold text-slate-800">
        Language model check
        {check.state === 'DONE' && (
          <span className="font-normal text-slate-600">: {verdictSummary(check.verdicts)}</span>
        )}
      </h3>
      {check.state === 'NONE' && (
        <p className="text-sm text-slate-600">
          Not checked: this answer was not in the share that is checked, or was handed in before the
          check was switched on.
        </p>
      )}
      {check.state === 'WAITING' && (
        <p className="text-sm text-slate-600">
          The check of this answer is not done yet. You do not have to wait for it.
        </p>
      )}
      {check.state === 'NOT_CHECKED' && (
        <p className="text-sm text-slate-600">Not checked. {check.note}</p>
      )}
      {check.state === 'DONE' && (
        <>
          <VerdictList verdicts={check.verdicts} />
          <p className="text-xs text-slate-500">
            Written by a language model ({llmModelName(check.model ?? '')})
            {check.finishedAt && `, ${formatRelative(check.finishedAt)}`}, about the answer as the
            annotator handed it in. It can be wrong, and it decides nothing.
          </p>
        </>
      )}
    </div>
  );
  return inCard ? (
    <div className={cx('mt-3 border-t border-slate-100 pt-3')}>{body}</div>
  ) : (
    <Card>{body}</Card>
  );
}

/** Accepted work nobody looked at that failed a rule, under the review queue. */
export function FlaggedByCheck({
  flagged,
}: {
  flagged: {
    total: number;
    items: Array<{
      id: string;
      annotator: string;
      position: number;
      externalId: string | null;
      failed: string[];
    }>;
  };
}) {
  if (flagged.total === 0) return null;
  const more = flagged.total - flagged.items.length;
  return (
    <Card>
      <section aria-labelledby="flagged-by-check" className="space-y-3">
        <h2 id="flagged-by-check" className="text-sm font-semibold text-slate-800">
          Accepted unseen, failed the rule check ({flagged.total})
        </h2>
        <p className="text-sm text-slate-600">
          No reviewer saw this work, and a language model says a rule does not hold. It stays
          accepted and its pay does not change. A spot check records what you think of it and takes
          it off this list.
        </p>
        <ul className="divide-y divide-slate-100 text-sm">
          {flagged.items.map((item) => (
            <li key={item.id} className="py-2 break-words">
              <Link
                to={`/review/${item.id}`}
                className="font-medium text-indigo-700 hover:underline"
              >
                Spot check task #{item.position}
              </Link>
              <span className="text-slate-500">
                {' '}
                by {item.annotator}
                {item.externalId && ` · ${item.externalId}`}
              </span>
              <p className="text-slate-600">Fails: {item.failed.join('; ')}</p>
            </li>
          ))}
        </ul>
        {more > 0 && (
          <p className="text-sm text-slate-500">
            And {more} more, which show up here as these are checked.
          </p>
        )}
      </section>
    </Card>
  );
}
