import { describe, expect, it } from 'vitest';

import {
  exampleLine,
  MAX_RUN_BYTES,
  MAX_RUN_ROWS,
  readProblems,
  readRefused,
  readRunFile,
} from '~/domain/model-run-file';
import { parsePrediction } from '~/domain/prelabel';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';
import { sampleRows } from '~/domain/template';

const read = (text: string, name = 'answers.jsonl') =>
  readRunFile(new TextEncoder().encode(text), name);
const good = (text: string, name?: string) => {
  const file = read(text, name);
  if (!file.ok) throw new Error(file.error);
  return file;
};
const error = (text: string, name?: string) => {
  const file = read(text, name);
  return file.ok ? null : file.error;
};

describe('readRunFile', () => {
  it('reads JSON Lines, a JSON array, CSV and TSV alike', () => {
    const want = [
      { ref: { by: 'external', id: 'a-1' }, answer: 'positive' },
      { ref: { by: 'external', id: 'a-2' }, answer: 'negative' },
    ];
    const files: Array<[string, string]> = [
      [
        '{"id":"a-1","prediction":"positive"}\n\n{"id":"a-2","_prediction":"negative"}\n',
        'a.jsonl',
      ],
      ['[{"external_id":"a-1","prediction":"positive"},{"_id":"a-2","prediction":"negative"}]', ''],
      ['external_id,prediction\na-1,positive\na-2,negative\n', 'a.csv'],
      ['id;prediction\r\na-1;positive\r\na-2;negative', 'a.csv'],
      ['\uFEFFid\tprediction\na-1\tpositive\na-2\tnegative', 'a.tsv'],
    ];
    for (const [text, name] of files) {
      const { lines, problems } = good(text, name);
      expect(lines.map(({ ref, answer }) => ({ ref, answer }))).toEqual(want);
      expect(problems).toEqual([]);
    }
  });

  it('knows the id of a task from what the import called it', () => {
    const { lines } = good(
      '{"task_id":"t9","external_id":"x","prediction":"a"}\n{"id":17,"prediction":"a"}',
    );
    expect(lines.map((line) => line.ref)).toEqual([
      { by: 'task', id: 't9' },
      { by: 'external', id: '17' },
    ]);
  });

  it('takes the lines that are fine and says what is wrong with the others', () => {
    const { lines, problems } = good(
      [
        '{"id":"1","prediction":"a"}',
        '{"id":"2","prediction":""}',
        '{"prediction":"a"}',
        'not json',
        '[1]',
        '{"id":{"a":1},"prediction":"a"}',
      ].join('\n'),
    );
    expect(lines).toHaveLength(1);
    expect(problems.map(({ line, kind }) => [line, kind])).toEqual([
      [2, 'no_answer'],
      [3, 'no_id'],
      [4, 'json'],
      [5, 'json'],
      [6, 'no_id'],
    ]);
  });

  it('refuses a file that is wrong as a whole', () => {
    expect(error('')).toMatch(/empty/);
    expect(error('a,b\n1,2\n', 'a.csv')).toMatch(/which task/);
    expect(error('id,label\n1,2\n', 'a.csv')).toMatch(/holds the answers/);
    expect(error('id,id,prediction\n1,2,3\n', 'a.csv')).toMatch(/twice/);
    expect(error('id,prediction\n1,"a\n', 'a.csv')).toMatch(/never closed/);
    expect(error('{\n"a":1\n}', 'a.json')).toMatch(/could be read/);
    expect(error('id,prediction\n', 'a.csv')).toMatch(/no answers/);
    expect(error('x\ny')).toMatch(/could be read/);
    const many = '{"id":"1","prediction":"a"}\n'.repeat(MAX_RUN_ROWS + 1);
    expect(error(many)).toMatch(/50,000/);
    const large = readRunFile(new Uint8Array(MAX_RUN_BYTES + 1).fill(97), 'a.csv');
    expect(large).toEqual({ ok: false, error: 'Files can be at most 20 MB.' });
  });

  it('reads an id back that our own CSV export guarded', () => {
    expect(good("external_id,prediction\n'-7,a\n", 'a.csv').lines[0].ref.id).toBe('-7');
  });
});

describe('what a run keeps of the lines it did not take', () => {
  it('is read back, without what is no such thing', () => {
    expect(readRefused({ unknown: 3, twice: 0, other: 2, invalid: 'x' })).toEqual({ unknown: 3 });
    expect(readRefused(null)).toEqual({});
    const problem = { line: 3, kind: 'unknown', detail: 'a' };
    expect(readProblems([problem, { line: 1 }, null])).toEqual([problem]);
  });
});

describe('the example', () => {
  it('is an answer that every kind takes', () => {
    for (const kind of Object.keys(SCHEMA_TEMPLATES) as Array<keyof typeof SCHEMA_TEMPLATES>) {
      const schema = SCHEMA_TEMPLATES[kind];
      const { lines } = good(exampleLine(schema));
      const row = sampleRows(schema).find((sample) => sample._gold !== undefined)!;
      expect(parsePrediction(schema, row, lines[0].answer), kind).toMatchObject({ ok: true });
    }
  });
});
