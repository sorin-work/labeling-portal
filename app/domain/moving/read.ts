import { decodeUpload, detectFormat, readRecords } from '../import';
import {
  entryProblem,
  readZipDirectory,
  readZipEntry,
  ZipProblem,
  type ZipEntry,
} from '../zip-read';

import { isCoco, readCoco } from './coco';
import { isObject, MAX_MOVE_BYTES, type ReadOptions, type ReadResult } from './common';
import { isConll, readConll } from './conll';
import { readHuggingFace } from './hugging-face';
import { isLabelStudio, readLabelStudio } from './label-studio';
import { pictureSize } from './picture-size';
import { isPortalCsv, isPortalLine, readPortal } from './portal';
import { isYolo, labelFiles, readYolo, type Archive } from './yolo';

/**
 * Finds out which tool wrote a file, from what is in it, and reads it. The
 * person does not have to say it: no two of these formats look alike.
 */

const fail = (error: string): ReadResult => ({ ok: false, error });

const starts = (bytes: Uint8Array, text: string) =>
  [...text].every((character, i) => bytes[i] === character.charCodeAt(0));

const PARQUET =
  'This is a Parquet file, which is not read here. With Python: datasets.load_dataset("parquet", data_files="file.parquet")["train"].to_json("file.jsonl"), and then take the .jsonl file.';

/** All text of an archive together may have this much, however well it was packed. */
const MAX_TEXT = MAX_MOVE_BYTES;

async function readArchive(bytes: Uint8Array, options: ReadOptions): Promise<ReadResult> {
  const read = (start: number, end: number) => Promise.resolve(bytes.subarray(start, end));
  let entries: ZipEntry[];
  try {
    entries = await readZipDirectory(bytes.length, read);
  } catch (error) {
    if (error instanceof ZipProblem) return fail(error.message);
    throw error;
  }
  const usable = entries.filter(({ name }) => !/(^|\/)(__MACOSX\/|\.)/.test(name));
  const names = usable.map((entry) => entry.name);
  if (!isYolo(names)) {
    return fail(
      names.some((name) => /\.(json|jsonl|csv|conll)$/i.test(name))
        ? 'Take the file out of the zip: only YOLO comes as a zip here.'
        : 'This zip has no YOLO label files (.txt) in it.',
    );
  }
  const byName = new Map(usable.map((entry) => [entry.name, entry]));
  const total = usable
    .filter(({ name }) => !/\.(jpe?g|png|gif|webp|avif|bmp|tiff?)$/i.test(name))
    .reduce((sum, entry) => sum + entry.size, 0);
  if (total > MAX_TEXT) return fail('The text files in the zip have more than 20 MB together.');
  if (labelFiles(names).some((name) => entryProblem(byName.get(name)!, MAX_TEXT) !== null)) {
    return fail('Some files in the zip are encrypted or packed in a way that is not read.');
  }
  const archive: Archive = {
    names,
    text: async (name) => {
      const content = await readZipEntry(byName.get(name)!, read, MAX_TEXT);
      return new TextDecoder('utf-8', { fatal: true }).decode(content).replace(/^\ufeff/, '');
    },
    size: async (name) => {
      try {
        return pictureSize(await readZipEntry(byName.get(name)!, read, MAX_MOVE_BYTES));
      } catch (error) {
        // a picture that cannot be unpacked is one without a size
        if (error instanceof ZipProblem) return null;
        throw error;
      }
    },
  };
  try {
    return await readYolo(archive, options);
  } catch (error) {
    if (error instanceof ZipProblem) return fail(`A file in the zip ${error.message}.`);
    // the list of the classes is not text
    if (error instanceof TypeError)
      return fail('The list of classes in the zip is not UTF-8 text.');
    throw error;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export async function readMove(
  bytes: Uint8Array,
  filename: string,
  options: ReadOptions = {},
): Promise<ReadResult> {
  if (bytes.length > MAX_MOVE_BYTES) return fail('Files can be at most 20 MB.');
  if (starts(bytes, 'PK')) return readArchive(bytes, options);
  if (starts(bytes, 'PAR1')) return fail(PARQUET);
  const decoded = decodeUpload(bytes, MAX_MOVE_BYTES);
  if (!decoded.ok) return fail(decoded.error);
  const text = decoded.text.replace(/^\ufeff/, '');
  const start = text.trimStart()[0];

  if (start === '[' || start === '{') {
    const whole = parseJson(text);
    if (isLabelStudio(whole)) return readLabelStudio(whole, options);
    if (isCoco(whole)) return readCoco(whole, options);
    if (whole === undefined || isPortalLine(whole)) {
      const first = parseJson(text.slice(0, (text.indexOf('\n') + 1 || text.length + 1) - 1));
      if (isPortalLine(first)) return readPortal(text, 'jsonl', options);
    } else if (isObject(whole) && 'images' in whole) {
      return fail('This looks like COCO, but it has no list of annotations.');
    }
  } else {
    if (isConll(text)) return readConll(text, options);
    if (isPortalCsv(text)) return readPortal(text, 'csv', options);
  }

  const format = detectFormat(filename, text);
  const { records, errors } = readRecords(text, format);
  const unit = format === 'JSON' ? 'item' : 'line';
  // nothing in it is a row, so it is not a table at all
  if (records.length === 0) {
    return fail(
      `This is no file of Label Studio, COCO, YOLO, CoNLL or a table of a data set.${errors[0] ? ` ${unit} ${errors[0].line}: ${errors[0].message}.` : ''}`,
    );
  }
  const result = readHuggingFace(records, unit, options);
  if (result.ok) {
    result.found.problems.push(
      ...errors.map(({ line, message }) => ({ line, message, loss: 'left_out' as const })),
    );
  }
  return result;
}
