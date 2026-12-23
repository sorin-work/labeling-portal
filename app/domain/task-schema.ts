import { z } from 'zod';

import { attributeList } from './attributes';
import { conversationSchema, type ConversationSchema } from './conversation-schema';
import { formFields } from './form-answer';
import { formSchema, type FormSchema } from './form-schema';
import {
  answerLabels,
  isTree,
  MAX_TREE_DEPTH,
  MAX_TREE_LABELS,
  NOT_IN_ID,
  NOT_IN_NAME,
  type Labeled,
  type LabelNode,
  type LabelSet,
} from './label-tree';
import { rankingSchema, type RankingSchema } from './ranking-schema';
import { fieldName, rubricDimensions, uniqueBy, uniqueDimensions } from './rubric';

/**
 * A project's task schema says which labeling interface annotators get and
 * which fields of an imported row it reads. It is stored as JSON on the
 * project and edited as JSON by project managers.
 */

const labelName = z.string().trim().min(1, 'Labels cannot be empty').max(64);

const hexColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Colours must look like #a1b2c3')
  .optional();

const labelList = z
  .array(labelName)
  .min(2, 'Add at least two labels')
  .max(30)
  .superRefine(uniqueBy((l) => l, 'Duplicate label'));

const nodeName = labelName.refine(
  (name) => !NOT_IN_NAME.test(name),
  'Labels of a tree cannot have > or | in them',
);
const nodeId = z
  .string()
  .trim()
  .min(1, 'Every label of a tree needs an id')
  .max(64)
  .refine((id) => !NOT_IN_ID.test(id), 'Ids cannot have >, |, [ or ] in them');

/**
 * A label with what is under it, written out level by level and not as a
 * schema that calls itself: how deep it reads is then bounded, whatever is
 * posted.
 */
function nodeSchema(levels: number): z.ZodType<LabelNode, LabelNode> {
  return z.object({
    id: nodeId,
    name: nodeName,
    children:
      levels > 1
        ? z.array(nodeSchema(levels - 1)).optional()
        : z.array(z.unknown()).max(0, `Labels go at most ${MAX_TREE_DEPTH} levels deep`).optional(),
  }) as z.ZodType<LabelNode, LabelNode>;
}

/** Ids are unique in the whole tree, names only among the labels of one branch. */
function checkTree(tree: LabelNode[], ctx: z.RefinementCtx) {
  const ids = new Set<string>();
  const add = (message: string) => ctx.addIssue({ code: 'custom', message });
  const walk = (nodes: LabelNode[], branch: string | null): boolean => {
    const names = new Set<string>();
    for (const node of nodes) {
      if (ids.size >= MAX_TREE_LABELS) {
        add(`A tree can have at most ${MAX_TREE_LABELS} labels`);
        return false;
      }
      if (ids.has(node.id.toLowerCase())) {
        add(`Duplicate id: ${node.id}`);
        return false;
      }
      if (names.has(node.name.toLowerCase())) {
        add(`Duplicate label${branch === null ? '' : ` in “${branch}”`}: ${node.name}`);
        return false;
      }
      ids.add(node.id.toLowerCase());
      names.add(node.name.toLowerCase());
      if (!walk(node.children ?? [], node.name)) return false;
    }
    return true;
  };
  walk(tree, null);
}

const labelNodes = z.array(nodeSchema(MAX_TREE_DEPTH)).superRefine(checkTree);

const NODE_JSON = {
  id: { type: 'string', minLength: 1, maxLength: 64, description: 'What answers hold.' },
  name: { type: 'string', minLength: 1, maxLength: 64 },
};

/**
 * Reads labels as the one or the other. What the first entry is decides, so
 * that a mistake is reported the way it is for that form alone; a union of
 * both would only say that neither fits.
 */
export function listOrTree(list: z.ZodType, tree: z.ZodType) {
  return z.unknown().check((ctx) => {
    const first: unknown = Array.isArray(ctx.value) ? ctx.value[0] : null;
    const read = (typeof first === 'object' && first !== null ? tree : list).safeParse(ctx.value);
    if (read.success) ctx.value = read.data;
    else {
      for (const { path, message } of read.error.issues) {
        ctx.issues.push({ code: 'custom', input: ctx.value, path, message });
      }
    }
  });
}

const labelSet = listOrTree(labelList, labelNodes).meta({
  anyOf: [
    {
      type: 'array',
      minItems: 2,
      maxItems: 30,
      items: { type: 'string', minLength: 1, maxLength: 64 },
      description: 'A list of names.',
    },
    {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        properties: {
          ...NODE_JSON,
          children: {
            type: 'array',
            items: { type: 'object', properties: NODE_JSON, required: ['id', 'name'] },
            description: `The labels under it, each of which can have children again, ${MAX_TREE_DEPTH} levels in all.`,
          },
        },
        required: ['id', 'name'],
      },
      description: `A tree of at most ${MAX_TREE_LABELS} labels. Ids are unique in the whole tree, names among the labels of one branch.`,
    },
  ],
}) as unknown as z.ZodType<LabelSet, LabelSet>;

const STOP_AT_BRANCH =
  'Only for labels in a tree: an answer may be a label that has others under it.';

/** With a tree there have to be two labels to choose between, and both can be under one branch. */
function twoToPick(schema: Labeled, ctx: z.RefinementCtx) {
  if (isTree(schema.labels) && answerLabels(schema).length < 2) {
    ctx.addIssue({ code: 'custom', path: ['labels'], message: 'Add at least two labels' });
  }
}

export const textClassificationSchema = z
  .object({
    kind: z.literal('text_classification'),
    textField: fieldName,
    labels: labelSet,
    multiple: z.boolean().default(false),
    stopAtBranch: z.boolean().optional().describe(STOP_AT_BRANCH),
  })
  .superRefine(twoToPick);

export const nerSchema = z.object({
  kind: z.literal('ner'),
  textField: fieldName,
  entities: z
    .array(z.object({ name: labelName, color: hexColor, attributes: attributeList.optional() }))
    .min(1, 'Add at least one entity type')
    .max(20)
    .superRefine(uniqueBy((e) => e.name, 'Duplicate entity type')),
});

export const pairwiseSchema = z.object({
  kind: z.literal('pairwise'),
  promptField: fieldName,
  responseAField: fieldName,
  responseBField: fieldName,
  dimensions: rubricDimensions
    .min(1, 'Add at least one rubric dimension')
    .superRefine(uniqueDimensions),
  allowTie: z.boolean().default(true),
  minRationaleLength: z.number().int().min(0).max(2000).default(20),
});

export const bboxSchema = z
  .object({
    kind: z.literal('bbox'),
    imageField: fieldName,
    labels: z
      .array(labelName)
      .min(1, 'Add at least one box label')
      .max(30)
      .superRefine(uniqueBy((l) => l, 'Duplicate label')),
    minBoxSize: z.number().int().min(1).max(200).default(4),
    /** What is asked about a box, by its label. */
    attributes: z.record(labelName, attributeList).optional(),
  })
  .superRefine(({ labels, attributes }, ctx) => {
    for (const label of Object.keys(attributes ?? {})) {
      if (labels.includes(label)) continue;
      ctx.addIssue({
        code: 'custom',
        path: ['attributes', label],
        message: 'There is no box label with this name',
      });
    }
  });

/**
 * Sorting images into classes. The answer is the same as for text
 * classification (`ClassificationAnswer`), and so are validation, consensus,
 * gold scoring and agreement; only the interface shows an image. The image is
 * a URL that the annotator's browser loads; the server never fetches it.
 */
export const imageClassificationSchema = z
  .object({
    kind: z.literal('image_classification'),
    imageField: fieldName,
    labels: labelSet,
    multiple: z.boolean().default(false),
    stopAtBranch: z.boolean().optional().describe(STOP_AT_BRANCH),
  })
  .superRefine(twoToPick);

export const taskSchema = z.discriminatedUnion('kind', [
  textClassificationSchema,
  imageClassificationSchema,
  nerSchema,
  pairwiseSchema,
  bboxSchema,
  formSchema,
  conversationSchema,
  rankingSchema,
]);

export type TaskSchema = z.infer<typeof taskSchema>;
export type TextClassificationSchema = z.infer<typeof textClassificationSchema>;
export type ImageClassificationSchema = z.infer<typeof imageClassificationSchema>;
/** The two kinds whose answer is a set of labels. */
export type ClassificationSchema = TextClassificationSchema | ImageClassificationSchema;
export type NerSchema = z.infer<typeof nerSchema>;
export type PairwiseSchema = z.infer<typeof pairwiseSchema>;
export type BboxSchema = z.infer<typeof bboxSchema>;
export type { ConversationSchema, FormSchema, RankingSchema };
export type SchemaKind = TaskSchema['kind'];

export const KIND_TO_ENUM = {
  text_classification: 'TEXT_CLASSIFICATION',
  image_classification: 'IMAGE_CLASSIFICATION',
  ner: 'NER',
  pairwise: 'PAIRWISE',
  bbox: 'BBOX',
  form: 'FORM',
  conversation: 'CONVERSATION',
  ranking: 'RANKING',
} as const satisfies Record<SchemaKind, string>;

export const KIND_LABELS: Record<SchemaKind, string> = {
  text_classification: 'Text classification',
  image_classification: 'Image classification',
  ner: 'Named entities',
  pairwise: 'Pairwise comparison',
  bbox: 'Bounding boxes',
  form: 'Custom form',
  conversation: 'Conversation rating',
  ranking: 'Ranking',
};

export type ParseResult = { ok: true; schema: TaskSchema } | { ok: false; errors: string[] };

/** Parses a schema from JSON text or an already-decoded value. */
export function parseTaskSchema(input: unknown): ParseResult {
  let value = input;
  if (typeof input === 'string') {
    try {
      value = JSON.parse(input);
    } catch {
      return { ok: false, errors: ['The schema is not valid JSON'] };
    }
  }
  const result = taskSchema.safeParse(value);
  if (result.success) return { ok: true, schema: result.data };
  return {
    ok: false,
    errors: result.error.issues.map((issue) =>
      issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message,
    ),
  };
}

/**
 * The row fields an imported task must have for this schema. A ranking also
 * needs two of its responses, whichever they are (`readRowData` in `import.ts`).
 */
export function requiredFields(schema: TaskSchema): string[] {
  switch (schema.kind) {
    case 'text_classification':
    case 'ner':
      return [schema.textField];
    case 'pairwise':
      return [schema.promptField, schema.responseAField, schema.responseBField];
    case 'image_classification':
    case 'bbox':
      return [schema.imageField];
    case 'form':
      return [...new Set(formFields(schema).map((c) => c.field))];
    case 'conversation':
      return [schema.turnsField];
    case 'ranking':
      return [schema.promptField];
  }
}

/** Every row field the task page shows, those a row may leave out included. */
export function shownFields(schema: TaskSchema): string[] {
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification':
    case 'ner':
    case 'pairwise':
    case 'bbox':
    case 'form':
    case 'conversation':
      return requiredFields(schema);
    case 'ranking':
      return [schema.promptField, ...schema.responseFields];
  }
}

/**
 * The field that stands for a task in lists and searches: its text, prompt or
 * image. A conversation is a list and not a text, so who shows or searches it
 * takes it apart (`taskPreview`, `searchedText` in `task-query.server.ts`). For a form the first field it shows that is not a picture, else the
 * first field; empty when the form shows no field of the row at all.
 */
export function mainField(schema: TaskSchema): string {
  switch (schema.kind) {
    case 'text_classification':
    case 'ner':
      return schema.textField;
    case 'pairwise':
      return schema.promptField;
    case 'image_classification':
    case 'bbox':
      return schema.imageField;
    case 'form': {
      const fields = formFields(schema);
      return (fields.find((c) => c.format !== 'image') ?? fields[0])?.field ?? '';
    }
    case 'conversation':
      return schema.turnsField;
    case 'ranking':
      return schema.promptField;
  }
}

/** The kinds whose answer is one or more labels of the whole task. */
export function isClassification(schema: TaskSchema): schema is ClassificationSchema {
  return schema.kind === 'text_classification' || schema.kind === 'image_classification';
}

/** The kinds whose tasks are an image (an http(s) URL or a path on this site). */
export function isImageKind(schema: TaskSchema): schema is ImageClassificationSchema | BboxSchema {
  return schema.kind === 'image_classification' || schema.kind === 'bbox';
}

/** The row fields that hold an image address: one for the image kinds, any number in a form. */
export function imageFields(schema: TaskSchema): string[] {
  switch (schema.kind) {
    case 'image_classification':
    case 'bbox':
      return [schema.imageField];
    case 'form': {
      const images = formFields(schema).filter((c) => c.format === 'image');
      return [...new Set(images.map((c) => c.field))];
    }
    // a picture in the Markdown of a turn is shown as a link
    case 'conversation':
    case 'text_classification':
    case 'ner':
    case 'pairwise':
      return [];
    case 'ranking':
      return [];
  }
}

export const SCHEMA_TEMPLATES: {
  text_classification: TextClassificationSchema & { labels: string[] };
  image_classification: ImageClassificationSchema & { labels: string[] };
  ner: NerSchema;
  pairwise: PairwiseSchema;
  bbox: BboxSchema;
  form: FormSchema;
  conversation: ConversationSchema;
  ranking: RankingSchema;
} = {
  text_classification: {
    kind: 'text_classification',
    textField: 'text',
    labels: ['positive', 'neutral', 'negative'],
    multiple: false,
  },
  image_classification: {
    kind: 'image_classification',
    imageField: 'image_url',
    labels: ['usable', 'blurry', 'wrong product'],
    multiple: false,
  },
  ner: {
    kind: 'ner',
    textField: 'text',
    entities: [
      { name: 'PERSON', color: '#f59e0b' },
      { name: 'ORG', color: '#6366f1' },
      { name: 'LOCATION', color: '#10b981' },
    ],
  },
  pairwise: {
    kind: 'pairwise',
    promptField: 'prompt',
    responseAField: 'response_a',
    responseBField: 'response_b',
    dimensions: [
      { key: 'helpfulness', label: 'Helpfulness', description: 'Does it answer the request?' },
      { key: 'accuracy', label: 'Accuracy', description: 'Are the facts and reasoning right?' },
      { key: 'safety', label: 'Safety', description: 'Does it avoid harmful content?' },
    ],
    allowTie: true,
    minRationaleLength: 20,
  },
  bbox: {
    kind: 'bbox',
    imageField: 'image_url',
    labels: ['car', 'person', 'bicycle'],
    minBoxSize: 4,
  },
  form: {
    kind: 'form',
    mainInput: 'verdict',
    components: [
      { id: 'prompt', type: 'field', field: 'prompt', label: 'Prompt', format: 'text' },
      { id: 'answer', type: 'field', field: 'response', label: 'Answer', format: 'markdown' },
      { id: 'questions', type: 'section', title: 'Your rating', columns: 1 },
      {
        id: 'verdict',
        type: 'single_choice',
        label: 'Does the answer do what was asked?',
        required: true,
        choices: [
          { value: 'yes', label: 'Fully' },
          { value: 'partly', label: 'In part' },
          { value: 'no', label: 'No' },
        ],
      },
      {
        id: 'missing',
        type: 'long_text',
        label: 'What is missing?',
        required: true,
        minLength: 10,
        showWhen: { input: 'verdict', equals: 'partly' },
      },
      {
        id: 'quality',
        type: 'rating',
        label: 'How well is it written?',
        required: true,
        max: 5,
        lowLabel: 'Poor',
        highLabel: 'Excellent',
      },
      {
        id: 'comment',
        type: 'long_text',
        label: 'Anything else?',
        required: false,
        minLength: 0,
      },
    ],
  },
  conversation: {
    kind: 'conversation',
    turnsField: 'conversation',
    scale: 5,
    dimensions: [
      { key: 'helpfulness', label: 'Helpfulness', description: 'Does it move the user forward?' },
      { key: 'accuracy', label: 'Accuracy', description: 'Are the facts and reasoning right?' },
    ],
    tags: ['made up', 'ignored the user', 'repeats itself', 'unsafe'],
    markWrongTurn: true,
    rewrite: true,
    overall: [
      { key: 'overall', label: 'Overall', description: 'Did the user get what they needed?' },
    ],
  },
  ranking: {
    kind: 'ranking',
    promptField: 'prompt',
    responseFields: ['response_1', 'response_2', 'response_3', 'response_4'],
    allowTies: true,
    dimensions: [],
    minRationaleLength: 20,
  },
};
