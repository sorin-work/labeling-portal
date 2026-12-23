import { useEffect, useId, useMemo, useRef, useState } from 'react';

import type { NerAnswer, Span } from '~/domain/answers';
import {
  attributesOf,
  hasAttributes,
  openAttributes,
  relabelled,
  setAttribute,
  type AttributeValue,
} from '~/domain/attributes';
import {
  amend,
  canRedo,
  canUndo,
  commit,
  redo,
  startHistory,
  undo,
  type History,
} from '~/domain/history';
import { interfaceShortcut, isTextEntry, labelKeys } from '~/domain/hotkeys';
import { ENTITY_COLORS, ENTITY_TINT } from '~/domain/palette';
import {
  addSpan,
  cursorRange,
  describeSpanStep,
  moveCursor,
  removeSpan,
  segmentText,
  spanText,
  splitAtRange,
  trimSelection,
  wordAt,
  wordRanges,
  type WordCursor,
} from '~/domain/spans';
import type { NerSchema } from '~/domain/task-schema';

import { cx } from '../ui';

import { AttributePanel, AttributeSummary, OpenNote } from './attribute-panel';
import type { LabelingProps } from './index';
import { TaskAnswer, TaskPanes, TaskSource, TaskTools } from './panes';
import { focusTarget, inAttributes, useInterfaceHotkeys } from './use-hotkeys';
import { useRemembered } from './use-remembered';

type Picked = Pick<Span, 'start' | 'end'>;

/** What undo and redo walk through: the spans, and which one was picked with them. */
type Editing = { spans: Span[]; picked: Picked | null };

const NO_SPANS: Span[] = [];

function colorFor(schema: NerSchema, label: string): string {
  const index = schema.entities.findIndex((e) => e.name === label);
  return schema.entities[index]?.color ?? ENTITY_COLORS[index % ENTITY_COLORS.length];
}

/** Offset of a DOM position inside the text, using the data-start of its segment. */
function offsetOf(node: Node, offset: number): number | null {
  const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element);
  const segment = element?.closest<HTMLElement>('[data-start]');
  if (!segment) return null;
  return Number(segment.dataset.start) + (node.nodeType === Node.TEXT_NODE ? offset : 0);
}

export function NerSpans({
  schema,
  data,
  value,
  onChange,
  readOnly,
}: LabelingProps<NerSchema, NerAnswer>) {
  const text = String(data[schema.textField] ?? '');
  const spans = value?.spans ?? NO_SPANS;
  const [active, setActive] = useRemembered(
    'labeling-portal:entity',
    schema.entities[0]?.name ?? '',
    schema.entities.map((e) => e.name),
  );
  const container = useRef<HTMLDivElement>(null);
  // Every change to the spans is a step of `domain/history.ts`, as for
  // boxes, and the picked span travels with each step. A change from outside
  // (the suggestion taken, a tab's unsaved work put back) is a step of its
  // own, so undo goes back to the answer before it and not past it. The
  // history lives in memory for this assignment: a reload starts from the
  // draft with none.
  const [history, setHistory] = useState<History<Editing>>(() =>
    startHistory({ spans, picked: null }),
  );
  if (history.present.spans !== spans) {
    setHistory(commit(history, { spans, picked: null }));
  }
  // A click picks a span. Its type can then be changed and it can be removed,
  // as with a selected box.
  const picked = history.present.spans === spans ? history.present.picked : null;
  const setPicked = (next: Picked | null) =>
    setHistory((h) => (h.present.picked === next ? h : amend(h, { ...h.present, picked: next })));
  const same = (a: Picked, b: Picked | null) =>
    b !== null && a.start === b.start && a.end === b.end;
  const selected = spans.find((span) => same(span, picked)) ?? null;
  const keys = labelKeys(schema.entities.length);

  // The keyboard path: while the text has focus a cursor walks it word by
  // word, Shift extends it, and Enter marks the selected words with the
  // active type. What happens is said in a live region.
  const words = useMemo(() => wordRanges(text), [text]);
  const [cursor, setCursor] = useState<WordCursor | null>(null);
  const [textFocused, setTextFocused] = useState(false);
  const selection = cursor ? cursorRange(words, cursor) : null;
  const [said, setSaid] = useState('');
  const hintId = useId();
  const textHasFocus = () =>
    container.current !== null && document.activeElement === container.current;

  /** The one gate for changes: a new step, an undo or a redo all end here. */
  const apply = (to: History<Editing>): boolean => {
    if (readOnly || to === history) return false;
    setHistory(to);
    onChange({ spans: to.present.spans });
    return true;
  };
  const edit = (next: Span[], nextPicked: Picked | null, tag: string | null = null) =>
    apply(commit(history, { spans: next, picked: nextPicked }, tag));
  /** Undo and redo; the live region says what came back or went. */
  const stepTo = (to: History<Editing>, what: 'Undone' | 'Redone') => {
    const before = history.present.spans;
    const inPanel = inAttributes(document.activeElement);
    if (!apply(to)) return false;
    // the questions stay open while their span is there
    const now = to.present.spans.find((span) => same(span, asking));
    if (inPanel && (!now || attributesOf(schema, now.label).length === 0)) stopAsking();
    setSaid(describeSpanStep(text, before, to.present.spans, what));
    return true;
  };
  const undoKey = interfaceShortcut(schema, ['undo']);

  // ---------- the questions about a span ----------

  /** The span that was marked last: the key for the questions asks about it when none is picked. */
  const [latest, setLatest] = useState<Picked | null>(null);
  /**
   * The span that is asked about. It is not picked by that, or the next key
   * would change its type instead of choosing one for the next span. `back` is
   * the button in the list it was opened from.
   */
  const [asking, setAsking] = useState<
    (Picked & { back: HTMLElement | null; turn: number }) | null
  >(null);
  const turns = useRef(0);
  const asked = readOnly ? undefined : spans.find((span) => same(span, asking));
  const ask = ({ start, end }: Picked, back: HTMLElement | null = null) => {
    turns.current += 1;
    setAsking({ start, end, back, turn: turns.current });
  };
  const stopAsking = () => {
    setAsking(null);
    const target = asking?.back?.isConnected ? asking.back : container.current;
    target?.focus({ preventScroll: true });
  };
  const askIfNeeded = (span: Span) => {
    if (openAttributes(schema, span).length > 0) ask(span);
  };
  const setValue = (span: Span, key: string, value: AttributeValue | undefined) => {
    const type = attributesOf(schema, span.label).find((a) => a.key === key)?.type;
    // a word that is typed is one step, not one for every letter
    const tag = type === 'short_text' ? `attribute:${span.start}:${key}` : null;
    const next = setAttribute(schema, span, key, value);
    edit(
      spans.map((s) => (s === span ? next : s)),
      picked,
      tag,
    );
  };

  const remove = (target: Picked) => {
    const span = spans.find((s) => same(s, target));
    if (!span) return;
    edit(removeSpan(spans, span), same(span, picked) ? null : picked);
    setSaid(`Removed ${span.label} “${spanText(text, span)}”. ${undoKey} puts it back.`);
  };

  // A picked span is let go when the cursor goes into a text box, so that a
  // key meant for the text (a reviewer writing feedback) cannot hit the span.
  useEffect(() => {
    const onFocus = (event: FocusEvent) => {
      if (inAttributes(event.target)) return;
      if (isTextEntry(focusTarget(event.target))) setPicked(null);
    };
    document.addEventListener('focusin', onFocus);
    return () => document.removeEventListener('focusin', onFocus);
  }, []);

  // A long text scrolls, in the page or in its own area: the word the cursor
  // went to comes into view. Only after a key, never after a click.
  const follow = useRef(false);
  useEffect(() => {
    if (!follow.current || !cursor) return;
    follow.current = false;
    const at = words[cursor.focus]?.start;
    const parts = container.current?.querySelectorAll<HTMLElement>('[data-start]') ?? [];
    const part = [...parts]
      .filter((el) => at !== undefined && Number(el.dataset.start) <= at)
      .pop();
    part?.scrollIntoView?.({ block: 'nearest' });
  }, [cursor, words]);

  const step = (by: number, extend: boolean) => {
    if (!textHasFocus() || words.length === 0) return false;
    const next = moveCursor(words, cursor ?? { anchor: 0, focus: 0 }, cursor ? by : 0, extend);
    setCursor(next);
    follow.current = true;
    const range = cursorRange(words, next);
    if (range) setSaid(spanText(text, range));
    return true;
  };

  /** Marks a passage. Marking one again is another type for it: what still fits is kept. */
  const markRange = ({ start, end }: Picked) => {
    const before = spans.find((span) => same(span, { start, end }));
    const next = before ? relabelled(schema, before, active) : { start, end, label: active };
    edit(addSpan(spans, next), null);
    setLatest({ start, end });
    setSaid(`Marked ${active} “${text.slice(start, end)}”.`);
    askIfNeeded(next);
  };

  const mark = () => {
    if (!textHasFocus() || !selection) return false;
    markRange(selection);
    setCursor((c) => (c ? { anchor: c.focus, focus: c.focus } : c));
    return true;
  };

  const inUse = useInterfaceHotkeys(schema, readOnly, (hit) => {
    if (hit.action === 'cursor') return step(hit.index === 0 ? -1 : 1, false);
    if (hit.action === 'extend') return step(hit.index === 0 ? -1 : 1, true);
    if (hit.action === 'mark') return mark();
    if (hit.action === 'undo') return stepTo(undo(history), 'Undone');
    if (hit.action === 'redo') return stepTo(redo(history), 'Redone');
    if (hit.action === 'remove') {
      if (!selected) return false;
      remove(selected);
      return true;
    }
    if (hit.action === 'attributes') {
      const target = selected ?? spans.find((span) => same(span, latest));
      if (!target || attributesOf(schema, target.label).length === 0) return false;
      ask(target);
      return true;
    }
    if (hit.action === 'label') {
      const { name } = schema.entities[hit.index];
      if (selected && selected.label !== name) {
        const now = relabelled(schema, selected, name);
        edit(
          spans.map((s) => (s === selected ? now : s)),
          selected,
        );
        const count = (span: Span) => Object.keys(span.attributes ?? {}).length;
        const gone = count(selected) - count(now);
        setSaid(
          `“${spanText(text, selected)}” is now ${name}.${gone > 0 ? ` ${gone === 1 ? 'One answer' : `${gone} answers`} about it went with the old type. ${undoKey} puts ${gone === 1 ? 'it' : 'them'} back.` : ''}`,
        );
        askIfNeeded(now);
      } else if (!selected) setActive(name);
      return true;
    }
    return false;
  });

  const onMouseUp = (event: React.MouseEvent) => {
    if (readOnly) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) {
      // a plain click next to the spans lets go of the picked one
      if (!(event.target as Element).closest('mark')) setPicked(null);
      return;
    }
    if (!container.current) return;
    const range = selection.getRangeAt(0);
    if (!container.current.contains(range.commonAncestorContainer)) return;
    const a = offsetOf(range.startContainer, range.startOffset);
    const b = offsetOf(range.endContainer, range.endOffset);
    selection.removeAllRanges();
    if (a === null || b === null) return;
    const [start, end] = trimSelection(text, a, b);
    if (start >= end) return;
    markRange({ start, end });
  };

  const keyHint = `With the keyboard: Tab to the text, ${interfaceShortcut(schema, ['cursor'])} go from word to word, ${interfaceShortcut(schema, ['extend'])} select more, ${interfaceShortcut(schema, ['mark'])} marks the selection as the entity type.${hasAttributes(schema) ? ` “${interfaceShortcut(schema, ['attributes'])}” goes to the questions about the span you marked last.` : ''}`;

  return (
    <TaskPanes className="[--pane-gap:1rem] [--split:minmax(0,2fr)_minmax(0,1fr)]" {...inUse}>
      <p role="status" className="sr-only">
        {said}
      </p>
      {!readOnly && (
        <TaskTools className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Entity type
          </span>
          {schema.entities.map((entity, index) => (
            <button
              key={entity.name}
              type="button"
              onClick={() => setActive(entity.name)}
              aria-pressed={active === entity.name}
              className={cx(
                'flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm ring-1',
                active === entity.name ? 'ring-2 ring-slate-800' : 'ring-slate-300',
              )}
            >
              <span
                className="h-3 w-3 rounded-sm"
                style={{ backgroundColor: colorFor(schema, entity.name) }}
              />
              {keys[index] && <kbd className="font-mono text-xs text-slate-500">{keys[index]}</kbd>}
              {entity.name}
            </button>
          ))}
        </TaskTools>
      )}
      <TaskSource label="Text">
        {/* the questions about a span are placed in here, beside the span */}
        <div className="relative">
          <div
            ref={container}
            onMouseUp={onMouseUp}
            role={readOnly ? undefined : 'group'}
            aria-label={readOnly ? undefined : 'Text to label'}
            aria-describedby={readOnly ? undefined : hintId}
            tabIndex={readOnly ? undefined : 0}
            onFocus={(event) => {
              if (event.target !== event.currentTarget) return;
              setAsking(null);
              setTextFocused(true);
              // the cursor starts on the first word, or where it was
              if (!cursor && words.length > 0) {
                const at = wordAt(words, picked?.start ?? 0);
                setCursor({ anchor: at, focus: at });
                setSaid(spanText(text, words[at]));
              }
            }}
            onBlur={() => setTextFocused(false)}
            className="task-text rounded-md bg-slate-50 p-4 text-base [--task-leading:2] [--task-pad:1rem]"
          >
            {splitAtRange(segmentText(text, spans), textFocused ? selection : null).map(
              (segment) =>
                segment.span ? (
                  <mark
                    key={segment.start}
                    data-start={segment.start}
                    onClick={() => !readOnly && setPicked(same(segment, picked) ? null : segment)}
                    title={
                      readOnly ? segment.span.label : `${segment.span.label} (click to select)`
                    }
                    className={cx(
                      'rounded px-0.5 text-slate-900',
                      !readOnly && 'cursor-pointer',
                      (same(segment, picked) || same(segment, asking)) && 'ring-2 ring-slate-800',
                      segment.inRange && 'outline-2 outline-offset-1 outline-indigo-600',
                    )}
                    style={{
                      backgroundColor: `${colorFor(schema, segment.span.label)}${ENTITY_TINT}`,
                    }}
                  >
                    {segment.text}
                    <sup className="ml-0.5 select-none text-[0.625em] font-semibold uppercase text-slate-600">
                      {segment.span.label}
                    </sup>
                  </mark>
                ) : (
                  <span
                    key={segment.start}
                    data-start={segment.start}
                    className={cx(
                      segment.inRange && 'rounded-sm bg-indigo-100 outline-2 outline-indigo-600',
                    )}
                  >
                    {segment.text}
                  </span>
                ),
            )}
          </div>
          {asked && asking && attributesOf(schema, asked.label).length > 0 && (
            <AttributePanel
              key={asking.turn}
              schema={schema}
              object={asked}
              what={`${asked.label} “${spanText(text, asked)}”`}
              anchor={() =>
                container.current?.querySelector(`mark[data-start="${asked.start}"]`) ?? null
              }
              onValue={(key, value) => setValue(asked, key, value)}
              onLeave={stopAsking}
            />
          )}
        </div>
      </TaskSource>
      <TaskAnswer>
        <div className="task-stack">
          {!readOnly && (
            <p id={hintId} className="text-xs text-slate-500">
              {keyHint}
            </p>
          )}
          {!readOnly && (
            <div className="flex items-center gap-2 text-sm">
              <button
                type="button"
                className="rounded-md px-2 py-1 ring-1 ring-slate-300 hover:bg-slate-50 disabled:opacity-50"
                disabled={!canUndo(history)}
                title={`Shortcut: ${undoKey}`}
                onClick={() => stepTo(undo(history), 'Undone')}
              >
                Undo
              </button>
              <button
                type="button"
                className="rounded-md px-2 py-1 ring-1 ring-slate-300 hover:bg-slate-50 disabled:opacity-50"
                disabled={!canRedo(history)}
                title={`Shortcut: ${interfaceShortcut(schema, ['redo'])}`}
                onClick={() => stepTo(redo(history), 'Redone')}
              >
                Redo
              </button>
            </div>
          )}
          {spans.length === 0 ? (
            <p className="text-sm text-slate-500">
              {readOnly
                ? 'No entities were marked.'
                : 'Select text with the mouse to mark it, or with the keyboard (see above). Submit with no spans if nothing applies.'}
            </p>
          ) : (
            <>
              {!readOnly && (
                <p className="text-sm text-slate-500">
                  {selected
                    ? 'Span selected: press the key of a type to change it, or Delete to remove it.'
                    : 'Click a span to select it.'}
                </p>
              )}
              {!readOnly && <OpenNote schema={schema} objects={spans} one="span" many="spans" />}
              <ul className="flex flex-wrap gap-2 text-sm">
                {spans.map((span) => (
                  <li
                    key={`${span.start}-${span.end}`}
                    className={cx(
                      'flex items-center gap-2 rounded-md bg-white px-2 py-1 ring-1',
                      same(span, picked) ? 'ring-2 ring-slate-800' : 'ring-slate-200',
                    )}
                  >
                    <button
                      type="button"
                      disabled={readOnly}
                      aria-pressed={readOnly ? undefined : same(span, picked)}
                      onClick={() => setPicked(same(span, picked) ? null : span)}
                    >
                      <span className="font-medium">{span.label}</span>{' '}
                      <span className="text-slate-600">“{spanText(text, span)}”</span>
                    </button>
                    <AttributeSummary
                      schema={schema}
                      object={span}
                      what={`${span.label} “${spanText(text, span)}”`}
                      onOpen={readOnly ? undefined : (button) => ask(span, button)}
                    />
                    {!readOnly && (
                      <button
                        type="button"
                        aria-label={`Remove ${span.label} “${spanText(text, span)}”`}
                        onClick={() => remove(span)}
                        className="min-h-6 min-w-6 text-slate-500 hover:text-rose-700"
                      >
                        ×
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </TaskAnswer>
    </TaskPanes>
  );
}
