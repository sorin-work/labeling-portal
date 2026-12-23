import { z } from 'zod';

import {
  canEqual,
  formComponent,
  INPUT_TYPES,
  MAX_CHOICES,
  MAX_COMPONENTS,
  type FormComponentType,
  type FormInput,
  type FormSchema,
} from './form-schema';
import { listOrTree, taskSchema, type TaskSchema } from './task-schema';
import { exampleTurns } from './template';

/**
 * The edits behind the visual task builder. The builder and the JSON tab work
 * on one text, the schema as JSON. `readDraft` turns it into a draft, every
 * edit here returns a new draft, and `writeDraft` turns that into text again.
 *
 * A draft has the shape of a schema but not its rules: an empty label or an
 * empty page is a step on the way, not a mistake. `draftProblems` says what is
 * still wrong, with the path of the part it is about. The server checks the
 * posted schema as it always did.
 */

// ---------- drafts ----------

export type TaskDraft = z.input<typeof taskSchema>;
export type FormDraft = Extract<TaskDraft, { kind: 'form' }>;
export type DraftComponent = FormDraft['components'][number];
export type DraftInput = Extract<DraftComponent, { type: (typeof INPUT_TYPES)[number] }>;
export type ChoiceInput = Extract<DraftInput, { choices: unknown }>;
export type DraftChoice = ChoiceInput['choices'][number];
export type DraftCondition = NonNullable<DraftComponent['showWhen']>;
export type DraftKind = TaskDraft['kind'];
export type DraftOf<K extends DraftKind> = Extract<TaskDraft, { kind: K }>;
export type DraftAttribute = NonNullable<DraftOf<'bbox'>['attributes']>[string][number];

// The shapes the builder can show. Missing texts and lists are empty ones;
// properties it does not know are kept as they are.
const text = z.string().default('');
const optionalText = z.string().optional();
const optionalNumber = z.number().optional();
const flag = z.boolean().optional();
const names = z.array(z.string()).default([]);

const node: z.ZodType = z.looseObject({
  id: text,
  name: text,
  children: z.lazy(() => z.array(node)).optional(),
});
const namesOrTree = listOrTree(names, z.array(node));

const showWhen = z
  .looseObject({ input: text, equals: z.union([z.string(), z.number(), z.boolean()]) })
  .optional();
/** The properties in the order they are written: what it is first, what it waits for last. */
const shapeOf = <T extends FormComponentType, S extends z.ZodRawShape>(type: T, properties: S) =>
  z.looseObject({ id: text, type: z.literal(type), ...properties, showWhen });

const question = { label: text, hint: optionalText, required: flag };
const choiceList = z.array(z.looseObject({ value: text, label: text })).default([]);
const lengths = { minLength: optionalNumber, maxLength: optionalNumber };

const ratingList = z
  .array(z.looseObject({ key: text, label: text, description: optionalText }))
  .optional();

const attributes = z.array(
  z.discriminatedUnion(
    'type',
    [
      z.looseObject({ key: text, label: text, type: z.literal('yes_no'), required: flag }),
      z.looseObject({
        key: text,
        label: text,
        type: z.literal('single_choice'),
        choices: names,
        required: flag,
      }),
      z.looseObject({ key: text, label: text, type: z.literal('short_text'), required: flag }),
    ],
    { error: 'no attribute of this type' },
  ),
);

const componentShape = z.discriminatedUnion(
  'type',
  [
    shapeOf('section', {
      title: optionalText,
      columns: z.union([z.literal(1), z.literal(2)]).optional(),
    }),
    shapeOf('heading', { text }),
    shapeOf('note', { markdown: text }),
    shapeOf('field', {
      field: text,
      label: optionalText,
      format: z.enum(['text', 'markdown', 'code', 'image']).optional(),
    }),
    shapeOf('single_choice', { ...question, choices: choiceList }),
    shapeOf('multi_choice', { ...question, choices: choiceList }),
    shapeOf('rating', {
      ...question,
      max: optionalNumber,
      lowLabel: optionalText,
      highLabel: optionalText,
    }),
    shapeOf('yes_no', question),
    shapeOf('short_text', { ...question, ...lengths }),
    shapeOf('long_text', { ...question, ...lengths }),
    shapeOf('number', { ...question, min: optionalNumber, max: optionalNumber, integer: flag }),
  ],
  { error: 'no component of this type' },
);

const draftShape = z.discriminatedUnion(
  'kind',
  [
    z.looseObject({
      kind: z.literal('text_classification'),
      textField: text,
      labels: namesOrTree,
      multiple: flag,
      stopAtBranch: flag,
    }),
    z.looseObject({
      kind: z.literal('image_classification'),
      imageField: text,
      labels: namesOrTree,
      multiple: flag,
      stopAtBranch: flag,
    }),
    z.looseObject({
      kind: z.literal('ner'),
      textField: text,
      entities: z
        .array(
          z.looseObject({ name: text, color: optionalText, attributes: attributes.optional() }),
        )
        .default([]),
    }),
    z.looseObject({
      kind: z.literal('pairwise'),
      promptField: text,
      responseAField: text,
      responseBField: text,
      dimensions: z
        .array(z.looseObject({ key: text, label: text, description: optionalText }))
        .default([]),
      allowTie: flag,
      minRationaleLength: optionalNumber,
    }),
    z.looseObject({
      kind: z.literal('bbox'),
      imageField: text,
      labels: names,
      minBoxSize: optionalNumber,
      attributes: z.record(z.string(), attributes).optional(),
    }),
    z.looseObject({
      kind: z.literal('form'),
      components: z.array(componentShape).default([]),
      mainInput: optionalText,
    }),
    z.looseObject({
      kind: z.literal('conversation'),
      turnsField: text,
      scale: optionalNumber,
      dimensions: ratingList,
      tags: z.array(z.string()).optional(),
      markWrongTurn: flag,
      rewrite: flag,
      overall: ratingList,
    }),
    z.looseObject({
      kind: z.literal('ranking'),
      promptField: text,
      responseFields: names,
      allowTies: flag,
      dimensions: ratingList,
      minRationaleLength: optionalNumber,
    }),
  ],
  { error: 'no labeling kind of this name' },
);

export type ReadDraft = { ok: true; draft: TaskDraft } | { ok: false; reason: string };

/** Reads the schema text for the builder, or says why the builder cannot show it. */
export function readDraft(json: string): ReadDraft {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    // the engine's own words name the place: "… at line 3 column 5"
    const detail = error instanceof Error ? error.message : '';
    return { ok: false, reason: `This is not valid JSON${detail ? `: ${detail}` : ''}` };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, reason: 'The schema has to be one JSON object' };
  }
  const shape = draftShape.safeParse(value);
  if (shape.success) return { ok: true, draft: shape.data as TaskDraft };
  const [issue] = shape.error.issues;
  const at = issue.path.join('.');
  return { ok: false, reason: at ? `${at}: ${issue.message}` : issue.message };
}

export function writeDraft(draft: TaskDraft): string {
  return JSON.stringify(draft, null, 2);
}

/** Something that keeps a draft from being saved, and the part it is about. */
export type DraftProblem = { path: PropertyKey[]; message: string };

export function draftProblems(draft: TaskDraft): DraftProblem[] {
  const result = taskSchema.safeParse(draft);
  if (result.success) return [];
  return result.error.issues.map(({ path, message }) => ({ path, message }));
}

/** The first problem of a part: of exactly this path, or of anything inside it with `deep`. */
export function problemAt(
  problems: readonly DraftProblem[],
  path: PropertyKey[],
  deep = false,
): string | undefined {
  return problems.find(
    (p) =>
      (deep ? p.path.length >= path.length : p.path.length === path.length) &&
      path.every((step, i) => p.path[i] === step),
  )?.message;
}

// ---------- lists ----------

export function insertAt<T>(list: readonly T[], index: number, ...items: T[]): T[] {
  return [...list.slice(0, index), ...items, ...list.slice(index)];
}

export function removeAt<T>(list: readonly T[], index: number, count = 1): T[] {
  return [...list.slice(0, index), ...list.slice(index + count)];
}

export function replaceAt<T>(list: readonly T[], index: number, item: T): T[] {
  return list.map((old, i) => (i === index ? item : old));
}

/** Moves one item so that it ends up at `to`. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length) return [...list];
  return insertAt(removeAt(list, from), clamp(to, 0, list.length - 1), list[from]);
}

const clamp = (n: number, low: number, high: number) => Math.min(Math.max(n, low), high);

/** A pasted column as separate names: one per line, without blanks and repeats. */
export function pastedNames(pasted: string): string[] {
  const seen = new Set<string>();
  return pasted
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => {
      const key = line.toLowerCase();
      if (line === '' || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** What the live region says after a move in a plain list. */
export function movedTo(name: string, index: number, count: number): string {
  return `Moved ${quoted(name)} to place ${index + 1} of ${count}.`;
}

const quoted = (name: string) => `“${name}”`;

// ---------- box labels with their attributes ----------

/** A box label as a row of the builder: what is asked about it goes where it goes. */
export type BoxLabel = { name: string; attributes?: DraftAttribute[] };

/**
 * Where the attributes of each row are in the draft. The schema files them by
 * the name of the label. Two rows can have one name for a moment, while a new
 * one is typed ("car" on the way to "cargo"); the second then has a place of
 * its own, so that it cannot take over what belongs to the first.
 */
function attributePlaces(labels: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return labels.map((name) => {
    const times = (seen.get(name) ?? 0) + 1;
    seen.set(name, times);
    return times === 1 ? name : `${name} (${times})`;
  });
}

export function boxLabels(draft: DraftOf<'bbox'>): BoxLabel[] {
  const all = draft.attributes ?? {};
  const places = attributePlaces(draft.labels);
  return draft.labels.map((name, i) =>
    Object.hasOwn(all, places[i]) ? { name, attributes: all[places[i]] } : { name },
  );
}

/** The two properties the rows are written to. Attributes of no row stay as they were. */
export function writeBoxLabels(
  draft: DraftOf<'bbox'>,
  rows: readonly BoxLabel[],
): Pick<DraftOf<'bbox'>, 'labels' | 'attributes'> {
  const labels = rows.map((row) => row.name);
  const places = attributePlaces(labels);
  const taken = attributePlaces(draft.labels);
  const entries = [
    ...rows.flatMap(({ attributes: own }, i): Array<[string, DraftAttribute[]]> =>
      own && own.length > 0 ? [[places[i], own]] : [],
    ),
    ...Object.entries(draft.attributes ?? {}).filter(
      ([place]) => !taken.includes(place) && !places.includes(place),
    ),
  ];
  return { labels, attributes: entries.length > 0 ? Object.fromEntries(entries) : undefined };
}

// ---------- ids ----------

const ID_LENGTH = 40;
const NOT_AN_ID = ['constructor', 'prototype', '__proto__'];

/** An id made from what the manager typed: `Is it correct?` gives `is_it_correct`. */
export function idFrom(label: string, fallback: string): string {
  const id = label
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .slice(0, ID_LENGTH)
    .replace(/^_+|_+$/g, '');
  if (id === '') return fallback;
  return /^\d/.test(id) || NOT_AN_ID.includes(id) ? `q_${id}` : id;
}

/** The stored value of a choice made from its label. Letters of any script stay. */
export function valueFrom(label: string): string {
  const value = label
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, '_')
    .replace(/^_+|_+$/g, '');
  return [...value].slice(0, ID_LENGTH).join('') || 'choice';
}

/** An id without the number that keeps it apart from others like it. */
const stem = (id: string) => id.replace(/_\d+$/, '') || id;

/** `base`, or the next number after it when it is taken. Case does not tell two ids apart. */
export function freshId(base: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((id) => id.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  // a copy of `quality_2` is `quality_3`, not `quality_2_2`
  const from = Number(/_(\d{1,6})$/.exec(base)?.[1] ?? 1);
  for (let n = from + 1; ; n += 1) {
    const id = `${stem(base).slice(0, 56)}_${n}`;
    if (!used.has(id.toLowerCase())) return id;
  }
}

/** True while an id is the one that was made from `base`, so it may follow the text it came from. */
const madeFrom = (id: string, base: string) => stem(id) === stem(base);

// ---------- the parts of a form ----------

export type ComponentGroup = 'show' | 'layout' | 'ask';

/** The palette, in its order. */
export const COMPONENTS: ReadonlyArray<{
  type: FormComponentType;
  group: ComponentGroup;
  name: string;
  about: string;
}> = [
  { type: 'field', group: 'show', name: 'Task data', about: 'A column of the imported row' },
  { type: 'heading', group: 'show', name: 'Heading', about: 'A title on the page' },
  { type: 'note', group: 'show', name: 'Note', about: 'A text of yours, in Markdown' },
  { type: 'section', group: 'layout', name: 'Section', about: 'Groups what comes below it' },
  { type: 'single_choice', group: 'ask', name: 'Single choice', about: 'Pick one of a list' },
  { type: 'multi_choice', group: 'ask', name: 'Multiple choice', about: 'Pick all that apply' },
  { type: 'rating', group: 'ask', name: 'Rating', about: 'A score from 1 up to 10' },
  { type: 'yes_no', group: 'ask', name: 'Yes or no', about: 'A question with two answers' },
  { type: 'short_text', group: 'ask', name: 'Short text', about: 'One line' },
  { type: 'long_text', group: 'ask', name: 'Long text', about: 'Several lines' },
  { type: 'number', group: 'ask', name: 'Number', about: 'A number, with limits if you like' },
];

export const GROUP_NAMES: Record<ComponentGroup, string> = {
  show: 'Show',
  layout: 'Layout',
  ask: 'Ask',
};

export function typeName(type: FormComponentType): string {
  return COMPONENTS.find((c) => c.type === type)?.name ?? type;
}

export function isQuestion(component: DraftComponent): component is DraftInput {
  return (INPUT_TYPES as readonly string[]).includes(component.type);
}

export function hasChoices(component: DraftComponent): component is ChoiceInput {
  return component.type === 'single_choice' || component.type === 'multi_choice';
}

const firstLine = (markdown: string) =>
  (markdown.split('\n').find((line) => line.trim() !== '') ?? '')
    .replace(/[#*_`>[\]]/g, '')
    .trim()
    .slice(0, 80);

/** What the builder calls a component: its own text, else the name of its type. */
export function componentName(component: DraftComponent): string {
  const own = (() => {
    switch (component.type) {
      case 'section':
        return component.title;
      case 'heading':
        return component.text;
      case 'note':
        return firstLine(component.markdown);
      case 'field':
        return component.label || component.field;
      default:
        return component.label;
    }
  })();
  return own?.trim() || typeName(component.type);
}

function newComponent(type: FormComponentType, taken: Iterable<string>): DraftComponent {
  const name = typeName(type);
  const id = freshId(idFrom(name, type), taken);
  switch (type) {
    case 'section':
      return { type, id, title: name, columns: 1 };
    case 'heading':
      return { type, id, text: name };
    case 'note':
      return { type, id, markdown: 'Write what annotators should know here.' };
    case 'field':
      return { type, id, field: 'text', format: 'text' };
    case 'single_choice':
    case 'multi_choice':
      return { type, id, label: name, required: true, choices: [option(1), option(2)] };
    case 'rating':
      return { type, id, label: name, required: true, max: 5 };
    case 'yes_no':
    case 'short_text':
      return { type, id, label: name, required: true };
    case 'long_text':
      return { type, id, label: name, required: false };
    case 'number':
      return { type, id, label: name, required: true };
  }
}

const option = (n: number): DraftChoice => ({ value: `option_${n}`, label: `Option ${n}` });

// ---------- where things are ----------

/** The section a component stands in: its index, or -1 above the first one. */
export function sectionOf(components: readonly DraftComponent[], index: number): number {
  for (let i = index; i >= 0; i -= 1) if (components[i]?.type === 'section') return i;
  return -1;
}

/** The index after the last component of the group that starts at `index`. */
export function groupEnd(components: readonly DraftComponent[], index: number): number {
  if (components[index]?.type !== 'section') return index + 1;
  const next = components.findIndex((c, i) => i > index && c.type === 'section');
  return next === -1 ? components.length : next;
}

/** `place 3 of 7, in the section “Quality”` */
export function placeOf(components: readonly DraftComponent[], index: number): string {
  const place = `place ${index + 1} of ${components.length}`;
  if (components[index]?.type === 'section') return place;
  const section = sectionOf(components, index);
  return section === -1
    ? place
    : `${place}, in the section ${quoted(componentName(components[section]))}`;
}

// ---------- edits of a form ----------

/** A new draft, the component to pick next, and what the live region says. */
export type FormEdit = { draft: FormDraft; picked: number | null; said: string };

const idsOf = (components: readonly DraftComponent[]) => components.map((c) => c.id);

const withComponents = (draft: FormDraft, components: DraftComponent[]): FormDraft => ({
  ...draft,
  components,
});

/** Room for `more` components. */
export function hasRoom(draft: FormDraft, more = 1): boolean {
  return draft.components.length + more <= MAX_COMPONENTS;
}

const FULL = `A form has at most ${MAX_COMPONENTS} components.`;

export function addComponent(draft: FormDraft, type: FormComponentType, at: number): FormEdit {
  if (!hasRoom(draft)) return { draft, picked: null, said: FULL };
  const index = clamp(at, 0, draft.components.length);
  const components = insertAt(draft.components, index, newComponent(type, idsOf(draft.components)));
  return {
    draft: withComponents(draft, components),
    picked: index,
    said: `Added ${typeName(type)} at ${placeOf(components, index)}.`,
  };
}

/** Moves one component so that it ends up at `to`. A section moves alone: what is below it changes. */
export function moveComponent(draft: FormDraft, from: number, to: number): FormEdit {
  const index = clamp(to, 0, draft.components.length - 1);
  const component = draft.components[from];
  if (!component || index === from) {
    return { draft, picked: component ? from : null, said: '' };
  }
  const components = moveItem(draft.components, from, index);
  return {
    draft: withComponents(draft, components),
    picked: index,
    said: `Moved ${quoted(componentName(component))} to ${placeOf(components, index)}.`,
  };
}

/** Whether a section can change places with the section before or after it. */
export function canMoveSection(draft: FormDraft, index: number, step: -1 | 1): boolean {
  const { components } = draft;
  if (components[index]?.type !== 'section') return false;
  // what stands above the first section belongs to none and stays there
  return step === 1
    ? groupEnd(components, index) < components.length
    : index > 0 && sectionOf(components, index - 1) !== -1;
}

/** Moves a section with everything in it past the section before or after it. */
export function moveSection(draft: FormDraft, index: number, step: -1 | 1): FormEdit {
  if (!canMoveSection(draft, index, step)) return { draft, picked: index, said: '' };
  const { components } = draft;
  const end = groupEnd(components, index);
  const group = components.slice(index, end);
  const rest = removeAt(components, index, group.length);
  const to =
    step === -1 ? sectionOf(components, index - 1) : index + (groupEnd(components, end) - end);
  const moved = insertAt(rest, to, ...group);
  return {
    draft: withComponents(draft, moved),
    picked: to,
    said: `Moved the section ${quoted(componentName(group[0]))} and ${counted(group.length - 1, 'component')} in it to ${placeOf(moved, to)}.`,
  };
}

const counted = (n: number, noun: string) => (n === 1 ? `1 ${noun}` : `${n} ${noun}s`);

/**
 * Copies a component, or a section with everything in it, right after itself.
 * Copies get ids of their own. A condition on an input that was copied along
 * waits for the copy; any other keeps waiting for the same input.
 */
export function duplicateComponent(draft: FormDraft, index: number): FormEdit {
  const { components } = draft;
  const original = components[index];
  if (!original) return { draft, picked: null, said: '' };
  const end = groupEnd(components, index);
  const group = components.slice(index, end);
  if (!hasRoom(draft, group.length)) return { draft, picked: index, said: FULL };
  const taken = idsOf(components);
  const renamed = new Map<string, string>();
  for (const { id } of group) {
    const copy = freshId(id, taken);
    renamed.set(id, copy);
    taken.push(copy);
  }
  const copies = group.map((component) => {
    const copy = structuredClone(component);
    copy.id = renamed.get(component.id) ?? component.id;
    const waitsFor = copy.showWhen && renamed.get(copy.showWhen.input);
    if (copy.showWhen && waitsFor) copy.showWhen.input = waitsFor;
    return copy;
  });
  const next = insertAt(components, end, ...copies);
  return {
    draft: withComponents(draft, next),
    picked: end,
    said: `Duplicated ${quoted(componentName(original))}${group.length > 1 ? ` and ${counted(group.length - 1, 'component')} in it` : ''}. The copy is at ${placeOf(next, end)}.`,
  };
}

/** Whether a condition can never be met because its input is gone or cannot have that value. */
function isDead(components: readonly DraftComponent[], condition: DraftCondition): boolean {
  const source = components.find((c) => c.id === condition.input);
  return !source || !isQuestion(source) || !canEqual(asInput(source), condition.equals);
}

/** The rules read an input the same way whether its defaults are filled in or not. */
function asInput(input: DraftInput): FormInput {
  return (input.type === 'rating' ? { ...input, max: input.max ?? 5 } : input) as FormInput;
}

/**
 * Takes out what an edit left pointing at nothing: conditions on an input or
 * a choice that is gone, and the main question. What was wrong before the edit
 * stays, for the manager to see. A condition whose input only comes too late
 * stays too: moving things around passes through such orders.
 */
function dropDead(before: FormDraft, after: FormDraft): { draft: FormDraft; said: string } {
  const freed: string[] = [];
  const components = after.components.map((component) => {
    const { showWhen, ...rest } = component;
    if (!showWhen || !isDead(after.components, showWhen) || isDead(before.components, showWhen)) {
      return component;
    }
    freed.push(quoted(componentName(component)));
    return rest as DraftComponent;
  });
  const draft = withComponents(after, components);
  const notes: string[] = [];
  if (freed.length > 0) {
    notes.push(
      freed.length <= 3
        ? `${freed.join(', ')} waited for it and ${freed.length === 1 ? 'is' : 'are'} always shown now.`
        : `${freed.length} components waited for it and are always shown now.`,
    );
  }
  if (draft.mainInput && !mainCandidates(draft).some((c) => c.id === draft.mainInput)) {
    if (mainCandidates(before).some((c) => c.id === draft.mainInput)) {
      delete draft.mainInput;
      notes.push('The form has no main question any more.');
    }
  }
  return { draft, said: notes.join(' ') };
}

const sentence = (...parts: string[]) => parts.filter(Boolean).join(' ');

/** Removes one component. What stood in a removed section stays on the page. */
export function removeComponent(draft: FormDraft, index: number): FormEdit {
  const component = draft.components[index];
  if (!component) return { draft, picked: null, said: '' };
  const components = removeAt(draft.components, index);
  const cleaned = dropDead(draft, withComponents(draft, components));
  return {
    draft: cleaned.draft,
    picked: components.length === 0 ? null : Math.min(index, components.length - 1),
    said: sentence(
      `Removed ${quoted(componentName(component))}, ${components.length === 0 ? 'the page is empty' : `${counted(components.length, 'component')} left`}.`,
      cleaned.said,
    ),
  };
}

/**
 * Puts a component of the saved schema back where it was, for an edit that was
 * refused because answers use it. What waited for it waits for it again, and
 * it is the main question again, unless the manager has set something else
 * since. What it waited for itself may be gone; that is said like any other
 * problem.
 */
export function putBack(draft: FormDraft, saved: FormDraft, id: string): FormEdit {
  const index = saved.components.findIndex((c) => c.id === id);
  if (index === -1) return { draft, picked: null, said: '' };
  if (!hasRoom(draft)) return { draft, picked: null, said: FULL };
  const at = Math.min(index, draft.components.length);
  const waiting = (component: DraftComponent): DraftComponent => {
    const before = saved.components.find((c) => c.id === component.id)?.showWhen;
    return before?.input === id && !component.showWhen
      ? { ...component, showWhen: { ...before } }
      : component;
  };
  const components = insertAt(
    draft.components.map(waiting),
    at,
    structuredClone(saved.components[index]),
  );
  return {
    draft: {
      ...withComponents(draft, components),
      ...(saved.mainInput === id && !draft.mainInput ? { mainInput: id } : {}),
    },
    picked: at,
    said: `Put back ${quoted(componentName(components[at]))} at ${placeOf(components, at)}.`,
  };
}

/** Changes properties of one component. A property set to `undefined` is taken out. */
export function updateComponent(
  draft: FormDraft,
  index: number,
  change: Record<string, unknown>,
): FormDraft {
  const component = draft.components[index];
  if (!component) return draft;
  const next: Record<string, unknown> = { ...component, ...change };
  for (const [key, value] of Object.entries(change)) if (value === undefined) delete next[key];
  return withComponents(draft, replaceAt(draft.components, index, next as DraftComponent));
}

/** Gives a component another id and changes every condition and the main question with it. */
function changeId(draft: FormDraft, index: number, id: string): FormDraft {
  const old = draft.components[index].id;
  if (old === id) return draft;
  // with the same id twice nobody can say whose the references are: they stay
  const unique = draft.components.filter((c) => c.id === old).length === 1;
  const components = draft.components.map((component, i) => {
    const next = i === index ? { ...component, id } : component;
    return unique && next.showWhen?.input === old
      ? { ...next, showWhen: { ...next.showWhen, input: id } }
      : next;
  });
  return {
    ...draft,
    components,
    ...(unique && draft.mainInput === old ? { mainInput: id } : {}),
  };
}

export type Renamed = { ok: true; draft: FormDraft } | { ok: false; error: string };

/** The id the manager typed, checked the way the schema checks it. */
export function renameComponent(draft: FormDraft, index: number, typed: string): Renamed {
  const id = typed.trim();
  const checked = formComponent.safeParse({ type: 'heading', id, text: 'x' });
  if (!checked.success) return { ok: false, error: checked.error.issues[0].message };
  const taken = draft.components.some(
    (c, i) => i !== index && c.id.toLowerCase() === id.toLowerCase(),
  );
  if (taken) return { ok: false, error: `Another component has the id ${id}` };
  return { ok: true, draft: changeId(draft, index, id) };
}

/**
 * Changes the text of a question. With `follow`, an id that was made from the
 * old text is made again from the new one, so exports get readable columns. The
 * builder does not follow once stored answers use the id.
 */
export function setLabel(
  draft: FormDraft,
  index: number,
  label: string,
  follow: boolean,
): FormDraft {
  const component = draft.components[index];
  if (!component || !isQuestion(component)) return draft;
  const next = updateComponent(draft, index, { label });
  const fallback = idFrom(typeName(component.type), component.type);
  if (!follow || !madeFrom(component.id, idFrom(component.label, fallback))) return next;
  const others = idsOf(removeAt(draft.components, index));
  return changeId(next, index, freshId(idFrom(label, fallback), others));
}

/** The types a question can turn into without losing what it is about. */
export const SWITCHABLE_TYPES: Partial<Record<FormComponentType, FormComponentType[]>> = {
  single_choice: ['single_choice', 'multi_choice'],
  multi_choice: ['single_choice', 'multi_choice'],
  short_text: ['short_text', 'long_text'],
  long_text: ['short_text', 'long_text'],
};

export function changeType(draft: FormDraft, index: number, type: FormComponentType): FormEdit {
  const component = draft.components[index];
  if (!component || !SWITCHABLE_TYPES[component.type]?.includes(type) || component.type === type) {
    return { draft, picked: index, said: '' };
  }
  const changed = updateComponent(draft, index, { type });
  const cleaned = dropDead(draft, changed);
  return {
    draft: cleaned.draft,
    picked: index,
    said: sentence(`${quoted(componentName(component))} is ${typeName(type)} now.`, cleaned.said),
  };
}

// ---------- choices ----------

function withChoices(draft: FormDraft, index: number, choices: DraftChoice[]): FormDraft {
  return updateComponent(draft, index, { choices });
}

function choicesAt(draft: FormDraft, index: number): DraftChoice[] {
  const component = draft.components[index];
  return component && hasChoices(component) ? component.choices : [];
}

/** Adds choices after `at`, as many as fit. Without labels it is one empty choice. */
export function addChoices(
  draft: FormDraft,
  index: number,
  at: number,
  labels: string[] = [''],
): FormDraft {
  const choices = choicesAt(draft, index);
  const taken = choices.map((c) => c.value);
  const added = labels.slice(0, Math.max(0, MAX_CHOICES - choices.length)).map((label) => {
    const value = freshId(valueFrom(label), taken);
    taken.push(value);
    return { value, label };
  });
  return withChoices(draft, index, insertAt(choices, at, ...added));
}

/** Changes a stored value and the conditions that wait for it. */
function changeValue(draft: FormDraft, index: number, at: number, value: string): FormDraft {
  const choices = choicesAt(draft, index);
  const old = choices[at].value;
  if (old === value) return draft;
  const next = withChoices(draft, index, replaceAt(choices, at, { ...choices[at], value }));
  if (choices.filter((c) => c.value === old).length > 1) return next;
  const { id } = draft.components[index];
  return withComponents(
    next,
    next.components.map((c) =>
      c.showWhen?.input === id && c.showWhen.equals === old
        ? { ...c, showWhen: { ...c.showWhen, equals: value } }
        : c,
    ),
  );
}

/** Changes the label of a choice. `follow` is the same rule as for `setLabel`, for the stored value. */
export function setChoiceLabel(
  draft: FormDraft,
  index: number,
  at: number,
  label: string,
  follow: boolean,
): FormDraft {
  const choices = choicesAt(draft, index);
  const choice = choices[at];
  if (!choice) return draft;
  const next = withChoices(draft, index, replaceAt(choices, at, { ...choice, label }));
  if (!follow || !madeFrom(choice.value, valueFrom(choice.label))) return next;
  const others = removeAt(choices, at).map((c) => c.value);
  return changeValue(next, index, at, freshId(valueFrom(label), others));
}

export function setChoiceValue(
  draft: FormDraft,
  index: number,
  at: number,
  typed: string,
): Renamed {
  const value = typed.trim();
  if (value === '') return { ok: false, error: 'Choices need a value' };
  if (value.length > 64) return { ok: false, error: 'Values have at most 64 characters' };
  const taken = choicesAt(draft, index).some(
    (c, i) => i !== at && c.value.toLowerCase() === value.toLowerCase(),
  );
  if (taken) return { ok: false, error: `Another choice has the value ${value}` };
  return { ok: true, draft: changeValue(draft, index, at, value) };
}

export function removeChoice(draft: FormDraft, index: number, at: number): FormEdit {
  const choices = choicesAt(draft, index);
  const choice = choices[at];
  if (!choice) return { draft, picked: index, said: '' };
  const cleaned = dropDead(draft, withChoices(draft, index, removeAt(choices, at)));
  return {
    draft: cleaned.draft,
    picked: index,
    said: sentence(`Removed ${quoted(choice.label || choice.value)}.`, cleaned.said),
  };
}

export function moveChoice(draft: FormDraft, index: number, from: number, to: number): FormDraft {
  return withChoices(draft, index, moveItem(choicesAt(draft, index), from, to));
}

// ---------- conditions and the main question ----------

/** The inputs a component can wait for: earlier ones whose answer is not free text. */
export function conditionSources(draft: FormDraft, index: number): DraftInput[] {
  return draft.components
    .slice(0, index)
    .filter(isQuestion)
    .filter((c) => c.type !== 'short_text' && c.type !== 'long_text');
}

/** The answers a condition can wait for, or null when it is a number to type. */
export function conditionValues(
  input: DraftInput,
): Array<{ value: string | number | boolean; label: string }> | null {
  switch (input.type) {
    case 'single_choice':
    case 'multi_choice':
      return input.choices.map((c) => ({ value: c.value, label: c.label || c.value }));
    case 'yes_no':
      return [
        { value: true, label: 'Yes' },
        { value: false, label: 'No' },
      ];
    case 'rating':
      return Array.from({ length: clamp(Math.floor(input.max ?? 5), 1, 10) }, (_, i) => ({
        value: i + 1,
        label: String(i + 1),
      }));
    default:
      return null;
  }
}

/** Shows a component only when `inputId` has an answer, starting with the first it can have. */
export function setCondition(draft: FormDraft, index: number, inputId: string | null): FormDraft {
  const source = conditionSources(draft, index).find((c) => c.id === inputId);
  if (!source) return updateComponent(draft, index, { showWhen: undefined });
  const equals = conditionValues(source)?.[0]?.value ?? 0;
  return updateComponent(draft, index, { showWhen: { input: source.id, equals } });
}

/** `“Correct?” is No`, for the chip on a component. */
export function describeCondition(draft: FormDraft, condition: DraftCondition): string {
  const source = draft.components.find((c) => c.id === condition.input);
  if (!source) return `${condition.input} is ${condition.equals}`;
  const value =
    isQuestion(source) && conditionValues(source)?.find((v) => v.value === condition.equals)?.label;
  const has = source.type === 'multi_choice' ? 'has' : 'is';
  return `${quoted(componentName(source))} ${has} ${value || condition.equals}`;
}

/** The questions agreement can be measured on. */
export function mainCandidates(draft: FormDraft): DraftInput[] {
  return draft.components
    .filter(isQuestion)
    .filter((c) => c.type === 'single_choice' || c.type === 'yes_no');
}

export function setMainInput(draft: FormDraft, id: string | null): FormDraft {
  const next = { ...draft };
  if (id === null) delete next.mainInput;
  else next.mainInput = id;
  return next;
}

// ---------- the preview ----------

/**
 * The schema the preview draws, or null when there is nothing to draw yet. A
 * form shows every part that is right and leaves out the others, so one empty
 * label does not blank the page. The other kinds have one page and need a
 * whole schema.
 */
export function previewSchema(draft: TaskDraft): TaskSchema | null {
  if (draft.kind !== 'form') {
    const parsed = taskSchema.safeParse(draft);
    return parsed.success ? parsed.data : null;
  }
  const components: FormSchema['components'] = [];
  const earlier = new Map<string, FormInput>();
  const ids = new Set<string>();
  for (const component of draft.components) {
    const parsed = formComponent.safeParse(component);
    if (!parsed.success || ids.has(parsed.data.id.toLowerCase())) continue;
    const { showWhen, ...rest } = parsed.data;
    const source = showWhen && earlier.get(showWhen.input);
    // a condition that cannot work yet is left out, not the component
    const works = showWhen && source && canEqual(source, showWhen.equals);
    const shown = (works ? parsed.data : rest) as FormSchema['components'][number];
    components.push(shown);
    ids.add(shown.id.toLowerCase());
    if (isQuestion(shown)) earlier.set(shown.id, shown as FormInput);
  }
  return components.length === 0 ? null : { kind: 'form', components };
}

/** A picture this site serves itself, so the preview needs no other host. */
export const EXAMPLE_PICTURE = '/demo/street-1.svg';

const EXAMPLE_TEXTS = {
  text: 'The delivery was quick, but one of the two cups arrived broken.',
  markdown: 'You can cook rice in **three** steps:\n\n1. Rinse it.\n2. Boil it.\n3. Let it rest.',
  code: 'function add(a, b) {\n  return a + b;\n}',
  image: EXAMPLE_PICTURE,
};

/** One for each response a ranking can have. */
const EXAMPLE_ADVICE = [
  'Cut the stems at an angle, change the water every two days and keep them out of the sun.',
  'Put them in water.',
  'Use lukewarm water and take off the leaves that would stand in it.',
  'Flowers are the reproductive parts of plants. There are about 300,000 species of them.',
  'Add a spoon of sugar and a few drops of bleach, and cut the stems again after three days.',
  'Keep them in the freezer.',
];

/** Values for every column a page reads, for a preview without a task. */
export function exampleRow(schema: TaskSchema): Record<string, string> {
  switch (schema.kind) {
    case 'text_classification':
      return { [schema.textField]: EXAMPLE_TEXTS.text };
    case 'ner':
      return { [schema.textField]: 'Ada Lovelace worked with Charles Babbage in London.' };
    case 'pairwise':
      return {
        [schema.promptField]: 'How do I keep cut flowers fresh for longer?',
        [schema.responseAField]:
          'Cut the stems at an angle, change the water every two days and keep them out of the sun.',
        [schema.responseBField]: 'Put them in water.',
      };
    case 'image_classification':
    case 'bbox':
      return { [schema.imageField]: EXAMPLE_PICTURE };
    case 'form':
      return Object.fromEntries(
        schema.components.flatMap((c) =>
          c.type === 'field' ? [[c.field, EXAMPLE_TEXTS[c.format]]] : [],
        ),
      );
    case 'conversation':
      // as text, the way a cell of a CSV file holds it, so it can be edited here
      return { [schema.turnsField]: JSON.stringify(exampleTurns(), null, 2) };
    case 'ranking':
      return {
        [schema.promptField]: 'How do I keep cut flowers fresh for longer?',
        ...Object.fromEntries(schema.responseFields.map((field, i) => [field, EXAMPLE_ADVICE[i]])),
      };
  }
}
