import { describe, expect, it } from 'vitest';

import {
  fileFinder,
  fileNamesOf,
  isFileName,
  notAPicture,
  pictureType,
  uploadKind,
} from '~/domain/files';
import { parseImport } from '~/domain/import';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';

const bytes = (text: string) => Uint8Array.from(text, (ch) => ch.charCodeAt(0));

describe('names of files', () => {
  it('takes relative names, with folders and spaces', () => {
    for (const name of ['cat-01.jpg', 'night/IMG 0001.JPG', 'größe.png', 'a..b.png', '.hidden/a']) {
      expect(isFileName(name), name).toBe(true);
    }
  });

  it('refuses addresses and everything that could climb', () => {
    const bad = [
      '',
      ' cat.jpg',
      'cat.jpg ',
      '../cat.jpg',
      'a/../../b.jpg',
      './a.jpg',
      'a//b.jpg',
      'a/',
      '/etc/passwd',
      '//host/a.jpg',
      'a\\b.jpg',
      'C:\\a.jpg',
      'c:a.jpg',
      'https://x.test/a.jpg',
      'javascript:alert(1)',
      'data:image/png;base64,AA',
      'a\u0000.jpg',
      'a\nb.jpg',
      'a'.repeat(256),
      7,
      null,
    ];
    for (const name of bad) expect(isFileName(name), String(name)).toBe(false);
  });

  it('reads the names of a task from the fields shown as pictures only', () => {
    const { bbox, text_classification } = SCHEMA_TEMPLATES;
    expect(fileNamesOf(bbox, { image_url: 'a.jpg', note: 'b.jpg' })).toEqual(['a.jpg']);
    expect(fileNamesOf(bbox, { image_url: 'https://x.test/a.jpg' })).toEqual([]);
    expect(fileNamesOf(bbox, null)).toEqual([]);
    expect(fileNamesOf(text_classification, { text: 'a.jpg' })).toEqual([]);
  });

  it('tells zips and pictures apart by name', () => {
    expect(uploadKind('a.ZIP')).toBe('zip');
    expect(uploadKind('a.jpeg')).toBe('picture');
    for (const name of ['a.svg', 'a.html', 'zip', 'a.tiff', 'a.jpg.exe']) {
      expect(uploadKind(name), name).toBeNull();
    }
  });

  it('finds the file a row means in an upload', () => {
    const find = fileFinder(['photos/a.jpg', 'photos/day/b.jpg', 'photos/night/b.jpg', 'c.jpg']);
    expect(find('a.jpg')).toEqual({ ok: true, name: 'photos/a.jpg' });
    expect(find('photos/a.jpg')).toEqual({ ok: true, name: 'photos/a.jpg' });
    expect(find('night/b.jpg')).toEqual({ ok: true, name: 'photos/night/b.jpg' });
    expect(find('b.jpg')).toEqual({ ok: false, why: 'many' });
    expect(find('.jpg')).toEqual({ ok: false, why: 'none' });
    expect(find('other/c.jpg')).toEqual({ ok: false, why: 'none' });
  });
});

describe('what the first bytes say', () => {
  it('knows the pictures a browser shows', () => {
    expect(pictureType(bytes('\xff\xd8\xff\xe0..'))).toBe('image/jpeg');
    expect(pictureType(bytes('\x89PNG\r\n\x1a\n..'))).toBe('image/png');
    expect(pictureType(bytes('GIF89a..'))).toBe('image/gif');
    expect(pictureType(bytes('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(pictureType(bytes('\0\0\0\x1cftypavif'))).toBe('image/avif');
  });

  it('refuses everything else and says what it is', () => {
    const svg = bytes('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg">');
    const html = bytes('<!DOCTYPE html><script>alert(1)</script>');
    for (const file of [
      svg,
      html,
      bytes('MZ'),
      bytes(''),
      bytes('RIFF\0\0\0\0WAVE'),
      bytes('BM'),
    ]) {
      expect(pictureType(file)).toBeNull();
    }
    expect(notAPicture(svg)).toContain('SVG');
    expect(notAPicture(html)).toContain('web page');
    expect(notAPicture(bytes('MZ'))).toContain('not a JPEG');
  });
});

describe('an import whose rows name files', () => {
  const rows = '{"image_url":"a.jpg"}\n{"image_url":"b.jpg"}\n{"image_url":"javascript:x"}\n';
  const read = (fileProblem?: (name: string) => string | null) =>
    parseImport(rows, 'JSONL', SCHEMA_TEMPLATES.bbox, { fileProblem });

  it('refuses names as before where no files are kept', () => {
    const message = 'image_url must be a public http(s) URL or a path starting with /';
    expect(read().errors.map((e) => e.message)).toEqual([message, message, message]);
  });

  it('asks about a name, and never about an address', () => {
    const asked: string[] = [];
    const result = read((name) => {
      asked.push(name);
      return name === 'a.jpg' ? null : `names “${name}”, which is missing`;
    });
    expect(asked).toEqual(['a.jpg', 'b.jpg']);
    expect(result.rows.map((r) => r.data.image_url)).toEqual(['a.jpg']);
    expect(result.errors).toEqual([
      { line: 2, message: 'image_url names “b.jpg”, which is missing' },
      {
        line: 3,
        message:
          'image_url must be a public http(s) URL, a path starting with / or the name of a file',
      },
    ]);
  });
});
