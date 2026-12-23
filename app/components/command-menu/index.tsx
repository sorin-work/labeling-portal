import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from 'react';
import { useLocation, useMatches, useNavigate, useSubmit } from 'react-router';

import { keyName } from '~/domain/hotkeys';
import {
  cleanQuery,
  GROUP_TITLES,
  MAX_QUERY,
  recentPlace,
  type RecentPlace,
  type SearchResult,
} from '~/domain/search';
import { isTheme } from '~/domain/theme';
import { onMac } from '~/lib/platform';

import { useHotkeyDialog, usePageHotkeys } from '../labeling/use-hotkeys';
import { useTheme } from '../theme';
import { cx } from '../ui';
import { useDialogFocus } from '../use-dialog-focus';
import { forgetRecent, loadRecent, remember } from './recent';
import { useSearch, type SearchAnswer } from './use-search';

type Item = Omit<SearchResult, 'group'> & { title: string };

const never = () => () => {};

/** The project somebody is in, from the frame around its pages, to remember that they were here. */
function useVisitedProject(): RecentPlace | null {
  const frame = useMatches().find(
    ({ id }) => id === 'routes/project-layout' || id === 'routes/client-project',
  );
  const project = (frame?.loaderData as { project?: { id: string; name: string } } | undefined)
    ?.project;
  if (!frame || !project) return null;
  const base = frame.id === 'routes/client-project' ? '/client/projects' : '/projects';
  return { to: `${base}/${project.id}`, label: project.name };
}

/** What to show for an answer: what was opened last comes first while nothing is typed. */
function itemsOf(answer: SearchAnswer | null, recent: RecentPlace[], path: string): Item[] {
  if (!answer) return [];
  // without the page they are on, and the project around it
  const last =
    answer.query === '' ? recent.filter(({ to }) => to !== path && !path.startsWith(`${to}/`)) : [];
  return [
    ...last.map((place) => ({ ...place, title: 'Opened last' })),
    ...answer.results
      .filter((result) => result.post || !last.some(({ to }) => to === result.to))
      .map(({ group, ...result }) => ({ ...result, title: GROUP_TITLES[group] })),
  ];
}

/**
 * The search in the header: a button and Ctrl+K (Cmd+K on a Mac) open one
 * field that finds pages, projects, tasks and more, and what can be done here.
 * What it finds and for whom is decided on the server (`/search`).
 *
 * The field is a combobox: the focus stays in it, the arrows move through the
 * list, and `aria-activedescendant` says which result that is. Enter opens it.
 * An action that others notice (pausing a project) takes Enter twice.
 */
export function CommandMenu({ user }: { user: string }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const mac = useSyncExternalStore(never, onMac, () => false);

  usePageHotkeys((action) => {
    if (action !== 'search') return false;
    setOpen(true);
    return true;
  });

  // whoever had this browser before and did not sign out
  useEffect(() => forgetRecent(user), [user]);
  const visited = useVisitedProject();
  const [to, label] = [visited?.to, visited?.label];
  useEffect(() => {
    if (to && label) remember(user, { to, label });
  }, [user, to, label]);

  // the way back in the browser leaves the page, and the menu with it
  const location = useLocation();
  useEffect(() => setOpen(false), [location.key]);

  const close = useCallback(() => {
    setOpen(false);
    // The focus goes back where it was. When that is gone (a hint that was
    // only there for a moment), here is better than nowhere.
    window.setTimeout(() => {
      window.setTimeout(() => {
        const at = document.activeElement;
        if (!at || at === document.body) button.current?.focus({ preventScroll: true });
      });
    });
  }, []);

  return (
    <>
      <button
        ref={button}
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={mac ? 'Search (⌘ K)' : 'Search (Ctrl + K)'}
        aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'}
        className="ml-auto shrink-0 rounded-md p-1.5 text-slate-600 hover:bg-slate-100 lg:ml-0"
      >
        <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" aria-hidden>
          <circle cx="9" cy="9" r="5.5" strokeWidth="1.75" />
          <path d="m13 13 4 4" strokeWidth="1.75" strokeLinecap="round" />
        </svg>
        <span className="sr-only">Search</span>
      </button>
      {open && <SearchDialog user={user} path={location.pathname} onClose={close} />}
    </>
  );
}

function SearchDialog({
  user,
  path,
  onClose,
}: {
  user: string;
  path: string;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const submit = useSubmit();
  const { choose: chooseTheme } = useTheme();
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState('');
  const query = cleanQuery(typed);
  const [recent] = useState(() => loadRecent(user));
  const { answer, error } = useSearch(true, query, path);
  const items = itemsOf(answer, recent, path);
  const upToDate = answer?.query === query;

  const [active, setActive] = useState(0);
  /** the action that waits for its second Enter */
  const [asking, setAsking] = useState<number | null>(null);
  /** Enter was pressed before the answer came */
  const goOn = useRef(false);

  // while it is open no key means anything to the page under it
  useHotkeyDialog(true);
  useDialogFocus(true, panel);
  useEffect(() => field.current?.focus(), []);

  const choose = (index: number) => {
    const item = items[index];
    if (!item) return;
    if (item.confirm && asking !== index) {
      setActive(index);
      setAsking(index);
      return;
    }
    if (isTheme(item.post?.theme)) {
      // without leaving the page: it may hold half a task
      chooseTheme(item.post.theme);
    } else if (item.post) {
      void submit(item.post, { method: 'post', action: item.to });
    } else {
      const place = recentPlace({ ...item, group: 'pages' });
      if (place) remember(user, place);
      void navigate(item.to);
    }
    onClose();
  };
  const chooseRef = useRef(choose);
  useEffect(() => {
    chooseRef.current = choose;
  });

  // another list starts at its top, and nothing in it has been asked about
  useEffect(() => {
    setActive(0);
    setAsking(null);
    if (!answer || !goOn.current) return;
    goOn.current = false;
    // blind, so only a link: nobody has seen what an action would do
    if (answer.results[0] && !answer.results[0].post) chooseRef.current(0);
  }, [answer]);

  const optionId = (index: number) => `${id}-${index}`;
  useEffect(() => {
    document.getElementById(`${id}-${active}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [id, active, answer]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape' || keyName(event.nativeEvent, onMac()) === 'Mod+k') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.target !== field.current) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (items.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((active + step + items.length) % items.length);
      setAsking(null);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      // a key that is still held down must not confirm what it asked for
      if (event.repeat) return;
      if (upToDate) choose(active);
      else if (query) goOn.current = true;
    }
  };

  const question = asking === null ? undefined : items[asking];
  const nothing = upToDate && !error && items.length === 0;
  const said = question
    ? `${question.label}, ${question.detail}? ${question.confirm} Press Enter again to do it.`
    : !upToDate || error
      ? ''
      : nothing
        ? 'Nothing found.'
        : `${items.length} result${items.length === 1 ? '' : 's'}.`;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 p-2 sm:pt-[12vh]"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="mx-auto flex max-h-[min(34rem,calc(100dvh-1rem))] max-w-xl flex-col overflow-hidden rounded-lg bg-white text-left shadow-xl ring-1 ring-slate-200 focus:outline-none sm:max-h-[min(34rem,76vh)]"
      >
        <div className="flex items-center gap-2 border-b border-slate-200 p-2">
          <input
            ref={field}
            type="text"
            role="combobox"
            aria-label="Search, or go to a page"
            aria-autocomplete="list"
            aria-expanded={items.length > 0}
            aria-controls={items.length > 0 ? `${id}-list` : undefined}
            aria-activedescendant={items.length > 0 ? optionId(active) : undefined}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="go"
            maxLength={MAX_QUERY}
            placeholder="Page, project, task number, reference"
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
              setAsking(null);
              goOn.current = false;
            }}
            className="min-w-0 flex-1 rounded-md border-0 px-2 py-2 text-base placeholder:text-slate-500"
          />
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded px-2 py-1.5 text-sm text-slate-600 hover:bg-slate-100"
          >
            Close
          </button>
        </div>
        <p role="status" className="sr-only">
          {said}
        </p>
        {error && (
          <p role="alert" className="px-4 py-6 text-sm text-rose-700">
            {error}
          </p>
        )}
        {nothing && <p className="px-4 py-6 text-sm text-slate-600">Nothing found.</p>}
        {items.length > 0 && (
          <div
            id={`${id}-list`}
            role="listbox"
            aria-label="Results"
            aria-busy={!upToDate}
            className="min-h-0 overflow-y-auto overscroll-contain p-2"
          >
            {sections(items).map(({ title, start, rows }) => (
              <div
                key={`${title}-${start}`}
                role="group"
                aria-labelledby={`${id}-group-${start}`}
                className="mb-2 last:mb-0"
              >
                <div
                  id={`${id}-group-${start}`}
                  role="presentation"
                  className="px-2 py-1 text-xs font-medium tracking-wide text-slate-500 uppercase"
                >
                  {title}
                </div>
                {rows.map((item, i) => (
                  <Option
                    key={`${item.to} ${item.label}`}
                    id={optionId(start + i)}
                    item={item}
                    selected={active === start + i}
                    asking={asking === start + i}
                    onPoint={() => {
                      if (active === start + i) return;
                      setActive(start + i);
                      setAsking(null);
                    }}
                    onChoose={() => choose(start + i)}
                  />
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** The items under their titles, with the place of the first of each in the whole list. */
function sections(items: Item[]) {
  const all: Array<{ title: string; start: number; rows: Item[] }> = [];
  items.forEach((item, index) => {
    const last = all.at(-1);
    if (last?.title === item.title) last.rows.push(item);
    else all.push({ title: item.title, start: index, rows: [item] });
  });
  return all;
}

function Option({
  id,
  item,
  selected,
  asking,
  onPoint,
  onChoose,
}: {
  id: string;
  item: Item;
  selected: boolean;
  asking: boolean;
  onPoint: () => void;
  onChoose: () => void;
}) {
  const about = [item.detail, item.note].filter(Boolean).join(' · ');
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      onPointerMove={onPoint}
      // the focus stays in the field
      onMouseDown={(event) => event.preventDefault()}
      onClick={onChoose}
      className={cx(
        'cursor-pointer rounded-md px-2 py-2 text-sm text-slate-800',
        selected && 'bg-indigo-50',
      )}
    >
      <span className="flex flex-wrap items-baseline gap-x-3">
        <span className="min-w-0 font-medium break-words">{item.label}</span>
        {about && <span className="min-w-0 text-xs break-words text-slate-600">{about}</span>}
      </span>
      {asking && (
        <span className="mt-1 block text-xs text-slate-800">
          {item.confirm} <strong>Press Enter again, or click again, to do it.</strong>
        </span>
      )}
    </div>
  );
}
