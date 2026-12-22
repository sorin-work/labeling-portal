import type { ReactNode } from 'react';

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
  hint?: ReactNode;
  name: string;
  max: number;
  required?: boolean;
  defaultValue?: string;
  rows?: number;
}) {
  return (
    <label className="block text-sm font-medium text-slate-700">
      {label}
      <textarea
        name={name}
        rows={rows}
        required={required}
        maxLength={max}
        defaultValue={defaultValue}
        className="mt-1 block w-full rounded-md px-3 py-2 font-normal ring-1 ring-slate-300"
      />
      {hint && <span className="mt-1 block text-xs font-normal text-slate-600">{hint}</span>}
    </label>
  );
}
