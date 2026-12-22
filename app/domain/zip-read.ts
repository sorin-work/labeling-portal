import { promisify } from 'node:util';
import { crc32, inflateRaw } from 'node:zlib';

/**
 * Reads a zip somebody uploaded, which may have been made to do harm. It is
 * never unpacked to a disk: the directory at its end is read first, and then
 * single files, one at a time, into memory. What an archive says about itself
 * is checked before a byte is unpacked and again after.
 *
 * - `../`, absolute paths and backslashes in a name refuse the archive.
 * - A file that claims a size over the limit, or that shrank more than
 *   `MAX_RATIO` times, is not unpacked. Unpacking stops at the claimed size,
 *   so a false claim does not help.
 * - Entries that share their bytes (one block unpacked thousands of times)
 *   refuse the archive.
 * - Encrypted, multi-part and zip64 archives are refused, and links are just
 *   files that hold a path.
 */

export const MAX_ZIP_FILES = 10_000;
/** Pictures hardly shrink at all; a hundred times is far beyond any. */
export const MAX_RATIO = 100;
/** Small files may shrink more: a plain icon of a few kilobytes does. */
const RATIO_FROM = 1024 * 1024;
/** Room for `MAX_ZIP_FILES` names with what tools write next to them. */
const MAX_DIRECTORY_BYTES = 8 * 1024 * 1024;

const inflate = promisify(inflateRaw);

/** Bytes `start` to `end` (excluded) of the archive. */
export type ReadBytes = (start: number, end: number) => Promise<Uint8Array>;

export type ZipEntry = {
  name: string;
  /** what the directory says the file has when unpacked */
  size: number;
  packed: number;
  method: number;
  encrypted: boolean;
  crc: number;
  offset: number;
};

export class ZipProblem extends Error {}

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function isSafePath(name: string): boolean {
  if (name === '' || name.includes('\\') || name.includes('\u0000')) return false;
  return name.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

const DAMAGED = 'The zip is damaged or did not arrive completely.';
const ZIP64 = 'Zip files in the zip64 format are not read. Make several smaller ones.';

/** The files of an archive of `size` bytes, without its folders. */
export async function readZipDirectory(size: number, read: ReadBytes): Promise<ZipEntry[]> {
  // the record that ends the archive is followed by a comment of up to 64 KB
  const tailAt = Math.max(0, size - 22 - 0xffff);
  const tail = await read(tailAt, size);
  const end = view(tail);
  let at = tail.length - 22;
  while (at >= 0) {
    const ends =
      at + 22 + (end.getUint32(at, true) === 0x06054b50 ? end.getUint16(at + 20, true) : -1);
    if (ends === tail.length) break;
    at -= 1;
  }
  if (at < 0) throw new ZipProblem('This is not a zip file, or it did not arrive completely.');
  const count = end.getUint16(at + 10, true);
  const length = end.getUint32(at + 12, true);
  const start = end.getUint32(at + 16, true);
  if (count === 0xffff || length === 0xffffffff || start === 0xffffffff)
    throw new ZipProblem(ZIP64);
  if (end.getUint16(at + 4, true) !== 0 || end.getUint16(at + 8, true) !== count) {
    throw new ZipProblem('Zip files in several parts are not read.');
  }
  if (count > MAX_ZIP_FILES || length > MAX_DIRECTORY_BYTES) {
    throw new ZipProblem(`A zip can hold at most ${MAX_ZIP_FILES.toLocaleString('en-US')} files.`);
  }
  if (start + length > tailAt + at) throw new ZipProblem(DAMAGED);

  const directory = await read(start, start + length);
  const head = view(directory);
  const entries: ZipEntry[] = [];
  const names = new Set<string>();
  const taken: Array<[number, number]> = [];
  let pos = 0;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > directory.length || head.getUint32(pos, true) !== 0x02014b50) {
      throw new ZipProblem(DAMAGED);
    }
    const nameLength = head.getUint16(pos + 28, true);
    const next =
      pos + 46 + nameLength + head.getUint16(pos + 30, true) + head.getUint16(pos + 32, true);
    if (next > directory.length) throw new ZipProblem(DAMAGED);
    const entry: ZipEntry = {
      // a name in an old code page comes out with marks in it and is matched by no row
      name: new TextDecoder().decode(directory.subarray(pos + 46, pos + 46 + nameLength)),
      encrypted: (head.getUint16(pos + 8, true) & 1) !== 0,
      method: head.getUint16(pos + 10, true),
      crc: head.getUint32(pos + 16, true),
      packed: head.getUint32(pos + 20, true),
      size: head.getUint32(pos + 24, true),
      offset: head.getUint32(pos + 42, true),
    };
    pos = next;
    if ([entry.packed, entry.size, entry.offset].includes(0xffffffff)) throw new ZipProblem(ZIP64);
    const folder = entry.name.endsWith('/');
    if (!isSafePath(folder ? entry.name.slice(0, -1) : entry.name)) {
      throw new ZipProblem(
        'The zip has a file with an unsafe path (a “..”, a backslash or a path from the root). Nothing was read from it.',
      );
    }
    taken.push([entry.offset, entry.offset + 30 + nameLength + entry.packed]);
    if (folder) continue;
    if (names.has(entry.name)) throw new ZipProblem(`The zip has two files named “${entry.name}”.`);
    names.add(entry.name);
    entries.push(entry);
  }
  taken.sort((a, b) => a[0] - b[0]);
  taken.forEach(([, to], i) => {
    if (to > (taken[i + 1]?.[0] ?? start)) throw new ZipProblem(DAMAGED);
  });
  return entries;
}

/** Why a file of the archive is not unpacked, from what the directory says; null when it can be. */
export function entryProblem(entry: ZipEntry, maxBytes: number): string | null {
  if (entry.encrypted) return 'is encrypted';
  if (entry.method !== 0 && entry.method !== 8) return 'is packed in a way that is not read';
  if (entry.method === 0 && entry.packed !== entry.size) return 'is damaged';
  if (entry.size > maxBytes) return 'is too large';
  if (entry.size > RATIO_FROM && entry.size > entry.packed * MAX_RATIO) {
    return 'is packed too tightly to be a picture';
  }
  // deflate never makes a file much larger than it was
  if (entry.packed > entry.size + 1024 + entry.size / 100) return 'is damaged';
  return null;
}

/** One file, unpacked. Never more than its entry says, and that is at most `maxBytes`. */
export async function readZipEntry(
  entry: ZipEntry,
  read: ReadBytes,
  maxBytes: number,
): Promise<Uint8Array> {
  const problem = entryProblem(entry, maxBytes);
  if (problem) throw new ZipProblem(problem);
  const header = await read(entry.offset, entry.offset + 30);
  if (header.length < 30 || view(header).getUint32(0, true) !== 0x04034b50) {
    throw new ZipProblem('is damaged');
  }
  // the header in front of the file has a name and extra data of its own length
  const at =
    entry.offset + 30 + view(header).getUint16(26, true) + view(header).getUint16(28, true);
  const packed = await read(at, at + entry.packed);
  let bytes: Uint8Array = packed;
  if (entry.method === 8) {
    try {
      bytes = await inflate(packed, { maxOutputLength: Math.max(1, entry.size) });
    } catch {
      throw new ZipProblem('is damaged, or larger than the zip says');
    }
  }
  if (bytes.length !== entry.size || crc32(bytes) !== entry.crc) throw new ZipProblem('is damaged');
  return bytes;
}
