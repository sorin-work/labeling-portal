import { answerLabels, findLabel, isTree, type LabelNode } from '../label-tree';
import { KIND_LABELS, parseTaskSchema, type TaskSchema } from '../task-schema';

/**
 * Work that was done in another tool, read from the files those tools write.
 * Each reader of this folder turns one format into the same shape: rows with
 * their data and the answers people gave there, the schema those answers need
 * and a list of what has no place here. Nothing is stored by any of them, and
 * nothing is fetched. `docs/moving-over.md` says what is taken from each tool.
 */

export const TOOLS = [
  'label_studio',
  'coco',
  'yolo',
  'conll',
  'hugging_face',
  'labeling_portal',
] as const;
export type Tool = (typeof TOOLS)[number];

export const TOOL_NAMES: Record<Tool, string> = {
  label_studio: 'Label Studio',
  coco: 'COCO',
  yolo: 'YOLO',
  conll: 'CoNLL',
  hugging_face: 'Hugging Face',
  labeling_portal: 'Labeling Portal',
};

/** The name of the tool a stored task or batch came from. */
export function toolName(tool: string): string {
  return Object.hasOwn(TOOL_NAMES, tool) ? TOOL_NAMES[tool as Tool] : 'another tool';
}

/** Files of other tools carry outlines and pictures' sizes, so they may be larger than a task list. */
export const MAX_MOVE_BYTES = 20 * 1024 * 1024;
/** The file and room for the other fields of the form. */
export const MAX_MOVE_UPLOAD = MAX_MOVE_BYTES + 128 * 1024;

/**
 * What happened to a line that did not come over whole. `left_out`: there is
 * no task for it. `no_answer`: the task comes, its answer does not. `part`:
 * the answer comes, something beside it does not.
 */
export type Loss = 'left_out' | 'no_answer' | 'part';
export type MoveProblem = {
  line: number;
  loss: Loss;
  message: string;
  /** what to call the place instead of its number: a file of an archive */
  where?: string;
};

/** What `line` counts. */
export type LineUnit = 'line' | 'item' | 'file';

export type FoundRow = {
  line: number;
  externalId: string | null;
  data: Record<string, unknown>;
  /** one per person who answered, in the shape of the schema's answer */
  answers: unknown[];
  /** a picture without a box, where the file does not say whether anybody looked at it */
  blank?: boolean;
};

/** A choice between the questions of a file, when a project cannot hold them all. */
export type Plan = { key: string; label: string; tasks: number };

/** What a batch keeps about where it came from. */
export type MoveReport = {
  /** what the answers became; `review`: finished once a reviewer has looked at them */
  as: 'done' | 'review' | 'suggestion' | 'gold';
  /** tasks that came with an answer, and tasks without one */
  answered: number;
  open: number;
  leftOut: number;
  unit: LineUnit;
  problems: MoveProblem[];
  /** problems beyond the kept ones */
  more: number;
};

/** So many lines of a report are kept and shown. */
export const MAX_KEPT_PROBLEMS = 500;

export function readMoveReport(value: unknown): MoveReport | null {
  return isObject(value) && Array.isArray(value.problems) ? (value as MoveReport) : null;
}

/** What the page asks for because the file leaves it out: names for class numbers, the size of the pictures. */
export type Ask = 'names' | 'size' | 'labels';

export type Found = {
  tool: Tool;
  unit: LineUnit;
  /** written by this app, so a path that starts with / is one of this site */
  ours?: boolean;
  asks?: Ask[];
  /** what the answers need; null when the file does not say, and only a project can */
  schema: TaskSchema | null;
  rows: FoundRow[];
  problems: MoveProblem[];
  /** about the file as a whole */
  notes: string[];
  plans?: { all: Plan[]; chosen: string };
  /** a table: which of its columns hold the text or picture and the label */
  columns?: { all: string[]; content: string; label: string };
};

export type ReadResult =
  | { ok: true; found: Found }
  | { ok: false; error: string; columns?: Found['columns']; asks?: Ask[] };

export type ReadOptions = {
  /** the schema of the project the work goes into; none for a new project */
  target?: TaskSchema | null;
  /** Label Studio: which of the questions to take (`Plan.key`) */
  plan?: string;
  /** Hugging Face: the columns to read instead of the guessed ones */
  content?: string;
  label?: string;
  /** what the numbers 0, 1, 2… of a file stand for, where it does not say so */
  labelNames?: string[];
  /** labels that no answer of the file uses */
  moreLabels?: string[];
  /** the size of the pictures, where the file has shares and no sizes */
  size?: { width: number; height: number } | null;
  /** looks up the sizes of pictures that were sent or are stored here, by the names a file gives */
  sizes?: (names: string[]) => Promise<Map<string, { width: number; height: number }>>;
};

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/** A field name the schema takes, from whatever a file calls its column. */
export function fieldNameFrom(raw: string, otherwise: string): string {
  const name = raw
    .trim()
    .replace(/[^A-Za-z0-9_.-]+/g, '_')
    .replace(/^[^A-Za-z]+/, '')
    .slice(0, 64);
  return name || otherwise;
}

/** An id for an input of a form. */
export function inputIdFrom(raw: string, taken: Set<string>): string {
  const base =
    raw
      .trim()
      .replace(/[^A-Za-z0-9_]+/g, '_')
      .replace(/^[^A-Za-z]+/, '')
      .slice(0, 56) || 'question';
  let id = base;
  for (let n = 2; taken.has(id.toLowerCase()) || id === 'constructor' || id === 'prototype'; n++) {
    id = `${base}_${n}`;
  }
  taken.add(id.toLowerCase());
  return id;
}

/**
 * The labels of a file with one spelling each. A project takes no two labels
 * that only differ in upper and lower case, so the first spelling stands for
 * both, and `merged` says so.
 *
 * With a tree the labels are its own and nothing is added to them: a file may
 * name one by its id, its path or a name only one has, and gets the id.
 */
export class LabelNames {
  private readonly names = new Map<string, string>();
  readonly merged = new Set<string>();

  constructor(
    first: Iterable<string> = [],
    private readonly tree: LabelNode[] | null = null,
  ) {
    for (const label of first) this.take(label);
  }

  /** The label as the schema has it, or null when it cannot be one. */
  take(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const label = raw.trim();
    const own = this.tree && findLabel(this.tree, label);
    if (own?.ok) return own.id;
    if (label === '' || label.length > 64) return null;
    const known = this.names.get(label.toLowerCase());
    if (known === undefined) {
      this.names.set(label.toLowerCase(), label);
      return label;
    }
    if (known !== label) this.merged.add(`“${label}” and “${known}”`);
    return known;
  }

  list(): string[] {
    return [...this.names.values()];
  }

  notes(): string[] {
    return [...this.merged].map((pair) => `${pair} became one label.`);
  }
}

export const MAX_LABELS = 30;
export const MAX_ENTITIES = 20;

/** Why these labels make no schema of this kind, in words for the page, or null. */
export function labelsProblem(kind: TaskSchema['kind'], labels: string[]): string | null {
  const most = kind === 'ner' ? MAX_ENTITIES : MAX_LABELS;
  if (labels.length > most) {
    return `The file uses ${labels.length} labels and a project takes at most ${most}. Make a file for each group of them and import those into projects of their own.`;
  }
  if (labels.length === 0)
    return 'No answer in the file uses a label, so there is nothing to take over.';
  if (labels.length === 1 && (kind === 'text_classification' || kind === 'image_classification')) {
    return `Every answer in the file is “${labels[0]}”. Name at least one other label below, so that there is something to choose from.`;
  }
  return null;
}

export type MadeSchema =
  { ok: true; schema: TaskSchema } | { ok: false; error: string; asks?: Ask[] };

/** Puts a schema through the same check a project form gets. */
export function madeSchema(value: unknown): MadeSchema {
  const parsed = parseTaskSchema(value);
  return parsed.ok ? parsed : { ok: false, error: parsed.errors[0] };
}

/** The colours new entity types get, in turn. */
const COLORS = ['#f59e0b', '#6366f1', '#10b981', '#ef4444', '#0ea5e9', '#a855f7', '#84cc16'];

export function labelSchema(
  kind: 'text_classification' | 'image_classification' | 'ner' | 'bbox',
  field: string,
  labels: string[],
  extra: { multiple?: boolean; minBoxSize?: number } = {},
): MadeSchema {
  const problem = labelsProblem(kind, labels);
  if (problem) return { ok: false, error: problem, asks: labels.length === 1 ? ['labels'] : [] };
  switch (kind) {
    case 'ner':
      return madeSchema({
        kind,
        textField: field,
        entities: labels.map((name, i) => ({ name, color: COLORS[i % COLORS.length] })),
      });
    case 'bbox':
      return madeSchema({ kind, imageField: field, labels, minBoxSize: extra.minBoxSize ?? 4 });
    case 'image_classification':
      return madeSchema({ kind, imageField: field, labels, multiple: extra.multiple ?? false });
    case 'text_classification':
      return madeSchema({ kind, textField: field, labels, multiple: extra.multiple ?? false });
  }
}

/**
 * The smallest size a box may have, so that every box of the file is one the
 * project takes: no more than the usual 4 pixels and no less than one.
 */
export function smallestBox(sizes: number[]): number {
  let smallest = 4;
  for (const size of sizes) smallest = Math.min(smallest, size);
  return Math.max(1, Math.floor(smallest));
}

const PICTURE = /\.(jpe?g|png|gif|webp|avif|bmp|tiff?|svg)([?#].*)?$/i;

/** Whether a value of a row looks like where a picture is. */
export function looksLikePicture(value: unknown): boolean {
  return typeof value === 'string' && !/\s/.test(value.trim()) && PICTURE.test(value.trim());
}

const share = <T>(items: T[], test: (item: T) => boolean) =>
  items.length === 0 ? 0 : items.filter(test).length / items.length;

const TEXT_NAMES = ['text', 'sentence', 'content', 'review', 'document', 'body', 'question'];
const PICTURE_NAMES = ['image', 'image_url', 'img', 'picture', 'url', 'file_name', 'image_path'];

/** The keys that most rows have a text in, in the order of the file. */
function textKeys(rows: Array<Record<string, unknown>>): string[] {
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return keys.filter(
    (key) => share(rows, (row) => typeof row[key] === 'string' && row[key].trim() !== '') >= 0.5,
  );
}

/** The key whose values are pictures, or null. */
export function pictureKey(rows: Array<Record<string, unknown>>, first?: string): string | null {
  const keys = textKeys(rows).filter(
    (key) =>
      share(
        rows.filter((row) => typeof row[key] === 'string'),
        (row) =>
          looksLikePicture(row[key]) ||
          (PICTURE_NAMES.includes(key.toLowerCase()) &&
            /^(https?:|s3:|gs:|\/)/.test(String(row[key]))),
      ) >= 0.5,
  );
  if (first && keys.includes(first)) return first;
  return keys.find((key) => PICTURE_NAMES.includes(key.toLowerCase())) ?? keys[0] ?? null;
}

/**
 * The key that holds the text people read: one that is called like it, or else
 * the one with the longest texts.
 */
export function textKey(rows: Array<Record<string, unknown>>, first?: string): string | null {
  const keys = textKeys(rows).filter((key) => !['id', '_id'].includes(key));
  if (first && keys.includes(first)) return first;
  const named = TEXT_NAMES.map((name) => keys.find((key) => key.toLowerCase() === name)).find(
    Boolean,
  );
  if (named) return named;
  const length = (key: string) =>
    rows.reduce((sum, row) => sum + (typeof row[key] === 'string' ? row[key].length : 0), 0);
  return keys.sort((a, b) => length(b) - length(a))[0] ?? null;
}

/** The field a schema shows as the thing to label, or null for the kinds made of several. */
export function contentField(schema: TaskSchema): string | null {
  switch (schema.kind) {
    case 'text_classification':
    case 'ner':
      return schema.textField;
    case 'image_classification':
    case 'bbox':
      return schema.imageField;
    case 'pairwise':
    case 'form':
    case 'conversation':
    case 'ranking':
      return null;
  }
}

/** Moves the content of the rows to a field the schema can name. */
export function renameField(rows: FoundRow[], from: string, to: string): void {
  if (from === to) return;
  for (const row of rows) {
    if (!Object.hasOwn(row.data, from)) continue;
    const { [from]: value, [to]: before, ...rest } = row.data;
    row.data = {
      ...rest,
      ...(before === undefined ? {} : { [`${to}_before`]: before }),
      [to]: value,
    };
  }
}

/** The labels of a schema when they are a tree, or null. */
export function treeOf(schema: TaskSchema | null | undefined): LabelNode[] | null {
  return schema && 'labels' in schema && isTree(schema.labels) ? schema.labels : null;
}

/** What the labels of a file are matched with: those of the project it goes into, if there is one. */
export function labelsFor(target: TaskSchema | null | undefined): LabelNames {
  const tree = treeOf(target);
  return tree ? new LabelNames([], tree) : new LabelNames(target ? schemaLabels(target) : []);
}

/**
 * The labels a schema lets people choose from, by their ids where they are a
 * tree; none for the kinds without such a list.
 */
export function schemaLabels(schema: TaskSchema): string[] {
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification':
      return answerLabels(schema);
    case 'bbox':
      return schema.labels;
    case 'ner':
      return schema.entities.map((entity) => entity.name);
    case 'pairwise':
    case 'form':
    case 'conversation':
    case 'ranking':
      return [];
  }
}

/**
 * The schema the rows go under: the one of the project they are meant for,
 * which has to be of the same kind, or a new one made of the file's labels.
 */
export function schemaFor(
  target: TaskSchema | null | undefined,
  kind: 'text_classification' | 'image_classification' | 'ner' | 'bbox',
  field: string,
  labels: string[],
  extra: { multiple?: boolean; minBoxSize?: number } = {},
): MadeSchema {
  if (!target) return labelSchema(kind, field, labels, extra);
  if (target.kind === kind) return { ok: true, schema: target };
  return {
    ok: false,
    error: `The file is work of the kind “${KIND_LABELS[kind]}”, and the project is of the kind “${KIND_LABELS[target.kind]}”. Choose another project, or make a new one.`,
  };
}
