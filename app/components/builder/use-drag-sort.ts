import { useState, type DragEvent } from 'react';

/**
 * Drag and drop for one list, on top of the buttons and keys that do the same.
 * An item of the list moves; something from outside (`carry`, the palette) is
 * put in. `line` is where it would land: before the item with that index.
 */
export function useDragSort<T>({
  count,
  onMove,
  onInsert,
}: {
  count: number;
  /** `to` is the item's index after the move */
  onMove: (from: number, to: number) => void;
  onInsert?: (what: T, at: number) => void;
}) {
  const [held, setHeld] = useState<{ from: number } | { what: T } | null>(null);
  const [line, setLine] = useState<number | null>(null);

  const start = (event: DragEvent, next: { from: number } | { what: T }) => {
    event.stopPropagation();
    event.dataTransfer.effectAllowed = 'from' in next ? 'move' : 'copy';
    // Firefox only drags what carries data; it is of no use outside
    event.dataTransfer.setData('text/x-labeling-portal', '');
    setHeld(next);
  };
  const end = () => {
    setHeld(null);
    setLine(null);
  };
  const over = (event: DragEvent, at: number) => {
    if (!held) return; // a file, or text from elsewhere
    event.preventDefault();
    event.stopPropagation();
    if (at !== line) setLine(at);
  };
  const drop = (event: DragEvent) => {
    if (!held) return;
    event.preventDefault();
    event.stopPropagation();
    if (line !== null) {
      if ('from' in held) {
        const to = line > held.from ? line - 1 : line;
        if (to !== held.from) onMove(held.from, to);
      } else {
        onInsert?.(held.what, line);
      }
    }
    end();
  };
  const half = (event: DragEvent, index: number) => {
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientY < box.top + box.height / 2 ? index : index + 1;
  };

  // no line where nothing would change
  const still = held && 'from' in held && (line === held.from || line === held.from + 1);

  return {
    line: still ? null : line,
    dragging: held && 'from' in held ? held.from : null,
    /** on each item of the list */
    item: (index: number) => ({
      onDragOver: (event: DragEvent) => over(event, half(event, index)),
      onDrop: drop,
    }),
    /** on what is picked up to move an item: the item itself or its handle */
    grip: (index: number) => ({
      draggable: true,
      onDragStart: (event: DragEvent) => start(event, { from: index }),
      onDragEnd: end,
    }),
    /** on something outside the list that can be put into it */
    carry: (what: T) => ({
      draggable: true,
      onDragStart: (event: DragEvent) => start(event, { what }),
      onDragEnd: end,
    }),
    /** on the space around the items: the end of the list */
    rest: {
      onDragOver: (event: DragEvent) => over(event, count),
      onDrop: drop,
    },
  };
}
