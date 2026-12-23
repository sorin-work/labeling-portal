import { parseCsv, sniffDelimiter } from './csv';
import {
  answerLabels,
  isTree,
  labelIds,
  labelTree,
  MAX_TREE_DEPTH,
  MAX_TREE_LABELS,
  NOT_IN_ID,
  NOT_IN_NAME,
  outline,
  type Labeled,
  type LabelNode,
  type LabelSet,
} from './label-tree';
import { freshId, valueFrom } from './task-builder';

/**
 * How a tree of labels gets into the task builder: as indented lines, or from
 * a CSV file. Both are read into the same thing, a tree and what was not
 * understood with its line, so the builder can show it before it is used.
 *
 * What answers hold is the id of a label, so the ids matter more than the
 * text. A label keeps its id when the text says which one it is, by the id in
 * square brackets or a column, or by having the same path as before. Only a
 * new label gets a new id, and never one that another label had before: old
 * answers would then count for the new one.
 */

export type TreeProblem = { line: number | null; message: string };
export type TreeRead = { tree: LabelNode[]; problems: TreeProblem[] };

/** A label on the way into the tree. */
type Entry = { name: string; id: string | null; line: number; children: Entry[] };

const MAX_NAME = 64;
const evened = (name: string) => name.replace(/\s+/g, ' ').trim();

function nameProblem(name: string): string | null {
  if (name === '') return 'a label needs a name';
  if (name.length > MAX_NAME) return `a name has at most ${MAX_NAME} characters`;
  return NOT_IN_NAME.test(name) ? `“${name}” has > or | in it, which a name cannot have` : null;
}

function idProblem(id: string): string | null {
  if (id.length > MAX_NAME) return `an id has at most ${MAX_NAME} characters`;
  return NOT_IN_ID.test(id) ? `the id “${id}” has >, |, [ or ] in it` : null;
}

/** Gives every label its id and puts the tree together. */
function build(roots: Entry[], current: LabelSet, problems: TreeProblem[]): TreeRead {
  const taken = new Set<string>();
  const every: Entry[] = [];
  const walk = (entries: Entry[], level: number) => {
    const names = new Map<string, number>();
    for (const entry of entries) {
      every.push(entry);
      if (level === MAX_TREE_DEPTH + 1) {
        problems.push({
          line: entry.line,
          message: `“${entry.name}” is on level ${level}; labels go at most ${MAX_TREE_DEPTH} levels deep`,
        });
      }
      const twin = names.get(entry.name.toLowerCase());
      if (twin === undefined) names.set(entry.name.toLowerCase(), entry.line);
      else {
        problems.push({
          line: entry.line,
          message: `“${entry.name}” is in the same branch already, on line ${twin}`,
        });
      }
      walk(entry.children, level + 1);
    }
  };
  walk(roots, 1);
  if (every.length > MAX_TREE_LABELS) {
    problems.push({
      line: null,
      message: `There are ${every.length} labels; a tree can have at most ${MAX_TREE_LABELS}`,
    });
  }
  for (const entry of every) {
    if (entry.id === null) continue;
    if (taken.has(entry.id.toLowerCase())) {
      problems.push({ line: entry.line, message: `the id “${entry.id}” is used twice` });
    }
    taken.add(entry.id.toLowerCase());
  }

  // a label that was there before, found by where it stands; a list has no
  // places, so there the name is enough
  const before = new Map<string, string>();
  const keyOf = (names: readonly string[]) => names.map((n) => evened(n).toLowerCase()).join('>');
  if (isTree(current)) for (const l of labelTree(current).all) before.set(keyOf(l.names), l.id);
  else for (const name of current) before.set(keyOf([name]), name);
  const oldIds = new Set(labelIds(current).map((id) => id.toLowerCase()));
  const inUse = (id: string) => taken.has(id) || oldIds.has(id);

  const finish = (entries: Entry[], above: string[]): LabelNode[] =>
    entries.map((entry) => {
      const names = [...above, entry.name];
      const old = before.get(keyOf(isTree(current) ? names : [entry.name]));
      let { id } = entry;
      if (id === null && old !== undefined && !taken.has(old.toLowerCase())) id = old;
      if (id === null) {
        id = valueFrom(entry.name);
        // "other" is in many branches, so the branch says which one it is
        if (inUse(id) && above.length > 0) {
          id = `${valueFrom(above.at(-1)!).slice(0, 20)}_${id}`.slice(0, 56);
        }
        if (inUse(id)) id = freshId(id, [...taken, ...oldIds]);
      }
      taken.add(id.toLowerCase());
      const children = finish(entry.children, names);
      return { id, name: entry.name, ...(children.length > 0 ? { children } : {}) };
    });
  // with a mistake in it the ids may be anybody's, but it is good to look at
  return { tree: every.length > MAX_TREE_LABELS ? [] : finish(roots, []), problems };
}

const BULLET = /^[-*•–]\s+/;
const WITH_ID = /^(.*?)\s*\[([^[\]]*)\]$/;

/**
 * Indented lines: a label that stands further in than the one above it is
 * under it. How far does not matter, as long as the labels of one level line
 * up. A tab counts as four spaces, and a dash or a star in front is dropped.
 */
export function readOutline(text: string, current: LabelSet): TreeRead {
  const problems: TreeProblem[] = [];
  const roots: Entry[] = [];
  const open: Array<{ indent: number; entry: Entry }> = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    const spaced = raw
      .replace(/\t/g, '    ')
      .replace(/\u00a0/g, ' ')
      .trimEnd();
    const written = spaced.trimStart();
    if (written === '') return;
    const indent = spaced.length - written.length;
    const plain = written.replace(BULLET, '');
    const [, name, id] = WITH_ID.exec(plain) ?? [null, plain, ''];
    const entry: Entry = { name: evened(name), id: id.trim() || null, line, children: [] };
    const wrong = nameProblem(entry.name) ?? (entry.id && idProblem(entry.id));
    if (wrong) problems.push({ line, message: wrong });

    let back = false;
    while (open.length > 0 && open.at(-1)!.indent > indent) {
      open.pop();
      back = true;
    }
    if (open.at(-1)?.indent === indent) open.pop();
    else if (back) {
      problems.push({ line, message: 'it does not line up with any label above it' });
    }
    (open.at(-1)?.entry.children ?? roots).push(entry);
    open.push({ indent, entry });
  });
  return build(roots, current, problems);
}

/** A comma, a semicolon, or the tab of cells copied out of a spreadsheet. */
function delimiterOf(text: string) {
  const [first] = text.split(/\r?\n/, 1);
  return first.includes('\t') ? ('\t' as const) : sniffDelimiter(text);
}

export type CsvForm = 'parent' | 'path' | 'levels';

/**
 * A CSV file with a header line, in one of three forms:
 *
 * - `name` and `parent`, a row for each label; the parent is the id of
 *   another row, or its name where only one has it
 * - `path`, a row for each label with its whole way: `Shoes > Boots`
 * - anything else: a column for each level. A cell that is empty in front of
 *   one that is not stands for the same as in the row above
 *
 * Each can have a column `id`. Branches that have no row of their own are
 * made from the rows under them.
 */
export function readTreeCsv(
  text: string,
  current: LabelSet,
): TreeRead & { form: CsvForm; columns: string[] } {
  const { header, rows, openQuoteLine } = parseCsv(text, delimiterOf(text));
  const problems: TreeProblem[] = [];
  const column = (name: string) => header.findIndex((h) => h.toLowerCase() === name);
  const [idAt, parentAt, pathAt] = ['id', 'parent', 'path'].map(column);
  const cell = (values: string[], at: number) => evened(values[at] ?? '');
  const form: CsvForm = parentAt >= 0 ? 'parent' : pathAt >= 0 ? 'path' : 'levels';
  const columns =
    form === 'parent'
      ? ['name', 'parent']
      : form === 'path'
        ? ['path']
        : header.filter((_, i) => i !== idAt);
  const done = (roots: Entry[]) => ({ ...build(roots, current, problems), form, columns });
  if (openQuoteLine !== null) {
    problems.push({ line: openQuoteLine, message: 'a quote opens here and is never closed' });
    return done([]);
  }
  const checked = (entry: Entry) => {
    const wrong = nameProblem(entry.name) ?? (entry.id && idProblem(entry.id));
    if (wrong) problems.push({ line: entry.line, message: wrong });
    return entry;
  };

  if (form === 'parent') {
    const nameAt = column('name');
    if (nameAt < 0) {
      problems.push({ line: 1, message: 'next to “parent” there has to be a column “name”' });
      return done([]);
    }
    const entries = rows
      .filter(({ values }) => values.some((value) => value.trim() !== ''))
      .map(({ line, values }) => ({
        parent: cell(values, parentAt),
        entry: checked({
          name: cell(values, nameAt),
          id: cell(values, idAt) || null,
          line,
          children: [],
        }),
      }));
    const byId = new Map<string, Entry>();
    const byName = new Map<string, Entry[]>();
    for (const { entry } of entries) {
      if (entry.id) byId.set(entry.id, entry);
      const name = entry.name.toLowerCase();
      byName.set(name, [...(byName.get(name) ?? []), entry]);
    }
    const above = new Map<Entry, Entry>();
    const roots: Entry[] = [];
    for (const { parent, entry } of entries) {
      if (parent === '') {
        roots.push(entry);
        continue;
      }
      const named = byName.get(parent.toLowerCase()) ?? [];
      const found = byId.get(parent) ?? (named.length === 1 ? named[0] : undefined);
      if (!found) {
        problems.push({
          line: entry.line,
          message:
            named.length > 1
              ? `${named.length} labels are called “${parent}”; name the parent by its id`
              : `there is no label “${parent}” to be the parent of “${entry.name}”`,
        });
        continue;
      }
      let up: Entry | undefined = found;
      while (up && up !== entry) up = above.get(up);
      if (up) {
        problems.push({ line: entry.line, message: `“${entry.name}” would be under itself` });
        continue;
      }
      above.set(entry, found);
      found.children.push(entry);
    }
    return done(roots);
  }

  const roots: Entry[] = [];
  const known = new Map<string, Entry>();
  let last: string[] = [];
  for (const { line, values } of rows) {
    const id = cell(values, idAt) || null;
    let names: string[];
    if (form === 'path') {
      names = cell(values, pathAt).split('>').map(evened);
      if (names.length === 1 && names[0] === '') continue;
    } else {
      names = header.flatMap((_, i) => (i === idAt ? [] : [cell(values, i)]));
      while (names.length > 0 && names.at(-1) === '') names.pop();
      if (names.length === 0) continue;
      const from = names.findIndex((name) => name !== '');
      names = names.map((name, i) => (i < from ? (last[i] ?? '') : name));
      last = names;
    }
    if (names.includes('')) {
      problems.push({ line, message: 'a level in the middle is empty' });
      continue;
    }
    let level = roots;
    names.forEach((name, i) => {
      const key = names
        .slice(0, i + 1)
        .join('>')
        .toLowerCase();
      let entry = known.get(key);
      if (!entry) {
        entry = checked({ name, id: null, line, children: [] });
        known.set(key, entry);
        level.push(entry);
      }
      if (i === names.length - 1 && id !== null) {
        if (entry.id !== null && entry.id !== id) {
          problems.push({ line, message: `“${name}” has two ids, “${entry.id}” and “${id}”` });
        }
        entry.id = id;
        const wrong = idProblem(id);
        if (wrong) problems.push({ line, message: wrong });
      }
      level = entry.children;
    });
  }
  return done(roots);
}

/** The smallest tree with all of these ways, each written like "Shoes > Boots", with ids of its own. */
export function treeFromPaths(paths: readonly string[]): TreeRead {
  const cells = [...new Set(paths)].map((path) => `"${path.replaceAll('"', '""')}"`);
  return readTreeCsv(['path', ...cells].join('\n'), []);
}

/** What the text box starts with. A list has no ids to show: its names are the ids. */
export function outlineOf(labels: LabelSet): string {
  return isTree(labels) ? outline(labels) : labels.join('\n');
}

/** A tree in one line: how many labels, on how many levels, and how many of them can be picked. */
export function describeTree(schema: Labeled & { labels: LabelNode[] }): string {
  const { all } = labelTree(schema.labels);
  if (all.length === 0) return 'No labels';
  const levels = Math.max(...all.map((label) => label.ids.length));
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const answers = answerLabels(schema).length;
  return `${count(all.length, 'label')} on ${count(levels, 'level')}, ${
    answers === all.length ? 'all of them' : answers
  } to pick from`;
}

/**
 * The list as a tree with one level. Its names become the ids, so every
 * answer there is stays right. Without names it is a small tree to start from.
 */
export function treeFromList(names: readonly string[]): LabelNode[] {
  const given = names.filter((name) => name.trim() !== '');
  if (given.length > 0) return given.map((name) => ({ id: name, name }));
  const labels = [1, 2].map((n) => ({ id: `label_${n}`, name: `Label ${n}` }));
  return [{ id: 'group_1', name: 'Group 1', children: labels }];
}

/** The labels an answer can hold, as a list. Where two have one name, the branch goes in front. */
export function listFromTree(schema: Labeled & { labels: LabelNode[] }): string[] {
  const { byId } = labelTree(schema.labels);
  const labels = answerLabels(schema).map((id) => byId.get(id)!);
  const often = new Map<string, number>();
  for (const { name } of labels) {
    often.set(name.toLowerCase(), (often.get(name.toLowerCase()) ?? 0) + 1);
  }
  const taken: string[] = [];
  for (const { id, name, names } of labels) {
    // what a list was before it was a tree it can be again
    const own =
      id === name || often.get(name.toLowerCase()) === 1 ? name : names.slice(-2).join(' ');
    taken.push(freshId(own.slice(0, MAX_NAME), taken));
  }
  return taken;
}
