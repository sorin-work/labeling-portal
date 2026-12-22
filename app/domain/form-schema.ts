import { z } from 'zod';

/**
 * The schema of a custom form task (`kind: 'form'`): a page that a manager
 * composes from components. It is data only; nothing in it is ever run.
 *
 * Display components show something, a fixed text or a field of the row.
 * Input components ask for a value, stored in the answer under the
 * component's id. The list is flat and in page order. A `section` starts a
 * group that lasts until the next section.
 */

export const MAX_COMPONENTS = 60;
export const MAX_CHOICES = 30;

const componentId = z
  .string()
  .trim()
  .max(64)
  .regex(
    /^[A-Za-z_][A-Za-z0-9_]*$/,
    'Ids start with a letter or _ and use letters, digits and _ only',
  )
  .refine(
    (id) => !['__proto__', 'constructor', 'prototype'].includes(id),
    'This id cannot be used',
  );

const fieldName = z
  .string()
  .trim()
  .min(1, 'Field names cannot be empty')
  .max(64)
  .regex(/^[A-Za-z_][A-Za-z0-9_.-]*$/, 'Field names may use letters, digits, _ . and -');

/** Shows the component only while an earlier input has this value (or, for `multi_choice`, includes it). */
const condition = z.object({
  input: componentId,
  equals: z.union([z.string().max(200), z.number(), z.boolean()]),
});

const base = { id: componentId, showWhen: condition.optional() };

const inputBase = {
  ...base,
  label: z.string().trim().min(1, 'Inputs need a label').max(200),
  hint: z.string().trim().max(500).optional(),
  required: z.boolean().default(true),
};

const choice = z.object({
  /** stored in answers; the label can change without touching them */
  value: z.string().trim().min(1, 'Choices need a value').max(64),
  label: z.string().trim().min(1, 'Choices need a label').max(200),
});

const choices = z
  .array(choice)
  .min(2, 'Add at least two choices')
  .max(MAX_CHOICES)
  .superRefine((items, ctx) => {
    const seen = new Set<string>();
    for (const { value } of items) {
      const key = value.toLowerCase();
      if (seen.has(key)) ctx.addIssue({ code: 'custom', message: `Duplicate choice: ${value}` });
      seen.add(key);
    }
  });

const textLimits = {
  minLength: z.number().int().min(0).max(5000).default(0),
  maxLength: z.number().int().min(1).max(20_000).optional(),
};

export const formComponent = z.discriminatedUnion('type', [
  // layout
  z.object({
    ...base,
    type: z.literal('section'),
    title: z.string().trim().max(200).default(''),
    columns: z.union([z.literal(1), z.literal(2)]).default(1),
  }),
  // display: fixed text
  z.object({
    ...base,
    type: z.literal('heading'),
    text: z.string().trim().min(1, 'A heading needs a text').max(200),
  }),
  z.object({
    ...base,
    type: z.literal('note'),
    /** Markdown, rendered by the sanitiser the instructions use */
    markdown: z.string().max(10_000),
  }),
  // display: a field of the row
  z.object({
    ...base,
    type: z.literal('field'),
    field: fieldName,
    label: z.string().trim().max(200).optional(),
    format: z.enum(['text', 'markdown', 'code', 'image']).default('text'),
  }),
  // inputs
  z.object({ ...inputBase, type: z.literal('single_choice'), choices }),
  z.object({ ...inputBase, type: z.literal('multi_choice'), choices }),
  z.object({
    ...inputBase,
    type: z.literal('rating'),
    max: z.number().int().min(2).max(10).default(5),
    lowLabel: z.string().trim().max(80).optional(),
    highLabel: z.string().trim().max(80).optional(),
  }),
  z.object({ ...inputBase, type: z.literal('yes_no') }),
  z.object({ ...inputBase, type: z.literal('short_text'), ...textLimits }),
  z.object({ ...inputBase, type: z.literal('long_text'), ...textLimits }),
  z.object({
    ...inputBase,
    type: z.literal('number'),
    min: z.number().optional(),
    max: z.number().optional(),
    integer: z.boolean().default(false),
  }),
]);

export type FormComponent = z.infer<typeof formComponent>;
export type FormComponentType = FormComponent['type'];

export const INPUT_TYPES = [
  'single_choice',
  'multi_choice',
  'rating',
  'yes_no',
  'short_text',
  'long_text',
  'number',
] as const satisfies readonly FormComponentType[];

export type FormInput = Extract<FormComponent, { type: (typeof INPUT_TYPES)[number] }>;

export function isInput(component: FormComponent): component is FormInput {
  return (INPUT_TYPES as readonly string[]).includes(component.type);
}

/** The value of each input type in an answer. */
export type FormValue = string | string[] | number | boolean;
export type FormAnswer = { values: Record<string, FormValue> };

export const formSchema = z
  .object({
    kind: z.literal('form'),
    components: z.array(formComponent).min(1, 'Add at least one component').max(MAX_COMPONENTS),
    /** the single choice or yes/no input that agreement (kappa) reads; none: no kappa */
    mainInput: componentId.optional(),
  })
  .superRefine((schema, ctx) => {
    const issue = (index: number, message: string) =>
      ctx.addIssue({ code: 'custom', path: ['components', index], message });
    const ids = new Set<string>();
    const earlier = new Map<string, FormInput>();
    schema.components.forEach((component, index) => {
      const id = component.id.toLowerCase();
      if (ids.has(id)) issue(index, `Duplicate id: ${component.id}`);
      ids.add(id);
      if (component.showWhen) {
        const source = earlier.get(component.showWhen.input);
        if (!source) {
          issue(
            index,
            `${component.id} depends on ${component.showWhen.input}, which is not an earlier input`,
          );
        } else if (!canEqual(source, component.showWhen.equals)) {
          issue(index, `${component.id} waits for a value that ${source.id} cannot have`);
        }
      }
      if ('min' in component && component.min !== undefined && component.max !== undefined) {
        if (component.min > component.max) issue(index, `${component.id}: min is over max`);
      }
      if ('minLength' in component && component.maxLength !== undefined) {
        if (component.minLength > component.maxLength) {
          issue(index, `${component.id}: the shortest length is over the longest`);
        }
      }
      if (isInput(component)) earlier.set(component.id, component);
    });
    if (earlier.size === 0) {
      ctx.addIssue({ code: 'custom', path: ['components'], message: 'Add at least one input' });
    }
    if (schema.mainInput !== undefined) {
      const main = earlier.get(schema.mainInput);
      if (!main || (main.type !== 'single_choice' && main.type !== 'yes_no')) {
        ctx.addIssue({
          code: 'custom',
          path: ['mainInput'],
          message: 'The main question must be a single choice or yes/no input',
        });
      }
    }
  });

export type FormSchema = z.infer<typeof formSchema>;

/** Whether an input can ever have the value a condition waits for. Text inputs cannot be waited on. */
export function canEqual(input: FormInput, value: string | number | boolean): boolean {
  switch (input.type) {
    case 'single_choice':
    case 'multi_choice':
      return input.choices.some((c) => c.value === value);
    case 'yes_no':
      return typeof value === 'boolean';
    case 'rating':
      return (
        typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= input.max
      );
    case 'number':
      return typeof value === 'number';
    case 'short_text':
    case 'long_text':
      return false;
  }
}
