import { describe, expect, it } from 'vitest';

import {
  clientCsvHeader,
  clientCsvRow,
  clientFormatsFor,
  clientJsonlLine,
  resultOf,
  type ClientExportTask,
} from '~/domain/client-export';
import type { TaskSchema } from '~/domain/task-schema';

import { KIND_NAMES, KINDS } from '../dom/fixtures';

const ner: TaskSchema = {
  kind: 'ner',
  textField: 'text',
  entities: [{ name: 'PLACE', color: '#10b981' }],
};
const spans = { spans: [{ start: 0, end: 4, label: 'PLACE' }] };
const task = (more: Partial<ClientExportTask> = {}): ClientExportTask => ({
  id: 't1',
  externalId: 'e1',
  batch: 'May',
  data: { text: 'Rome, =1+1' },
  consensus: spans,
  answers: [
    { by: 'Annotator 1', answer: spans },
    { by: 'Annotator 2', answer: spans },
  ],
  ...more,
});
const context = { schema: ner, projectName: 'P', now: new Date('2026-12-01') };

async function written(name: string, tasks: ClientExportTask[]) {
  const format = clientFormatsFor('ner').find((f) => f.name === name)!;
  async function* all() {
    for (const t of tasks) yield await Promise.resolve(t);
  }
  let text = '';
  for await (const piece of format.write(context, all())) text += String(piece);
  return text;
}

describe('the files clients download', () => {
  it('hold the result and the answers under stand-ins, and nothing about how the work went', () => {
    expect(JSON.parse(clientJsonlLine(ner, task()))).toEqual({
      task_id: 't1',
      external_id: 'e1',
      batch: 'May',
      data: { text: 'Rome, =1+1' },
      result: { spans: [{ start: 0, end: 4, label: 'PLACE', text: 'Rome' }] },
      answers: [1, 2].map((n) => ({
        annotator: `Annotator ${n}`,
        answer: { spans: [{ start: 0, end: 4, label: 'PLACE', text: 'Rome' }] },
      })),
    });
  });

  it('take the only answer as the result, and say when several have none', () => {
    const one = task({ consensus: null, answers: [{ by: 'Annotator 1', answer: spans }] });
    expect(resultOf(one)).toEqual(spans);
    expect(resultOf(task({ consensus: null }))).toBeNull();
    const row = clientCsvRow(ner, task({ consensus: null }));
    expect(row).toHaveLength(clientCsvHeader(ner).length);
    expect(row[4]).toBe('');
  });

  it('have one row per task in CSV', async () => {
    const text = await written('csv', [task(), task({ id: 't2' })]);
    expect(text.trim().split('\r\n')).toHaveLength(3);
    expect(text).not.toContain('Annotator');
  });

  it('come in the label formats too', async () => {
    expect(await written('conll', [task()])).toContain('Rome B-PLACE');
  });

  it('exist for every kind of project', () => {
    for (const kind of KIND_NAMES) {
      const { schema } = KINDS[kind];
      const names = clientFormatsFor(schema.kind).map((f) => f.name);
      expect(names.slice(0, 2)).toEqual(['jsonl', 'csv']);
      const header = clientCsvHeader(schema);
      expect(new Set(header).size).toBe(header.length);
    }
  });
});
