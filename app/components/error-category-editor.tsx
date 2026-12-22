import { useEffect, useRef, useState } from 'react';
import { Form } from 'react-router';

import {
  activeCategories,
  categoriesText,
  MAX_CATEGORIES,
  MAX_CATEGORY_LABEL,
  type CategoryErrors,
  type ErrorCategory,
} from '~/domain/error-categories';

import { Button, Card, Input } from './ui';

/** A row while it is edited; `id` is only for this page. */
type Row = { id: string; key?: string; label: string; needsNote: boolean };

const toRow = (c: ErrorCategory): Row => ({
  id: c.key,
  key: c.key,
  label: c.label,
  needsNote: c.needsNote === true,
});

function errorsOf(result: unknown): CategoryErrors | null {
  if (typeof result !== 'object' || result === null || !('categoryErrors' in result)) return null;
  return result.categoryErrors as CategoryErrors;
}

type Props = {
  /** the project's list, removed ones included */
  categories: ErrorCategory[];
  required: boolean;
  /** what the route's action answered */
  result: unknown;
  busy: boolean;
};

/**
 * The project's categories for what was wrong, on the settings page. It saves
 * on its own. The order is the order of the number keys, and it changes with
 * buttons, so everything here works with the keyboard.
 */
export function ErrorCategoryEditor(props: Props) {
  // a saved list starts the editor over from what was stored
  return <Editor key={`${categoriesText(props.categories)} ${props.required}`} {...props} />;
}

function Editor({ categories, required, result, busy }: Props) {
  const stored = activeCategories(categories).map(toRow);
  const [rows, setRows] = useState<Row[]>(stored);
  const [needed, setNeeded] = useState(required);
  const [said, setSaid] = useState('');
  const added = useRef(0);
  // errors name places in the rows that were posted; an edit takes a row's away
  const errors = errorsOf(result);
  const [posted, setPosted] = useState<Row[]>([]);
  const errorOf = (row: Row) => {
    const at = posted.indexOf(row);
    return at < 0 ? undefined : errors?.rows[at];
  };
  const away = categories.filter((c) => !rows.some((row) => row.key === c.key));
  const full = rows.length >= MAX_CATEGORIES;
  const dirty = JSON.stringify(rows) !== JSON.stringify(stored) || needed !== required;

  // buttons that go away or stop working hand the focus on
  const box = useRef<HTMLFieldSetElement>(null);
  const [focus, setFocus] = useState<string | null>(null);
  useEffect(() => {
    if (focus === null) return;
    box.current?.querySelector<HTMLElement>(`[data-focus="${focus}"]`)?.focus();
    setFocus(null);
  }, [focus]);

  const change = (id: string, edit: Partial<Row>) =>
    setRows((all) => all.map((row) => (row.id === id ? { ...row, ...edit } : row)));
  const move = (at: number, by: -1 | 1) => {
    const to = at + by;
    if (to < 0 || to >= rows.length) return;
    const next = [...rows];
    [next[at], next[to]] = [next[to], next[at]];
    setRows(next);
    setSaid(`${rows[at].label || 'The new category'} is number ${to + 1} now.`);
  };
  const nameOf = (row: Row, i: number) => row.label.trim() || `category ${i + 1}`;

  return (
    <Card>
      <Form method="post" className="space-y-4" onSubmit={() => setPosted(rows)}>
        <fieldset ref={box} className="min-w-0 space-y-4">
          <legend>
            <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
              What was wrong
            </h2>
          </legend>
          <p className="text-sm text-slate-600">
            Reviewers pick from this list when they send work back, fix it or find something in a
            spot check, and auditors when an item is wrong. The annotator sees it with the feedback,
            and the quality page counts it. Rename a category to say the same thing better; for
            something else, add another. Audits keep the list they were made with.
          </p>
          {errors?.list && (
            <p className="text-sm text-rose-700" role="alert">
              {errors.list}
            </p>
          )}
          {rows.length === 0 && (
            <p className="text-sm text-slate-500">
              No categories. Reviewers are not asked to pick anything, and new audits use the
              standard list.
            </p>
          )}
          <ol className="space-y-3">
            {rows.map((row, i) => {
              const error = errorOf(row);
              return (
                <li key={row.id} className="space-y-1">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <span aria-hidden className="w-4 font-mono text-sm text-slate-500">
                      {i + 1}
                    </span>
                    <div className="min-w-0 flex-1 basis-52">
                      <Input
                        aria-label={`Name of category ${i + 1}`}
                        aria-invalid={error ? true : undefined}
                        aria-describedby={error ? `category-${row.id}-error` : undefined}
                        data-focus={`name-${row.id}`}
                        maxLength={MAX_CATEGORY_LABEL}
                        value={row.label}
                        onChange={(event) => change(row.id, { label: event.target.value })}
                      />
                    </div>
                    <label className="flex items-center gap-2 text-sm text-slate-700">
                      <input
                        type="checkbox"
                        checked={row.needsNote}
                        onChange={(event) => change(row.id, { needsNote: event.target.checked })}
                      />
                      Needs words
                      <span className="sr-only">: {nameOf(row, i)}</span>
                    </label>
                    <div className="flex gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={`Move up: ${nameOf(row, i)}`}
                        aria-disabled={i === 0}
                        className="px-2 aria-disabled:text-slate-400"
                        onClick={() => move(i, -1)}
                      >
                        ↑
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={`Move down: ${nameOf(row, i)}`}
                        aria-disabled={i === rows.length - 1}
                        className="px-2 aria-disabled:text-slate-400"
                        onClick={() => move(i, 1)}
                      >
                        ↓
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={`Remove: ${nameOf(row, i)}`}
                        onClick={() => {
                          setRows((all) => all.filter((r) => r.id !== row.id));
                          setSaid(`${nameOf(row, i)} removed.`);
                          setFocus('add');
                        }}
                      >
                        Remove
                      </Button>
                    </div>
                  </div>
                  {error && (
                    <p
                      id={`category-${row.id}-error`}
                      className="text-sm text-rose-700"
                      role="alert"
                    >
                      {error}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="secondary"
              data-focus="add"
              aria-disabled={full}
              onClick={() => {
                if (full) return;
                added.current += 1;
                const id = `new-${added.current}`;
                setRows((all) => [...all, { id, label: '', needsNote: false }]);
                setFocus(`name-${id}`);
              }}
            >
              Add a category
            </Button>
            {full && (
              <span className="text-xs text-slate-500">
                {MAX_CATEGORIES} at most, one for each number key.
              </span>
            )}
          </div>
          {away.length > 0 && (
            <div>
              <h3 className="text-sm font-medium">Removed</h3>
              <p className="text-xs text-slate-500">
                Nobody can pick these. Feedback and counts that used them stay as they are.
              </p>
              <ul className="mt-2 space-y-1">
                {away.map((c) => (
                  <li key={c.key} className="flex flex-wrap items-center gap-x-3 text-sm">
                    <span className="min-w-0 break-words">{c.label}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label={`Bring back: ${c.label}`}
                      aria-disabled={full}
                      className="px-2 py-1 aria-disabled:text-slate-400"
                      onClick={() => {
                        if (full) return;
                        setRows((all) => [...all, toRow(c)]);
                        setSaid(`${c.label} is back.`);
                        setFocus(`name-${c.key}`);
                      }}
                    >
                      Bring back
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              name="categoryRequired"
              checked={needed}
              onChange={(event) => setNeeded(event.target.checked)}
              className="mt-0.5"
            />
            <span>
              Require a category on work that is sent back or fixed
              <span className="block text-xs text-slate-500">
                Also on a spot check that would have sent it back. Never on an approval.
              </span>
            </span>
          </label>
          <input
            type="hidden"
            name="categories"
            value={JSON.stringify(
              rows.map(({ key, label, needsNote }) => ({ key, label, needsNote })),
            )}
          />
          <input type="hidden" name="seen" value={categoriesText(categories)} />
          <p role="status" className="sr-only">
            {said}
          </p>
          <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
            <Button name="intent" value="error-categories" disabled={busy}>
              Save the categories
            </Button>
            {dirty && <span className="text-sm text-slate-600">Not saved yet.</span>}
          </div>
        </fieldset>
      </Form>
    </Card>
  );
}
