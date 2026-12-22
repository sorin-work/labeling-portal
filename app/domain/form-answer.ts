import {
  isInput,
  type FormAnswer,
  type FormComponent,
  type FormInput,
  type FormSchema,
  type FormValue,
} from './form-schema';

/**
 * Answers of a custom form (`form-schema.ts`): which components are shown,
 * what a value may be, and how an answer is checked and read back.
 *
 * An input nobody answered has no key in `values`. That is the only way to
 * say "nothing entered yet": an empty text, an empty selection, null and the
 * like are never stored. A yes/no input that was answered with No holds
 * `false`, which is a value like any other, so the two never look the same.
 *
 * Ids may be names such as `toString`, so values are always read with
 * `valueOf`, which only sees what the answer itself holds.
 */

export type FormValues = Record<string, FormValue>;

/** The longest text an input without a `maxLength` takes. */
export const MAX_TEXT_LENGTH = 20_000;

/** Free text is never compared: not in consensus, not with gold, not in kappa. */
export function isFreeText(input: FormInput): boolean {
  return input.type === 'short_text' || input.type === 'long_text';
}

export function formInputs(schema: FormSchema): FormInput[] {
  return schema.components.filter(isInput);
}

/** The words of the question that kappa reads, or null when the form names none. */
export function mainQuestion(schema: FormSchema): string | null {
  return formInputs(schema).find((input) => input.id === schema.mainInput)?.label ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The `values` of something that should be a form answer; empty when it is not one. */
export function valuesOf(answer: unknown): Record<string, unknown> {
  return isRecord(answer) && isRecord(answer.values) ? answer.values : {};
}

/** What the answer itself holds for an input, or undefined when it was not answered. */
export function valueOf<T>(values: Record<string, T>, id: string): T | undefined {
  return Object.hasOwn(values, id) ? values[id] : undefined;
}

/** True for what stands for "nothing entered". `false` and 0 are answers. */
function isBlank(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  return Array.isArray(value) && value.length === 0;
}

// ---------- what is shown ----------

/**
 * The ids of the components that are shown with these values. A condition on
 * a section holds for everything in it. A condition on an input that is
 * hidden itself is not met, so a chain of questions closes from the top.
 * Conditions only look back (the schema makes sure), so one pass is enough.
 */
export function shownIds(schema: FormSchema, values: Record<string, unknown>): Set<string> {
  const shown = new Set<string>();
  const met = ({ showWhen }: FormComponent) => {
    if (!showWhen) return true;
    if (!shown.has(showWhen.input)) return false;
    const value = valueOf(values, showWhen.input);
    return Array.isArray(value) ? value.includes(showWhen.equals) : value === showWhen.equals;
  };
  let sectionShown = true;
  for (const component of schema.components) {
    if (component.type === 'section') sectionShown = met(component);
    if (sectionShown && met(component)) shown.add(component.id);
  }
  return shown;
}

/** The answered inputs among the shown ones. What a hidden input holds is not part of an answer. */
export function shownValues(schema: FormSchema, values: FormValues): FormValues {
  const shown = shownIds(schema, values);
  const kept: FormValues = {};
  for (const { id } of formInputs(schema)) {
    const value = valueOf(values, id);
    if (shown.has(id) && value !== undefined) kept[id] = value;
  }
  return kept;
}

export type FormGroup = {
  section: Extract<FormComponent, { type: 'section' }> | null;
  components: Array<Exclude<FormComponent, { type: 'section' }>>;
};

/** The page as sections with their components. What comes before the first section has none. */
export function formGroups(schema: FormSchema): FormGroup[] {
  const groups: FormGroup[] = [];
  for (const component of schema.components) {
    if (component.type === 'section') groups.push({ section: component, components: [] });
    else {
      if (groups.length === 0) groups.push({ section: null, components: [] });
      groups[groups.length - 1].components.push(component);
    }
  }
  return groups;
}

// ---------- values ----------

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/**
 * What a number box holds as a value: the number, nothing for an empty box,
 * and the text as it is when it is not a number (yet). A draft keeps such a
 * text, so what was typed is never lost in silence, and a submit refuses it.
 */
export function readNumber(text: string): number | string | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  return NUMBER.test(trimmed) ? Number(trimmed) : text;
}

const name = (input: FormInput) => `“${input.label}”`;

function lengthProblem(
  input: Extract<FormInput, { type: 'short_text' | 'long_text' }>,
  length: number,
): string | null {
  if (length < input.minLength) return `write at least ${input.minLength} characters`;
  const longest = input.maxLength ?? MAX_TEXT_LENGTH;
  return length > longest ? `write at most ${longest} characters` : null;
}

/** Why a value that was entered cannot be handed in, or null when it can. */
export function valueProblem(input: FormInput, value: unknown): string | null {
  switch (input.type) {
    case 'single_choice':
      return input.choices.some((c) => c.value === value) ? null : 'pick one of the choices';
    case 'multi_choice':
      return Array.isArray(value) &&
        value.every((item) => input.choices.some((c) => c.value === item))
        ? null
        : 'pick from the choices';
    case 'yes_no':
      return typeof value === 'boolean' ? null : 'answer yes or no';
    case 'rating':
      return typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= 1 &&
        value <= input.max
        ? null
        : `rate it from 1 to ${input.max}`;
    case 'short_text':
    case 'long_text':
      return typeof value === 'string'
        ? lengthProblem(input, value.trim().length)
        : 'this takes a text';
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return 'this has to be a number, such as 12 or 3.5';
      }
      if (input.integer && !Number.isInteger(value)) return 'this has to be a whole number';
      if (input.min !== undefined && value < input.min) return `the smallest is ${input.min}`;
      if (input.max !== undefined && value > input.max) return `the largest is ${input.max}`;
      // past this a number is no longer stored digit by digit as it was typed
      if (Math.abs(value) > Number.MAX_SAFE_INTEGER) return 'this number is too large';
      return null;
    }
  }
}

/** A value as it is stored: text without space around it, choices once and in the schema's order. */
function normalise(input: FormInput, value: FormValue): FormValue {
  if (typeof value === 'string' && isFreeText(input)) return value.trim();
  if (Array.isArray(value) && input.type === 'multi_choice') {
    // the schema's order, so answers compare equal regardless of click order
    return input.choices.map((c) => c.value).filter((choice) => value.includes(choice));
  }
  return value;
}

export type FormCheck = { ok: true; answer: FormAnswer } | { ok: false; error: string };

/**
 * What is being checked:
 * - `answer`: what someone hands in. Every shown input that is required needs
 *   a value. Values of hidden inputs, and of inputs the schema no longer has,
 *   are left out.
 * - `gold`: an expected answer. It may leave inputs out, which are then not
 *   scored, but needs one that can be scored. It is written by hand or by a
 *   script, so a value nothing would ever read is an error.
 * - `suggestion`: like gold, but free text alone is fine, as nothing is scored.
 */
export type FormPurpose = 'answer' | 'gold' | 'suggestion';

/** A few names for a message, and how many more there are. */
function listed(names: string[], max = 4): string {
  const rest = names.length - max;
  return names.slice(0, max).join(', ') + (rest > 0 ? ` and ${rest} more` : '');
}

/** Checks a form answer against its schema and normalises it. */
export function validateForm(
  schema: FormSchema,
  input: unknown,
  purpose: FormPurpose = 'answer',
): FormCheck {
  const fail = (error: string): FormCheck => ({ ok: false, error });
  if (!isRecord(input) || !isRecord(input.values)) {
    return fail(purpose === 'answer' ? 'Fill in the form' : 'It needs the form’s values');
  }
  const raw = input.values;
  const inputs = formInputs(schema);
  const shown = shownIds(schema, raw);
  if (purpose !== 'answer') {
    const unknown = Object.keys(raw).find((id) => !inputs.some((i) => i.id === id));
    if (unknown !== undefined) return fail(`The form has no input “${unknown}”`);
    const hidden = inputs.find((i) => !shown.has(i.id) && !isBlank(valueOf(raw, i.id)));
    if (hidden) return fail(`${name(hidden)} is not asked with these answers`);
  }
  const values: FormValues = {};
  const missing: string[] = [];
  for (const item of inputs) {
    if (!shown.has(item.id)) continue;
    const value = valueOf(raw, item.id);
    if (isBlank(value)) {
      if (item.required) missing.push(name(item));
      continue;
    }
    const problem = valueProblem(item, value);
    if (problem) return fail(`${name(item)}: ${problem}`);
    values[item.id] = normalise(item, value as FormValue);
  }
  if (purpose === 'answer' && missing.length) return fail(`Still to answer: ${listed(missing)}`);
  if (purpose === 'suggestion' && Object.keys(values).length === 0) return fail('It is empty');
  if (purpose === 'gold') {
    const scored = inputs.filter((i) => !isFreeText(i));
    if (scored.length === 0) return fail('A form with only free text cannot be scored');
    if (!scored.some((i) => valueOf(values, i.id) !== undefined)) {
      return fail(`Give a value for at least one of ${listed(scored.map(name))}`);
    }
  }
  return { ok: true, answer: { values } };
}

/**
 * True for an answer with nothing gold could score: it is empty, or holds
 * only free text. The consensus of one annotator's answer can be like that.
 */
export function onlyFreeText(schema: FormSchema, answer: unknown): boolean {
  const inputs = formInputs(schema);
  return (
    isRecord(answer) &&
    isRecord(answer.values) &&
    Object.keys(answer.values).every((id) => inputs.some((i) => i.id === id && isFreeText(i)))
  );
}

/** The shown inputs that are required and not answered yet, in page order. */
export function missingInputs(schema: FormSchema, values: Record<string, unknown>): FormInput[] {
  const shown = shownIds(schema, values);
  return formInputs(schema).filter(
    (i) => i.required && shown.has(i.id) && isBlank(valueOf(values, i.id)),
  );
}

/**
 * A value as the interface can show it while someone is still working, or
 * undefined when it cannot. Unlike `valueProblem` this takes a text that is
 * still too short and a number box that does not hold a number yet: the
 * person sees those and can change them.
 */
export function fitValue(input: FormInput, value: unknown): FormValue | undefined {
  if (value === undefined || value === null) return undefined;
  switch (input.type) {
    case 'short_text':
    case 'long_text':
      return typeof value === 'string' && value !== '' ? value : undefined;
    case 'number':
      if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
      return typeof value === 'string' && value !== '' ? value : undefined;
    case 'multi_choice': {
      if (!Array.isArray(value)) return undefined;
      const known = input.choices.map((c) => c.value).filter((choice) => value.includes(choice));
      return known.length ? known : undefined;
    }
    default:
      return valueProblem(input, value) === null ? (value as FormValue) : undefined;
  }
}

/**
 * Reads a stored draft (or suggestion) back: keeps what fits the schema as it
 * is now and counts the rest, each choice of a multiple choice on its own.
 * Null when it is not a form answer at all.
 */
export function fitForm(
  schema: FormSchema,
  stored: Record<string, unknown>,
): { answer: FormAnswer; dropped: number } | null {
  if (!isRecord(stored.values)) return null;
  const raw = stored.values;
  const parts = (value: unknown) => (Array.isArray(value) ? value.length : isBlank(value) ? 0 : 1);
  const kept: FormValues = {};
  for (const input of formInputs(schema)) {
    const value = fitValue(input, valueOf(raw, input.id));
    if (value !== undefined) kept[input.id] = value;
  }
  const values = shownValues(schema, kept);
  const count = (all: Record<string, unknown>) =>
    Object.values(all).reduce<number>((sum, value) => sum + parts(value), 0);
  return { answer: { values }, dropped: count(raw) - count(values) };
}

// ---------- in words ----------

/** A value the way a person would say it, choices by their label. */
export function describeValue(input: FormInput, value: FormValue): string {
  if (input.type === 'single_choice' || input.type === 'multi_choice') {
    const label = (v: string) => input.choices.find((c) => c.value === v)?.label ?? v;
    return (Array.isArray(value) ? value : [String(value)]).map(label).join(', ');
  }
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  const text = String(value).replace(/\s+/g, ' ');
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

/** An answer in a few words: the first inputs that have a value, and how many more there are. */
export function describeForm(schema: FormSchema, answer: unknown, max = 4): string {
  const values = valuesOf(answer);
  const parts = formInputs(schema).flatMap((input) => {
    const value = fitValue(input, valueOf(values, input.id));
    return value === undefined ? [] : [`${input.label}: ${describeValue(input, value)}`];
  });
  if (parts.length === 0) return 'nothing';
  const rest = parts.length - max;
  return parts.slice(0, max).join('; ') + (rest > 0 ? ` and ${rest} more` : '');
}

// ---------- fields of the row ----------

type FieldComponent = Extract<FormComponent, { type: 'field' }>;

export function formFields(schema: FormSchema): FieldComponent[] {
  return schema.components.filter((c): c is FieldComponent => c.type === 'field');
}

/** The most options one question offers: how many label keys the form needs. */
export function mostOptions(schema: FormSchema): number {
  return Math.max(0, ...formInputs(schema).map((input) => optionCount(input)));
}

/** How many options a question offers to the keys; 0 for a box that is typed in. */
export function optionCount(input: FormInput): number {
  switch (input.type) {
    case 'single_choice':
    case 'multi_choice':
      return input.choices.length;
    case 'rating':
      return input.max;
    case 'yes_no':
      return 2;
    case 'short_text':
    case 'long_text':
    case 'number':
      return 0;
  }
}

/** The value of option `index` (from 0) of a single choice, rating or yes/no question. */
export function optionValue(input: FormInput, index: number): string | number | boolean | null {
  if (index < 0 || index >= optionCount(input)) return null;
  if (input.type === 'single_choice' || input.type === 'multi_choice') {
    return input.choices[index].value;
  }
  return input.type === 'rating' ? index + 1 : index === 0;
}
