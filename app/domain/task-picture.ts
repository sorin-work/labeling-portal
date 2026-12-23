import type { BboxAnswer, Box } from './answers';
import { formFields } from './form-answer';
import type { TaskSchema } from './task-schema';

/** The picture a task is about, for a card in the gallery. */
export type TaskPicture = {
  /** the address the browser loads it from; null when the row has none that can be used */
  src: string | null;
  /** further pictures of the same row (a form can show several) */
  more: number;
  /** the boxes of the result, in pixels of a picture of this size; null when there are none */
  boxes: { list: Box[]; width: number; height: number } | null;
};

/**
 * The fields of the row that hold a picture, the first one first; none for a
 * kind whose tasks are text. The gallery is offered where there is one: on a
 * card without a picture there is nothing the table does not say in less room.
 */
export function pictureFields(schema: TaskSchema): string[] {
  switch (schema.kind) {
    case 'image_classification':
    case 'bbox':
      return [schema.imageField];
    case 'form': {
      const pictures = formFields(schema).filter((c) => c.format === 'image');
      return [...new Set(pictures.map((c) => c.field))];
    }
    case 'text_classification':
    case 'ner':
    case 'pairwise':
    case 'conversation':
    case 'ranking':
      return [];
  }
}

/**
 * The addresses an import takes (`isImageRef`): http, https or a path on this
 * site. Asked again here because a field can become a picture later, by an
 * edit of the schema, with whatever the rows had in it.
 */
const ADDRESS = /^(https?:\/\/[^\s\\]+|\/(?!\/)[^\s\\]*)$/i;

/** The boxes of the result, for the one kind whose answer is drawn on the picture. */
function resultBoxes(schema: TaskSchema, result: unknown): TaskPicture['boxes'] {
  switch (schema.kind) {
    case 'bbox': {
      const { boxes, imageWidth, imageHeight } = (result ?? {}) as Partial<BboxAnswer>;
      if (!boxes?.length || !imageWidth || !imageHeight) return null;
      return { list: boxes, width: imageWidth, height: imageHeight };
    }
    case 'image_classification':
    case 'form':
    case 'text_classification':
    case 'ner':
    case 'pairwise':
    case 'conversation':
    case 'ranking':
      return null;
  }
}

export function taskPicture(schema: TaskSchema, data: unknown, result: unknown): TaskPicture {
  const record = (data ?? {}) as Record<string, unknown>;
  const found = pictureFields(schema)
    .map((field) => record[field])
    .filter((value): value is string => typeof value === 'string' && ADDRESS.test(value));
  return {
    src: found[0] ?? null,
    more: Math.max(0, found.length - 1),
    boxes: resultBoxes(schema, result),
  };
}
