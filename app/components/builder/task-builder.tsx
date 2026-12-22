import { useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';

import { builderAction, isTextEntry, keyName, showKeys, BUILDER_KEYS } from '~/domain/hotkeys';
import { componentName, type TaskDraft } from '~/domain/task-builder';
import { KIND_LABELS, SCHEMA_TEMPLATES, type SchemaKind } from '~/domain/task-schema';

import { focusTarget, useKeyNeighbour } from '../labeling/use-hotkeys';
import { cx } from '../ui';
import { useDialogFocus } from '../use-dialog-focus';

import { SchemaChanges } from './changes';
import { boxClass } from './fields';
import { FormEditor, PanelTitle } from './form-editor';
import { KindEditor } from './kind-editor';
import { Preview, type PreviewTask } from './preview';
import type { TaskBuilderState } from './use-task-builder';

const KINDS = Object.keys(SCHEMA_TEMPLATES) as SchemaKind[];
const keysOf = (action: string) =>
  showKeys(BUILDER_KEYS.find((b) => b.action === action)?.keys.slice(0, 1) ?? []);

/** What a kind starts with: its template, and an empty page for a custom form. */
const startOf = (kind: SchemaKind): TaskDraft =>
  kind === 'form' ? { kind, components: [] } : structuredClone(SCHEMA_TEMPLATES[kind]);

/**
 * The editor of a project's schema: a builder and the JSON, over one state.
 * It stands outside the project form on purpose. A form cannot hold another
 * one, and the preview is full of boxes that must neither be posted nor
 * submit the project; the form posts the schema from a hidden field.
 */
export function TaskBuilder({
  builder,
  errors,
  pickKind,
  tasks = [],
}: {
  builder: TaskBuilderState;
  /** what the server answered to the last post; a new object for every answer */
  errors?: Record<string, string>;
  /** a new project: the kind can be chosen */
  pickKind: boolean;
  tasks?: PreviewTask[];
}) {
  const [tab, setTab] = useState<'builder' | 'json'>(builder.read.ok ? 'builder' : 'json');
  const [full, setFull] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const id = useId();
  const neighbour = useKeyNeighbour();
  useDialogFocus(full, root);
  const size = useRef<HTMLButtonElement>(null);
  const leaveFull = () => {
    setFull(false);
    size.current?.focus();
  };
  useEffect(() => {
    if (!full) return;
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = before;
    };
  }, [full]);

  // An edit can take away the control that made it (undo of the component
  // under the focus, a button that is done). The focus then goes to the
  // nearest thing that is left instead of the top of the document.
  const inside = useRef(false);
  useEffect(() => {
    const at = document.activeElement;
    if (!inside.current || (at && at !== document.body)) return;
    root.current
      ?.querySelector<HTMLElement>(
        '[data-part="card"][tabindex="0"], [role="toolbar"] button[tabindex="0"], [data-part="box"]',
      )
      ?.focus();
  }, [builder.text]);

  // the server's answer is about the text it got: the next edit takes it away
  const [answered, setAnswered] = useState({ errors, text: builder.text });
  if (answered.errors !== errors) setAnswered({ errors, text: builder.text });

  const { read } = builder;
  const draft = read.ok ? read.draft : null;
  const columns = [...new Set(tasks.flatMap((task) => Object.keys(task.data)))];

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    const key = keyName(event.nativeEvent);
    if (key === null) return;
    const hit = builderAction(key, {
      canvas: false,
      full,
      typing: isTextEntry(focusTarget(event.target)),
      repeat: event.repeat,
    });
    // undo inside the preview is about what was tried there
    const trying = (event.target as HTMLElement).closest('[data-preview]') !== null;
    if (hit?.action === 'leaveFull') leaveFull();
    else if (hit?.action === 'undo' && !trying) builder.undo();
    else if (hit?.action === 'redo' && !trying) builder.redo();
    else return;
    event.preventDefault();
  };

  const start = (kind: SchemaKind) => {
    if (draft?.kind === kind) return;
    builder.edit(startOf(kind), {
      picked: null,
      said: `Started with ${KIND_LABELS[kind].toLowerCase()}. Undo brings back what was here.`,
    });
  };

  const panel = full
    ? 'max-h-[26rem] @2xl:max-h-[calc(100dvh-13rem)]'
    : 'max-h-[26rem] @2xl:max-h-[44rem]';

  return (
    <div
      ref={root}
      role={full ? 'dialog' : 'group'}
      aria-modal={full || undefined}
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      {...neighbour}
      onFocusCapture={() => {
        inside.current = true;
        neighbour.onFocusCapture();
      }}
      onBlurCapture={(event: FocusEvent) => {
        inside.current = root.current?.contains(event.relatedTarget) ?? false;
      }}
      className={cx(
        '@container bg-white focus:outline-none',
        full
          ? 'fixed inset-0 z-40 m-0! overflow-y-auto p-4'
          : 'rounded-lg p-4 shadow-sm ring-1 ring-slate-200',
      )}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 id={titleId} className="text-base font-semibold">
          Task page
        </h2>
        <div
          ref={tabs}
          role="tablist"
          aria-label="Edit with"
          className="flex rounded-md bg-slate-100 p-0.5"
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const next = tab === 'builder' ? 'json' : 'builder';
            setTab(next);
            tabs.current?.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
          }}
        >
          {(['builder', 'json'] as const).map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              id={`${id}-${name}`}
              data-tab={name}
              aria-selected={tab === name}
              aria-controls={`${id}-panel`}
              tabIndex={tab === name ? 0 : -1}
              onClick={() => setTab(name)}
              className={cx(
                'rounded px-3 py-1 text-sm font-medium',
                tab === name
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900',
              )}
            >
              {name === 'builder' ? 'Builder' : 'JSON'}
            </button>
          ))}
        </div>
        <div className="ml-auto flex gap-1.5">
          <BarButton off={!builder.canUndo} onClick={builder.undo} title={keysOf('undo')}>
            Undo
          </BarButton>
          <BarButton off={!builder.canRedo} onClick={builder.redo} title={keysOf('redo')}>
            Redo
          </BarButton>
          <BarButton
            ref={size}
            onClick={() => (full ? leaveFull() : setFull(true))}
            title={full ? keysOf('leaveFull') : undefined}
          >
            {full ? 'Back to the project' : 'Full size'}
          </BarButton>
        </div>
      </div>

      {pickKind && (
        <div role="group" aria-label="Kind of task" className="mt-3 flex flex-wrap gap-1.5">
          {KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              aria-pressed={draft?.kind === kind}
              onClick={() => start(kind)}
              className={cx(
                'rounded-md px-2.5 py-1.5 text-sm font-medium ring-1',
                draft?.kind === kind
                  ? 'bg-indigo-600 text-white ring-indigo-600'
                  : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50',
              )}
            >
              {KIND_LABELS[kind]}
            </button>
          ))}
        </div>
      )}
      {!pickKind && draft && (
        <p className="mt-2 text-sm text-slate-600">{KIND_LABELS[draft.kind]}</p>
      )}
      <p role="status" className="mt-2 min-h-5 text-xs text-slate-600">
        {builder.said}
      </p>

      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`} className="mt-1">
        {tab === 'json' ? (
          <textarea
            aria-label="Task schema (JSON)"
            rows={full ? 30 : 20}
            value={builder.text}
            onChange={(event) => builder.type(event.target.value)}
            spellCheck={false}
            className={cx(boxClass, 'font-mono')}
          />
        ) : !read.ok ? (
          <div className="rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
            <p className="font-medium">The builder cannot show this schema.</p>
            <p className="mt-1 break-words">{read.reason}.</p>
            <p className="mt-1">
              Put it right in the JSON{builder.canUndo ? ', or undo the last edits' : ''}. The text
              stays as it is until then.
            </p>
          </div>
        ) : read.draft.kind === 'form' ? (
          <div className="grid gap-4 @2xl:grid-cols-[minmax(0,1fr)_19rem] @5xl:grid-cols-[minmax(0,1fr)_19rem_minmax(0,1.1fr)] @7xl:grid-cols-[10rem_minmax(0,1fr)_20rem_minmax(0,1.2fr)]">
            <FormEditor builder={builder} draft={read.draft} columns={columns} panel={panel} />
            <Preview
              draft={draft}
              tasks={tasks}
              panel={panel}
              className="@2xl:col-span-2 @5xl:col-span-1"
            />
          </div>
        ) : (
          <div className="grid gap-4 @2xl:grid-cols-2">
            <div className="@container min-w-0">
              <PanelTitle>Settings</PanelTitle>
              <KindEditor builder={builder} draft={read.draft} columns={columns} />
            </div>
            <Preview draft={draft} tasks={tasks} panel={panel} />
          </div>
        )}
      </div>

      <div className="mt-3 space-y-2">
        {errors?.schema && builder.text === answered.text && (
          <p className="text-sm text-rose-700" role="alert">
            {errors.schema}
          </p>
        )}
        <Standing builder={builder} onPick={() => setTab('builder')} />
        <SchemaChanges changes={builder.changes} />
      </div>
    </div>
  );
}

/** Whether the schema could be saved as it is, and if not, what is still to do. */
function Standing({ builder, onPick }: { builder: TaskBuilderState; onPick: () => void }) {
  const { checked, read, problems } = builder;
  if (checked.ok) {
    // the list of changes below says that it cannot be saved, and why
    if (builder.changes.some((change) => change.impact === 'breaking')) return null;
    return (
      <p className="text-xs text-emerald-700">
        ✓ {KIND_LABELS[checked.schema.kind]} schema looks good.
      </p>
    );
  }
  if (!read.ok) return <p className="text-xs text-amber-700">{read.reason}.</p>;
  const { draft } = read;
  const shown = problems.slice(0, 5);
  return (
    <div className="text-xs text-amber-700">
      <p className="font-medium">Still to do before it can be saved:</p>
      <ul className="mt-0.5 list-disc space-y-0.5 pl-5">
        {shown.map((problem, i) => {
          const index = problem.path[0] === 'components' ? problem.path[1] : undefined;
          const component =
            draft.kind === 'form' && typeof index === 'number' ? draft.components[index] : null;
          return (
            <li key={i}>
              {component ? (
                <>
                  <button
                    type="button"
                    className="font-medium underline"
                    onClick={() => {
                      onPick();
                      builder.pick(index as number);
                    }}
                  >
                    {componentName(component)}
                  </button>
                  : {problem.message}
                </>
              ) : (
                problem.message
              )}
            </li>
          );
        })}
        {problems.length > shown.length && <li>and {problems.length - shown.length} more</li>}
      </ul>
    </div>
  );
}

function BarButton({
  off,
  onClick,
  title,
  ref,
  children,
}: {
  ref?: React.Ref<HTMLButtonElement>;
  off?: boolean;
  onClick: () => void;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      ref={ref}
      type="button"
      title={title}
      // not `disabled`: the focus would be gone after the last undo
      aria-disabled={off || undefined}
      onClick={() => {
        if (!off) onClick();
      }}
      className={cx(
        'rounded-md bg-white px-2.5 py-1.5 text-sm font-medium text-slate-700 ring-1 ring-slate-300',
        off ? 'cursor-not-allowed opacity-40' : 'hover:bg-slate-50',
      )}
    >
      {children}
    </button>
  );
}
