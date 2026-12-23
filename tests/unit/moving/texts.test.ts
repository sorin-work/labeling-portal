import { describe, expect, it } from 'vitest';

import { describeActivity } from '~/domain/activity';
import type { Answer } from '~/domain/answers';
import { toCsvExport, toJsonl, type ExportTask } from '~/domain/export';
import { spanText } from '~/domain/spans';
import { SCHEMA_TEMPLATES, type TaskSchema } from '~/domain/task-schema';

import { bytes, exported, fixture, found, prepared, refusal } from './helpers';

type Spans = { spans: Array<{ start: number; end: number; label: string }> };
const entities = (row: { data: Record<string, unknown>; result?: Answer }) =>
  (row.result as Spans).spans.map((span) => [span.label, spanText(String(row.data.text), span)]);

describe('CoNLL', () => {
  it('reads the 2003 style, with four columns and IOB1 tags', async () => {
    const from = await found(fixture('conll-2003.txt'), 'eng.testa');
    expect(from.tool).toBe('conll');
    expect(from.schema).toMatchObject({
      kind: 'ner',
      entities: [{ name: 'ORG' }, { name: 'PER' }],
    });
    const { rows } = prepared(from);
    expect(rows.map((row) => [row.line, row.data.text])).toEqual([
      [3, 'The Lund Post hired Mira Holm .'],
      [11, 'Rain fell .'],
    ]);
    expect(entities(rows[0])).toEqual([
      ['ORG', 'Lund Post'],
      ['PER', 'Mira Holm'],
    ]);
    expect(rows[1].result).toEqual({ spans: [] });
    expect(from.notes.join(' ')).toContain('1 document');
  });

  it('reads BIOES tags and remarks, and names a line without a tag', async () => {
    const from = await found(fixture('conll-bioes.txt'), 'x.txt');
    const { rows, problems } = prepared(from);
    expect(entities(rows[0])).toEqual([
      ['PER', 'Mira Holm'],
      ['PER', 'Jon'],
      ['LOC', 'Lund'],
    ]);
    // a word can be the sign that starts a remark
    expect(rows[1].data.text).toBe('# 1');
    expect(rows[2].result).toBeUndefined();
    expect(problems).toEqual([
      expect.objectContaining({ loss: 'no_answer', message: expect.stringContaining('Line 13') }),
    ]);
  });

  it('keeps two entities of one type apart where a new one begins', async () => {
    const from = await found(bytes('Ada B-PER\nBo B-PER\nCy I-PER\n'), 'x.conll');
    expect(entities(prepared(from).rows[0])).toEqual([
      ['PER', 'Ada'],
      ['PER', 'Bo Cy'],
    ]);
  });
});

describe('a data set of Hugging Face', () => {
  it('finds the columns and takes the names of the numbers', async () => {
    const bare = await found(fixture('hf-labels.jsonl'), 'train.jsonl');
    expect(bare).toMatchObject({
      tool: 'hugging_face',
      asks: ['names'],
      columns: { content: 'sentence', label: 'label' },
      schema: { kind: 'text_classification', textField: 'sentence', labels: ['1', '0'] },
    });
    const from = await found(fixture('hf-labels.jsonl'), 'train.jsonl', {
      labelNames: ['negative', 'positive'],
    });
    const { rows, open } = prepared(from);
    expect(rows.map((row) => row.result)).toEqual([
      { labels: ['positive'] },
      { labels: ['negative'] },
      // -1 stands for no label
      undefined,
    ]);
    expect(open).toBe(1);
    // an annotator must not see the label next to the text
    expect(rows[0].data).toEqual({ idx: 0, sentence: 'A warm and funny film.' });
    expect(rows[0].externalId).toBe('0');
  });

  it('reads words with a tag each', async () => {
    const file = fixture('hf-tokens.jsonl');
    expect(await refusal(file, 'x.jsonl')).toMatchObject({ asks: ['names'] });
    const from = await found(file, 'x.jsonl', { labelNames: ['O', 'B-PER', 'I-PER', 'B-LOC'] });
    const { rows, problems } = prepared(from);
    expect(entities(rows[0])).toEqual([
      ['PER', 'Mira Holm'],
      ['LOC', 'Lund'],
    ]);
    expect(problems).toEqual([expect.objectContaining({ line: 3, loss: 'no_answer' })]);
  });

  it('reads a CSV file, and other columns when they are chosen', async () => {
    const from = await found(fixture('hf.csv'), 'x.csv');
    expect(from.schema).toMatchObject({ textField: 'text', labels: ['praise', 'question'] });
    expect(prepared(from).rows[0].data).toEqual({ text: 'Great, thank you', source: 'mail' });
    const other = await found(fixture('hf.csv'), 'x.csv', { label: 'source' });
    expect(other.schema).toMatchObject({ labels: ['mail', 'chat'] });
  });

  it('says how to turn a Parquet file into one it reads', async () => {
    expect((await refusal(bytes('PAR1....'), 'x.parquet')).error).toContain('to_json');
  });

  it('refuses a table without a label and a file that is nothing', async () => {
    const plain = await refusal(bytes('a,b\n1,2\n'), 'x.csv');
    expect(plain.columns?.all).toEqual(['a', 'b']);
    expect((await refusal(bytes('[1, 2]'), 'x.json')).error).toContain('no file of');
    expect((await refusal(bytes('{"a": '), 'x.json')).error).toContain('no file of');
  });
});

const texts = ['Ada Berg met Bo in Oslo.', 'It rained.', '👍 Cy, again'];

function exportOf(schema: TaskSchema, answers: Array<Answer | null>): ExportTask[] {
  return answers.map((consensus, i) => ({
    id: `t${i}`,
    externalId: i === 0 ? '=1+1' : `e${i}`,
    batch: 'b',
    data: { text: texts[i], note: i },
    status: consensus ? 'COMPLETE' : 'OPEN',
    consensus,
    agreement: 1,
    annotations: [],
  }));
}

describe('export and import again', () => {
  const ner: TaskSchema = {
    kind: 'ner',
    textField: 'text',
    entities: [{ name: 'Person name' }, { name: 'PLACE' }],
  };
  const tasks = exportOf(ner, [
    {
      spans: [
        { start: 0, end: 8, label: 'Person name' },
        { start: 19, end: 23, label: 'PLACE' },
      ],
    },
    { spans: [] },
    { spans: [{ start: 3, end: 5, label: 'Person name' }] },
  ]);

  it('gives the same tags for CoNLL', async () => {
    const file = await exported('conll', ner, tasks);
    const from = await found(file, 'x.conll', { target: ner });
    const again = prepared(from, {}, ner).rows.map((row, i) => ({
      ...tasks[i],
      data: row.data,
      consensus: row.result!,
    }));
    expect(await exported('conll', ner, again)).toEqual(file);
    expect(again.map((one) => (one.consensus as Spans).spans.map((span) => span.label))).toEqual([
      ['Person name', 'PLACE'],
      [],
      ['Person name'],
    ]);
  });

  it('gives the same answers for this app’s JSON Lines and CSV', async () => {
    for (const [file, name] of [
      [toJsonl(ner, tasks), 'x.jsonl'],
      [toCsvExport(ner, tasks), 'x.csv'],
    ]) {
      const from = await found(bytes(file), name, { target: ner });
      expect(from.tool).toBe('labeling_portal');
      const { rows, problems } = prepared(from, {}, ner);
      expect(problems).toEqual([]);
      expect(rows.map((row) => row.result)).toEqual(tasks.map((task) => task.consensus));
      expect(rows.map((row) => row.externalId)).toEqual(['=1+1', 'e1', 'e2']);
      expect(rows.map((row) => row.data)).toEqual(tasks.map((task) => task.data));
    }
  });

  it('keeps merged scores and partly answered forms as they were', async () => {
    const { pairwise } = SCHEMA_TEMPLATES;
    const merged = {
      preference: 'A' as const,
      scores: {
        a: { helpfulness: 4.5, accuracy: 3.7, safety: 5 },
        b: { helpfulness: 2, accuracy: 3, safety: 5 },
      },
      rationale: '',
    };
    const task = {
      ...exportOf(pairwise, [merged])[0],
      data: { prompt: 'p', response_a: 'a', response_b: 'b' },
    };
    const from = await found(bytes(toJsonl(pairwise, [task])), 'x.jsonl', { target: pairwise });
    expect(prepared(from, {}, pairwise).rows[0].result).toEqual(merged);
  });

  it('needs a project, and takes only finished tasks', async () => {
    const file = bytes(toJsonl(ner, tasks));
    expect((await refusal(file, 'x.jsonl')).error).toContain('choose a project');
    const open = tasks.map((task) => ({ ...task, status: 'OPEN' }));
    const from = await found(bytes(toJsonl(ner, open)), 'x.jsonl', { target: ner });
    expect(prepared(from, {}, ner)).toMatchObject({ answered: 0, open: 3 });
  });
});

describe('the activity', () => {
  it('says where the tasks came from', () => {
    const imported = { name: 'B', tasks: 4, from: 'label_studio' };
    const finished = describeActivity('batch.imported', { ...imported, finished: 2 });
    expect(finished).toContain('“B” from Label Studio, 2 of them finished there');
    // suggestions and gold are no finished work
    expect(describeActivity('batch.imported', { ...imported, finished: 0 })).not.toContain(
      'finished',
    );
  });
});

describe('what the answers become', () => {
  const read = () => found(fixture('hf.csv'), 'x.csv');

  it('is a result, a suggestion or gold', async () => {
    const from = await read();
    const answer = { labels: ['praise'] };
    expect(prepared(from).rows[0].result).toEqual(answer);
    expect(prepared(from, { as: 'suggestion' }).rows[0].suggestion).toEqual(answer);
    expect(prepared(from, { as: 'gold' }).rows[0].gold).toEqual(answer);
  });

  it('leaves out tasks without an answer when that is asked for', async () => {
    const from = await found(fixture('hf-labels.jsonl'), 'x.jsonl');
    const left = prepared(from, { open: 'leave' });
    expect(left.rows).toHaveLength(2);
    expect(left.problems).toEqual([
      { line: 3, loss: 'left_out', message: 'It has no answer in the file' },
    ]);
    // one whose answer could not be read is left out as well, and says so
    const broken = await found(fixture('label-studio-entities.json'), 'x.json');
    const without = prepared(broken, { open: 'leave' });
    expect(without).toMatchObject({ answered: 2, open: 0, leftOut: 2 });
    expect(without.problems.map((one) => [one.line, one.loss])).toEqual([
      [1, 'part'],
      [3, 'left_out'],
      [4, 'left_out'],
    ]);
  });

  it('refuses a project of another kind and names labels it does not have', async () => {
    const wrong = await refusal(fixture('hf.csv'), 'x.csv', { target: SCHEMA_TEMPLATES.ner });
    expect(wrong.error).toContain('Text classification');
    const target: TaskSchema = {
      kind: 'text_classification',
      textField: 'body',
      labels: ['Praise', 'other'],
      multiple: false,
    };
    const from = await found(fixture('hf.csv'), 'x.csv', { target });
    const { rows, problems } = prepared(from, {}, target);
    // the text goes into the field the project reads, and a label gets its spelling
    expect(rows[0]).toMatchObject({
      data: { body: 'Great, thank you' },
      result: { labels: ['Praise'] },
    });
    expect(problems).toEqual([
      { line: 3, loss: 'no_answer', message: 'The project has no label “question”' },
    ]);
  });

  it('takes no two tasks with one id, and no more tasks than an import', async () => {
    const twice = bytes('id,text,label\n1,a b,x\n1,c d,y\n');
    expect(prepared(await found(twice, 'x.csv')).problems[0].message).toContain(
      'also that of line 2',
    );
    const many = Array.from({ length: 5001 }, (_, i) => `text ${i},${i % 2}`).join('\n');
    const from = await found(bytes(`text,label\n${many}`), 'x.csv');
    expect(() => prepared(from)).toThrow('at most 5,000');
  });
});
