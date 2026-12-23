import { fitAttributes, withAttributes } from '../attributes';
import type { Box } from '../answers';
import { isAddress } from '../files';

import {
  contentField,
  isObject,
  LabelNames,
  plural,
  schemaFor,
  schemaLabels,
  smallestBox,
  type FoundRow,
  type MoveProblem,
  type ReadOptions,
  type ReadResult,
} from './common';

/**
 * COCO object detection: one JSON object with `images`, `categories` and
 * `annotations`. A box is `[x, y, width, height]` in pixels from the top left
 * corner, which is how this app counts too.
 */

export function isCoco(value: unknown): value is Record<string, unknown> {
  return isObject(value) && Array.isArray(value.images) && Array.isArray(value.annotations);
}

const isId = (id: unknown): id is string | number =>
  typeof id === 'number' || typeof id === 'string';

/** Where the picture is: a public address when the file has one, or else its name. */
function pictureOf(image: Record<string, unknown>): string {
  const name = String(image.file_name ?? '').trim();
  if (isAddress(name)) return name;
  const address = [image.coco_url, image.flickr_url].find(
    (url) => typeof url === 'string' && /^https?:\/\//i.test(url),
  );
  return typeof address === 'string' ? address : name;
}

export async function readCoco(
  file: Record<string, unknown>,
  options: ReadOptions = {},
): Promise<ReadResult> {
  const { target } = options;
  const labels = new LabelNames(target ? schemaLabels(target) : []);
  const field = (target && contentField(target)) || 'image_url';
  const problems: MoveProblem[] = [];
  const notes: string[] = [];

  const categories = new Map<string, unknown>();
  for (const category of Array.isArray(file.categories) ? file.categories : []) {
    if (isObject(category) && isId(category.id)) categories.set(String(category.id), category.name);
  }

  /** what the file says about boxes and the project does not ask for */
  let notAsked = 0;
  const boxesOf = new Map<string, Array<Record<string, unknown>>>();
  let outlines = 0;
  for (const annotation of file.annotations as unknown[]) {
    if (!isObject(annotation) || !isId(annotation.image_id)) continue;
    const id = String(annotation.image_id);
    const list = boxesOf.get(id);
    if (list) list.push(annotation);
    else boxesOf.set(id, [annotation]);
    const { segmentation } = annotation;
    if (Array.isArray(segmentation) && segmentation.length > 0) outlines += 1;
  }
  if (outlines > 0) {
    notes.push(`${plural(outlines, 'outline')} left out: only the box around each object is read.`);
  }

  const rows: FoundRow[] = [];
  const unsized: Array<{ row: FoundRow; name: string }> = [];
  const smallest: number[] = [];
  (file.images as unknown[]).forEach((image, index) => {
    const line = index + 1;
    if (!isObject(image) || !isId(image.id) || pictureOf(image) === '') {
      problems.push({
        line,
        loss: 'left_out',
        message: 'It is not an image with an id and a file name',
      });
      return;
    }
    const picture = pictureOf(image);
    const width = Number(image.width);
    const height = Number(image.height);
    const row: FoundRow = {
      line,
      // an export of this app numbers its images anew and says the task beside it
      externalId: String(isId(image.task_id) ? image.task_id : image.id),
      data: {
        [field]: picture,
        ...(isAddress(picture) && picture !== image.file_name && image.file_name
          ? { file_name: String(image.file_name) }
          : {}),
        ...(width > 0 && height > 0 ? { width, height } : {}),
      },
      answers: [],
    };
    rows.push(row);
    const annotations = boxesOf.get(String(image.id)) ?? [];
    if (annotations.length === 0) {
      if (width > 0 && height > 0) row.blank = true;
      return;
    }
    const lose = (message: string) => problems.push({ line, loss: 'no_answer', message });
    const boxes: Box[] = [];
    for (const annotation of annotations) {
      if (annotation.iscrowd === 1 || annotation.iscrowd === true) {
        return lose('One of its boxes stands for a crowd of objects, and a box here is one object');
      }
      const name = categories.get(String(annotation.category_id));
      const label = labels.take(name);
      if (label === null) {
        return lose(
          name === undefined
            ? `The file has no category ${String(annotation.category_id)}`
            : 'A label is empty or over 64 characters',
        );
      }
      const box = annotation.bbox;
      if (!Array.isArray(box) || box.length !== 4 || !box.every((n) => Number.isFinite(n))) {
        return lose(`An object “${label}” has no box`);
      }
      const [x, y, w, h] = box as number[];
      smallest.push(w, h);
      const said = target
        ? fitAttributes(target, label, annotation.attributes)
        : {
            values: {},
            dropped: isObject(annotation.attributes)
              ? Object.keys(annotation.attributes).length
              : 0,
          };
      notAsked += said.dropped;
      boxes.push(withAttributes({ x, y, w, h, label }, said.values));
    }
    row.answers = [{ boxes, imageWidth: width, imageHeight: height }];
    if (!(width > 0) || !(height > 0)) unsized.push({ row, name: picture });
  });

  if (notAsked > 0) {
    notes.push(
      `${plural(notAsked, 'attribute')} of boxes left out: ${target ? 'the project does not ask for them, or not like that' : 'a new project does not ask for any. Add them to a project first and move the file into that one'}.`,
    );
  }

  const known = new Set(
    (file.images as unknown[]).map((image) => (isObject(image) ? String(image.id) : '')),
  );
  const lost = [...boxesOf].filter(([id]) => !known.has(id));
  if (lost.length > 0) {
    const boxes = lost.reduce((sum, [, list]) => sum + list.length, 0);
    notes.push(
      `${plural(boxes, 'box', 'boxes')} left out: the file has no image with their number.`,
    );
  }

  let asksSize = false;
  if (unsized.length > 0) {
    const sizes = await options.sizes?.(unsized.map(({ name }) => name));
    for (const { row, name } of unsized) {
      const size = sizes?.get(name) ?? options.size;
      if (size) {
        row.answers = row.answers.map((answer) => ({
          ...(answer as object),
          imageWidth: size.width,
          imageHeight: size.height,
        }));
        continue;
      }
      row.answers = [];
      asksSize = true;
      problems.push({
        line: row.line,
        loss: 'no_answer',
        message: 'The file does not say how large the picture is',
      });
    }
  }

  for (const label of options.moreLabels ?? []) labels.take(label);
  // categories nobody used are labels too, as long as there is room for them
  const all = [...categories.values()].filter((name) => typeof name === 'string');
  const room = new LabelNames([...labels.list(), ...all]).list();
  if (room.length <= 30) for (const name of all) labels.take(name);
  else {
    const unused = room.length - labels.list().length;
    if (unused > 0) {
      notes.push(`${plural(unused, 'category', 'categories')} without a box left out.`);
    }
  }
  notes.push(...labels.notes());
  const made = schemaFor(target, 'bbox', field, labels.list(), {
    minBoxSize: smallestBox(smallest),
  });
  if (!made.ok) return made;
  return {
    ok: true,
    found: {
      tool: 'coco',
      unit: 'item',
      ours: (file.images as unknown[]).some((image) => isObject(image) && isId(image.task_id)),
      asks: asksSize ? ['size'] : [],
      schema: made.schema,
      rows,
      problems,
      notes,
    },
  };
}
