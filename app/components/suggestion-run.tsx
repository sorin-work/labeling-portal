import { Form, Link } from 'react-router';

import { llmModelName, MAX_LLM_DAILY_LIMIT } from '~/domain/llm-check';
import { describeCost, PRICES_AS_OF } from '~/domain/llm-prices';
import { proposedLimit } from '~/domain/llm-suggest';
import { formatDateTime } from '~/lib/format';
import type { RunPlan } from '~/models/llm-suggest.server';

import { Badge, Button, Card, Field, Input } from './ui';

const numbers = new Intl.NumberFormat('en-GB');
const n = (value: number) => numbers.format(value);
const tasks = (value: number) => `${n(value)} task${value === 1 ? '' : 's'}`;

export type RunView = {
  id: string;
  state: 'RUNNING' | 'STOPPED' | 'DONE' | 'FAILED';
  working: boolean;
  note: string | null;
  model: string;
  holdoutPercent: number;
  startedBy: string | null;
  createdAt: Date | string;
  finishedAt: Date | string | null;
  tokenLimit: number;
  inputTokens: number;
  outputTokens: number;
  calls: number;
  cost: number | null;
  suggested: number;
  heldOut: number;
  rejected: number;
  failed: number;
  dropped: number;
};

const STATES = {
  RUNNING: { label: 'Running', tone: 'sky' },
  STOPPED: { label: 'Stopped', tone: 'amber' },
  DONE: { label: 'Done', tone: 'emerald' },
  FAILED: { label: 'Failed', tone: 'rose' },
} as const;

/** How much a run will send and use, in words, before anybody agrees to it. */
export function PlanFacts({ plan, model }: { plan: RunPlan; model: string }) {
  const { estimate } = plan;
  return (
    <>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-slate-600">Sent to the service</dt>
        <dd className="font-medium">{tasks(estimate.requests)}</dd>
        <dt className="text-slate-600">Kept without a suggestion</dt>
        <dd>{plan.heldOut > 0 ? `${tasks(plan.heldOut)}, drawn at random` : 'none'}</dd>
        <dt className="text-slate-600">Tokens, roughly</dt>
        <dd className="font-medium">
          {n(estimate.inputTokens + estimate.outputTokens)}{' '}
          <span className="font-normal text-slate-600">
            ({n(estimate.inputTokens)} in, {n(estimate.outputTokens)} out)
          </span>
        </dd>
        {plan.cost !== null && (
          <>
            <dt className="text-slate-600">Price, roughly</dt>
            <dd className="font-medium">
              {describeCost(plan.cost)}{' '}
              <span className="font-normal text-slate-600">
                at the list price of {llmModelName(model)} on {PRICES_AS_OF}
              </span>
            </dd>
          </>
        )}
      </dl>
      <p className="text-sm text-slate-600">
        The estimate comes from the size of the tasks and{' '}
        {plan.measured
          ? 'the average reply of earlier runs.'
          : 'an assumed length of the replies, as there is no run to go by yet. It can be off by half or more.'}{' '}
        Nothing was sent to make it.
      </p>
      {(plan.leftOut.handedOut > 0 || plan.leftOut.suggested > 0) && (
        <p className="text-sm text-slate-600">
          Left as they are:{' '}
          {[
            ...(plan.leftOut.handedOut > 0
              ? [`${tasks(plan.leftOut.handedOut)} that somebody has been handed`]
              : []),
            ...(plan.leftOut.suggested > 0
              ? [`${tasks(plan.leftOut.suggested)} that have a suggestion`]
              : []),
          ].join(' and ')}
          .
        </p>
      )}
      {estimate.requests > plan.leftToday && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
          The daily limit leaves {n(plan.leftToday)} requests today. The run stops there and you let
          it go on another day
          {estimate.requests <= MAX_LLM_DAILY_LIMIT ? ', or raise the limit in the settings' : ''}.
          The batch stays paused in between unless you resume it.
        </p>
      )}
    </>
  );
}

/** The question before a run: what goes out, what it costs at most, and the button. */
export function StartRunForm({
  plan,
  model,
  again,
  error,
  typed,
  busy,
}: {
  plan: RunPlan;
  model: string;
  again: boolean;
  error?: string;
  typed?: string | null;
  busy: boolean;
}) {
  const question = `Send ${tasks(plan.estimate.requests)} to the Claude API of Anthropic?`;
  return (
    <Form
      method="post"
      className="space-y-4"
      onSubmit={(event) => {
        if (!confirm(question)) event.preventDefault();
      }}
    >
      <PlanFacts plan={plan} model={model} />
      <input type="hidden" name="tasks" value={plan.tasks} />
      <input type="hidden" name="again" value={again ? 'yes' : ''} />
      <TokenLimit id="run-limit" value={typed ?? n(proposedLimit(plan.estimate))} error={error} />
      <p className="text-sm text-slate-600">
        The batch is paused while the run goes, so that every task has its suggestion before
        somebody sees it. It is handed out again when the run is done.
      </p>
      <Button name="intent" value="start" disabled={busy}>
        Send {tasks(plan.estimate.requests)} and start
      </Button>
    </Form>
  );
}

function TokenLimit({ id, value, error }: { id: string; value: string; error?: string }) {
  return (
    <Field
      label="Stop at this many tokens"
      htmlFor={id}
      error={error}
      hint="In and out together, counted from the start of the run. No request starts that would go over it as far as can be told beforehand; a reply that is longer than expected can end slightly above."
    >
      <Input
        id={id}
        name="tokenLimit"
        inputMode="numeric"
        defaultValue={value}
        className="max-w-48"
      />
    </Field>
  );
}

/** The newest run: how far it is, what it used, what came of it, and stop or go on. */
export function RunCard({
  run,
  left,
  plan,
  blocked,
  paused,
  reasons,
  projectId,
  error,
  typed,
  busy,
}: {
  run: RunView;
  /** tasks it has not dealt with yet */
  left: number;
  /** what going on would take, when it can go on */
  plan: RunPlan | null;
  /** why it cannot go on now */
  blocked: string | null;
  paused: boolean;
  reasons: Array<{ reason: string; count: number; taskId: string; position: number }>;
  projectId: string;
  error?: string;
  typed?: string | null;
  busy: boolean;
}) {
  const running = run.state === 'RUNNING';
  const done = run.suggested + run.heldOut + run.rejected + run.failed + run.dropped;
  const all = done + left;
  const spent = run.inputTokens + run.outputTokens;
  const unusable = run.rejected + run.failed;
  const ended = run.state === 'STOPPED' || run.state === 'FAILED';
  return (
    <Card className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="font-semibold">The last run</h3>
        <span role="status">
          <Badge tone={STATES[run.state].tone}>{STATES[run.state].label}</Badge>
          {!running && run.working && (
            <span className="ml-2 text-sm text-slate-600">
              Requests that were under way are finishing.
            </span>
          )}
        </span>
        {running && (
          <Form method="post" className="ml-auto">
            <input type="hidden" name="runId" value={run.id} />
            <Button name="intent" value="stop" variant="secondary" disabled={busy}>
              Stop
            </Button>
          </Form>
        )}
      </div>
      <p className="text-sm text-slate-600">
        {llmModelName(run.model)}, started {formatDateTime(run.createdAt)}
        {run.startedBy ? ` by ${run.startedBy}` : ''}
        {run.finishedAt ? `, ended ${formatDateTime(run.finishedAt)}` : ''}.
      </p>
      {run.note && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
          {running ? `It is waiting and tries again shortly. ${run.note}` : run.note}
        </p>
      )}
      <div>
        <div
          role="progressbar"
          aria-label="Tasks dealt with"
          aria-valuemin={0}
          aria-valuemax={all}
          aria-valuenow={done}
          className="h-2 overflow-hidden rounded-full bg-slate-200"
        >
          <div
            className="h-full bg-indigo-600"
            style={{ width: `${all === 0 ? 100 : (done / all) * 100}%` }}
          />
        </div>
        <p className="mt-1 text-sm text-slate-600">
          {n(done)} of {tasks(all)}
        </p>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-slate-600">With a suggestion</dt>
        <dd>{n(run.suggested)}</dd>
        <dt className="text-slate-600">Kept without on purpose</dt>
        <dd>{n(run.heldOut)}</dd>
        <dt className="text-slate-600">No usable answer</dt>
        <dd>{n(unusable)}</dd>
        {run.dropped > 0 && (
          <>
            <dt className="text-slate-600">Handed out meanwhile</dt>
            <dd>{n(run.dropped)}, left as they were</dd>
          </>
        )}
        <dt className="text-slate-600">Used</dt>
        <dd>
          {n(spent)} of {n(run.tokenLimit)} tokens in {n(run.calls)} request
          {run.calls === 1 ? '' : 's'}
          {run.cost !== null && `, about ${describeCost(run.cost)}`}
        </dd>
      </dl>
      {reasons.length > 0 && (
        <div className="text-sm">
          <h4 className="font-medium">Why there was no usable answer</h4>
          <p className="text-slate-600">
            An answer that does not pass the checks of an annotator&apos;s answer is not kept. These
            tasks have no suggestion.
          </p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-slate-700">
            {reasons.map((r) => (
              <li key={r.reason} className="break-words">
                {n(r.count)}: {r.reason} (
                <Link
                  to={`/projects/${projectId}/tasks/${r.taskId}`}
                  className="text-indigo-700 underline"
                >
                  {r.count === 1 ? 'task' : 'such as task'} #{r.position}
                </Link>
                )
              </li>
            ))}
          </ul>
        </div>
      )}
      {ended && (
        <div className="space-y-4 border-t border-slate-100 pt-4">
          <h4 className="font-medium">Go on with this run</h4>
          {plan && plan.tasks > 0 ? (
            <Form method="post" className="space-y-4">
              <p className="text-sm text-slate-600">
                It skips what it has done and keeps the model and the guidance it began with.
              </p>
              <PlanFacts plan={plan} model={run.model} />
              <input type="hidden" name="runId" value={run.id} />
              <TokenLimit
                id="continue-limit"
                value={typed ?? n(Math.max(run.tokenLimit, proposedLimit(plan.estimate, spent)))}
                error={error}
              />
              <Button name="intent" value="continue" disabled={busy}>
                Send {tasks(plan.estimate.requests)} and go on
              </Button>
            </Form>
          ) : (
            <p className="text-sm text-slate-600">{blocked ?? 'No task is left for it.'}</p>
          )}
          {paused && (
            <p className="text-sm text-slate-600">
              The batch is paused. To hand it out as it is, resume it on the batch page; tasks
              without a suggestion are then handed out without one, gold tasks too.
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

/** Runs before the newest one, one line each. */
export function EarlierRuns({ runs }: { runs: RunView[] }) {
  if (runs.length === 0) return null;
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">
        Earlier runs
      </h3>
      <ul className="divide-y divide-slate-100 rounded-lg bg-white text-sm shadow-sm ring-1 ring-slate-200">
        {runs.map((run) => (
          <li key={run.id} className="px-4 py-2 text-slate-700">
            {formatDateTime(run.createdAt)}, {llmModelName(run.model)}:{' '}
            {STATES[run.state].label.toLowerCase()}, {n(run.suggested)} suggested, {n(run.heldOut)}{' '}
            kept without, {n(run.rejected + run.failed)} without a usable answer,{' '}
            {n(run.inputTokens + run.outputTokens)} tokens
          </li>
        ))}
      </ul>
    </section>
  );
}
