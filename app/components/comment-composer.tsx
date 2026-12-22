import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

import { matchNames, MAX_COMMENT_LENGTH, mentionQuery } from '~/domain/comments';
import { pageShortcut } from '~/domain/hotkeys';

import { Button, cx } from './ui';
import { useRestoreFocus } from './use-dialog-focus';

export type Named = { name: string; role: string };

/** Ctrl or Cmd with Enter, the key that posts a comment. */
export const isPostKey = (event: KeyboardEvent) =>
  event.key === 'Enter' && (event.ctrlKey || event.metaKey);

/**
 * The box a comment is written in, with the names that fit after an "@". It
 * is no form: nothing in it can submit the page it sits on. `onPost` answers
 * with what went wrong, or null; the text stays until it was posted.
 */
export function CommentComposer({
  label,
  people,
  initial = '',
  postLabel,
  onPost,
  onCancel,
  second,
  children,
}: {
  label: string;
  people: Named[];
  initial?: string;
  postLabel: string;
  onPost: (body: string, second: boolean) => Promise<string | null>;
  onCancel: () => void;
  /** another way to post, next to the main one; `confirm` can call it off */
  second?: { label: string; confirm: () => boolean };
  /** what stands above the box: what the comment is about and who sees it */
  children?: ReactNode;
}) {
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const [body, setBody] = useState(initial);
  const [cursor, setCursor] = useState(initial.length);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // two clicks before the button is off are still one post
  const posting = useRef(false);
  const [active, setActive] = useState(0);
  /** the "@" whose names were closed with Escape */
  const [closedAt, setClosedAt] = useState<number | null>(null);

  // back to the button that opened it, once it is gone
  useRestoreFocus(true);
  useEffect(() => {
    const element = box.current;
    element?.focus({ preventScroll: true });
    element?.setSelectionRange(element.value.length, element.value.length);
  }, []);

  const query = mentionQuery(body, cursor);
  const names = query && query.start !== closedAt && !busy ? matchNames(people, query.query) : [];
  const open = names.length > 0;
  const chosen = Math.min(active, names.length - 1);

  const take = (person: Named) => {
    if (!query) return;
    const next = `${body.slice(0, query.start)}@${person.name} ${body.slice(cursor)}`;
    const at = query.start + person.name.length + 2;
    setBody(next);
    setCursor(at);
    setActive(0);
    // after React has put the text in
    window.setTimeout(() => {
      box.current?.focus();
      box.current?.setSelectionRange(at, at);
    });
  };

  const post = async (withSecond: boolean) => {
    if (posting.current) return;
    if (withSecond && second && !second.confirm()) return;
    posting.current = true;
    setBusy(true);
    setError(null);
    const problem = await onPost(body, withSecond);
    posting.current = false;
    setBusy(false);
    setError(problem);
    if (problem) box.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter also ends a word that is being composed
    if (event.nativeEvent.isComposing) return;
    if (isPostKey(event)) {
      event.preventDefault();
      if (!event.repeat && body.trim()) void post(false);
      return;
    }
    if (!open || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((chosen + step + names.length) % names.length);
    } else if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) {
      event.preventDefault();
      take(names[chosen]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setClosedAt(query?.start ?? null);
    }
  };

  const moved = () => setCursor(box.current?.selectionStart ?? 0);

  return (
    <div className="space-y-2 text-sm">
      {children}
      <label htmlFor={id} className="block font-medium text-slate-700">
        {label}
      </label>
      <textarea
        ref={box}
        id={id}
        rows={3}
        value={body}
        maxLength={MAX_COMMENT_LENGTH}
        aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`}
        aria-invalid={error ? true : undefined}
        aria-autocomplete="list"
        aria-controls={open ? `${id}-names` : undefined}
        aria-activedescendant={open ? `${id}-name-${chosen}` : undefined}
        onChange={(event) => {
          setBody(event.target.value);
          setCursor(event.target.selectionStart);
          setActive(0);
        }}
        onSelect={moved}
        onKeyDown={onKeyDown}
        className="block w-full rounded-md bg-white px-3 py-2 text-sm ring-1 ring-slate-300"
      />
      {open && (
        <ul
          id={`${id}-names`}
          role="listbox"
          aria-label="People to mention"
          className="rounded-md bg-white p-1 shadow-sm ring-1 ring-slate-300"
        >
          {names.map((person, i) => (
            <li
              key={`${person.name}-${i}`}
              id={`${id}-name-${i}`}
              role="option"
              aria-selected={i === chosen}
              // before the box loses the cursor
              onPointerDown={(event) => {
                event.preventDefault();
                take(person);
              }}
              className={cx(
                'cursor-pointer rounded px-2 py-1',
                i === chosen && 'bg-indigo-50 text-indigo-800',
              )}
            >
              {person.name} <span className="text-xs text-slate-600">{person.role}</span>
            </li>
          ))}
        </ul>
      )}
      <p role="status" className="sr-only">
        {open &&
          `${names.length === 1 ? '1 name fits' : `${names.length} names fit`}: arrows choose, Enter takes ${names[chosen].name}.`}
      </p>
      <p id={`${id}-hint`} className="text-xs text-slate-500">
        Plain text. @ and a name tells someone. {pageShortcut('work', 'postComment')} posts.
        {body.length > MAX_COMMENT_LENGTH * 0.9 && ` ${body.length} / ${MAX_COMMENT_LENGTH}`}
      </p>
      {error && (
        <p id={`${id}-error`} role="alert" className="text-xs text-rose-700">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy || !body.trim()} onClick={() => void post(false)}>
          {postLabel}
        </Button>
        {second && (
          <Button
            type="button"
            variant="secondary"
            disabled={busy || !body.trim()}
            onClick={() => void post(true)}
          >
            {second.label}
          </Button>
        )}
        <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
