import { describe, expect, it } from 'vitest';

import { spanText } from '~/domain/spans';
import { pictureNames } from '~/domain/moving/label-studio';
import type { TaskSchema } from '~/domain/task-schema';

import { bytes, fixture, found, prepared, refusal } from './helpers';

const task = (id: number, data: object, ...annotations: object[]) => ({
  id,
  data,
  annotations: annotations.map((annotation, i) => ({ id: i, was_cancelled: false, ...annotation })),
});
const entity = (start: number, end: number, text: string, label = 'Person') => ({
  id: `${start}`,
  from_name: 'label',
  to_name: 'text',
  type: 'labels',
  value: { start, end, text, labels: [label] },
});
const choice = (from_name: string, ...choices: string[]) => ({
  id: from_name,
  from_name,
  to_name: 'text',
  type: 'choices',
  value: { choices },
});
const file = (...tasks: object[]) => bytes(JSON.stringify(tasks));
const read = (content: Uint8Array, options = {}) => found(content, 'export.json', options);

describe('entities of Label Studio', () => {
  it('finds the schema and the entities, and lists what cannot be placed', async () => {
    const from = await read(fixture('label-studio-entities.json'));
    expect(from.tool).toBe('label_studio');
    expect(from.schema).toMatchObject({
      kind: 'ner',
      textField: 'text',
      entities: [{ name: 'Person' }, { name: 'Place' }],
    });
    const { rows, problems, answered, open } = prepared(from);
    expect(rows.map((row) => row.externalId)).toEqual(['11', '12', '13', '14']);
    expect(rows[0].result).toEqual({
      spans: [
        { start: 0, end: 9, label: 'Person' },
        { start: 19, end: 23, label: 'Place' },
      ],
    });
    // handed in without an entity is an answer, and skipped is none
    expect(rows[1].result).toEqual({ spans: [] });
    expect(rows[2].result).toBeUndefined();
    expect(rows[3].result).toBeUndefined();
    expect([answered, open]).toEqual([2, 2]);
    expect(problems).toEqual([
      expect.objectContaining({ line: 1, loss: 'part' }),
      expect.objectContaining({
        line: 3,
        loss: 'no_answer',
        message: expect.stringContaining('is not “Mira Holm”'),
      }),
    ]);
    expect(from.notes.join(' ')).toMatch(/1 skipped annotation .*Predictions of 1 task/);
  });

  it('says nothing about who labeled', async () => {
    const from = await read(fixture('label-studio-entities.json'));
    expect(JSON.stringify(from)).not.toContain('somebody@example.test');
  });

  it('places entities behind an emoji, however the file counts', async () => {
    const text = '👍🏽 Ada met Bo';
    const units = text.indexOf('Ada');
    const characters = [...text.slice(0, units)].length;
    expect(characters).toBeLessThan(units);
    for (const start of [units, characters]) {
      const from = await read(
        file(task(1, { text }, { result: [entity(start, start + 3, 'Ada')] })),
      );
      const [row] = prepared(from).rows;
      const [span] = (row.result as { spans: Array<{ start: number; end: number }> }).spans;
      expect(spanText(text, span)).toBe('Ada');
    }
  });

  it('takes the text field the entities are in, not the longest one', async () => {
    const from = await read(
      file(
        task(
          1,
          { text: 'A longer remark about where this came from', body: 'Ada was here' },
          { result: [entity(0, 3, 'Ada')] },
        ),
      ),
    );
    expect(from.schema).toMatchObject({ textField: 'body' });
  });

  it('refuses entities that overlap or have two types, with the reason', async () => {
    const two = entity(0, 3, 'Ada');
    two.value.labels.push('Place');
    const from = await read(
      file(
        task(1, { text: 'Ada Bo' }, { result: [entity(0, 6, 'Ada Bo'), entity(0, 3, 'Ada')] }),
        task(2, { text: 'Ada Bo' }, { result: [two] }),
        task(3, { text: 'Ada Bo' }, { result: [entity(0, 3, 'Ada')] }),
      ),
    );
    expect(prepared(from).problems.map((one) => [one.line, one.message])).toEqual([
      [1, 'Two entities overlap, and here they cannot'],
      [2, expect.stringContaining('2 types')],
    ]);
  });

  it('merges several answers and leaves out a task they do not agree on', async () => {
    const from = await read(
      file(
        task(
          1,
          { text: 'Ada and Bo' },
          { result: [entity(0, 3, 'Ada'), entity(8, 10, 'Bo')] },
          { result: [entity(0, 3, 'Ada')] },
          { result: [entity(0, 3, 'Ada')] },
        ),
        task(
          2,
          { text: 'Ada and Bo' },
          { result: [entity(0, 3, 'Ada')] },
          { ground_truth: true, result: [entity(8, 10, 'Bo')] },
        ),
      ),
    );
    const { rows, merged } = prepared(from);
    expect(rows[0].result).toEqual({ spans: [{ start: 0, end: 3, label: 'Person' }] });
    // one was marked as the right answer, so it is not merged with the others
    expect(rows[1].result).toEqual({ spans: [{ start: 8, end: 10, label: 'Person' }] });
    expect(merged).toBe(1);
  });
});

describe('boxes of Label Studio', () => {
  it('turns percent into pixels and refuses a turned box', async () => {
    const from = await read(fixture('label-studio-boxes.json'));
    expect(from.schema).toMatchObject({
      kind: 'bbox',
      imageField: 'image',
      labels: ['Car', 'Bike'],
    });
    const { rows, problems } = prepared(from);
    expect(rows[0].result).toEqual({
      boxes: [{ x: 80, y: 120, w: 200, h: 300, label: 'Car' }],
      imageWidth: 800,
      imageHeight: 600,
    });
    expect(problems).toEqual([
      expect.objectContaining({ line: 2, message: expect.stringContaining('turned by 12.5°') }),
      expect.objectContaining({ line: 3, loss: 'part', message: expect.stringContaining('area') }),
    ]);
    expect(from.notes).toContainEqual(expect.stringContaining('asks for polygons'));
  });

  it('knows the local files of a Label Studio server', () => {
    expect(pictureNames('/data/upload/3/1a2b3c4d-street-2.jpg')).toEqual([
      'street-2.jpg',
      '1a2b3c4d-street-2.jpg',
    ]);
    expect(pictureNames('http://localhost:8080/data/upload/3/1a2b3c4d-a.jpg')?.[0]).toBe('a.jpg');
    expect(pictureNames('/data/local-files/?d=set%2Fa.jpg')).toEqual(['set/a.jpg']);
    expect(pictureNames('s3://bucket/set/a.jpg')).toEqual(['set/a.jpg']);
    expect(pictureNames('https://pictures.example.com/a.jpg')).toBeNull();
  });
});

describe('questions about a whole task', () => {
  it('makes one choice a classification', async () => {
    const from = await read(
      file(
        task(1, { text: 'Good one' }, { result: [choice('tone', 'positive')] }),
        task(2, { text: 'Bad one' }, { result: [choice('tone', 'Negative')] }),
        task(3, { text: 'So so' }, { result: [choice('tone', 'POSITIVE')] }),
        task(4, { text: 'No idea' }, { result: [] }),
      ),
    );
    expect(from.schema).toEqual({
      kind: 'text_classification',
      textField: 'text',
      labels: ['positive', 'Negative'],
      multiple: false,
    });
    expect(from.notes).toContainEqual(expect.stringContaining('became one label'));
    const { rows, problems } = prepared(from);
    expect(rows.map((row) => row.result)).toEqual([
      { labels: ['positive'] },
      { labels: ['Negative'] },
      { labels: ['positive'] },
      undefined,
    ]);
    expect(problems).toEqual([{ line: 4, loss: 'no_answer', message: 'Nobody answered “tone”' }]);
  });

  it('asks for another label when every answer is the same', async () => {
    const content = file(task(1, { text: 'Good one' }, { result: [choice('tone', 'positive')] }));
    expect(await refusal(content, 'x.json')).toMatchObject({ asks: ['labels'] });
    const from = await read(content, { moreLabels: ['negative'] });
    expect(from.schema).toMatchObject({ labels: ['positive', 'negative'] });
  });

  it('makes a form of several questions', async () => {
    const from = await read(fixture('label-studio-form.json'));
    expect(from.schema).toMatchObject({ kind: 'form', mainInput: 'tone' });
    const components = (from.schema as Extract<TaskSchema, { kind: 'form' }>).components;
    expect(components.map((one) => [one.id, one.type])).toEqual([
      ['show_text', 'field'],
      ['show_shop', 'field'],
      ['tone', 'single_choice'],
      ['stars', 'rating'],
      ['summary', 'long_text'],
      ['topics', 'multi_choice'],
    ]);
    // not everybody wrote a summary, so it cannot be asked of everybody
    expect(components.find((one) => one.id === 'summary')).toMatchObject({ required: false });
    const { rows, problems } = prepared(from);
    expect(problems).toEqual([]);
    expect(rows[0].result).toEqual({
      values: {
        tone: 'Angry',
        stars: 1,
        summary: 'Broken lamp\nafter two days',
        topics: ['Goods / Lamps', 'Quality'],
      },
    });
  });

  it('puts the answers into a form that asks the same, and lists what it cannot hold', async () => {
    const target: TaskSchema = {
      kind: 'form',
      components: [
        { id: 'show', type: 'field', field: 'text', format: 'text' },
        {
          id: 'mood',
          type: 'single_choice',
          label: 'Tone',
          required: true,
          choices: [
            { value: 'happy', label: 'Happy' },
            { value: 'sad', label: 'Sad' },
          ],
        },
        { id: 'stars', type: 'rating', label: 'Stars', required: true, max: 5 },
      ],
    };
    const from = await read(fixture('label-studio-form.json'), { target });
    const { rows, problems } = prepared(from, {}, target);
    expect(rows[1].result).toEqual({ values: { mood: 'happy', stars: 5 } });
    expect(problems).toEqual([
      expect.objectContaining({ line: 1, message: expect.stringContaining('“Angry”') }),
    ]);
    expect(from.notes.join(' ')).toContain('“summary” is not taken over');
  });

  it('refuses questions about a single region and names them', async () => {
    const sure = {
      ...choice('sure', 'yes'),
      id: '0',
      value: { start: 0, end: 3, choices: ['yes'] },
    };
    const from = await read(
      file(task(1, { text: 'Ada was here' }, { result: [entity(0, 3, 'Ada'), sure] })),
    );
    expect(from.schema).toMatchObject({ kind: 'ner' });
    expect(from.notes.join(' ')).toContain('“sure” is not taken over');
  });

  it('lets the person choose between entities and a question about the text', async () => {
    const content = file(
      task(1, { text: 'Ada was here' }, { result: [entity(0, 3, 'Ada'), choice('tone', 'a')] }),
      task(2, { text: 'Bo was here' }, { result: [entity(0, 2, 'Bo'), choice('tone', 'b')] }),
      task(3, { text: 'Cy was here' }, { result: [entity(0, 2, 'Cy')] }),
    );
    const first = await read(content);
    expect(first.schema?.kind).toBe('ner');
    expect(first.plans?.all.map((plan) => plan.key)).toEqual(['region:label', 'whole']);
    const second = await read(content, { plan: 'whole' });
    expect(second.schema?.kind).toBe('text_classification');
    // a project that is there decides by its kind
    const target = second.schema;
    expect((await read(content, { target })).plans?.chosen).toBe('whole');
  });

  it('refuses the short export and one without a match', async () => {
    const min = bytes(
      JSON.stringify([{ id: 1, text: 'x', tone: 'a', annotation_id: 1, lead_time: 2 }]),
    );
    expect((await refusal(min, 'x.json')).error).toContain('JSON-MIN');
    const area = {
      from_name: 'area',
      type: 'brushlabels',
      value: { rle: [1], brushlabels: ['x'] },
    };
    const only = file(task(1, { image: 'https://a.example.com/a.png' }, { result: [area] }));
    expect((await refusal(only, 'x.json')).error).toContain('“area” (painted areas)');
  });

  it('lists tasks that are none and data that is too deep', async () => {
    let deep: unknown = 1;
    for (let i = 0; i < 40; i++) deep = [deep];
    const from = await read(
      file(
        task(1, { text: 'a b' }, { result: [choice('tone', 'x')] }),
        { id: 2 },
        task(3, { text: 'a b', deep }, { result: [choice('tone', 'y')] }),
        task(4, { text: 'c d' }, { result: [choice('tone', 'y')] }),
      ),
    );
    expect(from.problems.map((one) => [one.line, one.loss])).toEqual([
      [2, 'left_out'],
      [3, 'left_out'],
    ]);
  });
});
