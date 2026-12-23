import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';

import {
  attributeOptions,
  attributesOf,
  attributeValue,
  describeAttributes,
  MAX_ATTRIBUTE_TEXT,
  openAttributes,
  type Attribute,
  type AttributeValue,
  type WithAttributes,
} from '~/domain/attributes';
import {
  interfaceAction,
  interfaceShortcut,
  isNativeKey,
  isTextEntry,
  keyName,
  labelKeys,
} from '~/domain/hotkeys';
import type { TaskSchema } from '~/domain/task-schema';

import { cx } from '../ui';

import { focusTarget } from './use-hotkeys';

/**
 * The questions about one box or one marked entity, beside it. The interface
 * opens this for an object it wants to ask about; the focus goes to the first
 * question that is open and back to the object at the end.
 *
 * The keys in here are rows of the key map (`within: 'attributes'`). They are
 * handled here and not by the page, so they work wherever an interface is, and
 * Enter in the text box never hands in a form around it.
 */
export function AttributePanel({
  schema,
  object,
  what,
  anchor,
  onValue,
  onLeave,
}: {
  schema: TaskSchema;
  object: WithAttributes;
  /** names the object: "box 2, car" */
  what: string;
  /** the object on the screen; the panel is placed next to it */
  anchor: () => Element | null;
  onValue: (key: string, value: AttributeValue | undefined) => void;
  /** the last question was answered, or the person has had enough */
  onLeave: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const place = useBeside(panel, anchor);
  const attributes = attributesOf(schema, object.label);

  const focusQuestion = (index: number) => {
    const question = panel.current?.querySelectorAll('[data-question]')[index];
    const target =
      question?.querySelector<HTMLInputElement>('input:checked') ??
      question?.querySelector<HTMLInputElement>('input');
    target?.focus();
  };
  // once, when the panel opens: the first that has to be answered, else the first open one
  const start = useRef(() => {
    const [needed] = openAttributes(schema, object);
    const open = attributes.findIndex((a) => attributeValue(object, a.key) === undefined);
    focusQuestion(needed ? attributes.indexOf(needed) : Math.max(0, open));
  });
  useEffect(() => start.current(), []);

  const goOn = (index: number) => {
    if (index + 1 < attributes.length) focusQuestion(index + 1);
    else onLeave();
  };

  // A click that answers the last open question closes the panel: the pointer
  // is on its way to the next object. With the keyboard the arrows pick, too,
  // and there it is Enter, a digit or Escape that ends it.
  const byPointer = useRef(false);
  const pick = (attribute: Attribute, value: AttributeValue) => {
    onValue(attribute.key, value);
    const wasOpen = attributeValue(object, attribute.key) === undefined;
    const others = attributes.filter((a) => a.key !== attribute.key);
    const complete = others.every((a) => attributeValue(object, a.key) !== undefined);
    if (byPointer.current && wasOpen && complete) onLeave();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    byPointer.current = false;
    const target = focusTarget(event.target);
    const key = keyName(event.nativeEvent);
    if (key === null || isNativeKey(target, key)) return;
    const hit = interfaceAction(schema, key, {
      page: null,
      dialog: false,
      typing: isTextEntry(target),
      repeat: event.repeat,
      within: 'attributes',
      readOnly: false,
    });
    const question = (event.target as Element).closest<HTMLElement>('[data-question]');
    const index = attributes.findIndex((a) => a.key === question?.dataset.question);
    switch (hit?.action) {
      case 'leave':
        event.preventDefault();
        onLeave();
        return;
      case 'onward':
        event.preventDefault();
        goOn(index);
        return;
      case 'choice': {
        const option = index >= 0 ? attributeOptions(attributes[index])[hit.index] : undefined;
        if (!option) return;
        event.preventDefault();
        const again = attributeValue(object, attributes[index].key) === option.value;
        onValue(attributes[index].key, again ? undefined : option.value);
        if (!again) goOn(index);
      }
    }
  };

  const keys = (action: string) => interfaceShortcut(schema, [action]);
  return (
    <div
      ref={panel}
      role="group"
      aria-label={`Questions about ${what}`}
      data-attributes
      onKeyDown={onKeyDown}
      onPointerDown={() => {
        byPointer.current = true;
      }}
      style={place}
      className="absolute z-20 max-h-[70vh] w-72 max-w-full space-y-3 overflow-y-auto rounded-lg bg-white p-3 shadow-lg ring-1 ring-slate-300"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 break-words text-sm font-semibold first-letter:uppercase">{what}</p>
        <button
          type="button"
          onClick={onLeave}
          title={`Shortcut: ${keys('leave')}`}
          className="shrink-0 rounded px-2 py-1 text-xs ring-1 ring-slate-300 hover:bg-slate-50"
        >
          Done
        </button>
      </div>
      {attributes.map((attribute) => (
        <Question
          key={attribute.key}
          attribute={attribute}
          value={attributeValue(object, attribute.key)}
          raw={object.attributes?.[attribute.key]}
          onPick={(value) => pick(attribute, value)}
          onValue={(value) => onValue(attribute.key, value)}
        />
      ))}
      <p className="text-xs text-slate-500">
        {keys('onward')}: next question. {keys('leave')}: done.
      </p>
    </div>
  );
}

function Question({
  attribute,
  value,
  raw,
  onPick,
  onValue,
}: {
  attribute: Attribute;
  value: AttributeValue | undefined;
  /** a text as it stands in the box, also when it is only spaces */
  raw: AttributeValue | undefined;
  onPick: (value: AttributeValue) => void;
  onValue: (value: AttributeValue | undefined) => void;
}) {
  const id = useId();
  const root = useRef<HTMLFieldSetElement>(null);
  const label = (
    <>
      {attribute.label}
      {attribute.required && <span className="ml-1 font-normal text-slate-500">(required)</span>}
    </>
  );
  if (attribute.type === 'short_text') {
    return (
      <div data-question={attribute.key}>
        <label htmlFor={id} className="block break-words text-sm font-medium text-slate-800">
          {label}
        </label>
        <input
          id={id}
          type="text"
          autoComplete="off"
          maxLength={MAX_ATTRIBUTE_TEXT}
          aria-required={attribute.required}
          value={typeof raw === 'string' ? raw : ''}
          onChange={(event) => onValue(event.target.value || undefined)}
          className="mt-1 block w-full rounded-md px-2 py-1.5 text-sm ring-1 ring-slate-300 focus:ring-2 focus:ring-indigo-600"
        />
      </div>
    );
  }
  const options = attributeOptions(attribute);
  const keys = labelKeys(options.length);
  return (
    <fieldset
      ref={root}
      role="radiogroup"
      aria-required={attribute.required}
      data-question={attribute.key}
      className="min-w-0"
    >
      <legend className="break-words text-sm font-medium text-slate-800">{label}</legend>
      <div className="mt-1 flex flex-wrap items-center gap-1.5">
        {options.map((option, index) => {
          const checked = value === option.value;
          return (
            <label key={String(option.value)} className="relative max-w-full">
              <input
                type="radio"
                name={id}
                checked={checked}
                onChange={() => onPick(option.value)}
                className="peer sr-only"
              />
              <span
                className={cx(
                  'inline-flex max-w-full cursor-pointer items-center rounded-md px-2 py-1 text-sm ring-1',
                  'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-indigo-600',
                  checked
                    ? 'bg-indigo-600 text-white ring-indigo-600'
                    : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50',
                )}
              >
                <kbd
                  aria-hidden
                  className={cx(
                    'mr-1.5 font-mono text-xs',
                    checked ? 'bg-indigo-600 text-indigo-100' : 'text-slate-500',
                  )}
                >
                  {keys[index]}
                </kbd>
                <span className="min-w-0 break-words">{option.label}</span>
                {/* chosen is told by a mark as well, not by the colour alone */}
                {checked && (
                  <span aria-hidden className="ml-1">
                    ✓
                  </span>
                )}
              </span>
            </label>
          );
        })}
        {!attribute.required && value !== undefined && (
          <button
            type="button"
            aria-label={`Clear the answer to ${attribute.label}`}
            onClick={() => {
              onValue(undefined);
              root.current?.querySelector('input')?.focus();
            }}
            className="rounded px-1.5 py-1 text-xs text-slate-600 underline hover:text-slate-900"
          >
            Clear
          </button>
        )}
      </div>
    </fieldset>
  );
}

const GAP = 10;

/**
 * Places the panel next to the object, inside the element both are in: to its
 * right, else to its left, else under it. Measured after each render, since
 * the object may have moved, and set only when it changed.
 */
function useBeside(panel: RefObject<HTMLElement | null>, anchor: () => Element | null) {
  const [place, setPlace] = useState({ left: 0, top: 0 });
  // after each render on purpose; it settles, since the same place is not set again
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const own = panel.current?.getBoundingClientRect();
    const around = panel.current?.offsetParent?.getBoundingClientRect();
    const at = anchor()?.getBoundingClientRect();
    if (!own || !around || !at) return;
    // an object that is partly out of a zoomed view counts as far as it is seen
    const within = (n: number, size: number) => Math.min(Math.max(n, 0), size);
    const left = within(at.left - around.left, around.width);
    const right = within(at.right - around.left, around.width);
    const top = within(at.top - around.top, around.height);
    const bottom = within(at.bottom - around.top, around.height);
    const beside =
      right + GAP + own.width <= around.width
        ? right + GAP
        : left - GAP - own.width >= 0
          ? left - GAP - own.width
          : null;
    const next =
      beside === null
        ? { left: Math.max(0, Math.min(left, around.width - own.width)), top: bottom + GAP }
        : { left: beside, top: Math.max(0, Math.min(top, around.height - own.height)) };
    setPlace((now) =>
      Math.abs(now.left - next.left) < 1 && Math.abs(now.top - next.top) < 1 ? now : next,
    );
  });
  return place;
}

/**
 * What is said about an object, in the list of objects: a button that opens
 * the questions, or plain words where the answer is only looked at. Nothing
 * for a label without attributes.
 */
export function AttributeSummary({
  schema,
  object,
  what,
  onOpen,
}: {
  schema: TaskSchema;
  object: WithAttributes;
  /** names the object: "box 2, car" */
  what: string;
  /** left out where nothing can be changed; gets the button, to come back to it */
  onOpen?: (button: HTMLElement) => void;
}) {
  if (attributesOf(schema, object.label).length === 0) return null;
  const words = describeAttributes(schema, object);
  if (!onOpen) return words ? <span className="text-slate-600">{words}</span> : null;
  const missing = openAttributes(schema, object).map((a) => a.label);
  return (
    <button
      type="button"
      onClick={(event) => onOpen(event.currentTarget)}
      aria-label={`Questions about ${what}${words && `: ${words}`}${missing.length > 0 ? `. Still open: ${missing.join(', ')}` : ''}`}
      className="min-h-6 max-w-64 truncate rounded px-1.5 text-xs text-slate-700 underline decoration-slate-400 underline-offset-2 hover:text-slate-900"
    >
      {words || (missing.length === 0 && 'Say more')}
      {missing.length > 0 && (
        <span className="font-semibold text-amber-800">
          {words && ', '}
          {missing.join(', ')}?
        </span>
      )}
    </button>
  );
}

/** How many objects still wait for an answer that is required. */
export function OpenNote({
  schema,
  objects,
  one,
  many,
}: {
  schema: TaskSchema;
  objects: readonly WithAttributes[];
  one: string;
  many: string;
}) {
  const open = objects.filter((object) => openAttributes(schema, object).length > 0).length;
  if (open === 0) return null;
  return (
    <p className="text-sm font-medium text-amber-800">
      {open === 1 ? `One ${one} still needs` : `${open} ${many} still need`} an answer: “
      {interfaceShortcut(schema, ['attributes'])}” asks about the selected one.
    </p>
  );
}
