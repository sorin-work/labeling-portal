import { parseCsv, unguardFormula } from '../csv';
import { EXPORT_COLUMNS, jsonShapeProblem } from '../import';

import {
  isObject,
  type FoundRow,
  type MoveProblem,
  type ReadOptions,
  type ReadResult,
  treeOf,
} from './common';
import { findLabel, labelTree, PATH_SEPARATOR, type LabelNode } from '../label-tree';

/**
 * This app's own JSON Lines or CSV export, from another installation or
 * another project. The ordinary import takes its answers as gold; here they
 * can come back as what they were, finished work. The file does not say how
 * the project was set up, so it always goes into a project that is there.
 */

export function isPortalLine(value: unknown): value is Record<string, unknown> {
  return (
    isObject(value) &&
    typeof value.task_id === 'string' &&
    isObject(value.data) &&
    Array.isArray(value.annotations) &&
    'consensus' in value
  );
}

export function isPortalCsv(text: string): boolean {
  const { header } = parseCsv(text.slice(0, 20_000));
  return EXPORT_COLUMNS.every((name) => header.includes(name));
}

type Task = {
  line: number;
  externalId: unknown;
  data: unknown;
  status: unknown;
  consensus: unknown;
  /** the accepted answers */
  answers: unknown[];
};

/** The one answer of a task as the label formats take it, or null while it has none. */
function resultOf(task: Task): unknown {
  if (task.status !== 'complete') return null;
  return task.consensus ?? (task.answers.length === 1 ? task.answers[0] : null);
}

/**
 * An answer with the ids this project has for its labels. An export has the
 * path of each label of a tree beside its id, so a tree that was built again
 * by hand, with other ids, is no reason to lose the work.
 */
function withOwnIds(answer: unknown, tree: LabelNode[]): unknown {
  if (!isObject(answer) || !Array.isArray(answer.labels)) return answer;
  const { labels, paths } = answer;
  const { byId } = labelTree(tree);
  const pathOf = (i: number) => {
    const path: unknown = Array.isArray(paths) ? paths[i] : null;
    return Array.isArray(path) ? path.join(PATH_SEPARATOR) : null;
  };
  return {
    labels: labels.map((label: unknown, i) => {
      if (typeof label !== 'string' || byId.has(label)) return label;
      const found = findLabel(tree, pathOf(i) ?? label);
      return found.ok ? found.id : label;
    }),
  };
}

function fromJsonLines(text: string, problems: MoveProblem[]): Task[] {
  const tasks: Task[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    if (raw.trim() === '') return;
    const line = index + 1;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
    if (!isPortalLine(value)) {
      problems.push({ line, loss: 'left_out', message: 'It is not a task of an export' });
      return;
    }
    tasks.push({
      line,
      externalId: value.external_id,
      data: value.data,
      status: value.status,
      consensus: value.consensus,
      answers: (value.annotations as unknown[]).map((one) => (isObject(one) ? one.answer : null)),
    });
  });
  return tasks;
}

function fromCsv(text: string, problems: MoveProblem[]): Task[] {
  const { header, rows } = parseCsv(text);
  const tasks = new Map<string, Task>();
  const json = (cell: string): unknown => {
    try {
      return JSON.parse(cell);
    } catch {
      return null;
    }
  };
  for (const { line, values } of rows) {
    const cell = (name: string) => values[header.indexOf(name)] ?? '';
    const id = cell('task_id');
    let task = tasks.get(id);
    if (!task) {
      const data = json(cell('data'));
      if (values.length !== header.length || !isObject(data)) {
        problems.push({ line, loss: 'left_out', message: 'It is not a row of an export' });
        continue;
      }
      task = {
        line,
        externalId: unguardFormula(cell('external_id')) || null,
        data,
        // older exports have no such column, and only finished work in them
        status: header.includes('task_status') ? cell('task_status') : 'complete',
        consensus: null,
        answers: [],
      };
      tasks.set(id, task);
    }
    const answer = json(cell('answer'));
    if (cell('annotator') === 'consensus') task.consensus = answer;
    else task.answers.push(answer);
  }
  return [...tasks.values()];
}

export function readPortal(
  text: string,
  kind: 'jsonl' | 'csv',
  options: ReadOptions = {},
): ReadResult {
  if (!options.target) {
    return {
      ok: false,
      error:
        'This is an export of Labeling Portal. It does not say how its project was set up, so choose a project it fits. The settings of a project can be taken along as a template.',
    };
  }
  const problems: MoveProblem[] = [];
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const tasks = kind === 'csv' ? fromCsv(body, problems) : fromJsonLines(body, problems);
  const tree = treeOf(options.target);
  const rows: FoundRow[] = [];
  for (const task of tasks) {
    const wrong = jsonShapeProblem(task.data) ?? jsonShapeProblem(task.consensus);
    if (wrong) {
      problems.push({ line: task.line, loss: 'left_out', message: wrong });
      continue;
    }
    const result = resultOf(task);
    rows.push({
      line: task.line,
      externalId: task.externalId == null ? null : String(task.externalId),
      data: task.data as Record<string, unknown>,
      answers: result === null ? [] : [tree ? withOwnIds(result, tree) : result],
    });
  }
  return {
    ok: true,
    found: {
      tool: 'labeling_portal',
      unit: 'line',
      ours: true,
      schema: options.target,
      rows,
      problems,
      notes: [],
    },
  };
}
