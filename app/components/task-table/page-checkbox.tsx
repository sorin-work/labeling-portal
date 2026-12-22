import { useEffect, useRef } from 'react';

/** Picks or lets go of all tasks on this page. */
export function PageCheckbox({
  state,
  disabled,
  onChange,
}: {
  state: 'none' | 'some' | 'all';
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={state === 'all'}
      disabled={disabled}
      onChange={(event) => onChange(event.target.checked)}
      aria-label="Select all tasks on this page"
    />
  );
}
