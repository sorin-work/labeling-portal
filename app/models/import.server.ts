import { createHash } from 'node:crypto';

import type { Batch } from '@prisma/client';

import type { AudienceChoice } from '~/domain/audience';
import { readImportFile, type ImportError } from '~/domain/import';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { internalImageHosts } from '~/lib/env.server';

import { createBatch, earlierBatch, type CreateBatchResult } from './batches.server';
import { importFiles } from './files.server';
import { wakeJobs } from '~/lib/jobs.server';
import { projectSchema, requireProject } from './projects.server';

export const SCHEMA_CHANGED =
  'The project’s schema was changed while the file was being read. Nothing was imported. Upload the file again.';

const FILES_CHANGED =
  'Another import or a deleted batch changed the pictures of this project at the same moment. Nothing was imported. Try again.';

export type ImportFileResult =
  | {
      ok: true;
      batch: Batch;
      tasks: number;
      repeated: boolean;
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
    audience: input.audience ?? null,
    files: kept?.files,
  }).catch(async (error: unknown) => {
    await undoFiles(kept?.undo);
    throw error;
  });
  if (!created.ok || created.repeated) await undoFiles(kept?.undo);
  // the project's rule runs after this request has been answered, as a job
  // that createBatch added with the batch
  if (created.ok && !created.repeated && created.batch.prelabelState === 'PENDING') wakeJobs();
  // the uploads have been read; one that cannot be removed now goes within a day
  if (created.ok) await undoFiles(files?.done);
  const result = settled(created);
  return result.ok && kept && input.uploads?.length
    ? { ...result, unusedFiles: kept.unused }
    : result;
}

/** Removes files that are not needed. What fails is found again by the daily clean-up. */
async function undoFiles(remove: (() => Promise<void>) | undefined): Promise<void> {
  await remove?.().catch((error: unknown) => console.error('could not remove files', error));
}

function settled(result: CreateBatchResult): ImportFileResult {
  if (result.ok) return result;
  if (result.error === 'key_reused') {
    return {
      ok: false,
      status: 422,
      error: 'This Idempotency-Key was used for another file. Use a new key for a new file.',
    };
  }
  if (result.error === 'files_changed') return { ok: false, status: 409, error: FILES_CHANGED };
  if (result.error === 'audience') return { ok: false, status: 400, error: result.message };
  return { ok: false, status: 409, error: SCHEMA_CHANGED };
}
