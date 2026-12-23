import { toCsvLine, type CsvCell } from './csv';
import {
  answerCells,
  answerColumns,
  exportFormatsFor,
  finalLabel,
  withSpanText,
  type ExportContext,
  type ExportFormat,
  type ExportTask,
} from './export';
import type { SchemaKind, TaskSchema } from './task-schema';

/**
 * The files clients download. JSON Lines and CSV have writers of their own:
 * those of the managers say how long each answer took, when it was handed in,
 * how a reviewer scored it and what a model suggested, and a column added
 * there must not turn up here. The other formats hold labels and nothing else,
 * so they are the same.
 */

/** A finished task for a client; whoever answered goes by "Annotator 1". */
export type ClientExportTask = Pick<
  ExportTask,
  'id' | 'externalId' | 'batch' | 'data' | 'consensus'
> & { answers: Array<{ by: string; answer: ExportTask['annotations'][number]['answer'] }> };

/** One line of JSON Lines, without the line ending. */
export function clientJsonlLine(schema: TaskSchema, task: ClientExportTask): string {
  return JSON.stringify({
    task_id: task.id,
    external_id: task.externalId,
    batch: task.batch,
    data: task.data,
    result: withSpanText(schema, task.data, resultOf(task)),
    answers: task.answers.map((a) => ({
      annotator: a.by,
      answer: withSpanText(schema, task.data, a.answer),
    })),
  });
}

/** What stands for the task, or null when its answers have nothing in common. */
export function resultOf(task: ClientExportTask) {
  return finalLabel(asExportTask(task));
}

export function clientCsvHeader(schema: TaskSchema): string[] {
  return ['task_id', 'external_id', 'batch', ...answerColumns(schema), 'result', 'data'];
}

/** One row per task. The columns in the middle are for reading, `result` is all of it as JSON. */
export function clientCsvRow(schema: TaskSchema, task: ClientExportTask): CsvCell[] {
  const result = resultOf(task);
  return [
    task.id,
    task.externalId,
    task.batch,
    ...answerCells(schema, task.data, result),
    result ? JSON.stringify(result) : '',
    JSON.stringify(task.data),
  ];
}

/** For the writers of the label formats, with nothing in it that is not the client's to know. */
function asExportTask(task: ClientExportTask): ExportTask {
  return {
    id: task.id,
    externalId: task.externalId,
    batch: task.batch,
    data: task.data,
    status: 'COMPLETE',
    consensus: task.consensus,
    agreement: null,
    annotations: task.answers.map((a) => ({
      annotator: a.by,
      answer: a.answer,
      reviewStatus: null,
      qaScore: null,
      activeSeconds: 0,
      submittedAt: null,
    })),
  };
}

type Tasks = AsyncIterable<ClientExportTask>;

async function* asExportTasks(tasks: Tasks) {
  for await (const task of tasks) yield asExportTask(task);
}

async function* writeJsonl({ schema }: ExportContext, tasks: Tasks) {
  for await (const task of tasks) yield `${clientJsonlLine(schema, task)}\n`;
}

async function* writeCsv({ schema }: ExportContext, tasks: Tasks) {
  yield toCsvLine(clientCsvHeader(schema));
  for await (const task of tasks) yield toCsvLine(clientCsvRow(schema, task));
}

export type ClientExportFormat = Pick<
  ExportFormat,
  'name' | 'label' | 'hint' | 'contentType' | 'extension' | 'archive'
> & {
  write: (context: ExportContext, tasks: Tasks) => AsyncIterable<string | Uint8Array>;
};

/**
 * The formats a client can download. A format that names people or says when
 * something was done (`needs: 'annotations'`) is left out until it has a
 * writer here.
 */
export function clientFormatsFor(project: SchemaKind | TaskSchema): ClientExportFormat[] {
  return exportFormatsFor(project).flatMap((format): ClientExportFormat[] => {
    if (format.name === 'jsonl') {
      return [
        {
          ...format,
          hint: 'One finished task per line, with its result and the answers it was made from.',
          write: writeJsonl,
        },
      ];
    }
    if (format.name === 'csv') {
      return [{ ...format, hint: 'One row per finished task, with its result.', write: writeCsv }];
    }
    if (format.needs !== 'labels') return [];
    return [{ ...format, write: (context, tasks) => format.write(context, asExportTasks(tasks)) }];
  });
}
