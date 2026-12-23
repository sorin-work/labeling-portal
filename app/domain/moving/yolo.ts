import { parseCsv, unguardFormula } from '../csv';

import {
  contentField,
  LabelNames,
  plural,
  schemaFor,
  schemaLabels,
  smallestBox,
  type FoundRow,
  type MoveProblem,
  type ReadOptions,
  type ReadResult,
} from './common';

/**
 * YOLO: a zip with a text file per picture. A line is a box: the number of
 * its class, then centre and size as shares of the picture. Which class has
 * which number is in `classes.txt`, a `.names` file or `data.yaml`. How large a
 * picture is, is nowhere, so it comes from the pictures in the zip, from
 * those that were sent or are stored here, or from the person.
 */

export type Archive = {
  names: string[];
  /** a file of the archive as text; throws when it is not one */
  text: (name: string) => Promise<string>;
  /** the size of a picture of the archive, or null when it does not say */
  size: (name: string) => Promise<Size | null>;
};
type Size = { width: number; height: number };

const PICTURE = /\.(jpe?g|png|gif|webp|avif|bmp|tiff?)$/i;
const last = (name: string) => name.slice(name.lastIndexOf('/') + 1);
const stem = (name: string) => name.replace(/\.[^./]+$/, '');
/** Text files of a data set that hold no boxes. */
const NOT_LABELS = /^(classes|predefined_classes|readme.*|train|val|valid|test|obj)\.txt$/i;

/** The path of a file below the folder of its sort: `train/a` for `set/labels/train/a.txt`. */
function below(name: string, folder: 'labels' | 'images'): string {
  const at = `/${name}`.lastIndexOf(`/${folder}/`);
  return at < 0 ? name : name.slice(at + folder.length + 1);
}

/** The files with boxes: those in a `labels` folder, or every text file when there is none. */
export function labelFiles(names: string[]): string[] {
  const texts = names.filter((name) => /\.txt$/i.test(name) && !NOT_LABELS.test(last(name)));
  const inFolder = texts.filter((name) => `/${name}`.includes('/labels/'));
  return inFolder.length > 0 ? inFolder : texts;
}

export function isYolo(names: string[]): boolean {
  return (
    labelFiles(names).length > 0 ||
    names.some((name) => /^(classes\.txt|.*\.names|data\.ya?ml)$/i.test(last(name)))
  );
}

const unquote = (text: string) =>
  text
    .trim()
    .replace(/^(['"])(.*)\1$/, '$2')
    .trim();

/** The `names` of a `data.yaml`: a list in brackets, a list with dashes or numbers with names. */
export function yamlNames(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((line) => /^names\s*:/.test(line));
  if (at < 0) return [];
  const rest = lines[at].replace(/^names\s*:/, '').trim();
  if (rest.startsWith('[')) {
    const all = [rest, ...lines.slice(at + 1)].join('\n');
    const inside = all.slice(1, all.indexOf(']') < 0 ? undefined : all.indexOf(']'));
    return [...inside.matchAll(/'([^']*)'|"([^"]*)"|([^,\s'"][^,\n]*)/g)].map((match) =>
      (match[1] ?? match[2] ?? match[3]).trim(),
    );
  }
  const names: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    const item = /^\s*-\s+(.+?)\s*(#.*)?$/.exec(line);
    const pair = /^\s+(\d+)\s*:\s*(.+?)\s*(#.*)?$/.exec(line);
    if (item) names.push(unquote(item[1]));
    else if (pair && Number(pair[1]) < 10_000) names[Number(pair[1])] = unquote(pair[2]);
    else break;
  }
  return Array.from(names, (name) => name ?? '');
}

async function classNames(archive: Archive): Promise<string[]> {
  const find = (test: RegExp) => archive.names.find((name) => test.test(last(name)));
  const list = find(/^(classes|predefined_classes)\.txt$/i) ?? find(/\.names$/i);
  if (list) {
    const lines = (await archive.text(list)).split(/\r?\n/).map((line) => line.trim());
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    return lines;
  }
  const yaml = find(/^data\.ya?ml$/i) ?? find(/\.ya?ml$/i);
  return yaml ? yamlNames(await archive.text(yaml)) : [];
}

type Known = { image: string; id: string | null; size: Size | null };

/** The manifest this app puts into its YOLO export: which file belongs to which picture. */
async function manifestOf(
  archive: Archive,
): Promise<{ files: Map<string, Known>; open: Known[] } | null> {
  const name = archive.names.find((one) => last(one) === 'manifest.csv');
  if (!name) return null;
  const { header, rows } = parseCsv(await archive.text(name));
  const column = (key: string) => header.indexOf(key);
  if (column('file') < 0 || column('image') < 0) return null;
  const files = new Map<string, Known>();
  const open: Known[] = [];
  for (const { values } of rows) {
    const cell = (key: string) => unguardFormula(values[column(key)] ?? '');
    const [width, height] = [Number(cell('width')), Number(cell('height'))];
    const known: Known = {
      image: cell('image'),
      id: cell('external_id') || cell('task_id') || null,
      size: width > 0 && height > 0 ? { width, height } : null,
    };
    if (cell('file')) files.set(cell('file'), known);
    else if (known.image) open.push(known);
  }
  return { files, open };
}

type Shares = { label: string; x: number; y: number; w: number; h: number };

export async function readYolo(archive: Archive, options: ReadOptions = {}): Promise<ReadResult> {
  const { target } = options;
  const labels = new LabelNames(target ? schemaLabels(target) : []);
  const field = (target && contentField(target)) || 'image_url';
  const problems: MoveProblem[] = [];
  const notes: string[] = [];

  let classes = await classNames(archive);
  if (classes.length === 0) classes = options.labelNames ?? [];
  if (classes.length === 0) {
    return {
      ok: false,
      asks: ['names'],
      error:
        'The zip does not say what its class numbers stand for. Add classes.txt or data.yaml to it, or name the classes below.',
    };
  }
  const manifest = await manifestOf(archive);
  const pictures = archive.names.filter((name) => PICTURE.test(name));
  const byStem = new Map<string, string>();
  for (const name of pictures) byStem.set(stem(below(name, 'images')).toLowerCase(), name);

  type Entry = {
    row: FoundRow;
    name: string;
    inZip: string | null;
    known?: Known;
    /** null when the file holds something that is no box */
    shares: Shares[] | null;
  };
  const entries: Entry[] = [];
  const used = new Set<string>();
  let line = 0;
  let confidences = 0;
  const add = (file: string | null, inZip: string | null, known?: Known): Entry => {
    line += 1;
    const name =
      known?.image || (inZip ? below(inZip, 'images') : stem(below(file ?? '', 'labels')));
    const row: FoundRow = {
      line,
      externalId: known?.id ?? null,
      data: {
        [field]: name,
        ...(known?.size ?? {}),
      },
      answers: [],
    };
    const entry: Entry = { row, name, inZip, known, shares: null };
    entries.push(entry);
    return entry;
  };

  for (const file of labelFiles(archive.names)) {
    const key = stem(below(file, 'labels')).toLowerCase();
    const inZip = byStem.get(key) ?? null;
    if (inZip) used.add(inZip);
    const known = manifest?.files.get(file);
    const entry = add(file, inZip, known);
    const lose = (message: string) => {
      entry.shares = null;
      problems.push({ line: entry.row.line, where: file, loss: 'no_answer', message });
    };
    const shares: Shares[] = [];
    entry.shares = shares;
    let content: string;
    try {
      content = await archive.text(file);
    } catch {
      lose('It is not a text file');
      continue;
    }
    for (const [index, raw] of content.split(/\r?\n/).entries()) {
      if (raw.trim() === '') continue;
      const at = `Line ${index + 1}`;
      const numbers = raw.trim().split(/\s+/).map(Number);
      if (numbers.length < 5 || !numbers.every(Number.isFinite)) {
        lose(`${at} is not a class and four numbers`);
        break;
      }
      if (numbers.length > 6) {
        lose(`${at} is an outline or a turned box, and only upright boxes are taken over`);
        break;
      }
      if (numbers.length === 6) confidences += 1;
      const [number, x, y, w, h] = numbers;
      const label = Number.isInteger(number) ? labels.take(classes[number]) : null;
      if (label === null) {
        lose(`${at}: the list of classes has no usable name for class ${number}`);
        break;
      }
      if ([x, y, w, h].some((n) => n < 0 || n > 1)) {
        lose(`${at} counts in pixels, and YOLO counts in shares of the picture`);
        break;
      }
      shares.push({ label, x: x - w / 2, y: y - h / 2, w, h });
    }
    // an empty file says that there is nothing, or that nobody has looked yet
    if (entry.shares !== null && shares.length === 0) entry.row.blank = !known;
  }
  for (const name of pictures.filter((one) => !used.has(one))) {
    const entry = add(null, name);
    entry.row.blank = true;
    entry.shares = [];
  }
  for (const known of manifest?.open ?? []) add(null, null, known);
  if (confidences > 0) {
    notes.push(`How sure a model was is left out (${plural(confidences, 'box', 'boxes')}).`);
  }

  // shares become pixels, which is what is stored
  const elsewhere: string[] = [];
  const sizeOf = new Map<Entry, Size>();
  for (const entry of entries.filter((one) => one.shares !== null)) {
    const size = entry.known?.size ?? (entry.inZip ? await archive.size(entry.inZip) : null);
    if (size) sizeOf.set(entry, size);
    else elsewhere.push(entry.name);
  }
  const sizes = elsewhere.length > 0 ? await options.sizes?.(elsewhere) : undefined;
  const smallest: number[] = [];
  let asksSize = false;
  for (const entry of entries) {
    const { row, shares } = entry;
    if (shares === null) continue;
    const size = sizeOf.get(entry) ?? sizes?.get(entry.name) ?? options.size ?? null;
    if (!size) {
      asksSize = true;
      row.blank = false;
      problems.push({
        line: row.line,
        where: entry.name,
        loss: 'no_answer',
        message: 'How large the picture is, is not known, and YOLO only has shares of it',
      });
      continue;
    }
    row.data = { ...row.data, width: size.width, height: size.height };
    if (row.blank) continue;
    const boxes = shares.map(({ label, x, y, w, h }) => ({
      label,
      x: x * size.width,
      y: y * size.height,
      w: w * size.width,
      h: h * size.height,
    }));
    smallest.push(...boxes.flatMap((box) => [box.w, box.h]));
    row.answers = [{ boxes, imageWidth: size.width, imageHeight: size.height }];
  }

  for (const label of options.moreLabels ?? []) labels.take(label);
  const room = new LabelNames([...labels.list(), ...classes]).list();
  if (room.length <= 30) for (const name of classes) labels.take(name);
  else if (room.length > labels.list().length) {
    notes.push(
      `${plural(room.length - labels.list().length, 'class', 'classes')} without a box left out.`,
    );
  }
  notes.push(...labels.notes());
  const made = schemaFor(target, 'bbox', field, labels.list(), {
    minBoxSize: smallestBox(smallest),
  });
  if (!made.ok) return made;
  return {
    ok: true,
    found: {
      tool: 'yolo',
      unit: 'file',
      ours: manifest !== null,
      asks: asksSize ? ['size'] : [],
      schema: made.schema,
      rows: entries.map((entry) => entry.row),
      problems,
      notes,
    },
  };
}
