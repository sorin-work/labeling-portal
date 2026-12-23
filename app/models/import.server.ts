import { createHash } from 'node:crypto';

import type { Batch } from '@prisma/client';

import type { AudienceChoice } from '~/domain/audience';
import {
  describeDuplicates,
  type DuplicateChoice,
  type DuplicateReport,
} from '~/domain/duplicates';
import { MAX_REPORTED_ERRORS, readImportFile, type ImportError } from '~/domain/import';
import {
  DEMO_IMPORT_BYTES,
  DEMO_IMPORT_ROWS,
  DEMO_IMPORTS_ARE_SMALL,
  DEMO_IS_FULL,
  DEMO_TASKS,
} from '~/domain/public-demo';
import { countUnnamed, savedColumns, type ModelColumns } from '~/domain/model-columns';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { internalImageHosts } from '~/lib/env.server';
import { logError } from '~/lib/log.server';
import { offInDemo } from '~/lib/public-demo.server';

import { createBatch, earlierBatch, type CreateBatchResult } from './batches.server';
import { followTaskHashes } from './duplicates.server';
import { importFiles } from './files.server';
import { wakeJobs } from '~/lib/jobs.server';
import { projectSchema, requireProject } from './projects.server';

export const SCHEMA_CHANGED =
  'The project’s schema was changed while the file was being read. Nothing was imported. Upload the file again.';

export const FILES_CHANGED =
  'Another import or a deleted batch changed the pictures of this project at the same moment. Nothing was imported. Try again.';

export type ImportFileResult =
  | {
      ok: true;
      batch: Batch;
      tasks: number;
      repeated: boolean;
      /** the columns that name the models, and the rows that name none on one side or both */
      models?: { columns: ModelColumns; unnamed: number };
      duplicates: DuplicateReport | null;
      /** pictures of the upload that no row names, where files were sent */
      unusedFiles?: number;
    }
  | {
      ok: false;
      status: 400 | 409 | 422;
      error: string;
      errors?: ImportError[];
      /** problems beyond the listed ones */
      more?: number;
      unit?: 'line' | 'item';
      validRows?: number;
      /** nothing was imported because of rows that are there already */
      duplicates?: DuplicateReport;
      /** they were to be left out, and that was every row */
      nothingLeft?: boolean;
    };

/**
 * An upload of tasks, from the import page or the API: one check of who may
 * import (`requireProject` with `manageProjects`), the same reader, limits and
 * report, and `createBatch`, which writes the batch, its tasks and the audit
 * entry together or nothing. A file is imported completely or not at all.
 */
export async function importFile(
  current: CurrentUser,
  projectId: string,
  input: {
    bytes: Uint8Array;
    filename: string;
    name?: string;
    qualification?: boolean;
    idempotencyKey?: string | null;
    via?: 'page' | 'api';
    /** who the batch is for; everyone when left out */
    audience?: AudienceChoice;
    /** what to do with rows that are there already; they are taken in when it is left out */
    duplicates?: DuplicateChoice;
    /** files the person sent before, by id (`startUpload`); rows can name what is in them */
    uploads?: string[];
  },
): Promise<ImportFileResult> {
  const project = await requireProject(current, projectId, 'manageProjects');
  const key = input.idempotencyKey ?? null;
  const hash = key ? createHash('sha256').update(input.bytes).digest('hex') : null;
  // a repeat is answered before the file is read again
  if (key) {
    const earlier = await earlierBatch(prisma, project.id, key, hash);
    if (earlier) return settled(earlier);
  }
  if (project.status === 'ARCHIVED') {
    return { ok: false, status: 400, error: 'Archived projects cannot take new tasks.' };
  }
  const tooLarge = await demoImportProblem(project.orgId, { bytes: input.bytes.length });
  if (tooLarge) return { ok: false, status: 400, error: tooLarge };
  const schema = projectSchema(project);
  const qualification = input.qualification ?? false;
  const pictures = await importFiles(current.user.id, project, schema, input.uploads ?? []);
  if (!pictures.ok) return { ok: false, status: 400, error: pictures.error };
  const { files } = pictures;
  const read = (problemOf?: (name: string) => string | null) =>
    readImportFile(input.bytes, input.filename, schema, {
      qualification,
      internalImageHosts: internalImageHosts(),
      fileProblem: problemOf,
      ownPicturesOnly: offInDemo('outside_pictures'),
    });
  // where rows can name files, a first reading only collects the names
  let fileProblem: ((name: string) => string | null) | undefined;
  if (files) {
    const named = new Set<string>();
    read((name) => {
      named.add(name);
      return null;
    });
    fileProblem = await files.check([...named]);
  }
  const outcome = read(fileProblem);
  if (!outcome.ok) {
    return {
      ok: false,
      status: 400,
      error: outcome.message,
      errors: outcome.errors,
      more: outcome.more,
      unit: outcome.unit,
      validRows: outcome.validRows,
    };
  }
  const tooMany = await demoImportProblem(project.orgId, { rows: outcome.rows.length });
  if (tooMany) return { ok: false, status: 400, error: tooMany };
  const kept = await files?.keep(outcome.rows);
  if (kept && !kept.ok) {
    return {
      ok: false,
      status: 400,
      error: 'Nothing was imported: some of the pictures cannot be used.',
      errors: kept.errors,
      more: kept.more,
      unit: outcome.format === 'JSON' ? 'item' : 'line',
    };
  }
  const name = input.name?.trim() || input.filename.replace(/\.[^.]+$/, '') || 'Import';
  const created = await createBatch(project.id, {
    name,
    format: outcome.format,
    rows: outcome.rows,
    qualification,
    schema,
    actorId: current.user.id,
    idempotencyKey: key,
    idempotencyHash: hash,
    via: input.via ?? 'page',
    token: current.token,
    audience: input.audience ?? null,
    duplicates: input.duplicates,
    files: kept?.files,
  }).catch(async (error: unknown) => {
    await undoFiles(kept?.undo);
    throw error;
  });
  if (!created.ok || created.repeated) await undoFiles(kept?.undo);
  // not every task from before can be compared yet: a job goes through them
  const report = 'duplicates' in created ? created.duplicates : null;
  if (report && !report.complete) await followTaskHashes(project);
  // the project's rule runs after this request has been answered, as a job
  // that createBatch added with the batch
  if (created.ok && !created.repeated && created.batch.prelabelState === 'PENDING') wakeJobs();
  // the uploads have been read; one that cannot be removed now goes within a day
  if (created.ok) await undoFiles(files?.done);
  const columns = savedColumns(project);
  const result = settled(created, outcome.format === 'JSON' ? 'item' : 'line');
  if (!result.ok) return result;
  return {
    ...result,
    ...(kept && input.uploads?.length ? { unusedFiles: kept.unused } : {}),
    ...(columns && !qualification
      ? { models: { columns, unnamed: countUnnamed(columns, outcome.rows) } }
      : {}),
  };
}

/** What the public demo has against an import of this size, or null. Asked on both ways in. */
export async function demoImportProblem(
  orgId: string,
  size: { bytes: number } | { rows: number },
): Promise<string | null> {
  if (!offInDemo('large_imports')) return null;
  if ('bytes' in size) return size.bytes > DEMO_IMPORT_BYTES ? DEMO_IMPORTS_ARE_SMALL : null;
  if (size.rows > DEMO_IMPORT_ROWS) return DEMO_IMPORTS_ARE_SMALL;
  const there = await prisma.task.count({ where: { project: { orgId } } });
  return there + size.rows > DEMO_TASKS ? DEMO_IS_FULL : null;
}

/** Removes files that are not needed. What fails is found again by the daily clean-up. */
export async function undoFiles(remove: (() => Promise<void>) | undefined): Promise<void> {
  await remove?.().catch((error: unknown) => logError('could not remove files', error));
}

function settled(result: CreateBatchResult, unit?: 'line' | 'item'): ImportFileResult {
  if (result.ok) return result;
  if (result.error === 'key_reused') {
    return {
      ok: false,
      status: 422,
      error: 'This Idempotency-Key was used for another file. Use a new key for a new file.',
    };
  }
  if (result.error === 'duplicates' || result.error === 'nothing_left') {
    const nothingLeft = result.error === 'nothing_left';
    return {
      ok: false,
      status: 409,
      error: nothingLeft
        ? `${describeDuplicates(result.duplicates)} Nothing is left to import.`
        : `${describeDuplicates(result.duplicates)} Nothing was imported.`,
      duplicates: result.duplicates,
      nothingLeft,
    };
  }
  if (result.error === 'files_changed') return { ok: false, status: 409, error: FILES_CHANGED };
  if (result.error === 'audience') return { ok: false, status: 400, error: result.message };
  if (result.error === 'practice') {
    return {
      ok: false,
      status: 409,
      error: 'Nothing was imported: some of the gold tasks or test questions are practice tasks.',
      errors: result.rows.slice(0, MAX_REPORTED_ERRORS),
      more: Math.max(0, result.rows.length - MAX_REPORTED_ERRORS),
      unit,
    };
  }
  return { ok: false, status: 409, error: SCHEMA_CHANGED };
}
