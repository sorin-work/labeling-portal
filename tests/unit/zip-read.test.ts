import { crc32, deflateRawSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { ZipWriter } from '~/domain/zip';
import { readZipDirectory, readZipEntry, ZipProblem } from '~/domain/zip-read';

const encoder = new TextEncoder();

type Made = {
  name: string;
  body: Uint8Array;
  /** what the headers claim instead of the truth */
  size?: number;
  flags?: number;
  method?: number;
  crc?: number;
  offset?: number;
  extra?: number;
};

/** A zip with headers that say whatever a test wants. */
function makeZip(files: Made[], comment = ''): Uint8Array {
  const parts: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let at = 0;
  for (const file of files) {
    const name = encoder.encode(file.name);
    const method = file.method ?? 8;
    const body = method === 8 ? deflateRawSync(file.body) : file.body;
    const fields = (v: DataView, from: number) => {
      v.setUint16(from, 20, true);
      v.setUint16(from + 2, file.flags ?? 0x0800, true);
      v.setUint16(from + 4, method, true);
      v.setUint32(from + 10, file.crc ?? crc32(file.body), true);
      v.setUint32(from + 14, body.length, true);
      v.setUint32(from + 18, file.size ?? file.body.length, true);
      v.setUint16(from + 22, name.length, true);
    };
    const local = new Uint8Array(30 + name.length + (file.extra ?? 0) + body.length);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    fields(l, 4);
    l.setUint16(28, file.extra ?? 0, true);
    local.set(name, 30);
    local.set(body, 30 + name.length + (file.extra ?? 0));
    const central = new Uint8Array(46 + name.length);
    const c = new DataView(central.buffer);
    c.setUint32(0, 0x02014b50, true);
    fields(c, 6);
    c.setUint32(42, file.offset ?? at, true);
    central.set(name, 46);
    parts.push(local);
    directory.push(central);
    at += local.length;
  }
  const end = new Uint8Array(22 + comment.length);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, files.length, true);
  e.setUint16(10, files.length, true);
  e.setUint32(
    12,
    directory.reduce((n, d) => n + d.length, 0),
    true,
  );
  e.setUint32(16, at, true);
  e.setUint16(20, comment.length, true);
  end.set(encoder.encode(comment), 22);
  return Buffer.concat([...parts, ...directory, end]);
}

const reader = (zip: Uint8Array) => async (start: number, end: number) => zip.subarray(start, end);
const list = (zip: Uint8Array) => readZipDirectory(zip.length, reader(zip));
const body = encoder.encode('some text, some text, some text');

async function unpack(zip: Uint8Array, name: string, max = 1e6) {
  const entry = (await list(zip)).find((e) => e.name === name)!;
  return new TextDecoder().decode(await readZipEntry(entry, reader(zip), max));
}

describe('reading a zip', () => {
  it('reads what the writer of the exports writes', async () => {
    const writer = new ZipWriter();
    const zip = Buffer.concat([
      writer.add('a.txt', body),
      writer.add('folder/b.txt', 'x'),
      writer.finish(),
    ]);
    expect((await list(zip)).map((e) => [e.name, e.size])).toEqual([
      ['a.txt', body.length],
      ['folder/b.txt', 1],
    ]);
    expect(await unpack(zip, 'a.txt')).toBe('some text, some text, some text');
    expect(await unpack(zip, 'folder/b.txt')).toBe('x');
  });

  it('leaves folders out, and reads past extra data and a comment', async () => {
    const zip = makeZip(
      [
        { name: 'folder/', body: new Uint8Array(), method: 0 },
        { name: 'folder/a.txt', body, extra: 28 },
      ],
      'made by hand',
    );
    expect((await list(zip)).map((e) => e.name)).toEqual(['folder/a.txt']);
    expect(await unpack(zip, 'folder/a.txt')).toContain('some text');
  });

  it('refuses the whole archive for one path that climbs', async () => {
    for (const name of ['../a.jpg', 'a/../../b.jpg', '/etc/a.jpg', 'a\\..\\b.jpg', './a', '']) {
      const zip = makeZip([
        { name: 'good.jpg', body },
        { name, body },
      ]);
      await expect(list(zip), name).rejects.toThrow('unsafe path');
    }
  });

  it('refuses entries that share their bytes, and two with one name', async () => {
    const shared = makeZip([
      { name: 'a', body },
      { name: 'b', body, offset: 0 },
    ]);
    await expect(list(shared)).rejects.toThrow('damaged');
    const twice = makeZip([
      { name: 'a', body },
      { name: 'a', body },
    ]);
    await expect(list(twice)).rejects.toThrow('two files named');
  });

  it('refuses too many files before it reads the directory', async () => {
    const zip = makeZip([{ name: 'a', body }]);
    new DataView(zip.buffer, zip.byteOffset).setUint16(zip.length - 12, 10_001, true);
    new DataView(zip.buffer, zip.byteOffset).setUint16(zip.length - 14, 10_001, true);
    let read = 0;
    await expect(
      readZipDirectory(zip.length, async (start, end) => {
        read += 1;
        return zip.subarray(start, end);
      }),
    ).rejects.toThrow('at most 10,000');
    expect(read).toBe(1);
  });

  it('does not unpack a bomb: by its ratio, its size, or a false claim about it', async () => {
    const zeros = new Uint8Array(3 * 1024 * 1024);
    const bomb = makeZip([{ name: 'a', body: zeros }]);
    await expect(unpack(bomb, 'a', 1e9)).rejects.toThrow('too tightly');
    await expect(unpack(bomb, 'a', 1024)).rejects.toThrow('too large');
    // says it is small and is not: unpacking stops at what it says
    const liar = makeZip([{ name: 'a', body: zeros, size: 10_000 }]);
    await expect(unpack(liar, 'a')).rejects.toThrow('larger than the zip says');
  });

  it('refuses what is encrypted, packed another way, damaged or no zip', async () => {
    await expect(unpack(makeZip([{ name: 'a', body, flags: 1 }]), 'a')).rejects.toThrow(
      'encrypted',
    );
    await expect(unpack(makeZip([{ name: 'a', body, method: 12 }]), 'a')).rejects.toThrow(
      'packed in a way',
    );
    await expect(unpack(makeZip([{ name: 'a', body, crc: 1 }]), 'a')).rejects.toThrow('damaged');
    const zip = makeZip([{ name: 'a', body }]);
    await expect(list(zip.subarray(0, zip.length - 5))).rejects.toThrow('not a zip');
    await expect(list(zip.subarray(10))).rejects.toBeInstanceOf(ZipProblem);
    await expect(list(encoder.encode('hello'))).rejects.toThrow('not a zip');
    await expect(list(new Uint8Array())).rejects.toThrow('not a zip');
  });
});
