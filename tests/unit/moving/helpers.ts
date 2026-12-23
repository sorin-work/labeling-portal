import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { findExportFormat, type ExportTask } from '~/domain/export';
import type { Found, ReadOptions } from '~/domain/moving/common';
import { prepareRows, type PrepareOptions } from '~/domain/moving/prepare';
import { readMove } from '~/domain/moving/read';
import type { TaskSchema } from '~/domain/task-schema';
import { ZipWriter } from '~/domain/zip';

const DIR = path.join(import.meta.dirname, '../../fixtures/moving');

export const fixture = (name: string) => new Uint8Array(readFileSync(path.join(DIR, name)));
export const bytes = (text: string) => new TextEncoder().encode(text);

export function zipOf(files: Record<string, Uint8Array | string>): Uint8Array {
  const zip = new ZipWriter();
  return Buffer.concat([
    ...Object.entries(files).map(([name, body]) => zip.add(name, body)),
    zip.finish(),
  ]);
}

/** The files of a folder of the fixtures, by their path in it. */
export function folder(name: string, below = ''): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  for (const entry of readdirSync(path.join(DIR, name, below))) {
    const at = path.join(below, entry);
    if (statSync(path.join(DIR, name, at)).isDirectory()) Object.assign(files, folder(name, at));
    else files[at] = fixture(path.join(name, at));
  }
  return files;
}

export async function found(
  content: Uint8Array,
  filename: string,
  options: ReadOptions = {},
): Promise<Found> {
  const result = await readMove(content, filename, options);
  if (!result.ok) throw new Error(result.error);
  return result.found;
}

export async function refusal(content: Uint8Array, filename: string, options: ReadOptions = {}) {
  const result = await readMove(content, filename, options);
  if (result.ok) throw new Error('It was read');
  return result;
}

/** The download of this app's export in one of its formats. */
export async function exported(
  name: string,
  schema: TaskSchema,
  tasks: ExportTask[],
): Promise<Uint8Array> {
  const format = findExportFormat(name);
  if (!format) throw new Error(`No export format ${name}`);
  const parts: Uint8Array[] = [];
  const list = (async function* () {
    await Promise.resolve();
    yield* tasks;
  })();
  const context = { schema, projectName: 'P', now: new Date('2026-01-02T03:04:05Z') };
  for await (const chunk of format.write(context, list)) {
    parts.push(typeof chunk === 'string' ? bytes(chunk) : chunk);
  }
  return Buffer.concat(parts);
}

const USUAL: PrepareOptions = {
  as: 'done',
  open: 'keep',
  blank: 'open',
  picture: (value) => ({ ok: true, value }),
};

export function prepared(from: Found, options: Partial<PrepareOptions> = {}, schema?: TaskSchema) {
  const result = prepareRows(schema ?? from.schema!, from, { ...USUAL, ...options });
  if (!result.ok) throw new Error(result.error);
  return result.prepared;
}
