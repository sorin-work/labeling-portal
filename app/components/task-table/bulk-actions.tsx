import { useEffect, useId, useRef, useState } from 'react';
import { Link, useFetcher } from 'react-router';

import { Alert, Button, Input } from '~/components/ui';
import { useDialogFocus } from '~/components/use-dialog-focus';
import { filterParams, selectionParams, type TaskSelection } from '~/domain/task-filters';

/** What an action would do, as the route's `plan-*` answers it. */
export type BulkPlan = {
  tasks: number;
  target: string;
  from: Array<{ name: string; tasks: number }>;
  leftOut: Array<{ tasks: number; why: string }>;
  notes: string[];
  digest: string;
};

export type BulkReply = {
  error?: string;
  plan?: BulkPlan;
  /** the plan is another one than was confirmed, and nothing was done */
  changed?: boolean;
  done?: string;
};

export type BulkTargets = {
  /** batches to move to; null for people who may not move tasks */
  move: Array<{
    id: string;
    name: string;
    pausedAt: Date | string | null;
    audience?: string | null;
  }> | null;
  gold: Array<{ id: string; name: string; audience?: string | null }> | null;
  /** whether finished tasks can be copied for practice */
  practice?: boolean;
  export: Array<{ name: string; label: string; hint: string }> | null;
};

/** The `target` of a move that makes its batch; `newBatch` is then its name. */
export const NEW_BATCH = 'new';

type Action = 'move' | 'gold' | 'practice' | 'export';

const TITLES: Record<Action, string> = {
  move: 'Move to another batch',
  gold: 'Use as gold',
  practice: 'Use for practice',
  export: 'Export',
};

const selectClass =
  'mt-1 block w-full rounded-md border-0 py-2 pl-2 pr-8 text-sm ring-1 ring-slate-300';
const tasksWord = (n: number) => `${n.toLocaleString('en-US')} task${n === 1 ? '' : 's'}`;

function Hidden({ params }: { params: URLSearchParams }) {
  return [...params].map(([name, value], i) => (
    <input key={i} type="hidden" name={name} value={value} />
  ));
}

/**
 * One action, in two steps: what to do, then what exactly that would change,
 * with the number of tasks on the button. The server works the second step
 * out, and again when it is confirmed.
 */
function BulkDialog({
  action,
  projectId,
  selection,
  targets,
  onClose,
  onDone,
}: {
  action: Action;
  projectId: string;
  selection: TaskSelection;
  targets: BulkTargets;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const fetcher = useFetcher<BulkReply>();
  const dialog = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // the selection as it was when the dialog opened
  const [params] = useState(() => selectionParams(selection));
  // the page this is on may be another one than the task table, which has the action
  const post = `/projects/${projectId}/tasks`;
  const [newBatch, setNewBatch] = useState('');
  const [target, setTarget] = useState(action === 'gold' ? (targets.gold?.[0]?.id ?? '') : '');
  const [format, setFormat] = useState(targets.export?.[0]?.name ?? '');
  const [annotators, setAnnotators] = useState('pseudonym');
  const [back, setBack] = useState(false);
  useDialogFocus(true, dialog);

  const reply = fetcher.state === 'idle' ? fetcher.data : undefined;
  const busy = fetcher.state !== 'idle';
  const plan = back ? undefined : reply?.plan;
  const finished = reply?.done;
  useEffect(() => {
    if (finished) onDone(finished);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per answer, not per render of the page
  }, [finished]);
  // the step that was on screen is gone with its button: start at the top of the new one
  useEffect(() => {
    if (reply && !reply.done) dialog.current?.focus();
  }, [reply]);

  const options = action === 'move' ? targets.move : targets.gold;
  // a move can always make its batch
  const choices =
    action === 'move' || action === 'practice' || (options !== null && options.length > 0);
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4">
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose();
        }}
        className="max-h-full w-full max-w-lg overflow-y-auto rounded-lg bg-white p-5 text-sm shadow-xl focus:outline-none"
      >
        <h2 id={titleId} className="text-base font-semibold">
          {TITLES[action]}
        </h2>
        {reply?.changed && plan && (
          <div className="mt-3">
            <Alert>
              Nothing was done yet: the tasks changed after you were asked. This is what it would do
              now.
            </Alert>
          </div>
        )}
        {reply?.error && !back && (
          <div className="mt-3">
            <Alert>{reply.error}</Alert>
          </div>
        )}
        {plan ? (
          <div className="mt-3 space-y-3">
            <p>
              {plan.tasks === 0 ? (
                action === 'move' ? (
                  'None of these tasks would move.'
                ) : action === 'gold' ? (
                  'None of these tasks can be used as gold.'
                ) : action === 'practice' ? (
                  'None of these tasks can become practice.'
                ) : (
                  'None of these tasks can be exported.'
                )
              ) : action === 'move' ? (
                <>
                  This moves <strong>{tasksWord(plan.tasks)}</strong> to “{plan.target}”, from{' '}
                  {plan.from
                    .map((b) => `“${b.name}” (${b.tasks.toLocaleString('en-US')})`)
                    .join(', ')}
                  . Answers, reviews and task numbers stay as they are.
                </>
              ) : action === 'gold' ? (
                <>
                  This makes <strong>{plan.tasks.toLocaleString('en-US')} gold</strong>{' '}
                  {plan.tasks === 1 ? 'copy' : 'copies'} among the open tasks of “{plan.target}”,
                  with the consensus as the expected answer. The tasks themselves stay as they are.
                </>
              ) : action === 'practice' ? (
                <>
                  This makes <strong>{tasksWord(plan.tasks)} for practice</strong>, copies with the
                  result as the right answer. The tasks themselves stay as they are, but none of
                  them can be gold after that.
                </>
              ) : (
                <>
                  The file holds <strong>{tasksWord(plan.tasks)}</strong> with the accepted answers
                  they have by now, finished or not.
                </>
              )}
            </p>
            {plan.notes.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-slate-700">
                {plan.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            )}
            {plan.leftOut.length > 0 && (
              <div className="text-slate-600">
                <p>Left out:</p>
                <ul className="list-disc space-y-1 pl-5">
                  {plan.leftOut.map((entry) => (
                    <li key={entry.why}>
                      {entry.tasks.toLocaleString('en-US')} {entry.why}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="button" variant="secondary" onClick={() => setBack(true)}>
                Back
              </Button>
              {plan.tasks > 0 &&
                (action === 'export' ? (
                  // a plain form: the browser saves the file and the page stays
                  <form
                    method="get"
                    action={`/projects/${projectId}/download`}
                    onSubmit={() =>
                      // after the browser has sent it; a form that is gone is not sent
                      window.setTimeout(() => onDone(`Exporting ${tasksWord(plan.tasks)}.`))
                    }
                  >
                    <Hidden params={params} />
                    <input type="hidden" name="format" value={format} />
                    <input type="hidden" name="annotators" value={annotators} />
                    <input type="hidden" name="expect" value={plan.tasks} />
                    <Button>Download {tasksWord(plan.tasks)}</Button>
                  </form>
                ) : (
                  <fetcher.Form method="post" action={post}>
                    <Hidden params={params} />
                    <input type="hidden" name="target" value={target} />
                    <input type="hidden" name="newBatch" value={newBatch} />
                    <input type="hidden" name="digest" value={plan.digest} />
                    <Button name="intent" value={action} disabled={busy}>
                      {action === 'move'
                        ? `Move ${tasksWord(plan.tasks)}`
                        : action === 'practice'
                          ? `Make ${plan.tasks} practice task${plan.tasks === 1 ? '' : 's'}`
                          : `Make ${plan.tasks} gold task${plan.tasks === 1 ? '' : 's'}`}
                    </Button>
                  </fetcher.Form>
                ))}
            </div>
          </div>
        ) : (
          <fetcher.Form
            method="post"
            action={post}
            className="mt-3 space-y-3"
            onSubmit={() => setBack(false)}
          >
            <Hidden params={params} />
            {action === 'export' ? (
              <>
                <label className="block font-medium text-slate-700">
                  Format
                  <select
                    value={format}
                    onChange={(event) => setFormat(event.target.value)}
                    className={selectClass}
                  >
                    {targets.export?.map((f) => (
                      <option key={f.name} value={f.name}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="text-xs text-slate-500">
                  {targets.export?.find((f) => f.name === format)?.hint}
                </p>
                <label className="block font-medium text-slate-700">
                  Annotators named by
                  <select
                    value={annotators}
                    onChange={(event) => setAnnotators(event.target.value)}
                    className={selectClass}
                  >
                    <option value="pseudonym">Pseudonyms</option>
                    <option value="email">Email addresses</option>
                  </select>
                </label>
                {/* a filter can be made again and said in words; picked tasks cannot */}
                {selection.kind === 'filter' && targets.move !== null && (
                  <p className="text-slate-600">
                    Or{' '}
                    <Link
                      to={`/projects/${projectId}/export/versions/new?${filterParams(selection.filter)}`}
                      className="text-indigo-700 underline"
                    >
                      keep the finished ones as a version of the dataset
                    </Link>
                    , which nothing done later changes
                    {/* the tasks behind a model run are only worked out when somebody looks */}
                    {!selection.filter.run && (
                      <>
                        , or{' '}
                        <Link
                          to={`/projects/${projectId}/export/schedules/new?${filterParams(selection.filter)}`}
                          className="text-indigo-700 underline"
                        >
                          let the project export them on a schedule
                        </Link>
                      </>
                    )}
                    .
                  </p>
                )}
              </>
            ) : action === 'practice' ? (
              <p className="text-slate-600">
                Finished tasks make good examples. People get a copy with the right answer and your
                explanation, outside the queue.
              </p>
            ) : choices ? (
              <>
                <label className="block font-medium text-slate-700">
                  {action === 'move' ? 'Move to' : 'Put the gold tasks among the open tasks of'}
                  <select
                    name="target"
                    required
                    value={target}
                    onChange={(event) => setTarget(event.target.value)}
                    className={selectClass}
                  >
                    {action === 'move' && <option value="">Choose a batch</option>}
                    {action === 'move' && <option value={NEW_BATCH}>A new batch</option>}
                    {options?.map((batch) => (
                      <option key={batch.id} value={batch.id}>
                        {batch.name}
                        {'pausedAt' in batch && batch.pausedAt ? ' (paused)' : ''}
                        {batch.audience ? `, for ${batch.audience}` : ''}
                      </option>
                    ))}
                  </select>
                </label>
                {action === 'move' && target === NEW_BATCH && (
                  <label className="block font-medium text-slate-700">
                    Name of the new batch
                    <Input
                      name="newBatch"
                      required
                      maxLength={200}
                      value={newBatch}
                      onChange={(event) => setNewBatch(event.target.value)}
                      className="mt-1"
                    />
                  </label>
                )}
              </>
            ) : (
              <p className="text-slate-600">No batch has open tasks to put gold tasks among.</p>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              {(action === 'export' || choices) && (
                <Button name="intent" value={`plan-${action}`} disabled={busy}>
                  {busy ? 'Counting…' : 'Continue'}
                </Button>
              )}
            </div>
          </fetcher.Form>
        )}
      </div>
    </div>
  );
}

/** How many tasks are selected and what can be done with them. */
export function BulkActions({
  projectId,
  selection,
  total,
  filtered,
  targets,
  onEverything,
  onClear,
  onDone,
}: {
  projectId: string;
  selection: TaskSelection;
  /** all that the filter finds, in words */
  total: string;
  filtered: boolean;
  targets: BulkTargets;
  onEverything: () => void;
  onClear: () => void;
  onDone: (message: string) => void;
}) {
  const [open, setOpen] = useState<Action | null>(null);
  const everything = selection.kind === 'filter';
  const picked = selection.kind === 'picked' ? selection.ids.length : 0;
  const some = everything || picked > 0;
  const actions = (['move', 'gold', 'practice', 'export'] as const).filter((a) =>
    a === 'practice' ? targets.practice : targets[a] !== null,
  );

  return (
    <>
      <p role="status" className={some ? 'font-medium text-slate-800' : 'sr-only'}>
        {everything
          ? `Everything ${filtered ? 'these filters find' : 'in the project'} is selected`
          : `${tasksWord(picked)} selected`}
      </p>
      {some &&
        actions.map((action) => (
          <Button
            key={action}
            type="button"
            variant="secondary"
            className="py-1.5"
            aria-haspopup="dialog"
            onClick={() => setOpen(action)}
          >
            {TITLES[action]}
          </Button>
        ))}
      {!everything && (
        <button type="button" onClick={onEverything} className="text-indigo-700 hover:underline">
          Select {total === '1 task' ? 'the task' : `all ${total}`}
        </button>
      )}
      {some && (
        <button type="button" onClick={onClear} className="text-indigo-700 hover:underline">
          Clear selection
        </button>
      )}
      {open && (
        <BulkDialog
          key={open}
          action={open}
          projectId={projectId}
          selection={selection}
          targets={targets}
          onClose={() => setOpen(null)}
          onDone={(message) => {
            setOpen(null);
            onDone(message);
          }}
        />
      )}
    </>
  );
}
