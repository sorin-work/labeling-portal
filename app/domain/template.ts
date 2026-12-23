import { MAX_CONVERSATION_LENGTH, MAX_TURN_LENGTH, MAX_TURNS } from './conversation';
import { toCsv } from './csv';
import type { ConversationSchema } from './conversation-schema';
import { formFields, formInputs, isFreeText, shownIds } from './form-answer';
import type { FormInput, FormSchema, FormValue } from './form-schema';
import { answerLabels, labelText } from './label-tree';
import type { ModelColumns } from './model-columns';
import type { RankingSchema } from './ranking-schema';
import type { TaskSchema } from './task-schema';

/** A value the example gold answer can have. Free text is not scored, so it gives none. */
function exampleValue(input: FormInput): FormValue | null {
  switch (input.type) {
    case 'single_choice':
      return input.choices[0].value;
    case 'multi_choice':
      return [input.choices[0].value];
    case 'rating':
      return input.max;
    case 'yes_no':
      return true;
    case 'number': {
      const low = input.min ?? Math.min(0, input.max ?? 0);
      const value = input.integer ? Math.ceil(low) : low;
      return input.max !== undefined && value > input.max ? null : value;
    }
    case 'short_text':
    case 'long_text':
      return null;
  }
}

function formRows(schema: FormSchema): Array<Record<string, unknown>> {
  const row = (n: number) => {
    const data: Record<string, unknown> = {};
    for (const { field, format } of formFields(schema)) {
      // an image address stays one when the field is also shown as text
      if (format === 'image') data[field] = `https://example.com/photo-${n}.jpg`;
      else data[field] ??= `The ${field} of example ${n}`;
    }
    return data;
  };
  const values: Record<string, FormValue> = {};
  for (const input of formInputs(schema)) {
    if (!shownIds(schema, values).has(input.id)) continue;
    const value = exampleValue(input);
    if (value !== null) values[input.id] = value;
  }
  const scored = formInputs(schema).some(
    (input) => !isFreeText(input) && Object.hasOwn(values, input.id),
  );
  return [
    { id: 'example-1', ...row(1) },
    // a form with only free text has no gold tasks
    scored ? { id: 'gold-1', ...row(2), _gold: { values } } : { id: 'example-2', ...row(2) },
  ];
}

/** A short chat; its answers are turns 3 and 5. */
export function exampleTurns(): Array<{ role: string; text: string }> {
  return [
    { role: 'system', text: 'You help the customers of a bakery. Be brief.' },
    { role: 'user', text: 'Can I freeze a sourdough loaf?' },
    { role: 'assistant', text: 'Yes. **Slice it first**, then you can toast it from frozen.' },
    { role: 'user', text: 'For how long?' },
    { role: 'assistant', text: 'It keeps for about ten years.' },
  ];
}

function conversationRows(schema: ConversationSchema): Array<Record<string, unknown>> {
  const row = { [schema.turnsField]: exampleTurns() };
  const gold = {
    turns: [
      {
        turn: 5,
        ratings: Object.fromEntries(schema.dimensions.map((d) => [d.key, 1])),
        ...(schema.tags.length > 0 ? { tags: [schema.tags[0]] } : {}),
      },
    ],
    overall: Object.fromEntries(schema.overall.map((d) => [d.key, 2])),
    ...(schema.markWrongTurn ? { wrongTurn: 5 } : {}),
  };
  const scored =
    schema.dimensions.length + schema.tags.length + schema.overall.length > 0 ||
    schema.markWrongTurn;
  return [
    { id: 'example-1', ...row },
    // a project that only asks for rewrites has no gold tasks
    scored ? { id: 'gold-1', ...row, _gold: gold } : { id: 'example-2', ...row },
  ];
}

/** The gold row leaves out a response where it can, since a row may. */
function rankingRows(schema: RankingSchema): Array<Record<string, unknown>> {
  const [first, second, ...rest] = schema.responseFields;
  const texts = ['First response', 'Second response', 'Third response'];
  return [
    {
      id: 'example-1',
      [schema.promptField]: 'The user prompt',
      ...Object.fromEntries(
        schema.responseFields.map((field, i) => [field, texts[i] ?? `Response number ${i + 1}`]),
      ),
    },
    {
      id: 'gold-1',
      [schema.promptField]: 'What is 2 + 2?',
      [first]: '5',
      [second]: '4',
      ...Object.fromEntries(rest.map((field) => [field, ''])),
      _gold: `${second} > ${first}`,
    },
  ];
}

/** Two example rows (one of them gold) showing the fields a project expects. */
export function sampleRows(schema: TaskSchema): Array<Record<string, unknown>> {
  switch (schema.kind) {
    case 'text_classification':
      return [
        { id: 'example-1', [schema.textField]: 'Replace this with the text to classify.' },
        {
          id: 'gold-1',
          [schema.textField]: 'A gold task: annotators are scored against _gold.',
          _gold: labelText(schema.labels, answerLabels(schema)[0]),
        },
      ];
    case 'ner':
      return [
        {
          id: 'example-1',
          [schema.textField]: 'Ada Lovelace worked with Charles Babbage in London.',
        },
        {
          id: 'gold-1',
          [schema.textField]: 'Grace Hopper joined the Navy.',
          _gold: { spans: [{ start: 0, end: 12, label: schema.entities[0].name }] },
        },
      ];
    case 'pairwise':
      return [
        {
          id: 'example-1',
          [schema.promptField]: 'The user prompt',
          [schema.responseAField]: 'First response',
          [schema.responseBField]: 'Second response',
        },
        {
          id: 'gold-1',
          [schema.promptField]: 'What is 2 + 2?',
          [schema.responseAField]: '4',
          [schema.responseBField]: '5',
          _gold: 'A',
        },
      ];
    case 'image_classification':
      return [
        { id: 'example-1', [schema.imageField]: 'https://example.com/photo-1.jpg' },
        {
          id: 'gold-1',
          [schema.imageField]: 'https://example.com/photo-2.jpg',
          _gold: labelText(schema.labels, answerLabels(schema)[0]),
        },
      ];
    case 'bbox':
      return [
        {
          id: 'example-1',
          [schema.imageField]: 'https://example.com/image-1.jpg',
          width: 640,
          height: 480,
        },
        {
          id: 'gold-1',
          [schema.imageField]: 'https://example.com/image-2.jpg',
          width: 640,
          height: 480,
          _gold: { boxes: [{ x: 10, y: 20, w: 100, h: 80, label: schema.labels[0] }] },
        },
      ];
    case 'form':
      return formRows(schema);
    case 'conversation':
      return conversationRows(schema);
    case 'ranking':
      return rankingRows(schema);
  }
}

/** As many as a ranking can have responses. */
const EXAMPLE_MODELS = ['one', 'two', 'three', 'four', 'five', 'six'];

export function sampleFile(
  schema: TaskSchema,
  format: 'csv' | 'jsonl',
  models: ModelColumns | null = null,
): string {
  const rows = sampleRows(schema).map((row) =>
    models
      ? {
          ...row,
          ...Object.fromEntries(
            Object.values(models).map((column, i) => [column, `model-${EXAMPLE_MODELS[i]}`]),
          ),
        }
      : row,
  );
  if (format === 'jsonl') return rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
  const header = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  // an import file: its cells go back in as they are, so nothing is guarded
  return toCsv(
    header,
    rows.map((r) =>
      header.map((h) => {
        const v = r[h];
        return v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
      }),
    ),
    'keep',
  );
}

/** What the import page says about the fields of a kind, where their names do not say it. */
export function fileNote(schema: TaskSchema): string | null {
  switch (schema.kind) {
    case 'conversation':
      return `${schema.turnsField} is a list of turns, each with a role (system, user, assistant or tool) and a text, or content. In a CSV or TSV file it is the same list as JSON text. A conversation can have ${MAX_TURNS} turns, a turn ${MAX_TURN_LENGTH.toLocaleString('en')} characters and all of them ${MAX_CONVERSATION_LENGTH.toLocaleString('en')}.`;
    case 'text_classification':
    case 'image_classification':
    case 'ner':
    case 'pairwise':
    case 'bbox':
    case 'form':
      return null;
    case 'ranking':
      return `${schema.promptField} is the prompt, and each response has a column: ${schema.responseFields.join(', ')}. A row may leave some of these empty as long as two are there. An expected answer in _gold is an order, best first: “${rankingRows(schema)[1]._gold as string}”${schema.allowTies ? ', with = between two that share a place' : ''}. Annotators see the responses in an order of their own and not the names of the columns.`;
  }
}
