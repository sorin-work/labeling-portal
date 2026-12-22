import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react';

import { builderAction, builderHelp, keyName } from '~/domain/hotkeys';
import type { FormComponentType } from '~/domain/form-schema';
import type { SchemaChange } from '~/domain/schema-diff';
import {
  canMoveSection,
  componentName,
  describeCondition,
  isQuestion,
  problemAt,
  sectionOf,
  typeName,
  type DraftComponent,
  type DraftProblem,
  type FormDraft,
} from '~/domain/task-builder';

import { Badge, cx } from '../ui';

import { ChangeNotes } from './changes';
import { SignButton } from './fields';
import { Icon } from './icons';
import { DropLine } from './row-list';
import type { useDragSort } from './use-drag-sort';

export type CanvasActions = {
  pick: (index: number) => void;
  move: (from: number, to: number) => void;
  moveSection: (index: number, step: -1 | 1) => void;
  duplicate: (index: number) => void;
  remove: (index: number) => void;
  /** puts the focus on the first control of the picked component */
  properties: () => void;
};

/** Which part of which card gets the focus after the next render. */
export type FocusWish = { index: number; part: 'card' | 'up' | 'down' | 'copy' | 'remove' };

/**
 * The page in its order, one card for each component. The cards are one tab
 * stop, the picked one: the arrows go through them, and Tab goes on to its
 * buttons and then to its properties. Every move has a button and a key.
 */
export function Canvas({
  draft,
  picked,
  problems,
  changesOf,
  drag,
  actions,
  wish,
}: {
  draft: FormDraft;
  picked: number | null;
  problems: DraftProblem[];
  changesOf: (component: DraftComponent) => SchemaChange[];
  drag: ReturnType<typeof useDragSort<FormComponentType>>;
  actions: CanvasActions;
  wish: RefObject<FocusWish | null>;
}) {
  const list = useRef<HTMLOListElement>(null);
  const { components } = draft;
  const last = components.length - 1;
  const stop = picked ?? 0;

  useEffect(() => {
    const want = wish.current;
    if (!want) return;
    wish.current = null;
    list.current?.children[want.index]
      ?.querySelector<HTMLElement>(`[data-part="${want.part}"]`)
      ?.focus();
  });

  // the picked card stays in sight, also when it was added from the palette;
  // only the canvas scrolls for it, never the page
  useEffect(() => {
    const card = picked === null ? null : list.current?.children[picked];
    const view = list.current?.closest('[data-scroll]');
    if (!card || !view) return;
    const [inner, outer] = [card.getBoundingClientRect(), view.getBoundingClientRect()];
    if (inner.bottom > outer.bottom - 8) view.scrollTop += inner.bottom - outer.bottom + 8;
    else if (inner.top < outer.top + 8) view.scrollTop += inner.top - outer.top - 8;
  }, [picked, components.length]);

  const goTo = (index: number) => {
    if (index < 0 || index > last) return;
    wish.current = { index, part: 'card' };
    actions.pick(index);
    // nothing renders again when it is picked already
    list.current?.children[index]?.querySelector<HTMLElement>('[data-part="card"]')?.focus();
  };

  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const key = keyName(event.nativeEvent);
    if (key === null) return;
    const hit = builderAction(key, {
      canvas: true,
      full: false,
      typing: false,
      repeat: event.repeat,
    });
    switch (hit?.action) {
      case 'step':
        goTo(index + (hit.index === 0 ? -1 : 1));
        break;
      case 'ends':
        goTo(hit.index === 0 ? 0 : last);
        break;
      case 'move':
        actions.move(index, index + (hit.index === 0 ? -1 : 1));
        break;
      case 'properties':
        actions.pick(index);
        actions.properties();
        break;
      case 'duplicate':
        actions.duplicate(index);
        break;
      case 'remove':
        actions.remove(index);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  return (
    <div {...drag.rest} className="pb-6">
      <ol ref={list} aria-label="The page" className="space-y-2">
        {components.map((component, index) => {
          const active = picked === index;
          const inSection = component.type !== 'section' && sectionOf(components, index) !== -1;
          const problem = problemAt(problems, ['components', index], true);
          const name = componentName(component);
          return (
            <li
              key={index}
              {...drag.item(index)}
              {...drag.grip(index)}
              className={cx(
                'relative rounded-md bg-white ring-1',
                inSection && 'ml-4',
                component.type === 'section' && index > 0 && 'mt-4',
                active ? 'shadow-sm ring-2 ring-indigo-600' : 'ring-slate-200 hover:ring-slate-300',
                drag.dragging === index && 'opacity-50',
              )}
            >
              {drag.line === index && <DropLine />}
              {drag.line === components.length && index === last && <DropLine below />}
              <button
                type="button"
                data-part="card"
                tabIndex={index === stop ? 0 : -1}
                aria-current={active || undefined}
                onClick={() => actions.pick(index)}
                onKeyDown={(event) => onKeyDown(event, index)}
                className={cx(
                  'flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left',
                  component.type === 'section' && 'bg-slate-100',
                )}
              >
                <span className="mt-0.5 text-indigo-600">
                  <Icon of={component.type} />
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className={cx(
                      'line-clamp-2 break-words text-sm text-slate-900',
                      component.type === 'section' || component.type === 'heading'
                        ? 'font-semibold'
                        : 'font-medium',
                    )}
                  >
                    {name}
                  </span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
                    <span>{typeName(component.type)}</span>
                    {isQuestion(component) && component.required === false && <span>optional</span>}
                    {draft.mainInput === component.id && <Badge tone="indigo">Main question</Badge>}
                    {component.showWhen && (
                      <Badge tone="sky">
                        Only if {describeCondition(draft, component.showWhen)}
                      </Badge>
                    )}
                  </span>
                  {problem && <span className="mt-1 block text-xs text-rose-700">{problem}</span>}
                </span>
                <span
                  aria-hidden
                  title="Drag to move"
                  className="hidden cursor-grab text-slate-500 [@media(pointer:fine)]:block"
                >
                  <Icon of="grip" />
                </span>
              </button>
              {active && (
                <div
                  role="group"
                  aria-label={`${name}: move, copy, remove`}
                  className="flex flex-wrap items-center gap-0.5 border-t border-slate-100 px-1.5 py-1"
                >
                  <SignButton
                    label="Move up"
                    sign={<Icon of="up" />}
                    part="up"
                    off={index === 0}
                    onClick={() => actions.move(index, index - 1)}
                  />
                  <SignButton
                    label="Move down"
                    sign={<Icon of="down" />}
                    part="down"
                    off={index === last}
                    onClick={() => actions.move(index, index + 1)}
                  />
                  <SignButton
                    label="Duplicate"
                    sign={<Icon of="copy" />}
                    part="copy"
                    onClick={() => actions.duplicate(index)}
                  />
                  <SignButton
                    label="Remove"
                    sign={<Icon of="remove" />}
                    part="remove"
                    danger
                    onClick={() => actions.remove(index)}
                  />
                  {component.type === 'section' && (
                    <span className="ml-auto flex gap-1 text-xs">
                      {([-1, 1] as const).map((step) => (
                        <button
                          key={step}
                          type="button"
                          aria-disabled={!canMoveSection(draft, index, step) || undefined}
                          onClick={() => actions.moveSection(index, step)}
                          className={cx(
                            'rounded-md px-2 py-1 font-medium text-slate-700 ring-1 ring-slate-200',
                            canMoveSection(draft, index, step)
                              ? 'hover:bg-slate-50'
                              : 'cursor-not-allowed opacity-40',
                          )}
                        >
                          Whole section {step === -1 ? 'up' : 'down'}
                        </button>
                      ))}
                    </span>
                  )}
                </div>
              )}
              <div className="px-2.5 pb-1.5 empty:hidden">
                <ChangeNotes changes={changesOf(component)} />
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** The keys of the builder, from the key map. */
export function BuilderKeys() {
  return (
    <details className="text-xs text-slate-600">
      <summary className="cursor-pointer">Keys</summary>
      <dl className="mt-1 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5">
        {builderHelp().map((row) => (
          <div key={row.label} className="contents">
            <dt className="font-mono">{row.keys}</dt>
            <dd>{row.label}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
