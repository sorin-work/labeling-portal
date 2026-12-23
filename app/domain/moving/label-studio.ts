import { isAddress } from '../files';
import type { FormAnswer, FormInput, FormValue } from '../form-schema';
import { MAX_CHOICES, isInput } from '../form-schema';
import { jsonShapeProblem } from '../import';
import { KIND_LABELS, type TaskSchema } from '../task-schema';

import {
  contentField,
  fieldNameFrom,
  inputIdFrom,
  isObject,
  LabelNames,
  madeSchema,
  pictureKey,
  plural,
  renameField,
  schemaFor,
  smallestBox,
  textKey,
  type Found,
  type FoundRow,
  type MoveProblem,
  type Plan,
  type ReadOptions,
  type ReadResult,
  labelsFor,
  treeOf,
  type MadeSchema,
} from './common';
import { labelTree, PATH_SEPARATOR, type LabelNode } from '../label-tree';
import { treeFromPaths } from '../label-tree-text';

/**
 * The JSON export of Label Studio: a list of tasks, each with its `data` and
 * its `annotations`, whose `result` is a flat list of what the person did.
 * The file does not carry the labeling setup, so the questions are found in
 * the answers: every `from_name` is a question and its `type` says of which
 * sort. A question this app has no match for is refused by its name.
 */

type Item = Record<string, unknown> & { value: Record<string, unknown> };
type Annotation = { items: Item[]; best: boolean };
type Task = { row: FoundRow; annotations: Annotation[]; skipped: number };

const WHOLE = [
  'choices',
  'rating',
  'number',
  'textarea',
  'datetime',
  'pairwise',
  'taxonomy',
] as const;
type WholeType = (typeof WHOLE)[number];

/** What the questions without a match are, for the sentence that refuses them. */
const NO_MATCH: Record<string, string> = {
  polygon: 'polygons',
  polygonlabels: 'polygons',
  brush: 'painted areas',
  brushlabels: 'painted areas',
  bitmask: 'painted areas',
  bitmasklabels: 'painted areas',
  keypoint: 'points',
  keypointlabels: 'points',
  ellipse: 'ellipses',
  ellipselabels: 'ellipses',
  vector: 'lines',
  vectorlabels: 'lines',
  rectangle: 'boxes without a label',
  hypertextlabels: 'entities in an HTML page',
  paragraphlabels: 'parts of a dialogue',
  timeserieslabels: 'ranges of a time series',
  timelinelabels: 'ranges of a video',
  videorectangle: 'boxes in a video',
  relation: 'relations between entities or boxes',
  ranker: 'a ranking',
  chatmessage: 'a chat',
};

type Question = {
  name: string;
  type: string;
  /** the name of the text or picture it is about */
  about: string;
  lines: Set<number>;
  /** set when it cannot be taken over: what it asks for */
  refused?: string;
};

const nameOf = (item: Item) =>
  typeof item.from_name === 'string' && item.from_name !== '' ? item.from_name : String(item.type);

const isRegion = (value: Record<string, unknown>) =>
  ['x', 'start', 'startOffset', 'points', 'rle', 'sequence'].some((key) => key in value);

/** Why this answer belongs to no question that can be taken over, or null. */
function refusal(item: Item, others: Item[]): string | null {
  const type = String(item.type);
  const { value } = item;
  if (type === 'labels') {
    if (typeof value.start === 'string' || 'startOffset' in value) return NO_MATCH.hypertextlabels;
    if ('channel' in value || !Number.isInteger(value.start) || !Number.isInteger(value.end)) {
      return 'ranges of a recording';
    }
    return null;
  }
  if (type === 'rectanglelabels') return 'sequence' in value ? NO_MATCH.videorectangle : null;
  if ((WHOLE as readonly string[]).includes(type)) {
    const ofRegion =
      isRegion(value) ||
      others.some((other) => other !== item && other.id === item.id && isRegion(other.value));
    return ofRegion ? 'a question about each entity or box' : null;
  }
  return NO_MATCH[type] ?? `the type “${type}”`;
}

function readTask(value: unknown, line: number, problems: MoveProblem[]): Task | null {
  const leave = (message: string) => {
    problems.push({ line, loss: 'left_out', message });
    return null;
  };
  if (!isObject(value) || !isObject(value.data)) return leave('It is not a task with data');
  const wrong = jsonShapeProblem(value.data);
  if (wrong) return leave(`Its data: ${wrong}`);
  // what older versions called them
  const given = value.annotations ?? value.completions ?? [];
  const annotations: Annotation[] = [];
  let skipped = 0;
  for (const annotation of Array.isArray(given) ? given : []) {
    if (!isObject(annotation)) continue;
    if (annotation.was_cancelled === true || annotation.skipped === true) {
      skipped += 1;
      continue;
    }
    annotations.push({
      items: (Array.isArray(annotation.result) ? annotation.result : [])
        .filter(isObject)
        .map((item) => ({ ...item, value: isObject(item.value) ? item.value : {} })),
      best: annotation.ground_truth === true,
    });
  }
  // the answer somebody marked as the right one stands for all of them
  const best = annotations.filter((annotation) => annotation.best);
  const id = value.id;
  return {
    row: {
      line,
      externalId: typeof id === 'number' || typeof id === 'string' ? String(id) : null,
      data: Object.fromEntries(Object.entries(value.data).filter(([key]) => !key.startsWith('_'))),
      answers: [],
    },
    annotations: best.length > 0 ? best : annotations,
    skipped,
  };
}

/** Every question the answers of the file belong to, in the order they turn up. */
function findQuestions(tasks: Task[]): Question[] {
  const questions = new Map<string, Question>();
  for (const { row, annotations } of tasks) {
    for (const { items } of annotations) {
      for (const item of items) {
        const name = nameOf(item);
        const question = questions.get(name) ?? {
          name,
          type: String(item.type),
          about: String(item.to_name ?? ''),
          lines: new Set(),
        };
        questions.set(name, question);
        question.lines.add(row.line);
        question.refused ??= refusal(item, items) ?? undefined;
      }
    }
  }
  return [...questions.values()];
}

const isWhole = (question: Question): question is Question & { type: WholeType } =>
  (WHOLE as readonly string[]).includes(question.type);

type Offer = Plan & { kind: TaskSchema['kind']; questions: Question[] };

/** The groups of questions one project could hold. */
function findPlans(
  questions: Question[],
  rows: Array<Record<string, unknown>>,
  target: TaskSchema | null | undefined,
): Offer[] {
  const taken = questions.filter((question) => !question.refused);
  const plans: Offer[] = taken
    .filter((question) => !isWhole(question))
    .map((question) => ({
      key: `region:${question.name}`,
      label: question.name,
      tasks: question.lines.size,
      kind: question.type === 'labels' ? ('ner' as const) : ('bbox' as const),
      questions: [question],
    }));
  const whole = taken.filter(isWhole);
  if (whole.length > 0) {
    // a taxonomy is one label out of a tree, and a project has those as well
    const type =
      whole[0].type === 'choices' || (whole[0].type === 'taxonomy' && (!target || treeOf(target)));
    const simple = whole.length === 1 && type && target?.kind !== 'form';
    plans.push({
      key: 'whole',
      label: whole.map((question) => question.name).join(', '),
      tasks: new Set(whole.flatMap((question) => [...question.lines])).size,
      kind: !simple
        ? 'form'
        : aboutPicture(whole[0], rows, target)
          ? 'image_classification'
          : 'text_classification',
      questions: whole,
    });
  }
  return plans.sort(
    (a, b) =>
      Number(b.kind === target?.kind) - Number(a.kind === target?.kind) || b.tasks - a.tasks,
  );
}

/** Whether a question that sorts tasks is about their picture and not about a text. */
function aboutPicture(
  question: Question,
  rows: Array<Record<string, unknown>>,
  target: TaskSchema | null | undefined,
): boolean {
  if (pictureKey(rows) === null || target?.kind === 'text_classification') return false;
  if (target?.kind === 'image_classification') return true;
  if (/im(g|age)|pic|photo/i.test(question.about)) return true;
  // a text is more than one word somewhere, and an address never is
  const key = textKey(rows);
  return key === null || rows.every((row) => !/\s/.test(String(row[key] ?? '').trim()));
}

// Entities --------------------------------------------------------------------

/** Where the characters of a text start, in UTF-16 units; index `length` is its end. */
function codePointStarts(text: string): number[] {
  const starts: number[] = [];
  let at = 0;
  for (const character of text) {
    starts.push(at);
    at += character.length;
  }
  starts.push(at);
  return starts;
}

const flat = (text: string) => text.replace(/\\n|\s/g, ' ').trim();

type Reader = (text: string, start: number, end: number) => [number, number] | null;

const byUnits: Reader = (text, start, end) => (end <= text.length ? [start, end] : null);
const byCharacters: Reader = (text, start, end) => {
  const starts = codePointStarts(text);
  return end < starts.length ? [starts[start], starts[end]] : null;
};

const covers = (text: string, at: [number, number] | null, said: unknown) =>
  at !== null && (typeof said !== 'string' || flat(text.slice(...at)) === flat(said));

/**
 * Offsets into a text, which some versions and scripts count in characters
 * and others in UTF-16 units. The two differ from the first emoji on. Each
 * entity also says its text, so the count that fits more of them is right.
 */
function offsetReader(tasks: Task[], field: string, question: Question): Reader[] {
  let units = 0;
  let characters = 0;
  for (const { row, annotations } of tasks) {
    const text = String(row.data[field] ?? '');
    if (!/[\ud800-\udbff]/.test(text)) continue;
    for (const { value } of annotations
      .flatMap((annotation) => annotation.items)
      .filter((item) => nameOf(item) === question.name)) {
      const [start, end] = [Number(value.start), Number(value.end)];
      if (covers(text, byUnits(text, start, end), value.text)) units += 1;
      if (covers(text, byCharacters(text, start, end), value.text)) characters += 1;
    }
  }
  return characters > units ? [byCharacters, byUnits] : [byUnits, byCharacters];
}

/** The field the entities of a question are in: the one whose text is what they say it is. */
function entityField(tasks: Task[], question: Question, first?: string): string | null {
  const datas = tasks.map((task) => task.row.data);
  const usual = textKey(datas, first);
  const fits = (key: string) =>
    tasks.reduce((sum, { row, annotations }) => {
      const text = row.data[key];
      if (typeof text !== 'string') return sum;
      const items = annotations
        .flatMap((annotation) => annotation.items)
        .filter((item) => nameOf(item) === question.name && typeof item.value.text === 'string');
      return (
        sum +
        items.filter(({ value }) =>
          [byUnits, byCharacters].some((read) =>
            covers(text, read(text, Number(value.start), Number(value.end)), value.text),
          ),
        ).length
      );
    }, 0);
  let best = usual;
  let most = usual === null ? 0 : fits(usual);
  for (const key of new Set(datas.flatMap((data) => Object.keys(data)))) {
    const count = key === usual ? 0 : fits(key);
    if (count > most) [best, most] = [key, count];
  }
  return best;
}

type Answers = { ok: true; answer: unknown } | { ok: false; why: string };

function readSpans(items: Item[], text: string, labels: LabelNames, readers: Reader[]): Answers {
  const spans: Array<{ start: number; end: number; label: string }> = [];
  for (const { value } of items) {
    const names = Array.isArray(value.labels) ? value.labels : [];
    if (names.length !== 1) {
      return {
        ok: false,
        why:
          names.length === 0
            ? 'An entity has no type'
            : `An entity has ${names.length} types (${names.join(', ')}), and one takes a single type here`,
      };
    }
    const label = labels.take(names[0]);
    if (label === null)
      return { ok: false, why: 'The name of a type is empty or over 64 characters' };
    const [start, end] = [Number(value.start), Number(value.end)];
    const at = readers
      .map((read) => read(text, start, end))
      .find((found) => covers(text, found, value.text));
    if (!at) {
      return {
        ok: false,
        why: `The text at ${start} to ${end} is not “${String(value.text ?? '').slice(0, 40)}”, so the entity cannot be placed`,
      };
    }
    spans.push({ start: at[0], end: at[1], label });
  }
  return { ok: true, answer: { spans } };
}

// Boxes -----------------------------------------------------------------------

const round = (n: number) => Math.round(n * 1000) / 1000;

type Size = { width: number; height: number };
type Boxes = { boxes: Array<Record<string, unknown>>; size: Size | null };

function readBoxes(
  items: Item[],
  labels: LabelNames,
): { ok: true; found: Boxes } | { ok: false; why: string } {
  const boxes: Boxes['boxes'] = [];
  let size: Size | null = null;
  for (const item of items) {
    const { value } = item;
    const names = Array.isArray(value.rectanglelabels) ? value.rectanglelabels : [];
    if (names.length !== 1) {
      return {
        ok: false,
        why:
          names.length === 0
            ? 'A box has no label'
            : `A box has ${names.length} labels (${names.join(', ')}), and one takes a single label here`,
      };
    }
    const label = labels.take(names[0]);
    if (label === null) return { ok: false, why: 'A label is empty or over 64 characters' };
    if (Number(value.rotation ?? 0) !== 0) {
      return {
        ok: false,
        why: `The box “${label}” is turned by ${round(Number(value.rotation))}°, and boxes here are upright`,
      };
    }
    if (Number(item.image_rotation ?? 0) !== 0) {
      return { ok: false, why: 'The picture was turned while it was labeled' };
    }
    const [width, height] = [Number(item.original_width), Number(item.original_height)];
    if (!(width > 0) || !(height > 0)) {
      return { ok: false, why: 'The file does not say how large the picture is' };
    }
    size = { width, height };
    // Label Studio counts in hundredths of the picture
    boxes.push({
      x: (Number(value.x) / 100) * width,
      y: (Number(value.y) / 100) * height,
      w: (Number(value.width) / 100) * width,
      h: (Number(value.height) / 100) * height,
      label,
    });
  }
  return { ok: true, found: { boxes, size } };
}

// Questions about the whole task ------------------------------------------------

const paths = (value: unknown, between: string): string[] =>
  Array.isArray(value)
    ? value.map((path) => (Array.isArray(path) ? path.map(String).join(between) : String(path)))
    : [];

/** What was answered, before it is known what kind of input it becomes. */
function rawValue(
  type: WholeType,
  items: Item[],
  between: string,
): string[] | number | string | undefined {
  const values = items.map((item) => item.value);
  switch (type) {
    case 'choices': {
      const picked = values.flatMap((value) => paths(value.choices, between));
      return picked.length ? picked : undefined;
    }
    case 'taxonomy': {
      const picked = values.flatMap((value) => paths(value.taxonomy, between));
      return picked.length ? picked : undefined;
    }
    case 'pairwise': {
      const picked = values.map((value) => value.selected).filter((v) => typeof v === 'string');
      return picked.length ? picked.slice(0, 1) : undefined;
    }
    case 'rating':
    case 'number': {
      const number = values.map((value) => value[type]).find((v) => typeof v === 'number');
      return number;
    }
    case 'textarea': {
      const lines = values.flatMap((value) =>
        Array.isArray(value.text) ? value.text.map(String) : [String(value.text ?? '')],
      );
      return lines.join('\n').trim() || undefined;
    }
    case 'datetime': {
      const date = values.map((value) => value.datetime).find((v) => typeof v === 'string');
      return date;
    }
  }
}

type Given = Map<Question, string[] | number | string>;

/** `between` is what stands between the levels of a choice from a tree. */
function givenBy(
  annotation: Annotation,
  questions: Array<Question & { type: WholeType }>,
  between = ' / ',
): Given {
  const given: Given = new Map();
  for (const question of questions) {
    const value = rawValue(
      question.type,
      annotation.items.filter((item) => nameOf(item) === question.name),
      between,
    );
    if (value !== undefined) given.set(question, value);
  }
  return given;
}

/** The input a question becomes, from what people answered to it. */
function inputFor(question: Question & { type: WholeType }, all: Given[], id: string): FormInput {
  const given = all.flatMap((answers) => (answers.has(question) ? [answers.get(question)!] : []));
  const base = {
    id,
    label: question.name.trim().slice(0, 200) || id,
    required: given.length === all.length,
  };
  switch (question.type) {
    case 'choices':
    case 'taxonomy':
    case 'pairwise': {
      const names = new LabelNames(question.type === 'pairwise' ? ['left', 'right'] : []);
      const lists = given as string[][];
      const fits = lists.flat().every((choice) => names.take(choice) !== null);
      const choices = names.list().map((value) => ({ value, label: value }));
      if (!fits || choices.length < 2 || choices.length > MAX_CHOICES) {
        return { ...base, type: 'short_text', minLength: 0 };
      }
      const several = question.type === 'taxonomy' || lists.some((list) => list.length > 1);
      return { ...base, type: several ? 'multi_choice' : 'single_choice', choices };
    }
    case 'rating': {
      const highest = Math.max(5, ...(given as number[]));
      const whole = (given as number[]).every((n) => Number.isInteger(n) && n >= 1);
      if (whole && highest <= 10) return { ...base, type: 'rating', max: highest };
      return { ...base, type: 'number', integer: false };
    }
    case 'number':
      return { ...base, type: 'number', integer: false };
    case 'textarea':
      return { ...base, type: 'long_text', minLength: 0 };
    case 'datetime':
      return { ...base, type: 'short_text', minLength: 0 };
  }
}

/** The value an input stores for it, or undefined when the input cannot hold it. */
function valueFor(input: FormInput, given: string[] | number | string): FormValue | undefined {
  switch (input.type) {
    case 'single_choice':
    case 'multi_choice': {
      if (!Array.isArray(given)) return undefined;
      const values = given.map((said) => {
        const wanted = said.trim().toLowerCase();
        return input.choices.find(
          (choice) =>
            choice.value.toLowerCase() === wanted || choice.label.toLowerCase() === wanted,
        )?.value;
      });
      if (values.some((value) => value === undefined)) return undefined;
      if (input.type === 'multi_choice') return values as string[];
      return values.length === 1 ? values[0] : undefined;
    }
    case 'rating':
    case 'number':
      return typeof given === 'number' ? given : undefined;
    case 'yes_no': {
      const said = Array.isArray(given) && given.length === 1 ? given[0].trim().toLowerCase() : '';
      return said === 'yes' || said === 'true'
        ? true
        : said === 'no' || said === 'false'
          ? false
          : undefined;
    }
    case 'short_text':
    case 'long_text':
      return Array.isArray(given) ? given.join(', ') : String(given);
  }
}

/** The fields of the rows a form shows above its questions. */
const MAX_SHOWN = 8;

function formFor(
  tasks: Task[],
  questions: Array<Question & { type: WholeType }>,
  all: Given[],
): { schema: TaskSchema; inputs: Map<Question, FormInput> } | { error: string } {
  const taken = new Set<string>();
  const inputs = new Map(
    questions.map((question) => [
      question,
      inputFor(question, all, inputIdFrom(question.name, taken)),
    ]),
  );
  const rows = tasks.map((task) => task.row);
  const everywhere = Object.keys(rows[0]?.data ?? {})
    .filter((key) => key !== 'id')
    .filter((key) =>
      rows.every(({ data }) => typeof data[key] === 'string' && data[key].trim() !== ''),
    )
    .slice(0, MAX_SHOWN);
  const fields = everywhere.map((key) => {
    const field = fieldNameFrom(key, 'text');
    renameField(rows, key, field);
    return {
      id: inputIdFrom(`show_${field}`, taken),
      type: 'field' as const,
      field,
      label: key.slice(0, 200),
      format:
        pictureKey(
          rows.map((row) => row.data),
          field,
        ) === field
          ? ('image' as const)
          : ('text' as const),
    };
  });
  const main = [...inputs.values()].find((input) => input.type === 'single_choice');
  const made = madeSchema({
    kind: 'form',
    components: [...fields, ...inputs.values()],
    ...(main ? { mainInput: main.id } : {}),
  });
  return made.ok ? { schema: made.schema, inputs } : { error: made.error };
}

/** The inputs of an existing form that ask the questions of the file, found by id or label. */
function inputsOf(
  schema: Extract<TaskSchema, { kind: 'form' }>,
  questions: Question[],
): Map<Question, FormInput> {
  const inputs = schema.components.filter(isInput);
  const found = new Map<Question, FormInput>();
  for (const question of questions) {
    const id = inputIdFrom(question.name, new Set()).toLowerCase();
    const input = inputs.find(
      (one) =>
        one.id.toLowerCase() === id ||
        one.label.toLowerCase() === question.name.trim().toLowerCase(),
    );
    if (input) found.set(question, input);
  }
  return found;
}

// The file ----------------------------------------------------------------------

const JSON_MIN =
  'This is the short JSON-MIN export, which leaves out where entities and boxes are. Export the project from Label Studio as JSON instead.';

/** Whether a parsed file is an export of Label Studio, the short one included. */
export function isLabelStudio(value: unknown): value is unknown[] {
  if (!Array.isArray(value)) return false;
  const first: unknown = value.find(isObject);
  if (!isObject(first)) return false;
  return (
    (isObject(first.data) &&
      ['annotations', 'completions', 'predictions'].some((key) => Array.isArray(first[key]))) ||
    ('annotation_id' in first && 'lead_time' in first)
  );
}

export async function readLabelStudio(
  value: unknown[],
  options: ReadOptions = {},
): Promise<ReadResult> {
  const first = value.find(isObject);
  if (first && !('data' in first) && 'annotation_id' in first)
    return { ok: false, error: JSON_MIN };

  const { target } = options;
  const problems: MoveProblem[] = [];
  const tasks = value.flatMap((item, index) => readTask(item, index + 1, problems) ?? []);
  const rows = tasks.map((task) => task.row);
  const datas = () => rows.map((row) => row.data);
  const notes: string[] = [];

  const skipped = tasks.reduce((sum, task) => sum + task.skipped, 0);
  if (skipped > 0) notes.push(`${plural(skipped, 'skipped annotation')} left out.`);
  const predicted = value.filter(
    (item) => isObject(item) && Array.isArray(item.predictions) && item.predictions.length > 0,
  ).length;
  if (predicted > 0) {
    notes.push(
      `Predictions of ${plural(predicted, 'task')} left out: only what people did is read.`,
    );
  }

  const questions = findQuestions(tasks);
  const plans = findPlans(questions, datas(), target);
  for (const question of questions.filter((one) => one.refused)) {
    notes.push(
      `“${question.name}” is not taken over: it asks for ${question.refused}, which has no match here (${plural(question.lines.size, 'task')}).`,
    );
  }
  if (plans.length === 0) {
    const refused = questions.map((question) => `“${question.name}” (${question.refused})`);
    return {
      ok: false,
      error: refused.length
        ? `No question of this file can be taken over: ${refused.join(', ')}.`
        : 'No task in this file has an annotation, so there is nothing to take over. Its tasks can be imported as a JSON file of their data.',
    };
  }
  const plan = plans.find((one) => one.key === options.plan) ?? plans[0];
  const others = plans.filter((one) => one !== plan);
  for (const { row, annotations } of tasks) {
    const items = annotations.flatMap((annotation) => annotation.items);
    const lost = questions.filter(
      (question) => question.refused && items.some((item) => nameOf(item) === question.name),
    );
    for (const { name, refused } of lost) {
      problems.push({
        line: row.line,
        loss: 'part',
        message: `“${name}” is left out: ${refused}`,
      });
    }
  }

  const made = await answerWith(plan, tasks, options, problems, notes);
  if (!made.ok) return made;
  const found: Found = {
    tool: 'label_studio',
    unit: 'item',
    schema: made.schema,
    rows,
    problems,
    notes,
    ...(others.length > 0
      ? {
          plans: {
            all: plans.map(({ key, label, tasks }) => ({ key, label, tasks })),
            chosen: plan.key,
          },
        }
      : {}),
  };
  return { ok: true, found };
}

/** Reads the answers to the questions of one plan into the rows, and says what schema they need. */
async function answerWith(
  plan: Offer,
  tasks: Task[],
  options: ReadOptions,
  problems: MoveProblem[],
  notes: string[],
): Promise<MadeSchema> {
  const { target } = options;
  const rows = tasks.map((task) => task.row);
  const datas = rows.map((row) => row.data);
  if (target && target.kind !== plan.kind) {
    // a form asks anything about a whole task, and the other kinds one thing
    return {
      ok: false,
      error: `“${plan.label}” is work of the kind “${KIND_LABELS[plan.kind]}”, and the project is of the kind “${KIND_LABELS[target.kind]}”. Choose another project, or make a new one.`,
    };
  }
  let labels = labelsFor(target);
  const wanted = target ? contentField(target) : null;
  const lose = (row: FoundRow, message: string) => {
    row.answers = [];
    problems.push({ line: row.line, loss: 'no_answer', message });
  };

  switch (plan.kind) {
    case 'ner': {
      const [question] = plan.questions;
      const from = entityField(tasks, question, wanted ?? undefined);
      if (!from) return { ok: false, error: 'No field of the tasks holds a text.' };
      const field = wanted ?? fieldNameFrom(from === '$undefined$' ? 'text' : from, 'text');
      renameField(rows, from, field);
      const readers = offsetReader(tasks, field, question);
      for (const { row, annotations } of tasks) {
        const text = row.data[field];
        for (const annotation of annotations) {
          const read = readSpans(
            annotation.items.filter((item) => nameOf(item) === question.name),
            typeof text === 'string' ? text : String(text ?? ''),
            labels,
            readers,
          );
          if (!read.ok) {
            lose(row, read.why);
            break;
          }
          row.answers.push(read.answer);
        }
      }
      for (const label of options.moreLabels ?? []) labels.take(label);
      notes.push(...labels.notes());
      return schemaFor(target, 'ner', field, labels.list());
    }
    case 'bbox': {
      const [question] = plan.questions;
      const from = pictureKey(datas, wanted ?? undefined);
      if (!from) return { ok: false, error: 'No field of the tasks holds a picture.' };
      const field = wanted ?? fieldNameFrom(from, 'image');
      renameField(rows, from, field);
      const read = tasks.map(({ row, annotations }) => {
        const all: Boxes[] = [];
        for (const annotation of annotations) {
          const boxes = readBoxes(
            annotation.items.filter((item) => nameOf(item) === question.name),
            labels,
          );
          if (!boxes.ok) {
            lose(row, boxes.why);
            return { row, all: [] };
          }
          all.push(boxes.found);
        }
        return { row, all };
      });
      const names = read
        .filter(({ all }) => all.length > 0 && all.every((boxes) => boxes.size === null))
        .map(({ row }) => String(row.data[field] ?? ''));
      const sizes = names.length ? await options.sizes?.(names) : undefined;
      const smallest: number[] = [];
      for (const { row, all } of read) {
        if (all.length === 0) continue;
        const size =
          all.find((boxes) => boxes.size)?.size ??
          sizes?.get(String(row.data[field] ?? '')) ??
          options.size ??
          null;
        if (!size) {
          lose(
            row,
            'The answer is that nothing is on the picture, and the file does not say how large the picture is',
          );
          continue;
        }
        for (const { boxes } of all) {
          smallest.push(...boxes.flatMap((box) => [Number(box.w), Number(box.h)]));
          row.answers.push({ boxes, imageWidth: size.width, imageHeight: size.height });
        }
      }
      for (const label of options.moreLabels ?? []) labels.take(label);
      notes.push(...labels.notes());
      return schemaFor(target, 'bbox', field, labels.list(), { minBoxSize: smallestBox(smallest) });
    }
    case 'text_classification':
    case 'image_classification': {
      const [question] = plan.questions.filter(isWhole);
      const from =
        plan.kind === 'image_classification'
          ? pictureKey(datas, wanted ?? undefined)
          : textKey(datas, wanted ?? undefined);
      if (!from) return { ok: false, error: 'No field of the tasks holds a text or a picture.' };
      const field = wanted ?? fieldNameFrom(from === '$undefined$' ? 'text' : from, 'text');
      renameField(rows, from, field);
      let multiple = false;
      const inTree = question.type === 'taxonomy' || treeOf(target) !== null;
      const pickedBy = (annotation: Annotation) =>
        givenBy(annotation, [question], inTree ? PATH_SEPARATOR : undefined).get(question) as
          string[] | undefined;
      let tree: LabelNode[] | null = null;
      if (inTree && !target) {
        const used = tasks.flatMap((task) =>
          task.annotations.flatMap((one) => pickedBy(one) ?? []),
        );
        const read = treeFromPaths([...used, ...(options.moreLabels ?? [])]);
        if (read.problems.length > 0) {
          return { ok: false, error: `The labels make no tree: ${read.problems[0].message}.` };
        }
        tree = read.tree;
        labels = new LabelNames([], tree);
      }
      for (const { row, annotations } of tasks) {
        if (annotations.length === 0) continue;
        const picked = annotations.flatMap((annotation) => {
          const list = pickedBy(annotation);
          return list ? [list] : [];
        });
        const given = picked.flat();
        if (picked.length === 0) {
          lose(row, `Nobody answered “${question.name}”`);
          continue;
        }
        if (given.some((label) => labels.take(label) === null)) {
          lose(row, 'A label is empty or over 64 characters');
          continue;
        }
        multiple ||= picked.some((list) => new Set(list).size > 1);
        row.answers = picked.map((list) => ({ labels: list.map((label) => labels.take(label)) }));
      }
      for (const label of options.moreLabels ?? []) labels.take(label);
      notes.push(...labels.notes());
      if (tree) {
        const used = rows.flatMap((row) => row.answers as Array<{ labels: string[] }>);
        const { byId } = labelTree(tree);
        const made = madeSchema({
          kind: plan.kind,
          [plan.kind === 'image_classification' ? 'imageField' : 'textField']: field,
          labels: tree,
          multiple,
          stopAtBranch: used.some((answer) =>
            answer.labels.some((id) => (byId.get(id)?.children.length ?? 0) > 0),
          ),
        });
        return made.ok ? made : { ...made, asks: ['labels'] };
      }
      return schemaFor(target, plan.kind, field, labels.list(), { multiple });
    }
    case 'form': {
      const whole = plan.questions.filter(isWhole);
      const read = tasks.map((task) => ({
        row: task.row,
        given: task.annotations
          .map((annotation) => givenBy(annotation, whole))
          .filter((given) => given.size > 0),
        asked: task.annotations.length > 0,
      }));
      const all = read.flatMap((task) => task.given);
      let schema: TaskSchema;
      let inputs: Map<Question, FormInput>;
      if (target?.kind === 'form') {
        schema = target;
        inputs = inputsOf(target, whole);
        for (const question of whole.filter((one) => !inputs.has(one))) {
          notes.push(`“${question.name}” is not taken over: the project’s form does not ask it.`);
        }
        if (inputs.size === 0) {
          return {
            ok: false,
            error: 'The form of the project asks none of the questions of the file.',
          };
        }
      } else {
        const made = formFor(tasks, whole, all);
        if ('error' in made) return { ok: false, error: made.error };
        ({ schema, inputs } = made);
        for (const [question, input] of inputs) {
          if (input.type === 'short_text' && question.type !== 'datetime') {
            notes.push(
              `“${question.name}” became a question that takes a text: a choice needs 2 to ${MAX_CHOICES} answers of at most 64 characters.`,
            );
          }
        }
      }
      for (const { row, given, asked } of read) {
        if (asked && given.length === 0) {
          lose(row, 'Nobody answered any of these questions');
          continue;
        }
        for (const answers of given) {
          const values: FormAnswer['values'] = {};
          let wrong: string | null = null;
          for (const [question, said] of answers) {
            const input = inputs.get(question);
            if (!input) continue;
            const value = valueFor(input, said);
            if (value === undefined) {
              wrong = `“${question.name}”: the project’s form cannot hold “${String(said).slice(0, 40)}”`;
              break;
            }
            values[input.id] = value;
          }
          if (wrong) {
            lose(row, wrong);
            break;
          }
          row.answers.push({ values });
        }
      }
      return { ok: true, schema };
    }
    case 'pairwise':
    case 'conversation':
    case 'ranking':
      // `findPlans` makes none of them: Label Studio's comparison goes into a form
      return { ok: false, error: 'This kind of question cannot be taken over.' };
  }
}

// Pictures ------------------------------------------------------------------------

/**
 * The names a picture on a Label Studio server can have here, or null for an
 * address that works anywhere. `/data/upload/3/1a2b3c4d-street.jpg` is a file
 * on that server, sent there as `street.jpg`; `/data/local-files/?d=a/b.jpg` is one
 * in a folder it can read; `s3://` and `gs://` are buckets it has the keys to.
 */
export function pictureNames(value: string): string[] | null {
  const decode = (text: string) => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  const path = value.replace(/^https?:\/\/[^/]+(?=\/data\/(upload|local-files)\/)/i, '');
  const local = /^\/data\/local-files\/\?d=([^&#]+)/.exec(path);
  if (local) return [decode(local[1]).replace(/^\/+/, '')];
  const upload = /^\/data\/upload\/(?:\d+\/)?([^/?#]+)/.exec(path);
  if (upload) {
    const stored = decode(upload[1]);
    const sent = stored.replace(/^[0-9a-f]{8}-/, '');
    return sent === stored ? [stored] : [sent, stored];
  }
  const bucket = /^(?:s3|gs|azure-blob):\/\/[^/]+\/(.+)$/i.exec(path);
  if (bucket) return [decode(bucket[1])];
  return isAddress(value) ? null : [value];
}
