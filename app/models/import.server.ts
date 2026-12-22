import { createHash } from 'node:crypto';

import type { Batch } from '@prisma/client';

import type { AudienceChoice } from '~/domain/audience';
import {
  describeDuplicates,
  type DuplicateChoice,
  type DuplicateReport,
} from '~/domain/duplicates';
import { readImportFile, type ImportError } from '~/domain/import';
import { countUnnamed, savedColumns, type ModelColumns } from '~/domain/model-columns';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { internalImageHosts } from '~/lib/env.server';

import { createBatch, earlierBatch, type CreateBatchResult } from './batches.server';
import { followTaskHashes } from './duplicates.server';
import { wakeJobs } from '~/lib/jobs.server';
import { projectSchema, requireProject } from './projects.server';

export const SCHEMA_CHANGED =
  'The project’s schema was changed while the file was being read. Nothing was imported. Upload the file again.';

export type ImportFileResult =
  | {
      ok: true;
      batch: Batch;
      tasks: number;
      repeated: boolean;
      /** the columns that name the models, and the rows that name none on one side or both */
      models?: { columns: ModelColumns; unnamed: number };
      duplicates: DuplicateReport | null;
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
  const outcome = readImportFile(input.bytes, input.filename, schema, {
    qualification,
    internalImageHosts: internalImageHosts(),
  });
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
  });
  // not every task from before can be compared yet: a job goes through them
  const report = 'duplicates' in created ? created.duplicates : null;
  if (report && !report.complete) await followTaskHashes(project);
  // the project's rule runs after this request has been answered, as a job
  // that createBatch added with the batch
  if (created.ok && !created.repeated && created.batch.prelabelState === 'PENDING') wakeJobs();
  const columns = savedColumns(project);
  const result = settled(created);
  return result.ok && columns && !qualification
    ? { ...result, models: { columns, unnamed: countUnnamed(columns, outcome.rows) } }
    : result;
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
  if (result.error === 'audience') return { ok: false, status: 400, error: result.message };
  return { ok: false, status: 409, error: SCHEMA_CHANGED };
}
