import { pictureFields } from './task-picture';
import type { TaskSchema } from './task-schema';

/**
 * Pictures the installation keeps itself: what a row may call one, what a
 * picture is, and how much of it there may be. A row names a file
 * (`cat-01.jpg`, `night/cat-01.jpg`) where it could give an address, and the
 * name is all that a task ever stores. Pure, and safe for the browser.
 */

/** The largest picture that is kept. */
export const MAX_PICTURE_BYTES = 20 * 1024 * 1024;
/** The most one import may bring, packed and unpacked. */
export const MAX_FILES_BYTES = 500 * 1024 * 1024;
/** What one person may have sent and not yet imported, over all projects. */
export const MAX_OPEN_UPLOAD_BYTES = 2 * MAX_FILES_BYTES;
/** How many files one import may send; a zip counts as one. */
export const MAX_UPLOADS = 500;
/** How long an upload waits for its import. */
export const UPLOAD_KEPT_MS = 24 * 3600_000;

const NAME_LENGTH = 255;

/**
 * Whether a value of a row could name a file, as opposed to an address: a
 * relative path with forward slashes, without `.` and `..`, control
 * characters or spaces around it. It is only ever compared with other names.
 * No file on disk and no object in a bucket is called after it.
 */
export function isFileName(value: unknown): value is string {
  if (typeof value !== 'string' || value === '' || value.length > NAME_LENGTH) return false;
  if (value.trim() !== value || value.includes('\\') || isAddress(value)) return false;
  if ([...value].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) return false;
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/** An address of any scheme or a path on this site, also one that is refused (`javascript:`, `//host`). */
export function isAddress(value: string): boolean {
  return /^(\/|[a-z][a-z0-9+.-]*:)/i.test(value);
}

/** The files a task names in the fields it shows as pictures. */
export function fileNamesOf(schema: TaskSchema, data: unknown): string[] {
  const record = (data ?? {}) as Record<string, unknown>;
  return [
    ...new Set(
      pictureFields(schema)
        .map((field) => record[field])
        .filter(isFileName),
    ),
  ];
}

export const PICTURE_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
} as const;

export type PictureType = keyof typeof PICTURE_TYPES;

export function isPictureType(type: string): type is PictureType {
  return Object.hasOwn(PICTURE_TYPES, type);
}

const PICTURE_NAME = /\.(jpe?g|png|gif|webp|avif)$/i;
const ZIP_NAME = /\.zip$/i;

/** What an upload is taken for, from its name; what is in it is looked at later. */
export function uploadKind(name: string): 'zip' | 'picture' | null {
  if (ZIP_NAME.test(name)) return 'zip';
  return PICTURE_NAME.test(name) ? 'picture' : null;
}

const ascii = (bytes: Uint8Array, from: number, to: number) =>
  String.fromCharCode(...bytes.subarray(from, to));

/**
 * What kind of picture the bytes are, from the first of them. The name and
 * what the browser said count for nothing. SVG is a document that can carry
 * scripts, so it is not among them.
 */
export function pictureType(bytes: Uint8Array): PictureType | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (ascii(bytes, 0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
  if (/^GIF8[79]a$/.test(ascii(bytes, 0, 6))) return 'image/gif';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp';
  if (ascii(bytes, 4, 8) === 'ftyp' && /^avi[fs]$/.test(ascii(bytes, 8, 12))) return 'image/avif';
  return null;
}

/** Why bytes that are no picture are refused, for the list of problems. */
export function notAPicture(bytes: Uint8Array): string {
  const start = new TextDecoder().decode(bytes.subarray(0, 1024)).toLowerCase();
  if (/<svg[\s>]/.test(start)) return 'is an SVG, which can carry scripts. Save it as PNG';
  if (/<(!doctype|html|script|body)\b/.test(start)) return 'is a web page, not a picture';
  return 'is not a JPEG, PNG, GIF, WebP or AVIF picture';
}

export type FoundFile = { ok: true; name: string } | { ok: false; why: 'none' | 'many' };

/**
 * The file of an upload that a row means. Its whole name comes first. A zip of
 * a folder has the folder in front of every name, so the end of a path will do
 * when only one file ends like that.
 */
export function fileFinder(names: Iterable<string>): (wanted: string) => FoundFile {
  const all = new Set(names);
  const byLast = new Map<string, string[]>();
  for (const name of all) {
    const last = name.slice(name.lastIndexOf('/') + 1);
    byLast.set(last, [...(byLast.get(last) ?? []), name]);
  }
  return (wanted) => {
    if (all.has(wanted)) return { ok: true, name: wanted };
    const last = wanted.slice(wanted.lastIndexOf('/') + 1);
    const ends = (byLast.get(last) ?? []).filter((name) => name.endsWith(`/${wanted}`));
    if (ends.length === 1) return { ok: true, name: ends[0] };
    return { ok: false, why: ends.length ? 'many' : 'none' };
  };
}

/** "3.4 MB", for messages about sizes. */
export function megabytes(bytes: number): string {
  const mb = bytes / 1024 / 1024;
  return `${mb >= 10 || Number.isInteger(mb) ? Math.round(mb) : mb.toFixed(1)} MB`;
}
