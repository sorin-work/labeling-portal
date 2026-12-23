import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';

import type { InterfaceHit } from '~/domain/hotkeys';
import {
  labelIdPath,
  labelsAt,
  labelText,
  labelTree,
  levelOf,
  PATH_SEPARATOR,
  searchLabels,
  type LabelNode,
  type TreeLabel,
} from '~/domain/label-tree';
import type { ClassificationSchema } from '~/domain/task-schema';

import { cx, Input } from '../ui';

type TreeSchema = ClassificationSchema & { labels: LabelNode[] };

/** More results than this are counted and not listed; one more word finds the label sooner. */
const MAX_RESULTS = 50;

const labelCount = (n: number) => `${n} label${n === 1 ? '' : 's'}`;

/**
 * Where somebody is in a tree of labels: the branch that is open, what they
 * search for, and the row the arrow keys are on. What is on the screen, the
 * rows, is either one level of the tree or what the search found, and the
 * number keys go to these rows.
 */
export function useTreeBrowser(schema: TreeSchema, picked: string[], pick: (id: string) => void) {
  const { labels } = schema;
  const [branch, setBranch] = useState<string | null>(() =>
    picked.length > 0 ? levelOf(labels, picked[0]) : null,
  );
  const [query, setQuery] = useState('');
  const [row, setRow] = useState(0);
  const [said, setSaid] = useState('');
  const list = useRef<HTMLUListElement>(null);
  const search = useRef<HTMLInputElement>(null);
  /** the row that takes the focus once it is on the screen */
  const toFocus = useRef<number | null>(null);

  // A label that was not picked by a click on its row, but by the search, by
  // taking a suggestion or by an undo: show the level it is on.
  const [seen, setSeen] = useState(picked);
  if (seen.join('|') !== picked.join('|')) {
    setSeen(picked);
    const added = picked.find((id) => !seen.includes(id));
    if (added !== undefined) {
      const level = levelOf(labels, added);
      setBranch(level);
      setRow(
        Math.max(
          0,
          labelsAt(labels, level).findIndex((l) => l.id === added),
        ),
      );
    }
  }

  const found = searchLabels(labels, query);
  const searching = query.trim() !== '';
  const rows = searching ? found.slice(0, MAX_RESULTS) : labelsAt(labels, branch);

  useLayoutEffect(() => {
    if (toFocus.current === null) return;
    const index = toFocus.current;
    toFocus.current = null;
    list.current?.querySelectorAll<HTMLElement>('[data-row]')[index]?.focus();
  });

  /** Shows another level. The focus goes along when it was in what is replaced. */
  const show = (next: string | null, from: string | null = null, focus = holdsFocus()) => {
    const at = labelsAt(labels, next);
    const index = Math.max(
      0,
      at.findIndex((label) => label.id === from),
    );
    setBranch(next);
    setQuery('');
    setRow(index);
    setSaid(
      `${next === null ? 'All labels' : labelText(labels, next)}: ${labelCount(at.length)} to choose from`,
    );
    if (focus) toFocus.current = index;
  };
  const holdsFocus = () => {
    const active = document.activeElement;
    return Boolean(
      active && active !== search.current && list.current?.parentElement?.contains(active),
    );
  };

  const choose = (label: TreeLabel) => {
    if (label.children.length > 0) return show(label.id);
    const taken = schema.multiple && picked.includes(label.id);
    setSaid(`${taken ? 'Taken off' : 'Picked'}: ${labelText(labels, label.id)}`);
    if (searching) {
      // the results go, so show where the label is
      const level = levelOf(labels, label.id);
      const focus = holdsFocus();
      show(level, label.id, focus);
      setSaid(`${taken ? 'Taken off' : 'Picked'}: ${labelText(labels, label.id)}`);
    }
    pick(label.id);
  };
  const stop = () => {
    if (branch === null || searching || !schema.stopAtBranch) return false;
    const taken = schema.multiple && picked.includes(branch);
    setSaid(`${taken ? 'Taken off' : 'Picked'}: ${labelText(labels, branch)}`);
    pick(branch);
    return true;
  };
  const up = () => {
    if (searching) show(branch);
    else if (branch === null) return false;
    else show(labelTree(labels).byId.get(branch)?.ids.at(-2) ?? null, branch);
    return true;
  };
  const focusRow = (index: number) => {
    setRow(index);
    list.current?.querySelectorAll<HTMLElement>('[data-row]')[index]?.focus();
  };

  return {
    branch,
    query,
    searching,
    rows,
    found: found.length,
    row: Math.min(row, Math.max(0, rows.length - 1)),
    said,
    list,
    search,
    show,
    choose,
    stop,
    up,
    focusRow,
    setRow,
    find(text: string) {
      setQuery(text);
      setRow(0);
      const n = searchLabels(labels, text).length;
      if (text.trim() !== '') setSaid(n === 0 ? 'No label found' : `${labelCount(n)} found`);
    },
    onKey(hit: InterfaceHit): boolean {
      switch (hit.action) {
        case 'label': {
          const label = rows[hit.index];
          if (!label) return false;
          setRow(hit.index);
          choose(label);
          return true;
        }
        case 'stop':
          return stop();
        case 'up':
          return up();
        case 'find':
          search.current?.focus();
          search.current?.select();
          return true;
        default:
          return false;
      }
    },
  };
}

const plainKey = (event: ReactKeyboardEvent) =>
  !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;

/**
 * Labels in a tree, one level at a time: the way back up, a search over all
 * labels, and the labels of the level as buttons. The list is one tab stop;
 * the arrows go through it, right opens a branch and left goes back up.
 */
export function TreeChoices({
  schema,
  picked,
  pick,
  browser,
}: {
  schema: TreeSchema;
  picked: string[];
  pick: (id: string) => void;
  browser: ReturnType<typeof useTreeBrowser>;
}) {
  const id = useId();
  const { labels } = schema;
  const { branch, rows, row, searching } = browser;
  const { byId } = labelTree(labels);
  const way = branch === null ? [] : (byId.get(branch)?.ids ?? []);
  const isPicked = new Set(picked);

  const onListKey = (event: ReactKeyboardEvent) => {
    if (!plainKey(event)) return;
    const last = rows.length - 1;
    switch (event.key) {
      case 'ArrowDown':
        browser.focusRow(Math.min(last, row + 1));
        break;
      case 'ArrowUp':
        if (row === 0) browser.search.current?.focus();
        else browser.focusRow(row - 1);
        break;
      case 'Home':
        browser.focusRow(0);
        break;
      case 'End':
        browser.focusRow(last);
        break;
      case 'ArrowRight':
        if (rows[row]?.children.length) browser.choose(rows[row]);
        break;
      case 'ArrowLeft':
        browser.up();
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const onSearchKey = (event: ReactKeyboardEvent) => {
    if (!plainKey(event) || event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      // never hands the task in; that takes Ctrl or Cmd with it
      event.preventDefault();
      if (searching && rows[0]) browser.choose(rows[0]);
    } else if (event.key === 'ArrowDown' && rows.length > 0) {
      event.preventDefault();
      browser.focusRow(0);
    } else if (event.key === 'Escape' && browser.query !== '') {
      event.preventDefault();
      browser.find('');
    }
  };

  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-500">
        {schema.multiple ? 'Pick every label that applies' : 'Pick one label'}
        <span className="ml-2 normal-case text-slate-500">(or press its number)</span>
      </legend>
      <Picked labels={labels} picked={picked} remove={schema.multiple ? pick : null} />
      <div className="mb-2">
        <label htmlFor={`${id}-search`} className="sr-only">
          Find a label
        </label>
        <Input
          ref={browser.search}
          id={`${id}-search`}
          type="search"
          autoComplete="off"
          placeholder="Find a label (f)"
          value={browser.query}
          onChange={(event) => browser.find(event.target.value)}
          onKeyDown={onSearchKey}
          aria-describedby={searching ? `${id}-found` : undefined}
        />
      </div>
      <div>
        {searching ? (
          <p id={`${id}-found`} className="mb-2 text-sm text-slate-600">
            {rows.length === 0
              ? 'No label has all of these words in its path.'
              : browser.found > rows.length
                ? `The first ${rows.length} of ${labelCount(browser.found)}. Type more to narrow it down.`
                : `${labelCount(browser.found)} found. Enter takes the first.`}
          </p>
        ) : (
          <nav aria-label="Level" className="mb-2 flex flex-wrap items-center gap-x-1 text-sm">
            {branch !== null && (
              <button
                type="button"
                onClick={() => browser.up()}
                className="mr-1 min-h-6 rounded-md bg-white px-2 py-1 font-medium text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50"
              >
                <kbd className="mr-1.5 font-mono text-xs text-slate-500">u</kbd>Up
              </button>
            )}
            {[null, ...way].map((step, i) => {
              const name = step === null ? 'All labels' : byId.get(step)!.name;
              return (
                <span key={step ?? ''} className="flex min-w-0 items-center gap-x-1">
                  {i > 0 && (
                    <span aria-hidden className="text-slate-500">
                      ›
                    </span>
                  )}
                  {step === branch ? (
                    <span aria-current="true" className="min-w-0 break-words font-medium">
                      {name}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => browser.show(step, way[i])}
                      className="min-h-6 min-w-0 break-words text-left text-indigo-700 hover:underline"
                    >
                      {name}
                    </button>
                  )}
                </span>
              );
            })}
          </nav>
        )}
        {!searching && branch !== null && schema.stopAtBranch && (
          <button
            type="button"
            aria-pressed={isPicked.has(branch)}
            onClick={() => browser.stop()}
            className={cx(rowClass, 'mb-1', isPicked.has(branch) ? pickedClass : openClass)}
          >
            <Key active={isPicked.has(branch)}>0</Key>
            <span className="min-w-0 flex-1 break-words">Stop at “{byId.get(branch)?.name}”</span>
            {isPicked.has(branch) && <span aria-hidden>✓</span>}
          </button>
        )}
        {rows.length > 0 && (
          <ul
            ref={browser.list}
            aria-label={searching ? 'Labels found' : 'Labels on this level'}
            onKeyDown={onListKey}
            className="max-h-[60vh] space-y-1 overflow-y-auto p-1"
          >
            {rows.map((label, index) => (
              <li key={label.id}>
                <Row
                  label={label}
                  index={index}
                  current={index === row}
                  picked={isPicked.has(label.id)}
                  inside={
                    label.children.length > 0
                      ? picked.filter((id) => labelIdPath(labels, id).includes(label.id)).length
                      : 0
                  }
                  path={searching}
                  onChoose={() => {
                    browser.setRow(index);
                    browser.choose(label);
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
      <p role="status" className="sr-only">
        {browser.said}
      </p>
    </fieldset>
  );
}

const rowClass =
  'flex min-h-9 w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm font-medium ring-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-600';
const pickedClass = 'bg-indigo-600 text-white ring-indigo-600';
const openClass = 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50';

function Key({ active, children }: { active: boolean; children: string }) {
  return (
    <kbd className={cx('w-3 font-mono text-xs', active ? 'text-indigo-100' : 'text-slate-500')}>
      {children}
    </kbd>
  );
}

function Row({
  label,
  index,
  current,
  picked,
  inside,
  path,
  onChoose,
}: {
  label: TreeLabel;
  index: number;
  /** the row the list's one tab stop is on */
  current: boolean;
  picked: boolean;
  /** how many picked labels are in this branch */
  inside: number;
  /** with the branches it is in, for a search result */
  path: boolean;
  onChoose: () => void;
}) {
  const branch = label.children.length > 0;
  // a branch is opened from here; that it was picked shows at its own level
  const chosen = picked && !branch;
  return (
    <button
      type="button"
      data-row
      tabIndex={current ? 0 : -1}
      aria-pressed={branch ? undefined : picked}
      onClick={onChoose}
      className={cx(rowClass, chosen ? pickedClass : openClass)}
    >
      <Key active={chosen}>{index < 9 ? String(index + 1) : ''}</Key>
      <span className="min-w-0 flex-1 break-words">
        {path && label.names.length > 1 && (
          <span
            className={cx(
              'block text-xs font-normal',
              chosen ? 'text-indigo-100' : 'text-slate-500',
            )}
          >
            {label.names.slice(0, -1).join(PATH_SEPARATOR)}
          </span>
        )}
        {label.name}
      </span>
      {inside > 0 && (
        <span className="shrink-0 text-xs text-indigo-700">
          <span aria-hidden>✓ </span>
          {inside} picked
        </span>
      )}
      {branch ? (
        <span className="shrink-0 text-xs font-normal text-slate-500">
          {labelCount(label.under)} <span aria-hidden>›</span>
        </span>
      ) : (
        chosen && <span aria-hidden>✓</span>
      )}
    </button>
  );
}

/** What is picked so far, with its whole path: the list below may show another branch. */
function Picked({
  labels,
  picked,
  remove,
}: {
  labels: LabelNode[];
  picked: string[];
  remove: ((id: string) => void) | null;
}) {
  if (picked.length === 0) return null;
  return (
    <ul aria-label="Picked" className="mb-2 flex flex-wrap gap-2">
      {picked.map((id) => (
        <li
          key={id}
          className="flex min-w-0 items-center gap-1 rounded-md bg-indigo-50 px-2 py-1 text-sm font-medium text-indigo-800"
        >
          <span className="min-w-0 break-words">{labelText(labels, id)}</span>
          {remove && (
            <button
              type="button"
              aria-label={`Take off ${labelText(labels, id)}`}
              onClick={() => remove(id)}
              className="-mr-1 min-h-6 min-w-6 rounded hover:bg-indigo-100"
            >
              ×
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** An answer that is only looked at: the labels with their paths, without the tree around them. */
export function PickedPaths({ labels, picked }: { labels: LabelNode[]; picked: string[] }) {
  if (picked.length === 0) return <p className="text-sm text-slate-500">No label picked.</p>;
  return <Picked labels={labels} picked={picked} remove={null} />;
}
