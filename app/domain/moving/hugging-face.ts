import {
  contentField,
  fieldNameFrom,
  LabelNames,
  looksLikePicture,
  renameField,
  schemaFor,
  textKey,
  pictureKey,
  schemaLabels,
  type FoundRow,
  type MoveProblem,
  type ReadOptions,
  type ReadResult,
} from './common';
import { taggedText, typeLabels } from './conll';

/**
 * A data set as a table: JSON Lines or CSV, as `Dataset.to_json()` and
 * `to_csv()` of Hugging Face write it. One column has the text, the words or
 * the address of a picture, another the label or a tag per word. Labels are
 * often numbers whose names are only on the page of the data set, so the
 * person can give them.
 */

const LABEL_NAMES = [
  'label',
  'labels',
  'ner_tags',
  'tags',
  'sentiment',
  'category',
  'class',
  'target',
  'intent',
  'topic',
  'answer',
  'coarse_label',
];
const ID_NAMES = ['id', '_id', 'idx', 'guid'];

type Table = Array<{ line: number; data: Record<string, unknown> }>;

const isWords = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string');

function wordsKey(rows: Array<Record<string, unknown>>, columns: string[]): string | null {
  const lists = columns.filter((key) => rows.some((row) => isWords(row[key])));
  return lists.find((key) => /^(tokens|words)$/i.test(key)) ?? null;
}

/** The label of a cell as a name, a number looked up in the names that were given. */
function named(value: unknown, names: string[]): string | null {
  const number =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value.trim()) && names.length > 0
        ? Number(value)
        : null;
  if (typeof value === 'boolean') return String(value);
  if (number === null) return typeof value === 'string' ? value : null;
  return names[number] ?? String(number);
}

export function readHuggingFace(
  table: Table,
  unit: 'line' | 'item',
  options: ReadOptions = {},
): ReadResult {
  const { target } = options;
  const datas = table.map(({ data }) => data);
  const all = [...new Set(datas.flatMap((data) => Object.keys(data)))].slice(0, 200);
  const wanted = target ? contentField(target) : null;
  const pick = (name: string | undefined) => (name && all.includes(name) ? name : null);
  const label =
    pick(options.label) ??
    LABEL_NAMES.map((name) => all.find((key) => key.toLowerCase() === name)).find(Boolean) ??
    null;
  const rest = datas.map((data) =>
    Object.fromEntries(Object.entries(data).filter(([key]) => key !== label)),
  );
  const content =
    pick(options.content) ??
    wordsKey(datas, all) ??
    pictureKey(rest, wanted ?? undefined) ??
    textKey(rest, wanted ?? undefined);
  const columns = { all, content: content ?? '', label: label ?? '' };
  if (!content) {
    return {
      ok: false,
      columns,
      error: 'No column looks like a text or a picture. Choose it below.',
    };
  }
  if (!label || label === content) {
    return { ok: false, columns, error: 'No column looks like a label. Choose it below.' };
  }

  const names = options.labelNames ?? [];
  const problems: MoveProblem[] = [];
  const words = datas.some((data) => isWords(data[content]));
  const picture = !words && datas.some((data) => looksLikePicture(data[content]));
  const kind = words ? 'ner' : picture ? 'image_classification' : 'text_classification';
  const field = wanted ?? (words ? 'text' : fieldNameFrom(content, picture ? 'image_url' : 'text'));
  const known = words ? typeLabels(target) : null;
  const labels = known?.labels ?? new LabelNames(target ? schemaLabels(target) : []);
  const idKey = ID_NAMES.find((name) => all.includes(name));
  let multiple = false;
  let numbers = false;

  const rows: FoundRow[] = table.map(({ line, data }) => {
    const id = idKey === undefined ? null : data[idKey];
    const row: FoundRow = {
      line,
      externalId: typeof id === 'number' || (typeof id === 'string' && id) ? String(id) : null,
      data: { ...data },
      answers: [],
    };
    const lose = (message: string) => {
      problems.push({ line, loss: 'no_answer', message });
      return row;
    };
    const said = data[label];
    if (words) {
      const list = data[content];
      if (!isWords(list) || !Array.isArray(said) || said.length !== list.length) {
        delete row.data[content];
        row.data[field] = isWords(list) ? list.join(' ') : '';
        return lose(`“${content}” and “${label}” are not lists of the same length`);
      }
      numbers ||= said.some((tag) => typeof tag === 'number');
      const tags = said.map((tag) => named(tag, names) ?? 'O');
      const read = taggedText({ words: list, tags });
      delete row.data[content];
      delete row.data[label];
      row.data[field] = read.text;
      const spans = read.spans.map(({ start, end, type }) => ({
        start,
        end,
        label: known!.take(type),
      }));
      if (spans.some((span) => span.label === null)) {
        return lose('The name of a type is empty or over 64 characters');
      }
      row.answers = [{ spans }];
      return row;
    }
    if (typeof data[content] === 'object' && data[content] !== null) {
      return lose(
        `“${content}” holds a file and not an address. Export the pictures and give their names`,
      );
    }
    // the label stays out of what an annotator sees
    delete row.data[label];
    const given = Array.isArray(said) ? said : [said];
    // -1 is how data sets write that a row has no label
    if (
      given.length === 0 ||
      given.every((one) => one == null || one === '' || Number(one) === -1)
    ) {
      return row;
    }
    numbers ||= given.some((one) => typeof one === 'number' || /^\d+$/.test(String(one)));
    const picked = given.map((one) => labels.take(named(one, names)));
    if (picked.some((one) => one === null)) {
      return lose(`“${label}” holds something that is no label, or a label over 64 characters`);
    }
    multiple ||= picked.length > 1;
    row.answers = [{ labels: picked }];
    return row;
  });
  if (!words) renameField(rows, content, field);

  const notes: string[] = [];
  const asks = numbers ? (['names'] as const) : [];
  if (words && numbers && names.length === 0) {
    return {
      ok: false,
      columns,
      asks: [...asks],
      error: `The tags in “${label}” are numbers. Name them below in their order, such as O, B-PER, I-PER: they are on the page of the data set.`,
    };
  }
  for (const more of options.moreLabels ?? []) labels.take(more);
  if (!words) for (const name of names) labels.take(name);
  notes.push(...labels.notes());
  const made = schemaFor(target, kind, field, labels.list(), { multiple });
  if (!made.ok) return { ...made, columns, asks: [...(made.asks ?? []), ...asks] };
  return {
    ok: true,
    found: {
      tool: 'hugging_face',
      unit,
      asks: [...asks],
      schema: made.schema,
      rows,
      problems,
      notes,
      columns,
    },
  };
}
