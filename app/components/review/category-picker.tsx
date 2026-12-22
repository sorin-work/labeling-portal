import type { Ref } from 'react';

import { Badge, cx } from '../ui';

/**
 * What was wrong, picked from the project's list: checkboxes that look like
 * buttons. Nothing has to be touched to approve. The number in front of each is
 * its key, which counts while the focus is in here (the `picking` mode of the
 * review page); without `onFocusChange` there are no keys and no numbers.
 */
export function CategoryPicker({
  categories,
  picked,
  onPick,
  required,
  shortcut,
  onFocusChange,
  fieldRef,
}: {
  categories: Array<{ key: string; label: string }>;
  picked: string[];
  onPick: (key: string) => void;
  /** the project wants at least one on work that goes back or is fixed */
  required: boolean;
  /** the key that comes here, for the hint */
  shortcut?: string;
  onFocusChange?: (inside: boolean) => void;
  fieldRef?: Ref<HTMLFieldSetElement>;
}) {
  if (categories.length === 0) return null;
  return (
    <fieldset
      ref={fieldRef}
      className="group/pick min-w-0"
      onFocus={() => onFocusChange?.(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onFocusChange?.(false);
      }}
    >
      <legend className="float-left mr-2 py-1 font-medium">
        What was wrong{' '}
        <span className="font-normal text-slate-500">
          ({required ? 'needed to send back or fix' : 'optional'}
          {shortcut && <span className="hidden sm:inline">, key {shortcut}</span>})
        </span>
      </legend>
      {/* one line that scrolls on a phone, so the bar stays low */}
      <div className="flex gap-1.5 overflow-x-auto p-1 max-sm:clear-left sm:flex-wrap">
        {categories.map((category, i) => (
          <label key={category.key} className="relative shrink-0">
            <input
              type="checkbox"
              name="category"
              value={category.key}
              checked={picked.includes(category.key)}
              onChange={() => onPick(category.key)}
              className="peer sr-only"
            />
            <span
              className={cx(
                'flex cursor-pointer items-center rounded-full px-2.5 py-1 text-xs ring-1',
                'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-1 peer-focus-visible:outline-indigo-600',
                picked.includes(category.key)
                  ? 'bg-indigo-600 text-white ring-indigo-600'
                  : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50',
              )}
            >
              {picked.includes(category.key) && (
                <span aria-hidden className="mr-1">
                  ✓
                </span>
              )}
              {onFocusChange && (
                <span aria-hidden className="mr-1 hidden font-mono group-focus-within/pick:inline">
                  {i + 1}
                </span>
              )}
              {category.label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** What was picked, to read next to the feedback. */
export function PickedCategories({ labels, className }: { labels: string[]; className?: string }) {
  if (labels.length === 0) return null;
  return (
    <ul aria-label="What was wrong" className={cx('flex flex-wrap gap-1', className)}>
      {labels.map((label) => (
        // outlined, since the box with the feedback has the colour of the badge
        <li key={label} className="min-w-0 rounded-full break-words ring-1 ring-amber-200">
          <Badge tone="amber">{label}</Badge>
        </li>
      ))}
    </ul>
  );
}
