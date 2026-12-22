import { useId } from 'react';

/** A labelled box for a few sentences: a comment to a batch, a note, a reply. */
export function TextField({
  label,
  hint,
  name,
  max,
  required,
  defaultValue,
  rows = 3,
}: {
  label: string;
  hint?: string;
  name: string;
  max: number;
  required?: boolean;
  defaultValue?: string;
  rows?: number;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-slate-700">
        {label}
      </label>
      <textarea
        id={id}
        name={name}
        rows={rows}
        required={required}
        maxLength={max}
        defaultValue={defaultValue}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className="mt-1 block w-full rounded-md px-3 py-2 text-sm ring-1 ring-slate-300"
      />
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-xs text-slate-600">
          {hint}
        </p>
      )}
    </div>
  );
}
