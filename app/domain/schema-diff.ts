import { attributesOf, type Attribute } from './attributes';
import { formFields, isFreeText } from './form-answer';
import { isInput, type FormComponent, type FormInput } from './form-schema';
import { sameAnswer } from './gold';
import {
  isTree,
  labelIdPath,
  labelIds,
  labelNames,
  labelText,
  labelTree,
  mayAnswer,
  withUnder,
} from './label-tree';
import {
  KIND_LABELS,
  parseTaskSchema,
  type BboxSchema,
  type ConversationSchema,
  type FormSchema,
  type NerSchema,
  type PairwiseSchema,
  type RankingSchema,
  type TaskSchema,
  type ClassificationSchema,
} from './task-schema';

/** The seven places an answer is stored, in the order errors list them. */
export const ANSWER_SOURCES = [
  'submission',
  'correction',
  'gold',
  // the expected answers a gold task had before it was edited, kept for good
  'goldHistory',
  'consensus',
  'dispute',
  'qualification',
] as const;
export type AnswerSource = (typeof ANSWER_SOURCES)[number];

/** Stored answers by where they are stored. A source without any is left out. */
export type AnswerCounts = Partial<Record<AnswerSource, number>>;

/**
 * What the stored work of a project uses from its schema. `diffSchema` needs
 * these counts to tell a harmless edit from one that would orphan answers.
 *
 * "Stored answers" are submissions, reviewer corrections, gold answers,
 * consensus answers, the answer a dispute was about (once the submission has
 * moved on from it), the expected answers a gold task had before it was
 * edited, and the answers of qualification attempts. Every count says how
 * many are in each of those places, so that an error can tell the manager
 * where to look.
 */
export type SchemaUsage = {
  /** Imported tasks, gold and qualification tasks included. */
  tasks: number;
  /** Stored answers of any shape. */
  answers: AnswerCounts;
  /** Label, entity type or box label -> stored answers that use it. */
  names: ReadonlyMap<string, AnswerCounts>;
  /** Classification answers with two or more labels. */
  multiLabel: AnswerCounts;
  /** Pairwise answers whose preference is a tie, and rankings with a shared place. */
  ties: AnswerCounts;
  /** Pairwise answers and rankings that carry rubric scores. Gold answers do not. */
  scored: AnswerCounts;
  /** Rubric dimension key -> scored answers with a score for it. */
  dimensions: ReadonlyMap<string, AnswerCounts>;
  /** Form input id -> stored answers with a value for it. */
  inputs: ReadonlyMap<string, AnswerCounts>;
  /**
   * Choice, rating or yes/no of a form input (`optionKey`) -> stored answers
   * that gave it. Free text and numbers are not listed.
   *
   * For a conversation the two hold its parts under names no form input can
   * have: in `inputs` a rating (`turn:<key>`, `overall:<key>`), `wrongTurn`
   * and `rewrite`, in `options` every rating that was given (`rating:<n>`).
   */
  options: ReadonlyMap<string, AnswerCounts>;
  /**
   * Attribute of a label, or one value of it (`attributeUse`) -> stored
   * answers with a box or an entity that has it. Values of a text attribute
   * are not listed.
   */
  attributes: ReadonlyMap<string, AnswerCounts>;
  /** Attribute of a label -> stored answers with such an object that leaves it open. */
  attributeGaps: ReadonlyMap<string, AnswerCounts>;
};

/** How `SchemaUsage` names an attribute of a label. A label can hold any character. */
export function attributeUse(label: string, key: string, value?: string | boolean): string {
  return JSON.stringify(value === undefined ? [label, key] : [label, key, String(value)]);
}

/** How `SchemaUsage.options` names a value of an input. An id has no colon in it. */
export function optionKey(input: string, value: string | number | boolean): string {
  return `${input}:${value}`;
}

type FormCondition = NonNullable<FormComponent['showWhen']>;

/** A project without tasks or answers: every edit is safe. */
export const NO_USAGE: SchemaUsage = {
  tasks: 0,
  answers: {},
  names: new Map(),
  multiLabel: {},
  ties: {},
  scored: {},
  dimensions: new Map(),
  inputs: new Map(),
  options: new Map(),
  attributes: new Map(),
  attributeGaps: new Map(),
};

export type SchemaChange = {
  /** The schema property that changed, for example `labels` or `textField`. */
  field: string;
  /**
   * `breaking` changes are refused. A `warning` saves, but leaves something
   * behind that the manager should know about.
   */
  impact: 'safe' | 'warning' | 'breaking';
  /** What changed, worded to follow a name: `removed the label “spam”`. */
  summary: string;
  /** Why the change is refused, or what it leaves behind. Empty for safe changes. */
  reason: string;
  /** The tasks or stored answers the reason counts. 0 for safe changes. */
  affected: number;
  /** Custom forms: the id of the component the change is about. */
  component?: string;
};

/** The way out the settings page offers when a change is refused. */
export const REDESIGN_HINT =
  'For a redesign, use “Duplicate project”: it copies the setup into a new draft without tasks.';

function safe(field: string, summary: string): SchemaChange {
  return { field, impact: 'safe', summary, reason: '', affected: 0 };
}

function breaking(field: string, summary: string, reason: string, affected: number): SchemaChange {
  return { field, impact: 'breaking', summary, reason, affected };
}

function answers(n: number): string {
  return n === 1 ? '1 stored answer' : `${n} stored answers`;
}

function total(counts: AnswerCounts): number {
  return ANSWER_SOURCES.reduce((sum, source) => sum + (counts[source] ?? 0), 0);
}

const SOURCE_NAMES: Record<AnswerSource, [one: string, many: string]> = {
  submission: ['submission', 'submissions'],
  correction: ['reviewer correction', 'reviewer corrections'],
  gold: ['gold answer', 'gold answers'],
  goldHistory: ['earlier gold answer', 'earlier gold answers'],
  consensus: ['consensus answer', 'consensus answers'],
  dispute: ['disputed answer', 'disputed answers'],
  qualification: ['qualification answer', 'qualification answers'],
};

/** Where the counted answers are stored: `2 submissions, 1 gold answer`. */
function places(counts: AnswerCounts): string {
  return ANSWER_SOURCES.filter((source) => (counts[source] ?? 0) > 0)
    .map((source) => {
      const n = counts[source] ?? 0;
      return `${n} ${SOURCE_NAMES[source][n === 1 ? 0 : 1]}`;
    })
    .join(', ');
}

/**
 * Says when it is the history of a gold task that holds a name: that never
 * goes away, so waiting or relabeling will not free it.
 */
function keptHistory(where: AnswerCounts): string {
  const kept = where.goldHistory ?? 0;
  if (kept === 0) return '';
  const which = kept < total(where) ? `${kept} of them` : kept === 1 ? 'which is' : 'all of them';
  return `, ${which} in the history of a gold task whose expected answer was changed; that history is kept for good`;
}

function kindChange(before: TaskSchema, after: TaskSchema, usage: SchemaUsage): SchemaChange {
  const name = (schema: TaskSchema) => KIND_LABELS[schema.kind].toLowerCase();
  const summary = `changed the kind from ${name(before)} to ${name(after)}`;
  if (usage.tasks > 0) {
    return {
      field: 'kind',
      impact: 'breaking',
      summary,
      reason: `the kind cannot change once the project has ${usage.tasks === 1 ? '1 task' : `${usage.tasks} tasks`}`,
      affected: usage.tasks,
    };
  }
  const stored = total(usage.answers);
  if (stored > 0) {
    return {
      field: 'kind',
      impact: 'breaking',
      summary,
      reason: `the kind cannot change once the project has ${answers(stored)} (${places(usage.answers)})`,
      affected: stored,
    };
  }
  return safe('kind', summary);
}

/** The imported rows only have the field they were imported with. */
function fieldChange(
  field: string,
  before: string,
  after: string,
  usage: SchemaUsage,
): SchemaChange[] {
  if (before === after) return [];
  const summary = `changed ${field} from “${before}” to “${after}”`;
  if (usage.tasks === 0) return [safe(field, summary)];
  const imported = usage.tasks === 1 ? '1 task was' : `${usage.tasks} tasks were`;
  return [
    {
      field,
      impact: 'breaking',
      summary,
      reason: `${field} cannot change after ${imported} imported with “${before}”`,
      affected: usage.tasks,
    },
  ];
}

/** True when the names both lists share come in a different order. */
function reordered(before: string[], after: string[]): boolean {
  const keptBefore = before.filter((name) => after.includes(name));
  const keptAfter = after.filter((name) => before.includes(name));
  return keptBefore.some((name, i) => name !== keptAfter[i]);
}

/**
 * Labels, entity types and box labels. Names are compared exactly, the way
 * answers are validated, so a rename (also one that only changes case) is a
 * removal plus an addition.
 */
function nameChanges(
  naming: { field: string; one: string; many: string },
  before: string[],
  after: string[],
  usage: SchemaUsage,
): SchemaChange[] {
  const { field, one, many } = naming;
  const changes: SchemaChange[] = [];
  for (const name of before) {
    if (after.includes(name)) continue;
    const where = usage.names.get(name) ?? {};
    const used = total(where);
    const summary = `removed the ${one} “${name}”`;
    if (used === 0) {
      changes.push(safe(field, summary));
      continue;
    }
    changes.push({
      field,
      impact: 'breaking',
      summary,
      reason: `the ${one} “${name}” cannot be removed or renamed while ${answers(used)} ${used === 1 ? 'uses' : 'use'} it (${places(where)})${keptHistory(where)}`,
      affected: used,
    });
  }
  for (const name of after) {
    if (!before.includes(name)) changes.push(safe(field, `added the ${one} “${name}”`));
  }
  if (reordered(before, after)) changes.push(safe(field, `reordered the ${many}`));
  return changes;
}

/** More changes of one sort than this are counted and not listed. */
const MAX_LISTED = 10;

/** One line for each label, or, for a long list, a few of them and how many more there are. */
function listed(
  paths: readonly string[],
  did: string,
  line: (path: string) => SchemaChange,
): SchemaChange[] {
  if (paths.length <= MAX_LISTED) return paths.map(line);
  const some = paths.slice(0, 3).map((path) => `“${path}”`);
  return [
    safe(
      'labels',
      `${did} ${paths.length} labels: ${some.join(', ')} and ${paths.length - 3} more`,
    ),
  ];
}

/**
 * Labels where one side or both are a tree. A label is the same one as long
 * as its id is, since that is what answers hold, and a name in a list is its
 * own id. So a label can be renamed and moved whatever is stored; it cannot be
 * taken out, or become a branch that is no answer, while answers use it.
 *
 * To move a label changes how much two answers have in common. What is
 * worked out from then on follows the new tree; scores and agreement that are
 * stored already stay, which is worth a warning.
 */
function treeChanges(
  before: ClassificationSchema,
  after: ClassificationSchema,
  usage: SchemaUsage,
): SchemaChange[] {
  const field = 'labels';
  const changes: SchemaChange[] = [];
  const [old, now] = [before, after].map(({ labels }) => ({
    ids: labelIds(labels),
    has: new Set(labelIds(labels)),
    path: (id: string) => labelText(labels, id),
    name: (id: string) => labelNames(labels, id).at(-1)!,
    parent: (id: string) => labelIdPath(labels, id).at(-2) ?? null,
  }));
  const usedBy = (ids: readonly string[]) => {
    const where: AnswerCounts = {};
    for (const id of ids) {
      const counts = usage.names.get(id) ?? {};
      for (const source of ANSWER_SOURCES) {
        if (counts[source]) where[source] = (where[source] ?? 0) + counts[source];
      }
    }
    return where;
  };
  const using = (n: number) => `${answers(n)} ${n === 1 ? 'uses' : 'use'} it`;

  const converted = isTree(before.labels) !== isTree(after.labels);
  if (converted) {
    const summary = isTree(after.labels)
      ? 'made the list of labels a tree'
      : 'made the tree of labels a list';
    const stored = total(usage.answers);
    changes.push(
      stored === 0
        ? safe(field, summary)
        : {
            field,
            impact: 'warning',
            summary,
            reason: `${answers(stored)} ${stored === 1 ? 'stays' : 'stay'} as before, and so do the gold scores and the agreement worked out for them; new ones ${isTree(after.labels) ? 'count the right branch with the wrong label as half right' : 'no longer count half-right answers'}`,
            affected: stored,
          },
    );
  }

  const removed = old.ids.filter((id) => !now.has.has(id));
  const removedUnused = removed.filter((id) => total(usedBy([id])) === 0).map(old.path);
  for (const id of removed) {
    const where = usedBy([id]);
    const used = total(where);
    if (used === 0) continue;
    changes.push(
      breaking(
        field,
        `removed the label “${old.path(id)}”`,
        `the label “${old.path(id)}” (id ${id}) cannot be removed while ${using(used)} (${places(where)})${keptHistory(where)}; it can be renamed or moved, as long as it keeps its id`,
        used,
      ),
    );
  }
  changes.push(
    ...listed(removedUnused, 'removed', (path) => safe(field, `removed the label “${path}”`)),
    ...listed(now.ids.filter((id) => !old.has.has(id)).map(now.path), 'added', (path) =>
      safe(field, `added the label “${path}”`),
    ),
  );

  const kept = now.ids.filter((id) => old.has.has(id));
  const renamed = kept.filter((id) => old.name(id) !== now.name(id));
  if (renamed.length <= MAX_LISTED) {
    for (const id of renamed) {
      changes.push(safe(field, `renamed the label “${old.path(id)}” to “${now.name(id)}”`));
    }
  } else changes.push(safe(field, `renamed ${renamed.length} labels`));

  // a list has no branches, so nothing can be said to have moved out of one
  const moved = converted ? [] : kept.filter((id) => old.parent(id) !== now.parent(id));
  for (const id of moved) {
    const summary = `moved the label “${old.path(id)}” to “${now.path(id)}”`;
    const under = new Set([...withUnder(before.labels, id), ...withUnder(after.labels, id)]);
    const used = total(usedBy([...under]));
    changes.push(
      used === 0
        ? safe(field, summary)
        : {
            field,
            impact: 'warning',
            summary,
            // an answer with two labels under it is counted for both
            reason: `${before.multiple ? 'up to ' : ''}${answers(used)} ${used === 1 ? 'has' : 'have'} it or a label under it; gold scores and agreement worked out before the move stay as they are`,
            affected: used,
          },
    );
  }

  const blocked = kept.filter((id) => !mayAnswer(after, id) && total(usedBy([id])) > 0);
  const nowBranch = blocked.filter(
    (id) => before.stopAtBranch !== true || withUnder(before.labels, id).length === 1,
  );
  for (const id of nowBranch) {
    const where = usedBy([id]);
    const used = total(where);
    changes.push(
      breaking(
        field,
        `put labels under “${now.path(id)}”`,
        `“${now.path(id)}” cannot get labels under it while ${using(used)} (${places(where)})${keptHistory(where)}, unless an answer may stop at a branch`,
        used,
      ),
    );
  }
  const stops = (schema: ClassificationSchema) => schema.stopAtBranch === true;
  if (stops(before) && !stops(after)) {
    const where = usedBy(blocked.filter((id) => !nowBranch.includes(id)));
    const used = total(where);
    const summary = 'turned off “stopAtBranch”';
    changes.push(
      used === 0
        ? safe('stopAtBranch', summary)
        : breaking(
            'stopAtBranch',
            summary,
            `“stopAtBranch” cannot be turned off while ${answers(used)} ${used === 1 ? 'stops' : 'stop'} at a branch (${places(where)})${keptHistory(where)}`,
            used,
          ),
    );
  }
  if (!stops(before) && stops(after)) {
    changes.push(safe('stopAtBranch', 'turned on “stopAtBranch”'));
  }

  const under = (schema: ClassificationSchema) =>
    isTree(schema.labels)
      ? new Map([
          ['', labelTree(schema.labels).roots],
          ...labelTree(schema.labels).all.map((l): [string, string[]] => [l.id, l.children]),
        ])
      : new Map([['', schema.labels]]);
  const [orderBefore, orderAfter] = [under(before), under(after)];
  if ([...orderAfter].some(([id, ids]) => reordered(orderBefore.get(id) ?? [], ids))) {
    changes.push(safe(field, 'reordered the labels'));
  }
  return changes;
}

function classificationChanges(
  before: ClassificationSchema,
  after: ClassificationSchema,
  usage: SchemaUsage,
): SchemaChange[] {
  const changes = [
    ...(before.kind === 'image_classification' && after.kind === 'image_classification'
      ? fieldChange('imageField', before.imageField, after.imageField, usage)
      : before.kind === 'text_classification' && after.kind === 'text_classification'
        ? fieldChange('textField', before.textField, after.textField, usage)
        : []),
    ...(isTree(before.labels) || isTree(after.labels)
      ? treeChanges(before, after, usage)
      : nameChanges(
          { field: 'labels', one: 'label', many: 'labels' },
          before.labels,
          after.labels,
          usage,
        )),
  ];
  if (before.multiple && !after.multiple) {
    const summary = 'turned off “multiple”';
    const multi = total(usage.multiLabel);
    changes.push(
      multi === 0
        ? safe('multiple', summary)
        : {
            field: 'multiple',
            impact: 'breaking',
            summary,
            reason: `“multiple” cannot be turned off while ${answers(multi)} ${multi === 1 ? 'has' : 'have'} more than one label (${places(usage.multiLabel)})`,
            affected: multi,
          },
    );
  }
  if (!before.multiple && after.multiple) changes.push(safe('multiple', 'turned on “multiple”'));
  return changes;
}

function nerChanges(before: NerSchema, after: NerSchema, usage: SchemaUsage): SchemaChange[] {
  const changes = [
    ...fieldChange('textField', before.textField, after.textField, usage),
    ...nameChanges(
      { field: 'entities', one: 'entity type', many: 'entity types' },
      before.entities.map((e) => e.name),
      after.entities.map((e) => e.name),
      usage,
    ),
  ];
  for (const entity of after.entities) {
    const old = before.entities.find((e) => e.name === entity.name);
    if (old && old.color !== entity.color) {
      changes.push(safe('entities', `changed the colour of “${entity.name}”`));
    }
  }
  const names = after.entities.map((e) => e.name);
  changes.push(...attributeChanges('entities', before, after, names, usage));
  return changes;
}

/**
 * Rubric dimensions. An added dimension has no score on the answers that are
 * already stored, so it is refused while such answers exist. A removed one
 * only leaves numbers behind that nothing reads any more.
 */
function dimensionChanges(
  before: Pick<PairwiseSchema, 'dimensions'>,
  after: Pick<PairwiseSchema, 'dimensions'>,
  usage: SchemaUsage,
): SchemaChange[] {
  const field = 'dimensions';
  const beforeKeys = before.dimensions.map((d) => d.key);
  const afterKeys = after.dimensions.map((d) => d.key);
  const changes: SchemaChange[] = [];
  for (const key of beforeKeys) {
    if (afterKeys.includes(key)) continue;
    const kept = total(usage.dimensions.get(key) ?? {});
    const summary = `removed the rubric dimension “${key}”`;
    if (kept === 0) {
      changes.push(safe(field, summary));
      continue;
    }
    changes.push({
      field,
      impact: 'warning',
      summary,
      reason: `removing “${key}” leaves its scores on ${answers(kept)}; the CSV export and new consensus answers leave them out`,
      affected: kept,
    });
  }
  for (const key of afterKeys) {
    if (beforeKeys.includes(key)) continue;
    const have = usage.dimensions.get(key) ?? {};
    const without: AnswerCounts = {};
    for (const source of ANSWER_SOURCES) {
      const n = (usage.scored[source] ?? 0) - (have[source] ?? 0);
      if (n > 0) without[source] = n;
    }
    const missing = total(without);
    const summary = `added the rubric dimension “${key}”`;
    if (missing === 0) {
      changes.push(safe(field, summary));
      continue;
    }
    changes.push({
      field,
      impact: 'breaking',
      summary,
      reason: `the rubric dimension “${key}” cannot be added while ${answers(missing)} ${missing === 1 ? 'has' : 'have'} no score for it (${places(without)})`,
      affected: missing,
    });
  }
  for (const dimension of after.dimensions) {
    const old = before.dimensions.find((d) => d.key === dimension.key);
    if (old && (old.label !== dimension.label || old.description !== dimension.description)) {
      changes.push(safe(field, `reworded the rubric dimension “${dimension.key}”`));
    }
  }
  if (reordered(beforeKeys, afterKeys))
    changes.push(safe(field, 'reordered the rubric dimensions'));
  return changes;
}

function pairwiseChanges(
  before: PairwiseSchema,
  after: PairwiseSchema,
  usage: SchemaUsage,
): SchemaChange[] {
  const changes = [
    ...fieldChange('promptField', before.promptField, after.promptField, usage),
    ...fieldChange('responseAField', before.responseAField, after.responseAField, usage),
    ...fieldChange('responseBField', before.responseBField, after.responseBField, usage),
    ...dimensionChanges(before, after, usage),
  ];
  if (before.allowTie && !after.allowTie) {
    const summary = 'turned off “allowTie”';
    const ties = total(usage.ties);
    changes.push(
      ties === 0
        ? safe('allowTie', summary)
        : {
            field: 'allowTie',
            impact: 'breaking',
            summary,
            reason: `“allowTie” cannot be turned off while ${answers(ties)} ${ties === 1 ? 'is a tie' : 'are ties'} (${places(usage.ties)})`,
            affected: ties,
          },
    );
  }
  if (!before.allowTie && after.allowTie) changes.push(safe('allowTie', 'turned on “allowTie”'));
  if (before.minRationaleLength !== after.minRationaleLength) {
    changes.push(
      safe(
        'minRationaleLength',
        `changed minRationaleLength from ${before.minRationaleLength} to ${after.minRationaleLength}`,
      ),
    );
  }
  return changes;
}

/** The answers a ranking without a rubric has no scores on: all but those that never have any. */
const withoutGold = ({ gold: _, goldHistory: __, consensus: ___, ...rest }: AnswerCounts) => rest;

function rankingChanges(
  before: RankingSchema,
  after: RankingSchema,
  usage: SchemaUsage,
): SchemaChange[] {
  const scored = before.dimensions.length === 0 ? withoutGold(usage.answers) : usage.scored;
  const changes = [
    ...fieldChange('promptField', before.promptField, after.promptField, usage),
    ...dimensionChanges(before, after, { ...usage, scored }),
  ];
  const [had, has] = [before.responseFields, after.responseFields];
  const added = has.filter((name) => !had.includes(name)).map((name) => `added “${name}”`);
  const removed = had.filter((name) => !has.includes(name)).map((name) => `removed “${name}”`);
  if (added.length + removed.length > 0) {
    const summary = `changed the responses: ${[...added, ...removed].join(', ')}`;
    changes.push(
      usage.tasks === 0
        ? safe('responseFields', summary)
        : breaking(
            'responseFields',
            summary,
            `the responses cannot change after ${usage.tasks === 1 ? '1 task was' : `${usage.tasks} tasks were`} imported: an order covers exactly the ones a task has`,
            usage.tasks,
          ),
    );
  } else if (reordered(had, has)) {
    changes.push(safe('responseFields', 'reordered the responses'));
  }
  if (before.allowTies && !after.allowTies) {
    const summary = 'turned off “allowTies”';
    const ties = total(usage.ties);
    changes.push(
      ties === 0
        ? safe('allowTies', summary)
        : breaking(
            'allowTies',
            summary,
            `“allowTies” cannot be turned off while ${answers(ties)} ${ties === 1 ? 'has' : 'have'} responses that share a place (${places(usage.ties)})`,
            ties,
          ),
    );
  }
  if (!before.allowTies && after.allowTies) {
    changes.push(safe('allowTies', 'turned on “allowTies”'));
  }
  if (before.minRationaleLength !== after.minRationaleLength) {
    changes.push(
      safe(
        'minRationaleLength',
        `changed minRationaleLength from ${before.minRationaleLength} to ${after.minRationaleLength}`,
      ),
    );
  }
  return changes;
}

function bboxChanges(before: BboxSchema, after: BboxSchema, usage: SchemaUsage): SchemaChange[] {
  const changes = [
    ...fieldChange('imageField', before.imageField, after.imageField, usage),
    ...nameChanges(
      { field: 'labels', one: 'box label', many: 'box labels' },
      before.labels,
      after.labels,
      usage,
    ),
  ];
  if (before.minBoxSize !== after.minBoxSize) {
    changes.push(
      safe('minBoxSize', `changed minBoxSize from ${before.minBoxSize} to ${after.minBoxSize}`),
    );
  }
  changes.push(...attributeChanges('attributes', before, after, after.labels, usage));
  return changes;
}

const attributeType: Record<Attribute['type'], string> = {
  yes_no: 'yes or no',
  single_choice: 'one of several',
  short_text: 'a short text',
};

/**
 * What is asked about the boxes or entities of the labels both schemas have.
 * A value that is stored has to keep its attribute, its type and its choice.
 * An attribute that has to be answered has to be answered already on every
 * finished answer with such an object. A label that is new brings its own
 * list, and one that went is refused as a label while it is used.
 */
function attributeChanges(
  field: string,
  before: NerSchema | BboxSchema,
  after: NerSchema | BboxSchema,
  labels: string[],
  usage: SchemaUsage,
): SchemaChange[] {
  const kept = before.kind === 'ner' ? before.entities.map((e) => e.name) : before.labels;
  return labels
    .filter((label) => kept.includes(label))
    .flatMap((label) =>
      attributeListChanges(
        field,
        label,
        attributesOf(before, label),
        attributesOf(after, label),
        usage,
      ),
    );
}

function attributeListChanges(
  field: string,
  label: string,
  before: Attribute[],
  after: Attribute[],
  usage: SchemaUsage,
): SchemaChange[] {
  const changes: SchemaChange[] = [];
  const nameOf = (a: Attribute) => `the attribute ${quoted(a.label)} of ${quoted(label)}`;
  const usesOf = (key: string, value?: string) =>
    usage.attributes.get(attributeUse(label, key, value)) ?? {};
  const unlessUsed = (summary: string, where: AnswerCounts, refused: string) => {
    const used = total(where);
    if (used === 0) return safe(field, summary);
    const why = `${refused} while ${answers(used)} ${used === 1 ? 'uses' : 'use'} it (${places(where)})${keptHistory(where)}`;
    return breaking(field, summary, why, used);
  };
  /** Nobody can be asked again what they said about a box that is handed in. */
  const nowRequired = (a: Attribute, summary: string, open: AnswerCounts) => {
    const without = Object.fromEntries(
      FULL_SOURCES.flatMap((source) => (open[source] ? [[source, open[source]]] : [])),
    ) as AnswerCounts;
    const missing = total(without);
    if (missing === 0) return safe(field, summary);
    const why = `${nameOf(a)} cannot be required while ${answers(missing)} ${missing === 1 ? 'has' : 'have'} a ${quoted(label)} without it (${places(without)}); it can be optional`;
    return breaking(field, summary, why, missing);
  };

  for (const old of before) {
    if (after.some((a) => a.key === old.key)) continue;
    changes.push(
      unlessUsed(`removed ${nameOf(old)}`, usesOf(old.key), `${nameOf(old)} cannot be removed`),
    );
  }
  for (const now of after) {
    const old = before.find((a) => a.key === now.key);
    if (!old) {
      const summary = `added ${nameOf(now)}`;
      changes.push(
        now.required
          ? nowRequired(now, `${summary}, required`, usage.names.get(label) ?? {})
          : safe(field, summary),
      );
      continue;
    }
    if (old.label !== now.label) {
      changes.push(safe(field, `renamed ${nameOf(old)} to ${quoted(now.label)}`));
    }
    if (old.type !== now.type) {
      changes.push(
        unlessUsed(
          `changed ${nameOf(now)} from ${attributeType[old.type]} to ${attributeType[now.type]}`,
          usesOf(old.key),
          `the type of ${nameOf(now)} cannot change`,
        ),
      );
    } else if (old.type === 'single_choice' && now.type === 'single_choice') {
      for (const choice of old.choices) {
        if (now.choices.includes(choice)) continue;
        changes.push(
          unlessUsed(
            `removed the choice ${quoted(choice)} of ${nameOf(now)}`,
            usesOf(old.key, choice),
            `the choice ${quoted(choice)} of ${nameOf(now)} cannot be removed or renamed`,
          ),
        );
      }
      for (const choice of now.choices) {
        if (old.choices.includes(choice)) continue;
        changes.push(safe(field, `added the choice ${quoted(choice)} to ${nameOf(now)}`));
      }
      if (reordered(old.choices, now.choices)) {
        changes.push(safe(field, `reordered the choices of ${nameOf(now)}`));
      }
    }
    if (!old.required && now.required) {
      const open = usage.attributeGaps.get(attributeUse(label, old.key)) ?? {};
      changes.push(nowRequired(now, `made ${nameOf(now)} required`, open));
    }
    if (old.required && !now.required) changes.push(safe(field, `made ${nameOf(now)} optional`));
  }
  const keys = (list: Attribute[]) => list.map((a) => a.key);
  if (reordered(keys(before), keys(after))) {
    changes.push(safe(field, `reordered the attributes of ${quoted(label)}`));
  }
  return changes;
}

/**
 * Answers that a person gave in full. Gold answers, their history and the
 * consensus may leave questions open, so a new required question is no
 * trouble for them.
 */
const FULL_SOURCES: readonly AnswerSource[] = [
  'submission',
  'correction',
  'dispute',
  'qualification',
];

const quoted = (text: string) => `“${text}”`;

/** What has to hold for each input to be asked: its section's condition and its own. */
function inputConditions(schema: FormSchema): Map<string, FormCondition[]> {
  const conditions = new Map<string, FormCondition[]>();
  let section: FormCondition | undefined;
  for (const component of schema.components) {
    if (component.type === 'section') section = component.showWhen;
    else if (isInput(component)) {
      conditions.set(
        component.id,
        [section, component.showWhen].filter((c) => c !== undefined),
      );
    }
  }
  return conditions;
}

/** The change of one question that both schemas have, with the same type (or both free text). */
function questionChanges(
  old: FormInput,
  now: FormInput,
  conditions: { before: FormCondition[]; after: FormCondition[] },
  usage: SchemaUsage,
): SchemaChange[] {
  const field = 'components';
  const name = quoted(now.label);
  const changes: SchemaChange[] = [];
  const have = usage.inputs.get(old.id) ?? {};
  const used = total(have);

  if ('choices' in old && 'choices' in now) {
    const values = (input: { choices: Array<{ value: string }> }) =>
      input.choices.map((c) => c.value);
    const [before, after] = [values(old), values(now)];
    for (const { value, label } of old.choices) {
      if (after.includes(value)) continue;
      const where = usage.options.get(optionKey(old.id, value)) ?? {};
      const summary = `removed the choice ${quoted(label)} of ${name}`;
      const n = total(where);
      changes.push(
        n === 0
          ? safe(field, summary)
          : breaking(
              field,
              summary,
              `the choice ${quoted(value)} of ${name} cannot be removed or renamed while ${answers(n)} ${n === 1 ? 'uses' : 'use'} it (${places(where)})${keptHistory(where)}`,
              n,
            ),
      );
    }
    for (const { value, label } of now.choices) {
      const earlier = old.choices.find((c) => c.value === value);
      if (!earlier) changes.push(safe(field, `added the choice ${quoted(label)} to ${name}`));
      else if (earlier.label !== label) {
        changes.push(
          safe(
            field,
            `reworded the choice ${quoted(earlier.label)} of ${name} to ${quoted(label)}`,
          ),
        );
      }
    }
    if (reordered(before, after)) changes.push(safe(field, `reordered the choices of ${name}`));
  }

  if (old.type === 'rating' && now.type === 'rating' && old.max !== now.max) {
    const summary = `changed the highest rating of ${name} from ${old.max} to ${now.max}`;
    const above: AnswerCounts = {};
    for (let rating = now.max + 1; rating <= old.max; rating++) {
      const where = usage.options.get(optionKey(old.id, rating)) ?? {};
      for (const source of ANSWER_SOURCES) {
        if (where[source]) above[source] = (above[source] ?? 0) + where[source];
      }
    }
    const n = total(above);
    changes.push(
      n === 0
        ? safe(field, summary)
        : breaking(
            field,
            summary,
            `the highest rating of ${name} cannot go down to ${now.max} while ${answers(n)} ${n === 1 ? 'is' : 'are'} above it (${places(above)})${keptHistory(above)}`,
            n,
          ),
    );
  }

  const holds = (list: FormCondition[], c: FormCondition) => list.some((o) => sameAnswer(o, c));
  // fewer conditions keep every stored value on the page; other ones may hide some
  const loosened = conditions.after.every((c) => holds(conditions.before, c));
  const moved = !loosened || conditions.after.length !== conditions.before.length;
  if (moved) {
    const summary = `changed when ${name} is asked`;
    changes.push(
      loosened || used === 0
        ? safe(field, summary)
        : breaking(
            field,
            summary,
            `when ${name} is asked cannot change while ${answers(used)} ${used === 1 ? 'has' : 'have'} a value for it (${places(have)})${keptHistory(have)}`,
            used,
          ),
    );
  }
  if (now.required && (!old.required || moved)) {
    const summary = old.required
      ? `asks the required question ${name} in other cases`
      : `made ${name} required`;
    changes.push(...requiredChange(now, conditions.after.length > 0, summary, have, usage, moved));
  }
  if (old.required && !now.required) changes.push(safe(field, `made ${name} optional`));
  if (old.type !== now.type) {
    changes.push(safe(field, `changed ${name} from ${typeName(old)} to ${typeName(now)}`));
  }

  const handled = new Set(['id', 'type', 'required', 'choices', 'showWhen']);
  if (now.type === 'rating') handled.add('max');
  const [a, b] = [old, now] as Array<Record<string, unknown>>;
  const rest = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
    (key) => !handled.has(key) && a[key] !== b[key],
  );
  if (rest.length) changes.push(safe(field, `changed the ${rest.join(', ')} of ${name}`));
  return changes;
}

const typeName = (component: FormComponent) => component.type.replace('_', ' ');

/**
 * A question that is required now. Stored answers without a value for it
 * are a problem when it is always asked. When it is only asked in some
 * cases, an answer without it may be right, and the counts cannot tell which.
 */
function requiredChange(
  input: FormInput,
  conditional: boolean,
  summary: string,
  have: AnswerCounts,
  usage: SchemaUsage,
  quiet = false,
): SchemaChange[] {
  const field = 'components';
  const without: AnswerCounts = {};
  for (const source of FULL_SOURCES) {
    const n = (usage.answers[source] ?? 0) - (have[source] ?? 0);
    if (n > 0) without[source] = n;
  }
  const missing = total(without);
  if (missing === 0) return quiet ? [] : [safe(field, summary)];
  const lack = `${answers(missing)} ${missing === 1 ? 'has' : 'have'} no value for it (${places(without)})`;
  if (!conditional) {
    return [
      breaking(
        field,
        summary,
        `the question ${quoted(input.label)} cannot be required while ${lack}; it can be optional`,
        missing,
      ),
    ];
  }
  return [
    {
      field,
      impact: 'warning',
      summary,
      reason: `${lack}, and those that should have one stay as they are`,
      affected: missing,
    },
  ];
}

/**
 * The fields of the row a form shows. Tasks were only checked for the fields
 * the form had when they were imported, and only a field that was shown as a
 * picture had its address checked.
 */
function shownFieldChanges(
  before: FormSchema,
  now: Extract<FormComponent, { type: 'field' }>,
  usage: SchemaUsage,
): SchemaChange[] {
  const field = 'components';
  const old = before.components.find((c) => c.id === now.id);
  const was = old?.type === 'field' ? old : null;
  const summary = !was
    ? `added the field ${quoted(now.field)}`
    : was.field !== now.field
      ? `changed the field ${quoted(was.field)} to ${quoted(now.field)}`
      : was.format !== now.format
        ? `shows the field ${quoted(now.field)} as ${now.format} instead of ${was.format}`
        : null;
  const changes: SchemaChange[] = [];
  if (summary) {
    const known = formFields(before).filter((c) => c.field === now.field);
    const imported = usage.tasks === 1 ? '1 task was' : `${usage.tasks} tasks were`;
    if (usage.tasks > 0 && now.format === 'image' && !known.some((c) => c.format === 'image')) {
      changes.push(
        breaking(
          field,
          summary,
          `${quoted(now.field)} cannot be shown as a picture after ${imported} imported without checking the address in it`,
          usage.tasks,
        ),
      );
    } else if (usage.tasks > 0 && known.length === 0 && was) {
      changes.push(
        breaking(
          field,
          summary,
          `the field ${quoted(was.field)} cannot change to ${quoted(now.field)} after ${imported} imported without it`,
          usage.tasks,
        ),
      );
    } else if (usage.tasks > 0 && known.length === 0) {
      changes.push({
        field,
        impact: 'warning',
        summary,
        reason: `${imported} imported before the form showed ${quoted(now.field)}; a task without it says so on its page`,
        affected: usage.tasks,
      });
    } else changes.push(safe(field, summary));
  }
  if (was && was.label !== now.label) {
    changes.push(safe(field, `changed the label of the field ${quoted(now.field)}`));
  }
  if (was && !sameAnswer(was.showWhen, now.showWhen)) {
    changes.push(safe(field, `changed when the field ${quoted(now.field)} is shown`));
  }
  return changes;
}

/**
 * Custom forms. Components are told apart by their id, so a new id is a
 * removal plus an addition. Every change says which component it is about.
 */
function formChanges(before: FormSchema, after: FormSchema, usage: SchemaUsage): SchemaChange[] {
  const field = 'components';
  const changes: SchemaChange[] = [];
  const about = (id: string, list: SchemaChange[]) =>
    changes.push(...list.map((change) => ({ ...change, component: id })));
  const conditions = { before: inputConditions(before), after: inputConditions(after) };
  const isText = (c: FormComponent) => isInput(c) && isFreeText(c);
  /** the same question before and after: a value of one is a value of the other */
  const keeps = (old: FormComponent, now: FormComponent) =>
    old.type === now.type || (isText(old) && isText(now));

  for (const old of before.components) {
    const now = after.components.find((c) => c.id === old.id);
    if (now && keeps(old, now)) continue;
    if (!isInput(old)) {
      if (!now) about(old.id, [safe(field, `removed the ${typeName(old)} ${quoted(old.id)}`)]);
      continue;
    }
    const where = usage.inputs.get(old.id) ?? {};
    const used = total(where);
    const summary = now
      ? `changed ${quoted(old.label)} from ${typeName(old)} to ${typeName(now)}`
      : `removed the question ${quoted(old.label)}`;
    about(old.id, [
      used === 0
        ? safe(field, summary)
        : breaking(
            field,
            summary,
            `the question ${quoted(old.label)} cannot ${now ? 'become another type' : 'be removed, or get another id,'} while ${answers(used)} ${used === 1 ? 'has' : 'have'} a value for it (${places(where)})${keptHistory(where)}`,
            used,
          ),
    ]);
  }

  for (const now of after.components) {
    const old = before.components.find((c) => c.id === now.id);
    if (now.type === 'field') {
      about(now.id, shownFieldChanges(before, now, usage));
    } else if (isInput(now)) {
      const asked = conditions.after.get(now.id) ?? [];
      if (old && isInput(old) && keeps(old, now)) {
        const was = conditions.before.get(now.id) ?? [];
        about(now.id, questionChanges(old, now, { before: was, after: asked }, usage));
        continue;
      }
      const summary = `added the ${now.required ? 'required' : 'optional'} question ${quoted(now.label)}`;
      about(
        now.id,
        now.required
          ? requiredChange(now, asked.length > 0, summary, {}, usage)
          : [safe(field, summary)],
      );
    } else if (!old || old.type !== now.type) {
      about(now.id, [safe(field, `added the ${typeName(now)} ${quoted(now.id)}`)]);
    } else if (!sameAnswer(old, now)) {
      about(now.id, [safe(field, `changed the ${typeName(now)} ${quoted(now.id)}`)]);
    }
  }
  const ids = (schema: FormSchema) => schema.components.map((c) => c.id);
  if (reordered(ids(before), ids(after))) changes.push(safe(field, 'reordered the form'));
  if (before.mainInput !== after.mainInput) {
    const say = (id: string | undefined) => (id === undefined ? 'none' : quoted(id));
    changes.push(
      safe(
        'mainInput',
        `changed the main question from ${say(before.mainInput)} to ${say(after.mainInput)}`,
      ),
    );
  }
  return changes;
}

/** Stored answers in which something is above the new top of a scale. */
function above(input: string, from: number, to: number, usage: SchemaUsage): AnswerCounts {
  const counts: AnswerCounts = {};
  for (let value = from + 1; value <= to; value++) {
    const where = usage.options.get(optionKey(input, value)) ?? {};
    for (const source of ANSWER_SOURCES) {
      // an answer with a 6 and a 7 is one answer, but which ones hold both is not known
      if (where[source]) counts[source] = Math.max(counts[source] ?? 0, where[source]);
    }
  }
  return counts;
}

/**
 * Conversations. A rating that is added is missing from every answer that is
 * already stored, and so is the turn where it went wrong; tags and rewrites
 * can be left out of an answer, so those can come at any time.
 */
function conversationChanges(
  before: ConversationSchema,
  after: ConversationSchema,
  usage: SchemaUsage,
): SchemaChange[] {
  const changes = fieldChange('turnsField', before.turnsField, after.turnsField, usage);
  const warning = (field: string, summary: string, reason: string, affected: number) =>
    ({ field, impact: 'warning', summary, reason, affected }) as const;
  /** a part every full answer has to have */
  const newPart = (field: string, part: string, what: string, summary: string) => {
    const have = usage.inputs.get(part) ?? {};
    const without: AnswerCounts = {};
    for (const source of FULL_SOURCES) {
      const n = (usage.answers[source] ?? 0) - (have[source] ?? 0);
      if (n > 0) without[source] = n;
    }
    const missing = total(without);
    return missing === 0
      ? safe(field, summary)
      : breaking(
          field,
          summary,
          `${what} cannot be added while ${answers(missing)} ${missing === 1 ? 'has' : 'have'} nothing for it (${places(without)})`,
          missing,
        );
  };
  /** a part that is gone: what was said stays in the answers, and nothing reads it */
  const oldPart = (field: string, part: string, what: string, summary: string) => {
    const kept = total(usage.inputs.get(part) ?? {});
    return kept === 0
      ? safe(field, summary)
      : warning(
          field,
          summary,
          `removing ${what} leaves it on ${answers(kept)}; the CSV export and new consensus answers leave it out`,
          kept,
        );
  };

  for (const [field, part, of] of [
    ['dimensions', 'turn', 'rating of a turn'],
    ['overall', 'overall', 'rating of the whole'],
  ] as const) {
    const [was, now] = [before[field], after[field]];
    for (const { key } of was.filter((d) => !now.some((n) => n.key === d.key))) {
      const what = `the ${of} “${key}”`;
      changes.push(oldPart(field, `${part}:${key}`, what, `removed ${what}`));
    }
    for (const dimension of now) {
      const old = was.find((d) => d.key === dimension.key);
      const what = `the ${of} “${dimension.key}”`;
      if (!old) changes.push(newPart(field, `${part}:${dimension.key}`, what, `added ${what}`));
      else if (old.label !== dimension.label || old.description !== dimension.description) {
        changes.push(safe(field, `reworded ${what}`));
      }
    }
    const keys = (list: typeof was) => list.map((d) => d.key);
    if (reordered(keys(was), keys(now))) {
      changes.push(
        safe(
          field,
          field === 'overall'
            ? 'reordered the ratings of the whole'
            : 'reordered the ratings of a turn',
        ),
      );
    }
  }

  if (before.scale !== after.scale) {
    const summary = `changed the highest rating from ${before.scale} to ${after.scale}`;
    const over = above('rating', after.scale, before.scale, usage);
    const n = total(over);
    const rated = [...usage.inputs].filter(([name]) => /^(turn|overall):/.test(name));
    const most = Math.max(0, ...rated.map(([, counts]) => total(counts)));
    if (n > 0) {
      changes.push(
        breaking(
          'scale',
          summary,
          `the highest rating cannot go down to ${after.scale} while ${n === 1 ? 'at least 1 stored answer has' : `at least ${n} stored answers have`} a higher one (${places(over)})${keptHistory(over)}`,
          n,
        ),
      );
    } else if (most > 0) {
      changes.push(
        warning(
          'scale',
          summary,
          `${answers(most)} ${most === 1 ? 'was' : 'were'} given with ${before.scale} as the highest rating, and ${most === 1 ? 'stays as it is' : 'stay as they are'}`,
          most,
        ),
      );
    } else changes.push(safe('scale', summary));
  }

  changes.push(
    ...nameChanges({ field: 'tags', one: 'tag', many: 'tags' }, before.tags, after.tags, usage),
  );

  if (!before.markWrongTurn && after.markWrongTurn) {
    changes.push(
      newPart(
        'markWrongTurn',
        'wrongTurn',
        'the question where it went wrong',
        'turned on “markWrongTurn”',
      ),
    );
  }
  if (before.markWrongTurn && !after.markWrongTurn) {
    changes.push(
      oldPart(
        'markWrongTurn',
        'wrongTurn',
        'the question where it went wrong',
        'turned off “markWrongTurn”',
      ),
    );
  }
  if (!before.rewrite && after.rewrite) changes.push(safe('rewrite', 'turned on “rewrite”'));
  if (before.rewrite && !after.rewrite) {
    changes.push(oldPart('rewrite', 'rewrite', 'the rewrites', 'turned off “rewrite”'));
  }
  return changes;
}

/**
 * Lists what an edit changes in a task schema. Every difference between the
 * two schemas gives at least one change, so an empty list means they are the
 * same. Without `usage` the project is taken to be empty and nothing breaks,
 * which is what the activity page wants when it only describes an old edit.
 */
export function diffSchema(
  before: TaskSchema,
  after: TaskSchema,
  usage: SchemaUsage = NO_USAGE,
): SchemaChange[] {
  // every other property means something else in another kind
  if (before.kind !== after.kind) return [kindChange(before, after, usage)];
  switch (before.kind) {
    case 'text_classification':
    case 'image_classification':
      return classificationChanges(before, after as ClassificationSchema, usage);
    case 'ner':
      return nerChanges(before, after as NerSchema, usage);
    case 'pairwise':
      return pairwiseChanges(before, after as PairwiseSchema, usage);
    case 'ranking':
      return rankingChanges(before, after as RankingSchema, usage);
    case 'bbox':
      return bboxChanges(before, after as BboxSchema, usage);
    case 'form':
      return formChanges(before, after as FormSchema, usage);
    case 'conversation':
      return conversationChanges(before, after as ConversationSchema, usage);
  }
}

export function breakingChanges(changes: SchemaChange[]): SchemaChange[] {
  return changes.filter((change) => change.impact === 'breaking');
}

/** The error for a refused save: what breaks, how much work it touches and the way out. */
export function refusalMessage(breaking: SchemaChange[]): string {
  const reasons = breaking.map((change) => change.reason).join('; ');
  return `Not saved. This would break work that already exists: ${reasons}. ${REDESIGN_HINT}`;
}

/**
 * Words the `[before, after]` pair an activity entry keeps under
 * `detail.changes.schema`. Returns nothing when the pair cannot be read.
 */
export function describeSchemaChange(pair: unknown): string[] {
  if (!Array.isArray(pair) || pair.length !== 2) return [];
  const before = parseTaskSchema(pair[0]);
  const after = parseTaskSchema(pair[1]);
  if (!before.ok || !after.ok) return [];
  return diffSchema(before.schema, after.schema).map((change) => change.summary);
}
