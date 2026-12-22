import { useEffect, useRef, type RefObject } from 'react';

/**
 * Whether the form inside `root` still says what it said when it was filled
 * in. `filled` names what filled it. It compares what would be posted, so
 * edits by button or by dragging count like typing does.
 */
export function useFormChanged(root: RefObject<HTMLElement | null>, filled: string) {
  const before = useRef<string | null>(null);
  useEffect(() => {
    before.current = contents(root.current);
  }, [root, filled]);
  return () => before.current !== null && contents(root.current) !== before.current;
}

function contents(root: HTMLElement | null): string | null {
  const form = root?.querySelector('form');
  return form ? JSON.stringify([...new FormData(form)]) : null;
}
