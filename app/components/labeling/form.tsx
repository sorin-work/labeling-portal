import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';

import {
  describeValue,
  fitValue,
  formGroups,
  formInputs,
  missingInputs,
  optionCount,
  optionValue,
  readNumber,
  shownIds,
  shownValues,
  valueOf,
  valueProblem,
  type FormValues,
} from '~/domain/form-answer';
import {
  isInput,
  type FormAnswer,
  type FormComponent,
  type FormInput,
  type FormSchema,
  type FormValue,
} from '~/domain/form-schema';
import { labelKeys } from '~/domain/hotkeys';
import { renderMarkdown, renderRowMarkdown, withHeadingsFrom } from '~/domain/markdown';

import { MarkdownBody } from '../markdown';
import { cx } from '../ui';

import type { LabelingProps } from './index';
import { TaskImage, useImageFailed } from './task-image';
import { useInterfaceHotkeys } from './use-hotkeys';

type Of<T extends FormComponent['type']> = Extract<FormComponent, { type: T }>;

const TEXT_BOX =
  'block w-full rounded-md px-3 py-2 text-sm ring-1 ring-slate-300 focus:ring-2 focus:ring-indigo-600';

// ---------- what a form shows ----------

function asText(value: unknown): string {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function FormImage({
  id,
  src,
  alt,
  readOnly,
  onFailed,
}: {
  id: string;
  src: string;
  alt: string;
  readOnly?: boolean;
  onFailed: (id: string, failed: boolean) => void;
}) {
  const image = useImageFailed(src);
  useEffect(() => {
    onFailed(id, image.failed);
    // a picture that is no longer shown holds nothing up
    return () => onFailed(id, false);
  }, [id, image.failed, onFailed]);
  return (
    <TaskImage
      src={src}
      image={image}
      alt={alt}
      readOnly={readOnly}
      className="block max-h-[70vh] max-w-full rounded-md ring-1 ring-slate-200"
    />
  );
}

function RowField({
  component,
  data,
  level,
  readOnly,
  onFailed,
}: {
  component: Of<'field'>;
  /** the level of the first heading a Markdown text may have here */
  level: 3 | 4;
  data: Record<string, unknown>;
  readOnly?: boolean;
  onFailed: (id: string, failed: boolean) => void;
}) {
  const { field, format, label } = component;
  const text = asText(valueOf(data, field));
  let content: ReactNode;
  if (format === 'image') {
    content = (
      <FormImage
        id={component.id}
        src={text}
        alt={label || `The picture in ${field}`}
        readOnly={readOnly}
        onFailed={onFailed}
      />
    );
  } else if (text.trim() === '') {
    content = <p className="text-sm text-slate-500">This task has no {field}.</p>;
  } else if (format === 'markdown') {
    content = (
      <MarkdownBody
        html={withHeadingsFrom(renderRowMarkdown(text), level)}
        className="break-words"
      />
    );
  } else if (format === 'code') {
    content = (
      // it scrolls sideways, so the keyboard has to reach it
      <pre
        tabIndex={0}
        role="group"
        aria-label={label || field}
        className="max-h-[60vh] overflow-auto rounded-md bg-slate-50 p-3 font-mono text-xs leading-5 ring-1 ring-slate-200"
      >
        <code>{text}</code>
      </pre>
    );
  } else {
    content = <p className="whitespace-pre-wrap break-words text-base leading-7">{text}</p>;
  }
  if (!label) return content;
  return (
    <figure className="min-w-0">
      <figcaption className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">
        {label}
      </figcaption>
      {content}
    </figure>
  );
}

// ---------- questions ----------

type QuestionProps<T extends FormInput = FormInput> = {
  input: T;
  value: FormValue | undefined;
  onValue: (value: FormValue | undefined) => void;
  readOnly: boolean;
};

function Label({ input }: { input: FormInput }) {
  return (
    <>
      {input.label}
      {!input.required && <span className="ml-1 font-normal text-slate-500">(optional)</span>}
    </>
  );
}

type Option = { key: string; label: string; checked: boolean; pick: () => void };

/**
 * Radio buttons or checkboxes, with the look of the label buttons of a
 * classification. Yes/no is two radio buttons and not a checkbox: an
 * unticked box could mean No as well as "not looked at yet".
 */
function OptionQuestion({
  input,
  value,
  onValue,
  readOnly,
}: QuestionProps<Of<'single_choice' | 'multi_choice' | 'yes_no' | 'rating'>>) {
  const id = useId();
  const root = useRef<HTMLFieldSetElement>(null);
  const multiple = input.type === 'multi_choice';
  const rating = input.type === 'rating';
  const keys = labelKeys(optionCount(input));
  const picked = Array.isArray(value) ? value : [];
  const options: Option[] = Array.from({ length: optionCount(input) }, (_, index) => {
    const option = optionValue(input, index) as string | number | boolean;
    return {
      key: String(option),
      label: input.type === 'yes_no' ? (option ? 'Yes' : 'No') : describeValue(input, option),
      checked: multiple ? picked.includes(String(option)) : value === option,
      pick: () => onValue(multiple ? toggled(picked, String(option)) : option),
    };
  });
  const answered = value !== undefined;
  const hintId = input.hint ? `${id}-hint` : undefined;
  return (
    <fieldset
      ref={root}
      role={multiple ? undefined : 'radiogroup'}
      aria-required={multiple ? undefined : input.required}
      aria-describedby={hintId}
      data-question={input.id}
      className="min-w-0"
    >
      <legend className="text-sm font-medium text-slate-800">
        <Label input={input} />
        {multiple && <span className="ml-1 font-normal text-slate-500">(pick all that apply)</span>}
      </legend>
      {input.hint && (
        <p id={hintId} className="mt-0.5 text-xs text-slate-500">
          {input.hint}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {rating && input.lowLabel && (
          <span className="text-xs text-slate-500">{input.lowLabel}</span>
        )}
        {options.map((option, index) => (
          <label key={option.key} className="relative max-w-full">
            <input
              type={multiple ? 'checkbox' : 'radio'}
              name={id}
              value={option.key}
              checked={option.checked}
              disabled={readOnly}
              onChange={option.pick}
              className="peer sr-only"
            />
            <span
              className={cx(
                'inline-flex max-w-full items-center rounded-md py-1.5 text-sm font-medium ring-1 transition-colors',
                rating ? 'min-w-9 justify-center px-2' : 'px-3',
                'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-indigo-600',
                option.checked
                  ? 'bg-indigo-600 text-white ring-indigo-600'
                  : 'bg-white text-slate-700 ring-slate-300',
                !readOnly && 'cursor-pointer',
                !readOnly && !option.checked && 'hover:bg-slate-50',
              )}
            >
              {/* a rating says its own key */}
              {!rating && !readOnly && keys[index] && (
                <kbd
                  aria-hidden
                  className={cx(
                    'mr-1.5 font-mono text-xs',
                    option.checked ? 'text-indigo-100' : 'text-slate-500',
                  )}
                >
                  {keys[index]}
                </kbd>
              )}
              <span className="min-w-0 break-words">{option.label}</span>
              {/* chosen is told by a mark as well, not by the colour alone */}
              {option.checked && (
                <span aria-hidden className="ml-1.5">
                  ✓
                </span>
              )}
            </span>
          </label>
        ))}
        {rating && input.highLabel && (
          <span className="text-xs text-slate-500">{input.highLabel}</span>
        )}
        {/* radio buttons cannot be unpicked, and "no answer" is an answer here */}
        {!readOnly && !input.required && !multiple && answered && (
          <button
            type="button"
            aria-label={`Clear the answer to ${input.label}`}
            onClick={() => {
              onValue(undefined);
              root.current?.querySelector<HTMLInputElement>('input')?.focus();
            }}
            className="rounded px-2 py-1 text-xs text-slate-600 underline hover:text-slate-900"
          >
            Clear
          </button>
        )}
      </div>
      {readOnly && !answered && <NotAnswered />}
    </fieldset>
  );
}

function toggled(picked: string[], choice: string): string[] | undefined {
  const next = picked.includes(choice) ? picked.filter((c) => c !== choice) : [...picked, choice];
  return next.length ? next : undefined;
}

function NotAnswered() {
  return <p className="mt-1 text-sm italic text-slate-500">Not answered</p>;
}

/** Text and number boxes: the label, the hint, the box, and what is wrong once it was left. */
function BoxQuestion({
  input,
  value,
  onValue,
  readOnly,
}: QuestionProps<Of<'short_text' | 'long_text' | 'number'>>) {
  const id = useId();
  const [left, setLeft] = useState(false);
  const stored = value === undefined ? '' : String(value);
  // A number is kept as a number while the box shows what was typed: "1.50"
  // must not turn into "1.5" under the cursor.
  const [typed, setTyped] = useState(stored);
  const shown = input.type === 'number' ? (readNumber(typed) === value ? typed : stored) : stored;
  const problem = value === undefined ? null : valueProblem(input, value);
  const says = left && !readOnly ? problem : null;
  const length = stored.trim().length;
  const limits = input.type === 'number' ? numberLimits(input) : textLimits(input, length);
  const describedBy =
    [input.hint && `${id}-hint`, !readOnly && limits && `${id}-limits`, says && `${id}-problem`]
      .filter(Boolean)
      .join(' ') || undefined;

  if (readOnly) {
    return (
      <div data-question={input.id} className="min-w-0">
        <p className="text-sm font-medium text-slate-800">
          <Label input={input} />
        </p>
        {value === undefined ? (
          <NotAnswered />
        ) : (
          <p className="mt-1 whitespace-pre-wrap break-words rounded-md bg-slate-50 px-3 py-2 text-sm leading-6">
            {stored}
          </p>
        )}
      </div>
    );
  }

  const shared = {
    id,
    value: shown,
    'aria-required': input.required,
    'aria-invalid': says ? true : undefined,
    'aria-describedby': describedBy,
    onBlur: () => setLeft(true),
    className: TEXT_BOX,
  };
  return (
    <div data-question={input.id} className="min-w-0">
      <label htmlFor={id} className="block text-sm font-medium text-slate-800">
        <Label input={input} />
      </label>
      {input.hint && (
        <p id={`${id}-hint`} className="mt-0.5 text-xs text-slate-500">
          {input.hint}
        </p>
      )}
      <div className="mt-2">
        {input.type === 'long_text' ? (
          <textarea
            {...shared}
            rows={4}
            onChange={(event) => onValue(event.target.value || undefined)}
          />
        ) : (
          <input
            {...shared}
            type="text"
            inputMode={input.type === 'number' ? 'decimal' : undefined}
            autoComplete="off"
            onChange={(event) => {
              const text = event.target.value;
              setTyped(text);
              onValue(input.type === 'number' ? readNumber(text) : text || undefined);
            }}
            // the interface can sit inside a form of the page (an expected
            // answer, an adjudication): Enter in a box must not hand that in
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) event.preventDefault();
            }}
          />
        )}
      </div>
      {limits && (
        <p id={`${id}-limits`} className="mt-1 text-xs text-slate-500">
          {limits}
        </p>
      )}
      {says && (
        <p id={`${id}-problem`} role="alert" className="mt-1 text-xs text-rose-700">
          Please change this: {says}.
        </p>
      )}
    </div>
  );
}

function numberLimits({ min, max, integer }: Of<'number'>): string {
  const what = integer ? 'A whole number' : 'A number';
  if (min !== undefined && max !== undefined) return `${what} from ${min} to ${max}`;
  if (min !== undefined) return `${what}, ${min} or more`;
  if (max !== undefined) return `${what}, ${max} or less`;
  return what;
}

function textLimits(input: Of<'short_text' | 'long_text'>, length: number): string {
  const { minLength, maxLength } = input;
  if (minLength > 0 && maxLength !== undefined) {
    return `${length} characters, ${minLength} to ${maxLength} wanted`;
  }
  if (minLength > 0) return `${length} / ${minLength} characters minimum`;
  return maxLength === undefined ? '' : `${length} / ${maxLength} characters at most`;
}

function Question(props: QuestionProps) {
  const { input, ...rest } = props;
  switch (input.type) {
    case 'single_choice':
    case 'multi_choice':
    case 'yes_no':
    case 'rating':
      return <OptionQuestion input={input} {...rest} />;
    case 'short_text':
    case 'long_text':
    case 'number':
      return <BoxQuestion input={input} {...rest} />;
  }
}

// ---------- the form ----------

/** Pictures that are on the page whatever is answered. */
function fixedImages(schema: FormSchema): Set<string> {
  const ids = new Set<string>();
  for (const { section, components } of formGroups(schema)) {
    if (section?.showWhen) continue;
    for (const c of components) {
      if (c.type === 'field' && c.format === 'image' && !c.showWhen) ids.add(c.id);
    }
  }
  return ids;
}

/** "“Which brand?” is shown now." for a screen reader, which cannot see the page change. */
function sayChange(schema: FormSchema, before: FormValues, after: FormValues): string {
  const was = shownIds(schema, before);
  const is = shownIds(schema, after);
  const inputs = formInputs(schema);
  const names = (list: FormInput[]) => list.map((i) => `“${i.label}”`).join(', ');
  const added = inputs.filter((i) => is.has(i.id) && !was.has(i.id));
  const gone = inputs.filter((i) => was.has(i.id) && !is.has(i.id));
  return [
    added.length > 0 && `New question${added.length === 1 ? '' : 's'} below: ${names(added)}.`,
    gone.length > 0 && `No longer asked: ${names(gone)}.`,
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * A page a manager put together from components (`domain/form-schema.ts`).
 * The schema is data: texts are shown as text or go through the Markdown
 * sanitiser, and nothing in it runs.
 *
 * `onChange` only ever gets the answers to questions that are shown. What
 * was entered in a question that has since been hidden stays in this
 * component, so changing an answer and changing it back loses nothing.
 */
export function CustomForm({
  schema,
  data,
  value,
  onChange,
  readOnly,
  onImageFailed,
}: LabelingProps<FormSchema, FormAnswer>) {
  const root = useRef<HTMLDivElement>(null);
  const hidden = useRef<FormValues>({});
  const [said, setSaid] = useState('');
  const groups = useMemo(() => formGroups(schema), [schema]);

  // what the schema cannot show is not passed on to a control
  const values: FormValues = {};
  for (const input of formInputs(schema)) {
    const fitted = fitValue(input, valueOf<unknown>(value?.values ?? {}, input.id));
    if (fitted !== undefined) values[input.id] = fitted;
  }
  const shown = shownIds(schema, values);

  // Pictures that did not load. One that is always there locks the form, as
  // for the other image kinds. One that an answer brought up does not, so the
  // answer can still be changed; the page hands nothing in either way.
  const [failed, setFailed] = useState<readonly string[]>([]);
  const reportFailed = useCallback((id: string, isFailed: boolean) => {
    setFailed((now) =>
      now.includes(id) === isFailed ? now : isFailed ? [...now, id] : now.filter((i) => i !== id),
    );
  }, []);
  const fixed = useMemo(() => fixedImages(schema), [schema]);
  const locked = Boolean(readOnly) || failed.some((id) => fixed.has(id));
  const anyFailed = failed.length > 0;
  const tellPage = useRef(onImageFailed);
  useEffect(() => {
    tellPage.current = onImageFailed;
  });
  useEffect(() => {
    tellPage.current?.(anyFailed);
  }, [anyFailed]);

  /** Sets one answer and returns all that are shown then. */
  const setValue = (id: string, next: FormValue | undefined): FormValues => {
    const all: FormValues = { ...values };
    for (const [key, kept] of Object.entries(hidden.current)) {
      if (!shown.has(key)) all[key] = kept;
    }
    if (next === undefined) delete all[id];
    else all[id] = next;
    hidden.current = all;
    const visible = shownValues(schema, all);
    setSaid(sayChange(schema, values, visible));
    onChange({ values: visible });
    return visible;
  };

  // Focus moves after the next render: the question to go to may only be
  // there once the answer before it is.
  const [focusOn, setFocusOn] = useState<{ id: string } | null>(null);
  useEffect(() => {
    if (!focusOn) return;
    const inputs = root.current?.querySelectorAll<HTMLInputElement>(
      `[data-question="${focusOn.id}"] input`,
    );
    const all = Array.from(inputs ?? []);
    (all.find((i) => i.checked) ?? all[0])?.focus();
  }, [focusOn]);

  const inUse = useInterfaceHotkeys(schema, locked, (hit) => {
    if (hit.action !== 'label') return false;
    const inputs = formInputs(schema).filter((i) => shown.has(i.id));
    // the question that has focus, or the first one with options that is open
    const at = document.activeElement?.closest<HTMLElement>('[data-question]');
    const focused =
      at && root.current?.contains(at)
        ? inputs.find((i) => i.id === at.dataset.question && optionCount(i) > 0)
        : undefined;
    const target =
      focused ??
      inputs.find((i) => optionCount(i) > 0 && valueOf<FormValue>(values, i.id) === undefined);
    const option = target ? optionValue(target, hit.index) : null;
    if (!target || option === null) return false;
    if (target.type === 'multi_choice') {
      const picked = valueOf<FormValue>(values, target.id);
      setValue(target.id, toggled(Array.isArray(picked) ? picked : [], String(option)));
      setFocusOn({ id: target.id });
      return true;
    }
    const after = shownIds(schema, setValue(target.id, option));
    const rest = formInputs(schema).filter((i) => after.has(i.id));
    const next = rest[rest.findIndex((i) => i.id === target.id) + 1];
    // On to the next question, unless that is a text or number box: the next
    // digit would be typed into it. A rating up to 10 stays as well, so that
    // typing "10" does not rate two questions.
    const moves = next && optionCount(next) > 0 && !(target.type === 'rating' && target.max > 9);
    setFocusOn({ id: moves ? next.id : target.id });
    return true;
  });

  const open = locked ? 0 : missingInputs(schema, values).length;

  const draw = (component: Exclude<FormComponent, { type: 'section' }>, level: 3 | 4) => {
    if (isInput(component)) {
      return (
        <Question
          input={component}
          value={valueOf<FormValue>(values, component.id)}
          onValue={(next) => setValue(component.id, next)}
          readOnly={locked}
        />
      );
    }
    switch (component.type) {
      case 'heading': {
        const Heading = `h${level}` as const;
        return <Heading className="font-semibold text-slate-900">{component.text}</Heading>;
      }
      case 'note':
        return (
          <MarkdownBody
            html={withHeadingsFrom(renderMarkdown(component.markdown), level)}
            className="break-words"
          />
        );
      case 'field':
        return (
          <RowField
            component={component}
            data={data}
            level={level}
            readOnly={readOnly}
            onFailed={reportFailed}
          />
        );
    }
  };

  return (
    <div className="space-y-6" ref={root} {...inUse}>
      <p role="status" className="sr-only">
        {said}
      </p>
      {groups.map(({ section, components }, index) => {
        const visible = components.filter((c) => shown.has(c.id));
        if (section && !shown.has(section.id)) return null;
        if (visible.length === 0 && !section?.title) return null;
        const level = section?.title ? 4 : 3;
        return (
          <section key={section?.id ?? `start-${index}`} className="space-y-4">
            {section?.title && (
              <h3 className="border-b border-slate-200 pb-1 text-base font-semibold text-slate-900">
                {section.title}
              </h3>
            )}
            <div className={cx('grid gap-5', section?.columns === 2 && 'md:grid-cols-2')}>
              {visible.map((component) => (
                <div
                  key={component.id}
                  className={cx('min-w-0', component.type === 'heading' && 'md:col-span-full')}
                >
                  {draw(component, level)}
                </div>
              ))}
            </div>
          </section>
        );
      })}
      {open > 0 && (
        <p className="text-xs text-slate-500">
          {open} required question{open === 1 ? '' : 's'} left
        </p>
      )}
    </div>
  );
}
