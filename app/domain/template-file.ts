import { pictureHosts } from './markdown';
import {
  hasUnstorableText,
  isObject,
  readSetup,
  refusedKey,
  SETUP_PARTS,
  type ProjectSetup,
} from './project-setup';
import type { TaskSchema } from './task-schema';

/**
 * A project template as a file, for taking it to another organisation or
 * another installation. The file is JSON with a version. What is in it comes
 * from `SETUP_PARTS` alone, so pay, people, ids, dates and budgets cannot get
 * into one.
 *
 * A file that is read is untrusted. It has a size limit, every setting is
 * held against the rules of its form, and a key that is not known is an error
 * and not dropped in silence: it may be a setting that a newer version has,
 * or a slip of the pen in a file written by hand.
 */

export const TEMPLATE_FORMAT = 'labeling-portal/project-template';
/**
 * Goes up when a file no longer means the same to an older version. A new
 * setting does not need that: an older version names it and refuses, and a
 * file without it gets the usual value.
 */
export const TEMPLATE_VERSION = 1;
export const MAX_TEMPLATE_BYTES = 2 * 1024 * 1024;
/** How many problems a refusal lists before it only counts the rest. */
const MAX_PROBLEMS = 15;

export const MIN_TEMPLATE_NAME = 3;
export const MAX_TEMPLATE_NAME = 120;
export const MAX_TEMPLATE_DESCRIPTION = 500;

export type TemplateLabel = { name: string; description: string };
export type LabelErrors = { name?: string; description?: string };

/** The name and the description of a template, from a form or a file. */
export function readTemplateLabel(
  name: unknown,
  description: unknown,
): { ok: true; value: TemplateLabel } | { ok: false; errors: LabelErrors } {
  const value = {
    name: typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '',
    description: typeof description === 'string' ? description.trim() : '',
  };
  const errors: LabelErrors = {};
  if (value.name.length < MIN_TEMPLATE_NAME) {
    errors.name = `Give the template a name of at least ${MIN_TEMPLATE_NAME} characters`;
  } else if (value.name.length > MAX_TEMPLATE_NAME) {
    errors.name = `Keep the name to ${MAX_TEMPLATE_NAME} characters`;
  } else if (hasUnstorableText(value.name)) {
    errors.name = 'The name has a character that cannot be stored';
  }
  if (value.description.length > MAX_TEMPLATE_DESCRIPTION) {
    errors.description = `Keep the description to ${MAX_TEMPLATE_DESCRIPTION} characters`;
  } else if (hasUnstorableText(value.description)) {
    errors.description = 'The description has a character that cannot be stored';
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value };
}

export type TemplateFile = TemplateLabel & { setup: ProjectSetup };

export function writeTemplateFile({ name, description, setup }: TemplateFile): string {
  const settings = Object.fromEntries(SETUP_PARTS.map((part) => [part, setup[part]]));
  const file = {
    format: TEMPLATE_FORMAT,
    version: TEMPLATE_VERSION,
    name,
    description,
    settings,
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

const TOP_KEYS = ['format', 'version', 'name', 'description', 'settings'];

export type ReadTemplateFile =
  { ok: true; template: TemplateFile } | { ok: false; problems: string[]; more: number };

/** Reads an uploaded file. It is taken as a whole or not at all. */
export function readTemplateFile(bytes: Uint8Array): ReadTemplateFile {
  const refuse = (...problems: string[]): ReadTemplateFile => ({
    ok: false,
    problems: problems.slice(0, MAX_PROBLEMS),
    more: Math.max(0, problems.length - MAX_PROBLEMS),
  });
  if (bytes.length === 0) return refuse('The file is empty.');
  if (bytes.length > MAX_TEMPLATE_BYTES) return refuse(TOO_LARGE);

  let value: unknown;
  try {
    // the decoder drops a byte order mark by itself
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return refuse('The file is not JSON in UTF-8.');
  }
  if (!isObject(value)) return refuse('The file is not a project template.');
  if (value.format !== TEMPLATE_FORMAT) {
    return refuse(
      typeof value.kind === 'string'
        ? 'This is the schema of a task page, not a template. Paste it on the JSON tab of a new project.'
        : `The file is not a project template: “format” should be “${TEMPLATE_FORMAT}”.`,
    );
  }
  if (value.version !== TEMPLATE_VERSION) {
    return refuse(
      typeof value.version === 'number' && value.version > TEMPLATE_VERSION
        ? `The file has format version ${value.version}, from a newer version of the app. This one reads version ${TEMPLATE_VERSION}.`
        : `The file has no format version this app reads. It should be ${TEMPLATE_VERSION}.`,
    );
  }

  const problems = Object.keys(value)
    .filter((key) => !TOP_KEYS.includes(key))
    .map(refusedKey);
  const label = readTemplateLabel(value.name, value.description);
  if (!label.ok) {
    problems.push(...Object.entries(label.errors).map(([field, error]) => `${field}: ${error}`));
  }
  if (value.description !== undefined && typeof value.description !== 'string') {
    problems.push('description: must be a text');
  }
  if (value.settings === undefined) problems.push('settings: is missing');
  else {
    const { setup, problems: wrong } = readSetup(value.settings);
    problems.push(...wrong);
    if (setup && label.ok && problems.length === 0) {
      return { ok: true, template: { ...label.value, setup } };
    }
  }
  return refuse(...problems);
}

export const TOO_LARGE = `Template files can be at most ${MAX_TEMPLATE_BYTES / 1024 / 1024} MB.`;

/** The Markdown a manager wrote into a schema, which annotators see rendered. */
function schemaTexts(schema: TaskSchema): string[] {
  switch (schema.kind) {
    case 'form':
      return schema.components.flatMap((c) => (c.type === 'note' ? [c.markdown] : []));
    case 'text_classification':
    case 'image_classification':
    case 'ner':
    case 'pairwise':
    case 'bbox':
    case 'conversation':
    case 'ranking':
      return [];
  }
}

/** The other sites that pictures in the instructions and the notes of a setup come from. */
export function setupPictureHosts({ instructions, schema }: ProjectSetup): string[] {
  return [...new Set([instructions, ...schemaTexts(schema)].flatMap(pictureHosts))].sort();
}

/** A file name from the name of a template, in plain letters. */
export function templateFileName(name: string): string {
  const plain = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 60)
    .replace(/^-+|-+$/g, '');
  return `${plain || 'project'}.template.json`;
}
