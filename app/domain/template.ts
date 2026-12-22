import { toCsv } from './csv';
import { formFields, formInputs, isFreeText, shownIds } from './form-answer';
import type { FormInput, FormSchema, FormValue } from './form-schema';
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

/** Two example rows (one of them gold) showing the fields a project expects. */
export function sampleRows(schema: TaskSchema): Array<Record<string, unknown>> {
  switch (schema.kind) {
    case 'text_classification':
      return [
        { id: 'example-1', [schema.textField]: 'Replace this with the text to classify.' },
        {
          id: 'gold-1',
          [schema.textField]: 'A gold task: annotators are scored against _gold.',
          _gold: schema.labels[0],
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
          _gold: schema.labels[0],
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
  }
}

export function sampleFile(schema: TaskSchema, format: 'csv' | 'jsonl'): string {
  const rows = sampleRows(schema);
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
