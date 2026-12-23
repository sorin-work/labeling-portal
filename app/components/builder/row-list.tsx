import {
  useEffect,
  useId,
  useRef,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

import { movedTo, pastedNames } from '~/domain/task-builder';

import { cx } from '../ui';

import { SignButton } from './fields';
import { Icon } from './icons';
import { useDragSort } from './use-drag-sort';

/** Spread on the text box of a row: Enter adds a row, Backspace in an empty one removes it. */
export type RowBox = {
  'data-part': 'box';
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onPaste: (event: ClipboardEvent<HTMLInputElement>) => void;
};

/**
 * A list the manager can add to, reorder and take from: labels, entity types,
 * rubric dimensions, choices. The rows themselves are the caller's. After
 * every edit the focus is on the row it was about.
 */
export function RowList({
  legend,
  hint,
  noun,
  names,
  max,
  problem,
  onAdd,
  onMove,
  onRemove,
  say,
  row,
  under,
  footer,
}: {
  legend: string;
  hint?: ReactNode;
  /** what one row is: "label" */
  noun: string;
  /** what each row is called when it moves or goes */
  names: string[];
  max: number;
  problem?: string;
  /** puts rows in at a place: empty ones, or pasted names */
  onAdd: (at: number, names?: string[]) => void;
  onMove: (from: number, to: number, said: string) => void;
  onRemove: (index: number) => void;
  say: (said: string) => void;
  row: (index: number, box: RowBox) => ReactNode;
  /** more about a row, under it and its buttons, as wide as the list */
  under?: (index: number) => ReactNode;
  footer?: ReactNode;
}) {
  const list = useRef<HTMLOListElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const wanted = useRef<{ row: number; part: string } | null>(null);
  const about = useId();
  const count = names.length;
  const full = count >= max;

  // after the rows have changed: the focus goes where the edit happened
  useEffect(() => {
    const want = wanted.current;
    if (!want) return;
    wanted.current = null;
    const item = list.current?.children[Math.min(want.row, count - 1)];
    // a row can hold a list of its own, whose buttons have the same names
    const target = [
      ...(item?.querySelectorAll<HTMLElement>(`[data-part="${want.part}"]`) ?? []),
    ].find((element) => element.closest('ol') === list.current);
    (target ?? add.current)?.focus();
  });

  const nameOf = (index: number) => names[index].trim() || `${noun} ${index + 1}`;
  const addAt = (at: number, pasted?: string[]) => {
    if (full) return say(`At most ${max}. Remove one first.`);
    const last = at + Math.min(pasted?.length ?? 1, max - count) - 1;
    wanted.current = { row: last, part: 'box' };
    onAdd(at, pasted);
  };
  const move = (from: number, to: number, part: string) => {
    if (to < 0 || to >= count) return;
    wanted.current = { row: to, part };
    onMove(from, to, movedTo(nameOf(from), to, count));
  };
  const remove = (index: number, part: string) => {
    wanted.current = { row: Math.max(0, part === 'box' ? index - 1 : index), part };
    onRemove(index);
  };
  const drag = useDragSort<never>({ count, onMove: (from, to) => move(from, to, 'box') });

  const box = (index: number): RowBox => ({
    'data-part': 'box',
    onKeyDown: (event) => {
      if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
        event.preventDefault();
        addAt(index + 1);
      } else if (event.key === 'Backspace' && event.currentTarget.value === '' && count > 1) {
        event.preventDefault();
        remove(index, 'box');
      }
    },
    // a column copied from a sheet becomes a row each
    onPaste: (event) => {
      const lines = pastedNames(event.clipboardData.getData('text'));
      if (lines.length < 2) return;
      event.preventDefault();
      const known = new Set(names.map((name) => name.trim().toLowerCase()));
      const fresh = lines.filter((line) => !known.has(line.toLowerCase()));
      if (fresh.length > 0) addAt(index + 1, fresh);
      const left = fresh.length - Math.min(fresh.length, max - count);
      say(
        `Added ${fresh.length - left} of ${lines.length} pasted lines.${
          left > 0 ? ` There is no room for ${left}.` : ''
        }${fresh.length < lines.length ? ' The others are in the list already.' : ''}`,
      );
    },
  });

  return (
    <fieldset className="min-w-0" aria-describedby={problem || hint ? about : undefined}>
      <legend className="text-sm font-medium text-slate-700">
        {legend}{' '}
        <span className="font-normal text-slate-500">
          ({count} of at most {max})
        </span>
      </legend>
      {(problem || hint) && (
        <p id={about} className={cx('text-xs', problem ? 'text-rose-700' : 'text-slate-500')}>
          {problem || hint}
        </p>
      )}
      <ol ref={list} className="mt-2 space-y-1.5">
        {names.map((_, index) => (
          <li
            key={index}
            {...drag.item(index)}
            className={cx('relative rounded-md', drag.dragging === index && 'opacity-50')}
          >
            {drag.line === index && <DropLine />}
            {drag.line === count && index === count - 1 && <DropLine below />}
            <div className="flex items-start gap-1">
              <span
                {...drag.grip(index)}
                title="Drag to move"
                className="hidden h-9 w-5 shrink-0 cursor-grab items-center justify-center text-slate-500 [@media(pointer:fine)]:flex"
              >
                <Icon of="grip" />
              </span>
              <div className="min-w-0 flex-1">{row(index, box(index))}</div>
              <div className="flex shrink-0 pt-0.5">
                <SignButton
                  label={`Move ${nameOf(index)} up`}
                  sign={<Icon of="up" />}
                  part="up"
                  off={index === 0}
                  onClick={() => move(index, index - 1, 'up')}
                />
                <SignButton
                  label={`Move ${nameOf(index)} down`}
                  sign={<Icon of="down" />}
                  part="down"
                  off={index === count - 1}
                  onClick={() => move(index, index + 1, 'down')}
                />
                <SignButton
                  label={`Remove ${nameOf(index)}`}
                  sign={<Icon of="remove" />}
                  part="remove"
                  danger
                  onClick={() => remove(index, 'remove')}
                />
              </div>
            </div>
            {under?.(index)}
          </li>
        ))}
      </ol>
      <button
        ref={add}
        type="button"
        aria-disabled={full || undefined}
        onClick={() => addAt(count)}
        className={cx(
          'mt-2 rounded-md px-2.5 py-1.5 text-sm font-medium text-indigo-700 ring-1 ring-indigo-200',
          full ? 'cursor-not-allowed opacity-40' : 'hover:bg-indigo-50',
        )}
      >
        + Add {/^[aeiou]/.test(noun) ? 'an' : 'a'} {noun}
      </button>
      {footer}
    </fieldset>
  );
}

/** Where a dragged item would land. */
export function DropLine({ below }: { below?: boolean }) {
  return (
    <span
      aria-hidden
      className={cx(
        'pointer-events-none absolute inset-x-0 z-10 h-0.5 rounded bg-indigo-600',
        below ? '-bottom-1' : '-top-1',
      )}
    />
  );
}
