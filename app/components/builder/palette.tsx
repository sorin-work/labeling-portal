import { useRef, useState, type DragEvent, type KeyboardEvent } from 'react';

import type { FormComponentType } from '~/domain/form-schema';
import { COMPONENTS, GROUP_NAMES, type ComponentGroup } from '~/domain/task-builder';

import { cx } from '../ui';

import { Icon } from './icons';

const GROUPS = Object.keys(GROUP_NAMES) as ComponentGroup[];

/**
 * What can be put on the page. One tab stop: the arrow keys go through it, and
 * Enter or a click adds the part after the picked one. It can be dragged to a
 * place too.
 */
export function Palette({
  onAdd,
  full,
  carry,
}: {
  onAdd: (type: FormComponentType) => void;
  /** the page has all the components it may have */
  full: boolean;
  carry: (type: FormComponentType) => {
    draggable: boolean;
    onDragStart: (event: DragEvent) => void;
    onDragEnd: () => void;
  };
}) {
  const [at, setAt] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const last = COMPONENTS.length - 1;
    const next =
      step !== undefined
        ? (at + step + COMPONENTS.length) % COMPONENTS.length
        : event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? last
            : null;
    if (next === null || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    setAt(next);
    bar.current?.querySelectorAll('button')[next]?.focus();
  };

  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label="Add a component"
      onKeyDown={onKeyDown}
      className="flex flex-wrap gap-x-4 gap-y-2 @7xl:flex-col @7xl:flex-nowrap @7xl:gap-3"
    >
      {GROUPS.map((group) => (
        <div key={group} role="group" aria-label={GROUP_NAMES[group]}>
          <div
            aria-hidden
            className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500"
          >
            {GROUP_NAMES[group]}
          </div>
          <div className="flex flex-wrap gap-1.5 @7xl:flex-col">
            {COMPONENTS.map((component, index) =>
              component.group !== group ? null : (
                <button
                  key={component.type}
                  type="button"
                  title={component.about}
                  tabIndex={index === at ? 0 : -1}
                  aria-disabled={full || undefined}
                  {...(full ? {} : carry(component.type))}
                  onFocus={() => setAt(index)}
                  onClick={() => onAdd(component.type)}
                  className={cx(
                    'inline-flex items-center gap-2 rounded-md bg-white px-2.5 py-1.5 text-left text-sm text-slate-700 shadow-sm ring-1 ring-slate-200',
                    full
                      ? 'cursor-not-allowed opacity-40'
                      : 'cursor-grab hover:text-indigo-700 hover:ring-indigo-300',
                  )}
                >
                  <span className="text-indigo-600">
                    <Icon of={component.type} />
                  </span>
                  {component.name}
                </button>
              ),
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
