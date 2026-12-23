import { createContext, useId, useState, type ReactNode } from 'react';

import { cx, Input } from '../ui';

/**
 * The controls of the builder. None of them has a name, so nothing of them is
 * posted: the project form posts the schema text and nothing else.
 */

/**
 * The id of the project form, which the builder stands outside of. A control
 * that must keep the project from being saved belongs to it by this id.
 */
export const ProjectFormId = createContext<string | undefined>(undefined);

export const boxClass =
  'block w-full rounded-md border-0 bg-white px-3 py-2 text-sm shadow-sm ring-1 ring-slate-300 focus:ring-2 focus:ring-indigo-600';

/** A label with its control, hint and problem, tied together for screen readers. */
export function Labelled({
  label,
  hint,
  problem,
  children,
}: {
  label: string;
  hint?: ReactNode;
  problem?: string;
  children: (control: {
    id: string;
    'aria-describedby': string | undefined;
    'aria-invalid': true | undefined;
  }) => ReactNode;
}) {
  const id = useId();
  const about = problem || hint;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium text-slate-700">
        {label}
      </label>
      {children({
        id,
        'aria-describedby': about ? `${id}-about` : undefined,
        'aria-invalid': problem ? true : undefined,
      })}
      {about && (
        <p
          id={`${id}-about`}
          className={cx('text-xs', problem ? 'text-rose-700' : 'text-slate-500')}
        >
          {about}
        </p>
      )}
    </div>
  );
}

type Common = { label: string; hint?: ReactNode; problem?: string };

export function TextBox({
  value,
  onChange,
  maxLength,
  placeholder,
  options,
  mono,
  ...common
}: Common & {
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
  placeholder?: string;
  /** offered while typing; anything else can be typed too */
  options?: readonly string[];
  mono?: boolean;
}) {
  const list = useId();
  return (
    <Labelled {...common}>
      {(control) => (
        <>
          <Input
            {...control}
            value={value}
            maxLength={maxLength}
            placeholder={placeholder}
            autoComplete="off"
            list={options?.length ? list : undefined}
            className={cx(mono && 'font-mono')}
            onChange={(event) => onChange(event.target.value)}
          />
          {options && options.length > 0 && (
            <datalist id={list}>
              {options.map((option) => (
                <option key={option} value={option} />
              ))}
            </datalist>
          )}
        </>
      )}
    </Labelled>
  );
}

export function NumberBox({
  value,
  onChange,
  min,
  max,
  step,
  placeholder,
  ...common
}: Common & {
  value: number | undefined;
  /** `undefined` when the box is empty */
  onChange: (value: number | undefined) => void;
  min?: number;
  max?: number;
  step?: number | 'any';
  placeholder?: string;
}) {
  return (
    <Labelled {...common}>
      {(control) => (
        <Input
          {...control}
          type="number"
          value={value ?? ''}
          min={min}
          max={max}
          step={step}
          placeholder={placeholder}
          onChange={(event) => {
            const typed = event.target.value === '' ? NaN : Number(event.target.value);
            onChange(Number.isFinite(typed) ? typed : undefined);
          }}
        />
      )}
    </Labelled>
  );
}

export function SelectBox({
  value,
  onChange,
  options,
  ...common
}: Common & {
  value: string;
  onChange: (value: string) => void;
  options: ReadonlyArray<{ value: string; label: string }>;
}) {
  return (
    <Labelled {...common}>
      {(control) => (
        <select
          {...control}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className={boxClass}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </Labelled>
  );
}

export function TickBox({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div>
      <label className="flex items-start gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          aria-describedby={hint ? id : undefined}
          className="mt-0.5"
        />
        {label}
      </label>
      {hint && (
        <p id={id} className="ml-5 text-xs text-slate-500">
          {hint}
        </p>
      )}
    </div>
  );
}

/**
 * A text that counts once it is finished: on Enter, or when the focus leaves.
 * For ids and stored values, which other parts of the schema point at. While
 * half typed they could be somebody else's. Escape goes back.
 */
export function useCommitted(value: string, onCommit: (typed: string) => string | null) {
  const [typed, setTyped] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState(value);
  // changed from outside: undo, or an id that follows its question
  if (shown !== value) {
    setShown(value);
    setTyped(value);
    setError(null);
  }
  const commit = () => {
    if (typed === value) return setError(null);
    const refused = onCommit(typed);
    setError(refused);
    // what was taken without its outer spaces shows that way
    if (!refused) setTyped(typed.trim());
  };
  return {
    error,
    box: {
      value: typed,
      onChange: (event: { target: { value: string } }) => setTyped(event.target.value),
      onBlur: commit,
      onKeyDown: (event: React.KeyboardEvent) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        } else if (event.key === 'Escape' && (typed !== value || error)) {
          event.stopPropagation();
          setTyped(value);
          setError(null);
        }
      },
    },
  };
}

export function CommittedBox({
  label,
  hint,
  value,
  onCommit,
}: {
  label: string;
  hint?: string;
  value: string;
  /** takes the text, or says why not */
  onCommit: (typed: string) => string | null;
}) {
  const { box, error } = useCommitted(value, onCommit);
  return (
    <>
      <Labelled label={label} hint={hint} problem={error ?? undefined}>
        {(control) => (
          <Input {...control} {...box} maxLength={64} autoComplete="off" className="font-mono" />
        )}
      </Labelled>
      {error && (
        <p role="alert" className="sr-only">
          {error}. It is still {value}.
        </p>
      )}
    </>
  );
}

/** A small square button with a sign on it. `off` keeps it focusable, so the focus is never lost. */
export function SignButton({
  label,
  sign,
  off,
  onClick,
  part,
  danger,
}: {
  label: string;
  sign: ReactNode;
  off?: boolean;
  onClick: () => void;
  /** a name for the list around it to find the button by */
  part?: string;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-disabled={off || undefined}
      data-part={part}
      onClick={() => {
        if (!off) onClick();
      }}
      className={cx(
        'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-sm',
        off
          ? 'cursor-not-allowed opacity-40'
          : danger
            ? 'text-slate-600 hover:bg-rose-50 hover:text-rose-700'
            : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
      )}
    >
      {sign}
    </button>
  );
}
