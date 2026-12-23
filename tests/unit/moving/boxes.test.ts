import { describe, expect, it } from 'vitest';

import type { Answer, BboxAnswer } from '~/domain/answers';
import type { ExportTask } from '~/domain/export';
import { pictureSize } from '~/domain/moving/picture-size';
import { yamlNames } from '~/domain/moving/yolo';
import type { TaskSchema } from '~/domain/task-schema';

import { bytes, exported, fixture, folder, found, prepared, refusal, zipOf } from './helpers';

const png = (width: number, height: number) => {
  const file = new Uint8Array(33);
  file.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(file.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return file;
};

describe('COCO', () => {
  it('takes boxes and categories, and lists crowds and unknown sizes', async () => {
    const from = await found(fixture('coco.json'), 'instances.json');
    expect(from.schema).toEqual({
      kind: 'bbox',
      imageField: 'image_url',
      // a category that nobody used is a label as well
      labels: ['cat', 'dog', 'horse'],
      // the smallest box of the file has 3 pixels
      minBoxSize: 3,
    });
    const { rows, problems } = prepared(from);
    expect(rows[0]).toMatchObject({
      externalId: '139',
      data: { image_url: 'https://pictures.example.com/a/cat.jpg', file_name: 'a/cat.jpg' },
      result: {
        boxes: [
          { x: 10.5, y: 20, w: 100, h: 50.5, label: 'cat' },
          { x: 0, y: 0, w: 3, h: 3, label: 'dog' },
        ],
        imageWidth: 640,
        imageHeight: 480,
      },
    });
    expect(problems.map((one) => [one.line, one.message])).toEqual([
      [2, expect.stringContaining('crowd')],
      [4, expect.stringContaining('how large')],
    ]);
    expect(from.asks).toEqual(['size']);
    expect(from.notes.join(' ')).toContain('1 outline left out');
  });

  it('takes what is said about a box when the project asks for it, and counts the rest', async () => {
    const file = bytes(
      JSON.stringify({
        images: [{ id: 1, file_name: '/a.jpg', width: 100, height: 100, task_id: 't1' }],
        categories: [{ id: 1, name: 'car' }],
        annotations: [
          {
            id: 1,
            image_id: 1,
            category_id: 1,
            bbox: [1, 1, 10, 10],
            attributes: { hidden: true, view: 'above', occluded: false },
          },
        ],
      }),
    );
    const target: TaskSchema = {
      kind: 'bbox',
      imageField: 'image_url',
      labels: ['car'],
      minBoxSize: 4,
      attributes: {
        car: [
          { key: 'hidden', label: 'Half hidden', type: 'yes_no', required: true },
          {
            key: 'view',
            label: 'View',
            type: 'single_choice',
            choices: ['front', 'side'],
            required: false,
          },
        ],
      },
    };
    const into = await found(file, 'x.json', { target });
    expect(prepared(into).rows[0].result).toMatchObject({
      boxes: [{ label: 'car', attributes: { hidden: true } }],
    });
    // a view there is not, and something nobody asks for
    expect(into.notes.join(' ')).toContain('2 attributes of boxes left out');
    const fresh = await found(file, 'x.json');
    expect(fresh.notes.join(' ')).toContain('3 attributes of boxes left out: a new project');
  });

  it('takes the size the person gives, and what an empty picture means', async () => {
    const from = await found(fixture('coco.json'), 'x.json', { size: { width: 100, height: 90 } });
    expect(prepared(from).rows[3].result).toMatchObject({ imageWidth: 100, imageHeight: 90 });
    expect(prepared(from).rows[2].result).toBeUndefined();
    expect(prepared(from, { blank: 'nothing' }).rows[2].result).toEqual({
      boxes: [],
      imageWidth: 640,
      imageHeight: 480,
    });
  });

  it('says how many labels are too many', async () => {
    const many = Array.from({ length: 31 }, (_, i) => i + 1);
    const content = {
      images: [{ id: 1, file_name: 'a.jpg', width: 900, height: 900 }],
      categories: many.map((id) => ({ id, name: `kind ${id}` })),
      annotations: many.map((id) => ({ id, image_id: 1, category_id: id, bbox: [id, 1, 9, 9] })),
    };
    expect((await refusal(bytes(JSON.stringify(content)), 'x.json')).error).toContain('31 labels');
    content.annotations.length = 3;
    const from = await found(bytes(JSON.stringify(content)), 'x.json');
    expect(from.schema).toMatchObject({ labels: ['kind 1', 'kind 2', 'kind 3'] });
    expect(from.notes.join(' ')).toContain('28 categories');
  });
});

describe('YOLO', () => {
  it('needs the size of the pictures, and finds it in the zip', async () => {
    const files = folder('yolo');
    const without = await found(zipOf(files), 'set.zip');
    expect(without.asks).toEqual(['size']);
    expect(prepared(without).answered).toBe(0);

    const from = await found(
      zipOf({ ...files, 'images/train/one.png': png(400, 200), 'images/train/two.png': png(9, 9) }),
      'set.zip',
    );
    expect(from.schema).toMatchObject({ kind: 'bbox', labels: ['car', 'road sign'] });
    const { rows, problems } = prepared(from);
    const one = rows.find((row) => row.data.image_url === 'train/one.png');
    expect(one?.result).toEqual({
      boxes: [
        { x: 150, y: 50, w: 100, h: 100, label: 'car' },
        { x: 20, y: 10, w: 40, h: 20, label: 'road sign' },
      ],
      imageWidth: 400,
      imageHeight: 200,
    });
    const said = new Map(problems.map((problem) => [problem.where, problem.message]));
    expect(said.get('labels/train/outline.txt')).toContain('outline or a turned box');
    expect(said.get('labels/train/unknown.txt')).toContain('class 5');
    // a picture without a file and a file without a line: nobody says why
    expect(from.rows.filter((row) => row.blank).map((row) => row.data.image_url)).toEqual([
      'train/two.png',
    ]);
    expect(from.notes.join(' ')).toContain('1 box');
  });

  it('looks up the size of pictures that are here already', async () => {
    const asked: string[] = [];
    const from = await found(zipOf(folder('yolo')), 'set.zip', {
      sizes: (names) => {
        asked.push(...names);
        return Promise.resolve(new Map([['train/one', { width: 100, height: 100 }]]));
      },
    });
    expect(asked).toContain('train/one');
    expect(prepared(from).answered).toBe(1);
  });

  it('reads the names of data.yaml in all three ways, and asks when there are none', async () => {
    expect(yamlNames('nc: 2\nnames: [car, "road sign"] # two')).toEqual(['car', 'road sign']);
    expect(yamlNames("names:\n  - car\n  - 'road sign'\nnc: 2")).toEqual(['car', 'road sign']);
    expect(yamlNames('names:\n  0: car\n  1: road sign\npath: x')).toEqual(['car', 'road sign']);
    expect(yamlNames('path: x')).toEqual([]);
    const bare = zipOf({ 'labels/a.txt': '0 0.5 0.5 0.5 0.5\n' });
    expect(await refusal(bare, 'set.zip')).toMatchObject({ asks: ['names'] });
    const from = await found(bare, 'set.zip', {
      labelNames: ['car'],
      size: { width: 10, height: 10 },
    });
    expect(prepared(from).rows[0].result).toMatchObject({ boxes: [{ label: 'car' }] });
  });

  it('refuses other zips and boxes in pixels', async () => {
    expect((await refusal(zipOf({ 'a.json': '[]' }), 'x.zip')).error).toContain('out of the zip');
    expect((await refusal(zipOf({ 'a.md': 'x' }), 'x.zip')).error).toContain('no YOLO');
    const from = await found(
      zipOf({ 'classes.txt': 'car\nbus', 'labels/a.txt': '0 50 50 20 20' }),
      'x.zip',
      { size: { width: 100, height: 100 } },
    );
    expect(from.problems[0].message).toContain('counts in pixels');
  });
});

describe('picture sizes', () => {
  it('reads PNG, GIF, JPEG and WebP headers', () => {
    expect(pictureSize(png(640, 480))).toEqual({ width: 640, height: 480 });
    const gif = new Uint8Array(13);
    gif.set([...'GIF89a'].map((c) => c.charCodeAt(0)));
    gif.set([0x20, 0x03, 0x58, 0x02], 6);
    expect(pictureSize(gif)).toEqual({ width: 800, height: 600 });
    const frame = [0xff, 0xc0, 0, 11, 8, 0x02, 0x58, 0x03, 0x20, 1, 0, 0, 0, 0, 0, 0];
    expect(pictureSize(Uint8Array.from([0xff, 0xd8, ...frame]))).toEqual({
      width: 800,
      height: 600,
    });
    // held sideways: a browser shows it turned, and boxes are drawn on what it shows
    const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0];
    const exif = [...[...'Exif'].map((c) => c.charCodeAt(0)), 0, 0, ...tiff];
    const note = [0xff, 0xe1, 0, exif.length + 2, ...exif];
    expect(pictureSize(Uint8Array.from([0xff, 0xd8, ...note, ...frame]))).toEqual({
      width: 600,
      height: 800,
    });
    const webp = new Uint8Array(30);
    webp.set([...'RIFF'].map((c) => c.charCodeAt(0)));
    webp.set(
      [...'WEBPVP8X'].map((c) => c.charCodeAt(0)),
      8,
    );
    webp.set([0x1f, 0x03, 0, 0x57, 0x02, 0], 24);
    expect(pictureSize(webp)).toEqual({ width: 800, height: 600 });
  });

  it('says nothing about files that end too early or are something else', () => {
    expect(pictureSize(bytes('hello'))).toBeNull();
    expect(pictureSize(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff]))).toBeNull();
    expect(pictureSize(png(1, 1).subarray(0, 12))).toBeNull();
  });
});

const schema: TaskSchema = {
  kind: 'bbox',
  imageField: 'image_url',
  labels: ['car', 'road sign', 'tree'],
  minBoxSize: 4,
};
const boxes: BboxAnswer = {
  boxes: [
    { x: 10.3, y: 20.7, w: 100.1, h: 50.9, label: 'car' },
    { x: 1203.5, y: 700, w: 77.7, h: 33.3, label: 'road sign' },
  ],
  imageWidth: 4032,
  imageHeight: 3024,
};
const tasks: ExportTask[] = [boxes, { ...boxes, boxes: [] }, null].map((answer, i) => ({
  id: `task${i}`,
  externalId: `e${i}`,
  batch: 'b',
  data: { image_url: `https://pictures.example.com/set/p-${i}.jpg` },
  status: answer ? 'COMPLETE' : 'OPEN',
  consensus: answer as Answer | null,
  agreement: null,
  annotations: [],
}));

describe('export and import again', () => {
  it.each(['coco', 'yolo'])('gives the same boxes for %s', async (name) => {
    const from = await found(
      await exported(name, schema, tasks),
      name === 'coco' ? 'x.json' : 'x.zip',
    );
    expect(from.ours).toBe(true);
    expect(from.schema).toMatchObject({ labels: schema.labels });
    const { rows } = prepared(from, { blank: 'nothing' });
    const result = (i: number) =>
      rows.find((row) => row.data.image_url === tasks[i].data.image_url);
    expect(result(0)?.result).toEqual(tasks[0].consensus);
    expect(result(1)?.result).toEqual(tasks[1].consensus);
    expect(result(2)).toBeDefined();
    expect(result(2)?.result).toBeUndefined();
  });
});
