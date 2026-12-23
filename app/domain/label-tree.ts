/**
 * Labels in levels. A classification schema has its labels either as a list
 * of names or as a tree of nodes; this file is what the rest of the app asks
 * about them, and most of it answers for both, so that a reader need not know
 * which one it has.
 *
 * - **An answer holds ids.** Two branches can both have an "other", so a name
 *   does not say which one was meant. In a list the name is the id, and
 *   nothing about lists is different from before there were trees.
 * - **A person reads the path**: "Shoes > Boots". Only the labeling page, which
 *   shows where one is anyway, has the name alone.
 * - **What two labels share** is the part of the way they have in common
 *   (`sharedPart`). Consensus, agreement and gold scores all use it.
 */

/** A label of a tree. Without children, or with an empty list of them, it is the end of a branch. */
export type LabelNode = { id: string; name: string; children?: LabelNode[] };

/** The labels of a classification: a list of names, or a tree. */
export type LabelSet = string[] | LabelNode[];

/** The part of a schema this file reads. */
export type Labeled = { labels: LabelSet; stopAtBranch?: boolean };

/** Product categories and medical codes have hundreds; the page and the checks stay quick up to here. */
export const MAX_TREE_LABELS = 2000;
export const MAX_TREE_DEPTH = 8;
export const PATH_SEPARATOR = ' > ';
/**
 * Exports write a path with ">" and several labels with "|", and the task
 * builder writes an id in square brackets, so none of these can be in them.
 */
export const NOT_IN_NAME = /[>|\p{Cc}]/u;
export const NOT_IN_ID = /[>|[\]\p{Cc}]/u;

/** An empty list is a list: a tree has at least one label. */
export function isTree(labels: LabelSet): labels is LabelNode[] {
  return labels.length > 0 && typeof labels[0] !== 'string';
}

/** A label with its place in the tree. */
export type TreeLabel = {
  id: string;
  name: string;
  /** the names and the ids on the way to it, itself last */
  names: string[];
  ids: string[];
  /** the ids right under it */
  children: string[];
  /** how many labels are under it, on every level */
  under: number;
};

export type LabelTree = {
  roots: string[];
  /** every label, a branch before what is in it */
  all: TreeLabel[];
  byId: ReadonlyMap<string, TreeLabel>;
};

// A schema is read from the database for every request and then asked many
// times (once for every answer of an export), always with the same list.
const trees = new WeakMap<LabelNode[], LabelTree>();

export function labelTree(labels: LabelNode[]): LabelTree {
  const known = trees.get(labels);
  if (known) return known;
  const all: TreeLabel[] = [];
  const byId = new Map<string, TreeLabel>();
  const add = (node: LabelNode, above: TreeLabel | null) => {
    const label: TreeLabel = {
      id: node.id,
      name: node.name,
      names: [...(above?.names ?? []), node.name],
      ids: [...(above?.ids ?? []), node.id],
      children: (node.children ?? []).map((child) => child.id),
      under: 0,
    };
    all.push(label);
    if (!byId.has(node.id)) byId.set(node.id, label);
    const before = all.length;
    for (const child of node.children ?? []) add(child, label);
    label.under = all.length - before;
  };
  for (const node of labels) add(node, null);
  const tree = { roots: labels.map((node) => node.id), all, byId };
  trees.set(labels, tree);
  return tree;
}

const find = (labels: LabelSet, id: string) =>
  isTree(labels) ? labelTree(labels).byId.get(id) : undefined;

/** Whether an answer may hold this label: one that exists, and in a tree the end of a branch. */
export function mayAnswer(schema: Labeled, id: string): boolean {
  const { labels } = schema;
  if (!isTree(labels)) return labels.includes(id);
  const label = find(labels, id);
  return label !== undefined && (schema.stopAtBranch === true || label.children.length === 0);
}

/** Every label an answer may hold, in the order of the schema. */
export function answerLabels(schema: Labeled): string[] {
  const { labels } = schema;
  if (!isTree(labels)) return labels;
  return labelTree(labels)
    .all.filter((label) => schema.stopAtBranch === true || label.children.length === 0)
    .map((label) => label.id);
}

/** Every id there is, branches included. */
export function labelIds(labels: LabelSet): string[] {
  return isTree(labels) ? labelTree(labels).all.map((label) => label.id) : labels;
}

/**
 * The names on the way to a label, itself last. A label that is gone from the
 * schema keeps its id, which is better than nothing.
 */
export function labelNames(labels: LabelSet, id: string): string[] {
  return find(labels, id)?.names ?? [id];
}

/** The ids on the way to a label, itself last. */
export function labelIdPath(labels: LabelSet, id: string): string[] {
  return find(labels, id)?.ids ?? [id];
}

/** A label the way people read it: its name in a list, its path in a tree. */
export function labelText(labels: LabelSet, id: string): string {
  return isTree(labels) ? labelNames(labels, id).join(PATH_SEPARATOR) : id;
}

/** A label with everything that is under it. */
export function withUnder(labels: LabelSet, id: string): string[] {
  if (!isTree(labels)) return [id];
  const { all } = labelTree(labels);
  const at = all.findIndex((label) => label.id === id);
  // in this order everything under a label comes right after it
  return at < 0 ? [id] : all.slice(at, at + 1 + all[at].under).map((label) => label.id);
}

/** The labels with the branches they are in: what an answer says when it names them. */
export function withBranches(labels: LabelSet, ids: readonly string[]): Set<string> {
  return new Set(ids.flatMap((id) => find(labels, id)?.ids ?? [id]));
}

/**
 * The labels of an answer the way it is stored: in the order of the tree, and
 * without a branch when something in it is there too, which says the same and
 * more.
 */
export function settleLabels(labels: LabelNode[], ids: readonly string[]): string[] {
  const above = new Set(ids.flatMap((id) => find(labels, id)?.ids.slice(0, -1) ?? []));
  const kept = new Set(ids.filter((id) => !above.has(id)));
  return labelTree(labels)
    .all.filter((label) => kept.has(label.id))
    .map((label) => label.id);
}

/**
 * What is picked after one more click on a label. With one label for an
 * answer it takes the place of the other. With several it comes or goes, and
 * takes the place of its branches and of what is under it: "Shoes" next to
 * "Shoes > Boots" would say the same thing twice.
 */
export function togglePick(
  schema: { labels: LabelNode[]; multiple: boolean },
  picked: readonly string[],
  id: string,
): string[] {
  if (!schema.multiple) return [id];
  if (picked.includes(id)) return picked.filter((other) => other !== id);
  const same = new Set([...labelIdPath(schema.labels, id), ...withUnder(schema.labels, id)]);
  return settleLabels(schema.labels, [...picked.filter((other) => !same.has(other)), id]);
}

/** The branch to show so that a label is on the screen: its own for a branch, or the one it is in. */
export function levelOf(labels: LabelNode[], id: string): string | null {
  const label = find(labels, id);
  if (!label) return null;
  return label.children.length > 0 ? id : (label.ids.at(-2) ?? null);
}

/** The labels of one level: what is right under a branch, or the top of the tree. */
export function labelsAt(labels: LabelNode[], branch: string | null): TreeLabel[] {
  const { roots, byId } = labelTree(labels);
  const ids = branch === null ? roots : (byId.get(branch)?.children ?? []);
  return ids.map((id) => byId.get(id)!);
}

/** The tree as indented lines with the id of every label, for a text box or a prompt. */
export function outline(labels: LabelNode[]): string {
  return labelTree(labels)
    .all.map(({ id, name, ids }) => `${'  '.repeat(ids.length - 1)}${name} [${id}]`)
    .join('\n');
}

/**
 * How much of two answers is the same, from 0 to 1: of the labels on the ways
 * to both, the share that is on both ways,
 *
 *     2 × (labels on both ways) / (labels on one way + labels on the other)
 *
 * "Shoes > Boots" and "Shoes > Sandals" share one label of two and two: 0.5.
 * Only the same answer gives 1. With several labels in an answer the ways to
 * all of them count together, each label once.
 */
export function sharedPart(labels: LabelSet, a: readonly string[], b: readonly string[]): number {
  return shareOf(withBranches(labels, a), withBranches(labels, b));
}

function shareOf(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size + b.size === 0) return 1;
  let both = 0;
  for (const id of a) if (b.has(id)) both += 1;
  return (2 * both) / (a.size + b.size);
}

/** How alike two values are, where they can be more than the same or not the same. */
export type Likeness = {
  /** from 0 to 1, and 1 only for a value and itself */
  of: (a: string, b: string) => number;
  /** what `of` comes to on average for two values drawn at random, given how often each is there */
  byChance: (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>) => number;
};

/**
 * `sharedPart` for kappa, which knows an answer as one text: its ids joined
 * by "|". Going through every pair of values to find what chance gives would
 * take minutes with thousands of labels in use. The share of two answers is
 * a sum over the labels on both ways, though, divided by what depends only on
 * how many labels are on each, so it is enough to know, for every label and
 * every number, how often such an answer has it.
 */
export function treeLikeness(labels: LabelNode[]): Likeness {
  const ways = new Map<string, ReadonlySet<string>>();
  const way = (value: string) => {
    const known = ways.get(value) ?? withBranches(labels, value.split('|'));
    ways.set(value, known);
    return known;
  };
  /** number of labels on the way -> label -> share of the answers */
  const spread = (counts: ReadonlyMap<string, number>) => {
    const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
    const bySize = new Map<number, Map<string, number>>();
    for (const [value, n] of counts) {
      const ids = way(value);
      const shares = bySize.get(ids.size) ?? new Map<string, number>();
      for (const id of ids) shares.set(id, (shares.get(id) ?? 0) + n / total);
      bySize.set(ids.size, shares);
    }
    return bySize;
  };
  return {
    of: (a, b) => (a === b ? 1 : shareOf(way(a), way(b))),
    byChance(a, b) {
      const right = spread(b);
      let expected = 0;
      for (const [sizeA, sharesA] of spread(a)) {
        for (const [sizeB, sharesB] of right) {
          let both = 0;
          for (const [id, share] of sharesA) both += share * (sharesB.get(id) ?? 0);
          expected += (2 * both) / (sizeA + sizeB);
        }
      }
      return expected;
    },
  };
}

/**
 * The labels of one schema and those that only another one has, to name what
 * is in answers from both. A label that is gone keeps the path it had.
 */
export function labelsOfBoth(labels: LabelSet, other: LabelSet): LabelSet {
  if (!isTree(labels) && !isTree(other)) return labels;
  const known = new Set(labelIds(labels));
  const gone = labelIds(other).filter((id) => !known.has(id));
  return [
    ...(isTree(labels) ? labels : labels.map((name) => ({ id: name, name }))),
    ...gone.map((id) => ({ id, name: labelText(other, id) })),
  ];
}

// ---------- reading a label somebody wrote ----------

const evened = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();
const evenedPath = (text: string) => text.split('>').map(evened).join('>');

export type FoundLabel = { ok: true; id: string } | { ok: false; error: string };

/**
 * A label as a file, a rule or a model writes it: by its id, by its whole
 * path, or by its name where only one label has it. The id is looked for
 * first, since that is what the export writes and what cannot be mistaken.
 */
export function findLabel(labels: LabelSet, written: string): FoundLabel {
  const unknown = { ok: false as const, error: `Unknown label: ${written}` };
  if (!isTree(labels)) return labels.includes(written) ? { ok: true, id: written } : unknown;
  const { all, byId } = labelTree(labels);
  if (byId.has(written)) return { ok: true, id: written };
  if (written.includes('>')) {
    const path = evenedPath(written);
    const found = all.find((label) => evenedPath(label.names.join('>')) === path);
    return found ? { ok: true, id: found.id } : unknown;
  }
  const name = evened(written);
  const named = all.filter((label) => evened(label.name) === name);
  if (named.length === 1) return { ok: true, id: named[0].id };
  if (named.length === 0) return unknown;
  const paths = named.slice(0, 3).map((label) => `“${label.names.join(PATH_SEPARATOR)}”`);
  return {
    ok: false,
    error: `${named.length} labels are called “${written}”: write the whole path, such as ${paths.join(' or ')}`,
  };
}

// ---------- searching ----------

/** A text for searching: capitals and accents make no difference. */
const plain = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * The labels a search finds, the best first. Every word that was typed has to
 * be somewhere in the path or in the id. A label whose own name has all of
 * them comes before one that is only in such a branch, a name that starts
 * with what was typed before one that has it further on, and for the rest the
 * order of the tree holds.
 */
export function searchLabels(labels: LabelNode[], query: string): TreeLabel[] {
  const typed = plain(query).trim();
  if (typed === '') return [];
  const words = typed.split(/[\s>]+/).filter(Boolean);
  if (words.length === 0) return [];
  const ranked: Array<{ label: TreeLabel; rank: number }> = [];
  for (const label of labelTree(labels).all) {
    const name = plain(label.name);
    const id = plain(label.id);
    const path = plain(label.names.join(' '));
    if (!words.every((word) => path.includes(word) || id.includes(word))) continue;
    const rank =
      name === typed || id === typed
        ? 0
        : name.startsWith(typed) || id.startsWith(typed)
          ? 1
          : words.every((word) => name.includes(word) || id.includes(word))
            ? 2
            : words.some((word) => name.includes(word) || id.includes(word))
              ? 3
              : 4;
    ranked.push({ label, rank });
  }
  // sorting keeps the order of the tree among equals
  return ranked.sort((a, b) => a.rank - b.rank).map(({ label }) => label);
}
