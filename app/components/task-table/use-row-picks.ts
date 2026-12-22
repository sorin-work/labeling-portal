import { useRef, type ChangeEvent, type KeyboardEvent } from 'react';

export type RowSelection = {
  picked: ReadonlySet<string>;
  /** all that the filter finds is selected, on every page */
  everything: boolean;
  /** how many can be picked one by one */
  max: number;
  onChange: (picked: ReadonlySet<string>) => void;
};

const STEPS: Record<string, number> = { ArrowDown: 1, ArrowUp: -1 };
/** Cards stand next to each other as well as below each other. */
const CARD_STEPS: Record<string, number> = { ...STEPS, ArrowRight: 1, ArrowLeft: -1 };

/**
 * Picking the tasks of a page with their checkboxes, for the table and the
 * gallery. From one of those the up and down arrows go to the next task's
 * (in the gallery left and right too), and with Shift they take the task
 * along, as a click with Shift does for all tasks in between. These keys only
 * work on the checkboxes, which is why they are not in the page-wide key map.
 *
 * `list` goes on the element around the checkboxes, and nothing else in it
 * may be an input.
 */
export function useRowPicks<E extends HTMLElement>(
  rows: ReadonlyArray<{ id: string }>,
  selection: RowSelection | null,
  { cards = false } = {},
) {
  const list = useRef<E>(null);
  const lastRow = useRef<number | null>(null);

  const pick = (indexes: number[], on: boolean) => {
    if (!selection) return;
    const next = new Set(selection.picked);
    for (const i of indexes) {
      if (!on) next.delete(rows[i].id);
      else if (next.size < selection.max) next.add(rows[i].id);
    }
    selection.onChange(next);
  };
  const onRow = (index: number) => (event: ChangeEvent<HTMLInputElement>) => {
    const from = lastRow.current;
    const range = (event.nativeEvent as MouseEvent).shiftKey && from !== null && from < rows.length;
    const [a, b] = range ? [Math.min(from, index), Math.max(from, index)] : [index, index];
    lastRow.current = index;
    pick(
      Array.from({ length: b - a + 1 }, (_, i) => a + i),
      event.target.checked,
    );
  };
  const onKeyDown = (event: KeyboardEvent<E>) => {
    const step = (cards ? CARD_STEPS : STEPS)[event.key];
    if (!step || event.ctrlKey || event.metaKey || event.altKey) return;
    const boxes = [...(list.current?.querySelectorAll<HTMLInputElement>('input') ?? [])];
    const at = boxes.indexOf(event.target as HTMLInputElement);
    const to = at + step;
    if (at < 0) return;
    event.preventDefault();
    if (!boxes[to]) return;
    boxes[to].focus();
    if (event.shiftKey) {
      pick([to], boxes[at].checked);
      lastRow.current = to;
    }
  };
  const isPicked = (id: string) =>
    selection !== null && (selection.everything || selection.picked.has(id));
  const chosen = rows.filter((r) => isPicked(r.id)).length;

  return {
    list,
    onKeyDown,
    onRow,
    isPicked,
    /** for `PageCheckbox`: how much of this page is picked, and picking all of it */
    page: {
      state: chosen === 0 ? 'none' : chosen === rows.length ? 'all' : 'some',
      onChange: (on: boolean) =>
        pick(
          rows.map((_, i) => i),
          on,
        ),
    } as const,
  };
}
