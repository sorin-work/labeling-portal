import { useId, useRef, useState, type KeyboardEvent } from 'react';

import { LabelingInterface } from '~/components/labeling';
import { KeyScopeProvider, useKeyScope } from '~/components/labeling/use-hotkeys';
import { RememberChoices } from '~/components/labeling/use-remembered';
import { validateAnswer, type Answer } from '~/domain/answers';

import { DEMO_TASKS } from './demo-tasks';

const starts = () =>
  Object.fromEntries(DEMO_TASKS.map((task) => [task.id, task.start])) as Record<
    string,
    Answer | null
  >;

/** The labeling interfaces of the app, to try. Nothing is sent or kept anywhere. */
export function Demo() {
  const [open, setOpen] = useState(0);
  const [answers, setAnswers] = useState(starts);
  const [round, setRound] = useState(0);
  const scope = useKeyScope();
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const id = useId();

  const task = DEMO_TASKS[open];
  const answer = answers[task.id];
  const check = validateAnswer(task.schema, task.data, answer);

  const onTabKey = (event: KeyboardEvent) => {
    const last = DEMO_TASKS.length - 1;
    const next =
      event.key === 'ArrowRight'
        ? (open + 1) % DEMO_TASKS.length
        : event.key === 'ArrowLeft'
          ? (open + last) % DEMO_TASKS.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    setOpen(next);
    tabs.current[next]?.focus();
  };

  return (
    <section
      id="try"
      aria-label="Try the labeling pages"
      className="overflow-hidden rounded-xl bg-white text-slate-900 shadow-2xl"
    >
      <div
        role="tablist"
        aria-label="Kinds of task"
        onKeyDown={onTabKey}
        className="flex gap-1 overflow-x-auto border-b border-slate-200 bg-slate-100 p-2"
      >
        {DEMO_TASKS.map((item, n) => (
          <button
            key={item.id}
            ref={(element) => {
              tabs.current[n] = element;
            }}
            type="button"
            role="tab"
            id={`${id}-tab-${item.id}`}
            aria-selected={n === open}
            aria-controls={`${id}-panel`}
            tabIndex={n === open ? 0 : -1}
            onClick={() => setOpen(n)}
            className={`min-h-11 flex-none rounded-lg px-4 text-sm font-medium ${
              n === open ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:bg-white/60'
            }`}
          >
            {item.tab}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-tab-${task.id}`}
        className="grid lg:grid-cols-[minmax(0,1fr)_20rem]"
      >
        <div className="min-w-0 p-4 sm:p-6" {...scope.props}>
          <h2 className="sr-only">Try it: {task.tab}</h2>
          <p className="mb-4 w-fit rounded bg-marker/50 px-2 py-1 text-sm">{task.hint}</p>
          <RememberChoices value={false}>
            <KeyScopeProvider value={scope.token}>
              <LabelingInterface
                key={`${task.id} ${round}`}
                schema={task.schema}
                data={task.data}
                value={answer}
                onChange={(next) => setAnswers((all) => ({ ...all, [task.id]: next }))}
              />
            </KeyScopeProvider>
          </RememberChoices>
        </div>
        <div className="flex min-w-0 flex-col gap-3 border-t border-slate-200 bg-slate-50 p-4 sm:p-6 lg:border-t-0 lg:border-l">
          <h2 className="font-display text-lg font-bold">What gets stored</h2>
          <pre
            tabIndex={0}
            aria-label="The answer as JSON"
            className="max-h-80 min-h-32 overflow-auto rounded-lg bg-night p-3 text-xs leading-5 text-indigo-50"
          >
            {answer ? JSON.stringify(answer, null, 1) : 'Nothing yet'}
          </pre>
          <p className="text-sm text-slate-600">
            {check.ok ? 'This answer can be handed in.' : `Not ready to hand in: ${check.error}.`}
          </p>
          <button
            type="button"
            onClick={() => {
              setAnswers(starts());
              setRound((n) => n + 1);
            }}
            className="min-h-11 w-fit rounded-lg bg-white px-4 text-sm font-medium ring-1 ring-slate-300 hover:bg-slate-100"
          >
            Start over
          </button>
          <p className="mt-auto text-xs text-slate-600">
            These are the app’s own labeling pages with made-up tasks. Nothing you do here is sent
            or saved.
          </p>
        </div>
      </div>
    </section>
  );
}
