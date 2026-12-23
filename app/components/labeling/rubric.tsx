import { cx } from '../ui';

/**
 * The parts of an interface that scores responses on a rubric and asks why:
 * a comparison of two and a ranking of several.
 */

/**
 * One score row: real radio buttons, so the group is one tab stop and the
 * arrow keys choose, as in any radio group. The digits are handled by the
 * interface, which finds the group through `data-score-group`.
 */
export function ScoreButtons({
  name,
  label,
  group,
  value,
  onPick,
  readOnly,
}: {
  name: string;
  label: string;
  /** what `data-score-group` says, for the interface to find it by */
  group: string;
  value: number | undefined;
  onPick: (n: number) => void;
  readOnly?: boolean;
}) {
  return (
    <div className="flex gap-1" role="radiogroup" aria-label={label} data-score-group={group}>
      {[1, 2, 3, 4, 5].map((n) => (
        <label key={n} className="relative">
          <input
            type="radio"
            name={name}
            value={n}
            checked={value === n}
            disabled={readOnly}
            onChange={() => onPick(n)}
            className="peer sr-only"
          />
          <span
            className={cx(
              'grid h-7 w-7 place-items-center rounded text-xs font-medium ring-1',
              'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-indigo-600',
              value === n ? 'bg-indigo-600 text-white ring-indigo-600' : 'bg-white ring-slate-300',
              !readOnly && 'cursor-pointer',
              !readOnly && value !== n && 'hover:bg-slate-50',
            )}
          >
            {n}
          </span>
        </label>
      ))}
    </div>
  );
}

/** Puts the cursor on a score group: on the score that is wanted, else on the first. */
export function focusScores(root: HTMLElement | null, group: string, wanted?: number) {
  const row = Array.from(root?.querySelectorAll<HTMLElement>('[data-score-group]') ?? []).find(
    (el) => el.dataset.scoreGroup === group,
  );
  const inputs = Array.from(row?.querySelectorAll<HTMLInputElement>('input') ?? []);
  (inputs.find((input) => Number(input.value) === wanted) ?? inputs[0])?.focus();
}

/** The score group that has the focus, or null. */
export function focusedScores(root: HTMLElement | null): string | null {
  const at = document.activeElement?.closest<HTMLElement>('[data-score-group]');
  return at && root?.contains(at) ? (at.dataset.scoreGroup ?? null) : null;
}

/** Why, in the annotator's own words, with how much is asked for. */
export function Rationale({
  id,
  value,
  onChange,
  minLength,
  placeholder,
  readOnly,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  minLength: number;
  placeholder: string;
  readOnly?: boolean;
}) {
  const length = value.trim().length;
  return (
    <div>
      <label
        htmlFor={id}
        className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500"
      >
        Rationale
      </label>
      <textarea
        id={id}
        rows={4}
        readOnly={readOnly}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="block w-full rounded-md px-3 py-2 text-sm ring-1 ring-slate-300 focus:ring-2 focus:ring-indigo-600"
      />
      {!readOnly && (
        <p className={cx('mt-1 text-xs', length < minLength ? 'text-amber-700' : 'text-slate-500')}>
          {length} / {minLength} characters minimum
        </p>
      )}
    </div>
  );
}
