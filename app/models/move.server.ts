import { createHash } from 'node:crypto';

import type { ImportFormat, Prisma, Project } from '@prisma/client';

import type { DuplicateChoice, DuplicateReport } from '~/domain/duplicates';
import { describeDuplicates } from '~/domain/duplicates';
import { isFileName, PICTURE_TYPES } from '~/domain/files';
import { formInputs } from '~/domain/form-answer';
import { describeGoldAnswer } from '~/domain/gold';
import { isImageRef, type ImportRow } from '~/domain/import';
import {
  MAX_KEPT_PROBLEMS,
  plural,
  type Ask,
  type Found,
  type MoveProblem,
  type ReadOptions,
  type Tool,
} from '~/domain/moving/common';
import { pictureNames } from '~/domain/moving/label-studio';
import { countLabels, prepareRows, type MoveAs, type Prepared } from '~/domain/moving/prepare';
import { readMove } from '~/domain/moving/read';
import { taskPreview } from '~/domain/preview';
import { DEMO_OFF } from '~/domain/public-demo';
import { parseProjectForm, type ProjectInput } from '~/domain/project-form';
import { imageFields, KIND_LABELS, type TaskSchema } from '~/domain/task-schema';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { internalImageHosts } from '~/lib/env.server';
import { fileStorage } from '~/lib/file-storage.server';
import { wakeJobs } from '~/lib/jobs.server';
import { offInDemo } from '~/lib/public-demo.server';

import { createBatch, earlierBatch, type CreateBatchResult } from './batches.server';
import { followTaskHashes } from './duplicates.server';
import { importFiles, type ImportFiles } from './files.server';
import { demoImportProblem, FILES_CHANGED, SCHEMA_CHANGED, undoFiles } from './import.server';
import { createProject, projectSchema, requireProject } from './projects.server';

/**
 * Moving work over from another tool. The page reads a file and shows what
 * would come of it, and the same file is sent once more to do it. Nothing is
 * kept in between: the second time everything is worked out again, and it only
 * goes through when the outcome is the one that was shown.
 */

export type MoveInput = {
  bytes: Uint8Array;
  filename: string;
  /** the project it goes into, or null for a new one */
  projectId: string | null;
  /** the name of a new project */
  projectName: string;
  as: MoveAs;
  /** finished answers wait until a reviewer has looked at them */
  review: boolean;
  open: 'keep' | 'leave';
  blank: 'nothing' | 'open';
  /** where pictures are that a file only names: an address with {file} or {name} in it */
  pictures: string;
  /** pictures sent before, by id (`startUpload`) */
  uploads: string[];
  duplicates: DuplicateChoice;
  /** made by the page: the same press sent twice moves the work over once */
  once: string;
} & Pick<ReadOptions, 'plan' | 'content' | 'label' | 'labelNames' | 'moreLabels' | 'size'>;

export type MovePreview = {
  tool: Tool;
  unit: Found['unit'];
  kind: string;
  /** the field the text or picture goes into */
  fields: string[];
  labels: Array<{ label: string; count: number; known: boolean }>;
  /** the questions of a form */
  questions: string[];
  rows: number;
  answered: number;
  open: number;
  leftOut: number;
  merged: number;
  blank: number;
  notes: string[];
  problems: MoveProblem[];
  more: number;
  examples: Array<{ line: number; text: string; answer: string | null }>;
  plans?: Found['plans'];
  columns?: Found['columns'];
  asks: Ask[];
  /** pictures that are only names, and for which nothing was found */
  missingPictures: number;
  /** this installation can keep the pictures, once there is a project */
  canKeepPictures: boolean;
  /** stands for the outcome: an import only does what was shown */
  seen: string;
};

export type MoveFailure = {
  ok: false;
  status: 400 | 409;
  error: string;
  asks?: Ask[];
  columns?: Found['columns'];
  errors?: MoveProblem[];
  duplicates?: DuplicateReport;
  /** what was shown before still stands */
  preview?: MovePreview;
};

type Read = {
  project: Project | null;
  schema: TaskSchema;
  found: Found;
  prepared: Prepared;
  files: ImportFiles | null;
  preview: MovePreview;
};

const fail = (error: string, more: Partial<MoveFailure> = {}): MoveFailure => ({
  ok: false,
  status: 400,
  error,
  ...more,
});

const EXTENSIONS = [...Object.values(PICTURE_TYPES), 'jpeg'];

/**
 * The names a picture of the file can have among the pictures here: its path,
 * then ever less of it from the front, as a zip has often been made from a
 * folder further in. A name without an ending, which is all a YOLO file gives,
 * is tried with every ending there is.
 */
export function candidates(value: string): string[] {
  const names = pictureNames(value) ?? [value.replace(/^[a-z][a-z0-9+.-]*:\/*/i, '')];
  const tails = names.flatMap((name) => {
    const parts = name
      .replace(/\\/g, '/')
      .split('/')
      .filter((part) => part !== '' && part !== '.');
    return parts.map((_, i) => parts.slice(i).join('/'));
  });
  const ended = tails.flatMap((name) =>
    /\.[a-z0-9]{2,5}$/i.test(name) ? [name] : EXTENSIONS.map((ending) => `${name}.${ending}`),
  );
  return [...new Set(ended)].filter(isFileName);
}

/** Puts a file name into the address the person gave. */
export function pictureAddress(template: string, value: string): string {
  const name = (pictureNames(value) ?? [value])[0].replace(/^\/+/, '');
  const encoded = (text: string) => text.split('/').map(encodeURIComponent).join('/');
  if (!/\{(file|name)\}/.test(template)) return `${template.replace(/\/+$/, '')}/${encoded(name)}`;
  return template
    .replaceAll('{file}', encoded(name))
    .replaceAll('{name}', encoded(name.replace(/\.[^./]+$/, '')));
}

type Placed = { ok: true; value: string } | { ok: false; error: string; missing: boolean };

/** Finds the address or the file name for every picture of the file. */
async function placePictures(
  found: Found,
  schema: TaskSchema,
  template: string,
  files: ImportFiles | null,
): Promise<Map<string, Placed>> {
  const fields = imageFields(schema);
  const values = new Set(
    found.rows.flatMap(({ data }) => fields.map((field) => String(data[field] ?? '').trim())),
  );
  const placed = new Map<string, Placed>();
  const hosts = internalImageHosts();
  const toFind: string[] = [];
  for (const value of values) {
    if (value === '') continue;
    const isName = !/^https?:/i.test(value) || pictureNames(value) !== null;
    if (isName && !(found.ours && value.startsWith('/'))) {
      if (template === '') {
        toFind.push(value);
        continue;
      }
      const address = pictureAddress(template, value);
      placed.set(
        value,
        isImageRef(address, hosts)
          ? { ok: true, value: address }
          : { ok: false, missing: false, error: `“${address}” is not a public web address` },
      );
      continue;
    }
    placed.set(
      value,
      isImageRef(value, hosts)
        ? { ok: true, value }
        : {
            ok: false,
            missing: false,
            error: 'Its picture is at an address inside a network, or at none a browser can open',
          },
    );
  }
  const options = new Map(toFind.map((value) => [value, candidates(value)]));
  const problemOf = await files?.check([...options.values()].flat());
  const takenBy = new Map<string, string>();
  for (const [value, names] of options) {
    const name = problemOf && names.find((one) => problemOf(one) === null);
    if (name === undefined) {
      placed.set(value, {
        ok: false,
        missing: true,
        error: `Its picture “${value.slice(0, 200)}” is a file, and it is not here`,
      });
      continue;
    }
    const other = takenBy.get(name);
    if (other !== undefined) {
      // a.jpg of two folders, and only one a.jpg was sent
      placed.set(value, {
        ok: false,
        missing: true,
        error: `Its picture “${value.slice(0, 200)}” and “${other.slice(0, 200)}” would be the same file. Send them with their folders`,
      });
      continue;
    }
    takenBy.set(name, value);
    placed.set(value, { ok: true, value: name });
  }
  if (offInDemo('outside_pictures')) {
    for (const [value, one] of placed) {
      if (one.ok && !one.value.startsWith('/')) {
        placed.set(value, { ok: false, missing: false, error: DEMO_OFF.outside_pictures });
      }
    }
  }
  return placed;
}

const EXAMPLES = 5;

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** Reads the file and works out what would come of it, without storing anything. */
async function read(
  current: CurrentUser,
  input: MoveInput,
): Promise<MoveFailure | ({ ok: true } & Read)> {
  const project = input.projectId
    ? await requireProject(current, input.projectId, 'manageProjects')
    : null;
  if (project?.status === 'ARCHIVED') return fail('Archived projects cannot take new tasks.');
  const { orgId } = current.membership;
  const tooLarge = await demoImportProblem(orgId, { bytes: input.bytes.length });
  if (tooLarge) return fail(tooLarge);
  const target = project ? projectSchema(project) : null;
  let files: ImportFiles | null = null;
  if (project && target) {
    const pictures = await importFiles(current.user.id, project, target, input.uploads);
    if (!pictures.ok) return fail(pictures.error);
    files = pictures.files;
  }
  const { plan, content, label, labelNames, moreLabels, size } = input;
  const result = await readMove(input.bytes, input.filename, {
    target,
    plan,
    content,
    label,
    labelNames,
    moreLabels,
    size,
    sizes: files
      ? async (names) => {
          const options = new Map(names.map((name) => [name, candidates(name)]));
          const known = await files.sizes([...options.values()].flat());
          return new Map(
            [...options].flatMap(([name, all]) => {
              const found = all.map((one) => known.get(one)).find(Boolean);
              return found ? [[name, found] as const] : [];
            }),
          );
        }
      : undefined,
  });
  if (!result.ok) {
    return fail(result.error, { asks: result.asks ?? [], columns: result.columns });
  }
  const { found } = result;
  const schema = found.schema ?? target;
  if (!schema) return fail('The file does not say what kind of work it is.');

  const placed = await placePictures(found, schema, input.pictures.trim(), files);
  const outcome = prepareRows(schema, found, {
    as: input.as,
    open: input.open,
    blank: input.blank,
    picture: (value) => placed.get(value.trim()) ?? { ok: false, error: 'It has no picture' },
  });
  if (!outcome.ok) return fail(outcome.error);
  const { prepared } = outcome;
  const tooMany = await demoImportProblem(orgId, { rows: prepared.rows.length });
  if (tooMany) return fail(tooMany);
  const labels = countLabels(schema, found.rows);
  const examples = prepared.rows
    .filter((row) => answerOf(row) !== undefined)
    .slice(0, EXAMPLES)
    .map((row) => ({
      line: row.line,
      text: taskPreview(schema, row.data, 160),
      answer: describeGoldAnswer(schema, answerOf(row)),
    }));
  const { as, review } = input;
  const preview: MovePreview = {
    tool: found.tool,
    unit: found.unit,
    kind: KIND_LABELS[schema.kind],
    fields: imageFields(schema),
    labels,
    questions: schema.kind === 'form' ? formInputs(schema).map((one) => one.label) : [],
    rows: found.rows.length,
    answered: prepared.answered,
    open: prepared.open,
    leftOut: prepared.leftOut,
    merged: prepared.merged,
    blank: found.rows.filter((row) => row.blank).length,
    notes: found.notes,
    problems: prepared.problems.slice(0, MAX_KEPT_PROBLEMS),
    more: Math.max(0, prepared.problems.length - MAX_KEPT_PROBLEMS),
    examples,
    plans: found.plans,
    columns: found.columns,
    asks: found.asks ?? [],
    missingPictures: [...placed.values()].filter((one) => !one.ok && one.missing).length,
    canKeepPictures: fileStorage() !== null,
    // the tasks themselves: a name or a size given otherwise changes answers and no count
    seen: digest([project?.id, as, review, schema, prepared.rows, prepared.problems]),
  };
  return { ok: true, project, schema, found, prepared, files, preview };
}

const answerOf = (row: ImportRow) => row.result ?? row.suggestion ?? row.gold;

export async function previewMove(
  current: CurrentUser,
  input: MoveInput,
): Promise<MoveFailure | { ok: true; preview: MovePreview }> {
  const result = await read(current, input);
  return result.ok ? { ok: true, preview: result.preview } : result;
}

/** A new project as the form for one starts out, with this name and schema. */
function newProject(
  name: string,
  schema: TaskSchema,
): MoveFailure | { ok: true; value: ProjectInput } {
  const form = new FormData();
  form.set('name', name);
  form.set('schema', JSON.stringify(schema));
  form.set('reviewRequired', 'on');
  form.set('goldFeedback', 'on');
  const parsed = parseProjectForm(form);
  if (parsed.ok) return parsed;
  return fail(
    parsed.errors.name
      ? `The name of the project: ${parsed.errors.name}`
      : Object.values(parsed.errors)[0],
  );
}

/**
 * Makes the project of a file without its tasks, for a file whose pictures
 * are still to be sent: they can only be sent into a project that is there.
 */
export async function moveProjectOnly(
  current: CurrentUser,
  input: MoveInput,
): Promise<MoveFailure | { ok: true; project: Project }> {
  const result = await read(current, { ...input, projectId: null });
  if (!result.ok) return result;
  const wanted = newProject(input.projectName, result.schema);
  if (!wanted.ok) return wanted;
  const project = await createProject(current.membership.orgId, wanted.value, current.user.id);
  return { ok: true, project };
}

const FORMATS: Record<Tool, ImportFormat> = {
  label_studio: 'JSON',
  coco: 'JSON',
  yolo: 'YOLO',
  conll: 'CONLL',
  hugging_face: 'JSONL',
  labeling_portal: 'JSONL',
};

function formatOf(found: Found, filename: string): ImportFormat {
  if (found.unit === 'item') return 'JSON';
  return /\.csv$/i.test(filename) && FORMATS[found.tool] === 'JSONL' ? 'CSV' : FORMATS[found.tool];
}

/** Thrown to take back a new project whose tasks could not be written. */
class NotWritten extends Error {
  constructor(readonly result: CreateBatchResult & { ok: false }) {
    super(result.error);
  }
}

export type MoveResult =
  | MoveFailure
  /** the outcome is not the one that was shown: here is the new one */
  | { ok: 'look_again'; preview: MovePreview }
  | {
      ok: true;
      projectId: string;
      batchId: string;
      created: boolean;
      tasks: number;
      answered: number;
      duplicates: DuplicateReport | null;
    };

/**
 * Moves the work over: the project if it is a new one, a batch, its tasks and
 * the entry in the audit trail, together or not at all.
 */
export async function moveWork(
  current: CurrentUser,
  input: MoveInput,
  seen: string,
): Promise<MoveResult> {
  const result = await read(current, input);
  if (!result.ok) return result;
  const { project, schema, found, prepared, files, preview } = result;
  if (preview.seen !== seen) return { ok: 'look_again', preview };
  if (prepared.rows.length === 0) {
    return fail('Nothing of the file can be taken over.', { preview });
  }
  const wanted = project ? null : newProject(input.projectName, schema);
  if (wanted && !wanted.ok) return { ...wanted, preview };

  const kept = await files?.keep(prepared.rows);
  if (kept && !kept.ok) {
    return fail('Nothing was moved over: some of the pictures cannot be used.', {
      preview,
      errors: kept.errors.map((one) => ({ ...one, loss: 'left_out' })),
    });
  }
  const batch = {
    name: input.filename.replace(/\.[^.]+$/, '').slice(0, 200) || 'Import',
    format: formatOf(found, input.filename),
    rows: prepared.rows,
    schema,
    actorId: current.user.id,
    duplicates: input.duplicates,
    idempotencyKey: `move:${input.once}`,
    idempotencyHash: seen,
    files: kept?.files,
    moved: {
      tool: found.tool,
      review: input.review && input.as === 'done',
      report: {
        as: input.review && input.as === 'done' ? ('review' as const) : input.as,
        leftOut: preview.leftOut,
        unit: preview.unit,
        problems: preview.problems,
        more: preview.more,
      },
    },
  };
  let written: CreateBatchResult;
  let into = project;
  try {
    if (project) written = await createBatch(project.id, batch);
    else {
      written = await prisma.$transaction(
        async (tx: Prisma.TransactionClient) => {
          // the second of two presses waits here and finds the project of the first
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${batch.idempotencyKey}))`;
          const before = await tx.batch.findFirst({
            where: {
              idempotencyKey: batch.idempotencyKey,
              project: { orgId: current.membership.orgId },
            },
            include: { project: true },
          });
          if (before) {
            into = before.project;
            return (await earlierBatch(tx, into.id, batch.idempotencyKey, seen))!;
          }
          into = await createProject(
            current.membership.orgId,
            (wanted as { value: ProjectInput }).value,
            current.user.id,
            undefined,
            undefined,
            tx,
          );
          const made = await createBatch(into.id, batch, tx);
          if (!made.ok) throw new NotWritten(made);
          return made;
        },
        { maxWait: 10_000, timeout: 60_000 },
      );
    }
  } catch (error) {
    if (!(error instanceof NotWritten)) {
      await undoFiles(kept?.undo);
      throw error;
    }
    written = error.result;
  }
  if (!written.ok) {
    await undoFiles(kept?.undo);
    return { ...refused(written), preview };
  }
  const report = written.duplicates;
  if (report && !report.complete) await followTaskHashes(into!);
  if (written.batch.prelabelState === 'PENDING') wakeJobs();
  await undoFiles(files?.done);
  return {
    ok: true,
    projectId: into!.id,
    batchId: written.batch.id,
    created: project === null,
    tasks: written.tasks,
    answered: prepared.answered,
    duplicates: report,
  };
}

function refused(result: CreateBatchResult & { ok: false }): MoveFailure {
  switch (result.error) {
    case 'duplicates':
    case 'nothing_left':
      return fail(
        `${describeDuplicates(result.duplicates)} ${result.error === 'nothing_left' ? 'Nothing is left to import.' : 'Nothing was moved over.'}`,
        {
          status: 409,
          ...(result.error === 'duplicates' ? { duplicates: result.duplicates } : {}),
        },
      );
    case 'files_changed':
      return fail(FILES_CHANGED, { status: 409 });
    case 'schema_changed':
      return fail(SCHEMA_CHANGED, { status: 409 });
    case 'audience':
      return fail(result.message);
    case 'practice':
      return fail(
        `Nothing was moved over: ${plural(result.rows.length, 'gold task')} of the file ${result.rows.length === 1 ? 'is a practice task' : 'are practice tasks'} here, so people have seen the right answer.`,
        { status: 409 },
      );
    case 'key_reused':
      // no key is sent from here
      return fail('This file was sent before.', { status: 409 });
  }
}

/** "120 of them finished", for the message after an import. */
export function movedNote(as: MoveAs, review: boolean, answered: number): string {
  if (answered === 0) return '';
  const answers = plural(answered, 'answer');
  switch (as) {
    case 'done':
      return review
        ? ` ${answers} wait under Adjudication until somebody has looked at them.`
        : ` ${answers} came over as finished work.`;
    case 'suggestion':
      return ` ${answers} came over as suggestions.`;
    case 'gold':
      return ` ${answers} became gold tasks.`;
  }
}
