import { tagName } from '../tokenize';

import {
  contentField,
  LabelNames,
  plural,
  schemaFor,
  schemaLabels,
  type FoundRow,
  type MoveProblem,
  type ReadOptions,
  type ReadResult,
} from './common';

/**
 * CoNLL: a word and its tag per line, an empty line after each sentence. The
 * tag is the last column (`EU NNP B-NP B-ORG`). Words are joined by one space
 * to a text, because the file does not keep the spaces there were. Tags in
 * the styles IOB1, IOB2, BIOES and BILOU are read, all by the same rule.
 */

const TAG = /^(O|[BIESLUM]-\S+)$/;

const columnsOf = (line: string) =>
  (line.includes('\t') ? line.split('\t') : line.trim().split(/ +/)).map((cell) => cell.trim());

/** Whether a text looks like CoNLL: nearly every line that is not empty ends in a tag. */
export function isConll(text: string): boolean {
  const lines = text
    .slice(0, 20_000)
    .split(/\r?\n/)
    // the last one may be cut off
    .slice(0, 400)
    .filter((line) => line.trim() !== '' && !line.startsWith('# '));
  if (lines.length === 0) return false;
  const tagged = lines.filter((line) => {
    const columns = columnsOf(line);
    return columns.length >= 2 && TAG.test(columns[columns.length - 1]);
  });
  return tagged.length >= lines.length * 0.9;
}

export type Tagged = { words: string[]; tags: string[] };

/**
 * The entities of a sentence and its text. An entity starts at B, S or U and
 * wherever the type changes, and goes on with I, M, E and L. So `I-ORG I-ORG`
 * is one entity in every style, and an I without a start opens one.
 */
export function taggedText({ words, tags }: Tagged): {
  text: string;
  spans: Array<{ start: number; end: number; type: string }>;
} {
  let text = '';
  const spans: Array<{ start: number; end: number; type: string }> = [];
  let open: { start: number; end: number; type: string } | null = null;
  words.forEach((word, i) => {
    if (i > 0) text += ' ';
    const start = text.length;
    text += word;
    const tag = tags[i];
    if (tag === 'O' || tag === '') {
      open = null;
      return;
    }
    const [style, type] = /^[BIESLUM]-/.test(tag) ? [tag[0], tag.slice(2)] : ['I', tag];
    if (open && open.type === type && !'BSU'.includes(style)) {
      open.end = text.length;
    } else {
      open = { start, end: text.length, type };
      spans.push(open);
    }
    if ('ESLU'.includes(style)) open = null;
  });
  return { text, spans };
}

/**
 * The types of a file as labels. This app writes `Product name` as
 * `Product_name`, as a tag cannot have a space, so a type is also found by
 * the tag a project's own label would get.
 */
export function typeLabels(target: ReadOptions['target']) {
  const known = target ? schemaLabels(target) : [];
  const labels = new LabelNames(known);
  const byTag = new Map(known.map((label) => [tagName(label).toLowerCase(), label]));
  return { labels, take: (type: string) => labels.take(byTag.get(type.toLowerCase()) ?? type) };
}

export function readConll(text: string, options: ReadOptions = {}): ReadResult {
  const { target } = options;
  const { labels, take } = typeLabels(target);
  const field = (target && contentField(target)) || 'text';
  const rows: FoundRow[] = [];
  const problems: MoveProblem[] = [];
  const notes: string[] = [];
  let sentence: Tagged = { words: [], tags: [] };
  let from = 0;
  let broken: string | null = null;
  let documents = 0;

  const finish = () => {
    if (sentence.words.length > 0) {
      const read = taggedText(sentence);
      const row: FoundRow = {
        line: from,
        externalId: null,
        data: { [field]: read.text },
        answers: [],
      };
      const spans = read.spans.map(({ start, end, type }) => ({ start, end, label: take(type) }));
      if (broken === null && spans.some((span) => span.label === null)) {
        broken = 'The name of a type is empty or over 64 characters';
      }
      if (broken === null) row.answers = [{ spans }];
      else problems.push({ line: from, loss: 'no_answer', message: broken });
      rows.push(row);
    }
    sentence = { words: [], tags: [] };
    broken = null;
  };

  const lines = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split(/\r?\n/);
  lines.forEach((raw, index) => {
    if (raw.trim() === '') return finish();
    const columns = columnsOf(raw);
    const tag = columns[columns.length - 1];
    if (columns[0] === '-DOCSTART-') {
      documents += 1;
      return finish();
    }
    // "# id = 7" is a remark; "# O" is the word "#"
    if (raw.startsWith('#') && !TAG.test(tag)) return;
    if (sentence.words.length === 0) from = index + 1;
    // some variants number the words in the first column
    const word =
      columns.length > 2 && columns[0] === String(sentence.words.length + 1)
        ? columns[1]
        : columns[0];
    if (columns.length < 2 || !TAG.test(tag)) {
      broken ??= `Line ${index + 1} does not end in a tag such as B-PER or O`;
    }
    sentence.words.push(word);
    sentence.tags.push(columns.length < 2 || !TAG.test(tag) ? 'O' : tag);
  });
  finish();

  if (documents > 0) {
    notes.push(`The marks of ${plural(documents, 'document')} are left out: a task is a sentence.`);
  }
  for (const label of options.moreLabels ?? []) labels.take(label);
  notes.push(...labels.notes());
  const made = schemaFor(target, 'ner', field, labels.list());
  if (!made.ok) return made;
  return {
    ok: true,
    found: { tool: 'conll', unit: 'line', schema: made.schema, rows, problems, notes },
  };
}
