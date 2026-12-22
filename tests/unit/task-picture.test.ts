import { describe, expect, it } from 'vitest';

import { formSchema } from '~/domain/form-schema';
import { pictureFields, taskPicture } from '~/domain/task-picture';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';

const { bbox, image_classification: image, ...others } = SCHEMA_TEMPLATES;
const form = formSchema.parse({
  kind: 'form',
  mainInput: 'ok',
  components: [
    { id: 'title', type: 'field', field: 'title' },
    { id: 'before', type: 'field', field: 'before', format: 'image' },
    { id: 'after', type: 'field', field: 'after', format: 'image' },
    { id: 'again', type: 'field', field: 'before', format: 'image' },
    { id: 'ok', type: 'yes_no', label: 'Is it right?' },
  ],
});

describe('the picture of a task', () => {
  it('is there for image kinds and forms with a picture, and for nothing else', () => {
    expect(pictureFields(image)).toEqual(['image_url']);
    expect(pictureFields(bbox)).toEqual(['image_url']);
    expect(pictureFields(form)).toEqual(['before', 'after']);
    for (const schema of Object.values(others)) expect(pictureFields(schema)).toEqual([]);
  });

  it('is the first one a row has, and says how many more there are', () => {
    const both = { before: 'https://a.example/1.jpg', after: '/demo/2.svg' };
    expect(taskPicture(form, both, null)).toMatchObject({ src: both.before, more: 1 });
    expect(taskPicture(form, { after: both.after }, null)).toMatchObject({
      src: both.after,
      more: 0,
    });
  });

  it('takes the addresses an import takes and no others', () => {
    const src = (image_url: unknown) => taskPicture(image, { image_url }, null).src;
    for (const good of ['https://a.example/x.png?y=1', 'http://a.example/x.png', '/demo/x.svg']) {
      expect(src(good)).toBe(good);
    }
    for (const bad of [
      'javascript:alert(1)',
      'data:image/png;base64,AA',
      '//a.example/x.png',
      '/\\a.example/x.png',
      'file:///x.png',
      'just words',
      '',
      5,
      null,
      undefined,
    ]) {
      expect(src(bad), String(bad)).toBeNull();
    }
    expect(taskPicture(image, null, null).src).toBeNull();
  });

  it('carries the boxes of the result with the size they were drawn at', () => {
    const boxes = [{ x: 1, y: 2, w: 30, h: 40, label: 'car' }];
    const result = { boxes, imageWidth: 640, imageHeight: 400 };
    expect(taskPicture(bbox, {}, result).boxes).toEqual({ list: boxes, width: 640, height: 400 });
    expect(taskPicture(bbox, {}, { ...result, boxes: [] }).boxes).toBeNull();
    expect(taskPicture(bbox, {}, null).boxes).toBeNull();
    expect(taskPicture(image, {}, { labels: ['usable'] }).boxes).toBeNull();
  });
});
