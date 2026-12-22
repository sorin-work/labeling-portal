import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';

import { pageShortcut, type Page } from '~/domain/hotkeys';
import { KIND_LABELS, type SchemaKind } from '~/domain/task-schema';
import {
  chooseLayout,
  DENSITIES,
  DENSITY_NAMES,
  describeLayout,
  LAYOUT_NAMES,
  shownLayout,
  TEXT_SIZE_NAMES,
  TEXT_SIZES,
  WORK_LAYOUTS,
  type LayoutChoice,
  type WorkLayout,
  type WorkViewData,
} from '~/domain/work-layout';

import { useScrollStop } from './labeling/panes';
import { MarkdownBody } from './markdown';
import { Button, cx } from './ui';

export type WorkView = {
  kind: SchemaKind;
  project: WorkViewData['project'];
  choice: LayoutChoice;
  /** the layout that is drawn */
  layout: WorkLayout;
  /** the last save of the choice did not go through */
  unsaved: boolean;
  choose: (next: LayoutChoice) => void;
};

/**
 * The person's view of a labeling page. It starts from what the server sent,
 * changes at once when they choose, and is kept on the server in the
 * background. Call it outside the part of the page that is keyed by task:
 * the choice then also holds for the next task when a save is still on its
 * way, or did not go through.
 */
export function useWorkView(kind: SchemaKind, data: WorkViewData): WorkView {
  const [chosen, setChosen] = useState<{ kind: SchemaKind; choice: LayoutChoice } | null>(null);
  const [unsaved, setUnsaved] = useState(false);
  // one save at a time, in the order they were made: the last one is what stays
  const queue = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef(0);
  const choice = chosen?.kind === kind ? chosen.choice : data.choice;
  const personal = data.project.locked ? null : choice.layout;
  return {
    kind,
    project: data.project,
    choice,
    layout: shownLayout(
      chooseLayout({
        projectLayout: data.project.layout,
        locked: data.project.locked,
        personal,
      }),
      kind,
    ),
    unsaved,
    choose: (next) => {
      setChosen({ kind, choice: next });
      latest.current += 1;
      const mine = latest.current;
      queue.current = queue.current.then(async () => {
        // a newer choice is waiting: it says everything this one does
        if (mine !== latest.current) return;
        const saved = await save(kind, next);
        if (mine === latest.current) setUnsaved(!saved);
      });
    },
  };
}

async function save(kind: SchemaKind, choice: LayoutChoice): Promise<boolean> {
  const body = new FormData();
  body.set('kind', kind);
  body.set('layout', choice.layout ?? '');
  body.set('textSize', choice.textSize);
  body.set('density', choice.density);
  try {
    // keepalive: a choice made just before leaving the page is still kept
    const response = await fetch('/layout-choice', { method: 'POST', body, keepalive: true });
    return response.ok && !response.redirected;
  } catch {
    return false;
  }
}

/** The instructions of a labeling page: whether they show, and the key that goes to them. */
export type Instructions = {
  panel: RefObject<HTMLElement | null>;
  shown: boolean;
  /** Shows them and goes there. */
  go: () => void;
  /** The same, and from there back; in the focus layout it also closes them. */
  toggle: () => void;
  /** after a change to the focus layout */
  close: () => void;
};

/**
 * In the focus layout the instructions are closed until they are asked for,
 * except when `openAtFirst`: they changed, or the person has never had them on
 * screen. In the other layouts they are always there.
 */
export function useInstructions(layout: WorkLayout, openAtFirst: boolean): Instructions {
  const [open, setOpen] = useState(openAtFirst);
  const panel = useRef<HTMLElement>(null);
  const before = useRef<HTMLElement | null>(null);
  const goThere = useRef(false);
  const closes = layout === 'FOCUS';
  const shown = !closes || open;

  useEffect(() => {
    if (!goThere.current) return;
    goThere.current = false;
    panel.current?.focus();
  });

  const inPanel = () => panel.current?.contains(document.activeElement) ?? false;
  const goBack = () => {
    const to = before.current;
    before.current = null;
    if (to?.isConnected && to !== document.body) to.focus();
    else panel.current?.blur();
  };
  const go = () => {
    if (inPanel()) return;
    before.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (shown) {
      panel.current?.focus();
      return;
    }
    // there is nothing to focus before it has been drawn
    goThere.current = true;
    setOpen(true);
  };
  return {
    panel,
    shown,
    go,
    toggle: () => {
      if (closes ? !open : !inPanel()) {
        go();
        return;
      }
      // before they are hidden, so that focus is not lost with them
      if (inPanel()) goBack();
      if (closes) setOpen(false);
    },
    close: () => setOpen(false),
  };
}

/**
 * The outside of a labeling page. The layouts are attributes that `app.css`
 * reads; the children are the same in all of them.
 */
export function WorkFrame({
  view,
  instructions,
  children,
}: {
  view: WorkView;
  /** left out on a page with an arrangement of its own: only size and spacing count there */
  instructions?: Instructions;
  children: ReactNode;
}) {
  return (
    <div
      className="work-view"
      data-layout={instructions ? view.layout : undefined}
      data-instructions={instructions ? (instructions.shown ? 'open' : 'closed') : undefined}
      data-text-size={view.choice.textSize}
      data-density={view.choice.density}
    >
      {children}
    </div>
  );
}

/** "Instructions": shows them in the focus layout, and goes to them where they are further down. */
export function InstructionsButton({
  view,
  instructions,
  page,
}: {
  view: WorkView;
  instructions: Instructions;
  page: Page;
}) {
  const key = pageShortcut(page, 'instructions');
  return (
    <button
      type="button"
      className={cx(barButton, 'instructions-button')}
      aria-expanded={view.layout === 'FOCUS' ? instructions.shown : undefined}
      title={`Shortcut: ${key}`}
      onClick={instructions.toggle}
    >
      Instructions ({key})
    </button>
  );
}

const barButton =
  'min-h-6 rounded px-1.5 text-xs text-slate-600 ring-1 ring-slate-300 hover:bg-slate-100 hover:text-slate-800';

export function InstructionsPanel({
  html,
  instructions,
}: {
  html: string;
  instructions: Instructions;
}) {
  const titleId = useId();
  const stop = useScrollStop(instructions.panel);
  return (
    <aside
      ref={instructions.panel}
      hidden={!instructions.shown}
      aria-labelledby={titleId}
      // focus can be put here by the key; it is only a tab stop while it scrolls
      tabIndex={stop ? 0 : -1}
      className="instructions scroll-mt-4 rounded-lg bg-white p-5 shadow-sm ring-1 ring-slate-200"
    >
      <h2
        id={titleId}
        className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500"
      >
        Instructions
      </h2>
      {html ? (
        <MarkdownBody html={html} className="max-w-[85ch]" />
      ) : (
        <p className="text-sm text-slate-500">No instructions for this project.</p>
      )}
    </aside>
  );
}

/** "Go to the instructions", for the notice that they changed. */
export function ReadInstructions({ instructions }: { instructions: Instructions }) {
  return (
    <Button type="button" variant="secondary" className="mt-2" onClick={instructions.go}>
      Read the instructions
    </Button>
  );
}

/**
 * "View": the layout, the size of the text and the spacing. It opens in the
 * page and not over it, so that the effect of a choice is seen at once.
 */
export function ViewOptions({
  view,
  onLayout,
}: {
  view: WorkView;
  /** told about a new layout; left out on a page that has only one */
  onLayout?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const { choice, project, kind } = view;
  const kindName = KIND_LABELS[kind].toLowerCase();
  return (
    <>
      <button
        type="button"
        className={barButton}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title="Layout, text size and spacing"
        onClick={() => setOpen((o) => !o)}
      >
        View
      </button>
      {open && (
        <div
          id={id}
          role="group"
          aria-label="View"
          className="basis-full space-y-4 rounded-lg bg-white p-4 text-sm ring-1 ring-slate-200"
        >
          {onLayout &&
            (project.locked ? (
              <p>
                <span className="font-medium">Layout: {LAYOUT_NAMES[project.layout]}.</span> This
                project has the same layout for everyone. Text size and spacing are yours to choose.
              </p>
            ) : (
              <fieldset>
                <legend className="mb-1 font-medium">Layout</legend>
                <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
                  <Option
                    name={`${id}-layout`}
                    checked={choice.layout === null}
                    onPick={() => {
                      view.choose({ ...choice, layout: null });
                      onLayout();
                    }}
                    title="As the project has it"
                    detail={`Now ${LAYOUT_NAMES[project.layout].toLowerCase()}. It changes when the project does.`}
                  />
                  {WORK_LAYOUTS.map((layout) => (
                    <Option
                      key={layout}
                      name={`${id}-layout`}
                      checked={choice.layout === layout}
                      onPick={() => {
                        view.choose({ ...choice, layout });
                        onLayout();
                      }}
                      title={LAYOUT_NAMES[layout]}
                      detail={describeLayout(layout, kind)}
                    />
                  ))}
                </div>
              </fieldset>
            ))}
          <div className="flex flex-wrap gap-x-10 gap-y-4">
            <Steps
              legend="Text size"
              name={`${id}-size`}
              steps={TEXT_SIZES}
              names={TEXT_SIZE_NAMES}
              value={choice.textSize}
              onPick={(textSize) => view.choose({ ...choice, textSize })}
            />
            <Steps
              legend="Spacing"
              name={`${id}-density`}
              steps={DENSITIES}
              names={DENSITY_NAMES}
              value={choice.density}
              onPick={(density) => view.choose({ ...choice, density })}
            />
          </div>
          <p className="text-xs text-slate-500">
            Kept in your account for all tasks of this kind ({kindName}), on any computer.
          </p>
          <p role="status" className={cx('text-xs text-amber-700', !view.unsaved && 'sr-only')}>
            {view.unsaved
              ? 'This choice could not be saved. It holds until you leave the page; choose again to retry.'
              : ''}
          </p>
        </div>
      )}
    </>
  );
}

function Option({
  name,
  checked,
  onPick,
  title,
  detail,
}: {
  name: string;
  checked: boolean;
  onPick: () => void;
  title: string;
  detail: string;
}) {
  const detailId = useId();
  return (
    <div className="flex gap-2">
      <input
        type="radio"
        id={`${detailId}-input`}
        name={name}
        checked={checked}
        onChange={onPick}
        aria-describedby={detailId}
        className="mt-1 h-4 w-4 shrink-0"
      />
      <div>
        <label htmlFor={`${detailId}-input`} className="inline-block min-h-6 font-medium">
          {title}
        </label>
        <p id={detailId} className="text-xs text-slate-600">
          {detail}
        </p>
      </div>
    </div>
  );
}

function Steps<T extends string>({
  legend,
  name,
  steps,
  names,
  value,
  onPick,
}: {
  legend: string;
  name: string;
  steps: readonly T[];
  names: Record<T, string>;
  value: T;
  onPick: (step: T) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-1 font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {steps.map((step) => (
          <label key={step} className="flex min-h-6 items-center gap-1.5">
            <input
              type="radio"
              name={name}
              value={step}
              checked={value === step}
              onChange={() => onPick(step)}
              className="h-4 w-4"
            />
            {names[step]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
