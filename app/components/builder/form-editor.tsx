import { useRef } from 'react';

import type { FormComponentType } from '~/domain/form-schema';
import {
  addComponent,
  componentName,
  duplicateComponent,
  hasRoom,
  moveComponent,
  moveSection,
  putBack,
  removeComponent,
  typeName,
  type DraftComponent,
  type FormDraft,
  type FormEdit,
} from '~/domain/task-builder';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';

import { cx } from '../ui';

import { BuilderKeys, Canvas, type FocusWish } from './canvas';
import { ChangeNotes } from './changes';
import { Icon } from './icons';
import { Palette } from './palette';
import { Properties } from './properties';
import { useDragSort } from './use-drag-sort';
import type { TaskBuilderState } from './use-task-builder';

/** Palette, canvas and properties of a custom form: three cells of the builder's grid. */
export function FormEditor({
  builder,
  draft,
  columns,
  panel,
}: {
  builder: TaskBuilderState;
  draft: FormDraft;
  columns: string[];
  /** the height the scrolling parts may take */
  panel: string;
}) {
  const wish = useRef<FocusWish | null>(null);
  const properties = useRef<HTMLDivElement>(null);
  const { components } = draft;
  const picked =
    builder.picked !== null && builder.picked < components.length ? builder.picked : null;

  const apply = (edit: FormEdit, part?: FocusWish['part']) => {
    if (edit.draft === draft) {
      if (edit.said) builder.say(edit.said);
      return;
    }
    if (part && edit.picked !== null) wish.current = { index: edit.picked, part };
    builder.edit(edit.draft, { picked: edit.picked, said: edit.said });
  };
  const add = (type: FormComponentType, at: number) => apply(addComponent(draft, type, at));
  /** the button that was used keeps the focus, on the card where it is now */
  const part = (used: FocusWish['part']): FocusWish['part'] => {
    const at = document.activeElement?.getAttribute('data-part');
    return at === used ? used : 'card';
  };

  const drag = useDragSort<FormComponentType>({
    count: components.length,
    onMove: (from, to) => apply(moveComponent(draft, from, to), 'card'),
    onInsert: add,
  });

  // questions that stored answers use and the page no longer has
  const before = builder.saved?.draft;
  const lost =
    before?.kind === 'form'
      ? builder.changes.filter(
          (change) =>
            change.impact === 'breaking' &&
            change.component !== undefined &&
            !components.some((c) => c.id === change.component),
        )
      : [];

  const changesOf = (component: DraftComponent) =>
    builder.changes.filter((change) => change.component === component.id);

  return (
    <>
      <div className="@2xl:col-span-2 @5xl:col-span-3 @7xl:col-span-1">
        <Palette
          full={!hasRoom(draft)}
          carry={drag.carry}
          onAdd={(type) => add(type, picked === null ? components.length : picked + 1)}
        />
      </div>

      <div className="min-w-0">
        <PanelTitle>Page</PanelTitle>
        <div
          data-scroll
          className={cx('overflow-y-auto rounded-md bg-slate-50 p-3 ring-1 ring-slate-200', panel)}
        >
          {components.length === 0 ? (
            <div
              {...drag.rest}
              className={cx(
                'rounded-md border-2 border-dashed px-4 py-10 text-center text-sm',
                drag.line === null ? 'border-slate-300' : 'border-indigo-600 bg-indigo-50',
              )}
            >
              <p className="font-medium text-slate-800">The page is empty</p>
              <p className="mt-1 text-slate-600">
                Pick a component above or drag one here. Start with the task data annotators look
                at, then ask about it.
              </p>
              <button
                type="button"
                onClick={() =>
                  builder.edit(structuredClone(SCHEMA_TEMPLATES.form), {
                    picked: 0,
                    said: 'Started from the example. Undo empties the page again.',
                  })
                }
                className="mt-4 rounded-md bg-white px-3 py-1.5 font-medium text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-50"
              >
                Start from an example
              </button>
            </div>
          ) : (
            <Canvas
              draft={draft}
              picked={picked}
              problems={builder.problems}
              changesOf={changesOf}
              drag={drag}
              wish={wish}
              actions={{
                pick: builder.pick,
                move: (from, to) =>
                  apply(moveComponent(draft, from, to), part(to < from ? 'up' : 'down')),
                moveSection: (index, step) => apply(moveSection(draft, index, step), 'card'),
                duplicate: (index) => apply(duplicateComponent(draft, index), 'card'),
                remove: (index) => apply(removeComponent(draft, index), 'card'),
                properties: () =>
                  // the panel of a card that was only just picked is there after the render
                  window.setTimeout(() =>
                    properties.current
                      ?.querySelector<HTMLElement>('input, select, textarea')
                      ?.focus(),
                  ),
              }}
            />
          )}
        </div>
        {before?.kind === 'form' &&
          lost.map((change) => (
            <div key={change.component} className="mt-1">
              <ChangeNotes changes={[change]} />
              <button
                type="button"
                onClick={() => apply(putBack(draft, before, change.component!), 'card')}
                className="mt-1 rounded-md px-2 py-1 text-xs font-medium text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-50"
              >
                Put it back
              </button>
            </div>
          ))}
        <div className="mt-2">
          <BuilderKeys />
        </div>
      </div>

      <div className="min-w-0">
        <PanelTitle>Properties</PanelTitle>
        <div
          // another component starts at the top, and half-typed ids start over
          key={picked}
          ref={properties}
          role="region"
          aria-label={
            picked === null ? 'Properties' : `Properties of ${componentName(components[picked])}`
          }
          className={cx('overflow-y-auto rounded-md p-3 ring-1 ring-slate-200', panel)}
        >
          {picked === null ? (
            <p className="text-sm text-slate-600">
              {components.length === 0
                ? 'Add a component to set it up here.'
                : 'Pick a component on the page to change it.'}
            </p>
          ) : (
            <>
              <p className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-800">
                <span className="text-indigo-600">
                  <Icon of={components[picked].type} />
                </span>
                {typeName(components[picked].type)}
              </p>
              <Properties builder={builder} draft={draft} index={picked} columns={columns} />
            </>
          )}
        </div>
      </div>
    </>
  );
}

export function PanelTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">{children}</h3>
  );
}
