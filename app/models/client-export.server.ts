import type { Project } from '@prisma/client';

import { clientFormatsFor, type ClientExportTask } from '~/domain/client-export';
import { MAX_ZIP_ENTRIES } from '~/domain/zip';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { badRequest, forbidden, notFound } from '~/lib/http';

import { logActivity } from './activity.server';
import { clientNames, FINISHED_TASKS } from './client-access.server';
import { countExportTasks, exportTasks, pseudonym } from './export.server';
import { slug, stream } from './label-export.server';
import { projectSchema } from './projects.server';
import { ACCEPTED } from './review-state.server';

/** What the clients of the project read in place of the pseudonyms of an export. */
async function namesOfAnnotators(projectId: string): Promise<Map<string, string>> {
  const rows = await prisma.assignment.findMany({
    where: { projectId, ...ACCEPTED, task: FINISHED_TASKS },
    distinct: ['userId'],
    select: { userId: true },
  });
  const ids = rows.map((r) => r.userId);
  const name = await clientNames(projectId, { ANNOTATOR: ids });
  return new Map(ids.map((id) => [pseudonym(projectId, id), name('ANNOTATOR', id)]));
}

async function* clientTasks(
  project: Project,
  batchId: string | null,
): AsyncGenerator<ClientExportTask> {
  let names = await namesOfAnnotators(project.id);
  const tasks = exportTasks(project, {
    scope: 'complete',
    batchId,
    annotators: 'pseudonym',
    needs: 'labels',
  });
  for await (const task of tasks) {
    // somebody's first task was finished while the file was being written
    if (task.annotations.some((a) => !names.has(a.annotator))) {
      names = await namesOfAnnotators(project.id);
    }
    yield {
      id: task.id,
      externalId: task.externalId,
      batch: task.batch,
      data: task.data,
      consensus: task.consensus,
      answers: task.annotations
        .map((a) => ({ by: names.get(a.annotator) ?? 'Annotator', answer: a.answer }))
        .sort((a, b) => a.by.localeCompare(b.by, 'en', { numeric: true })),
    };
  }
}

/**
 * The finished labels of a project for one of its clients, when a manager
 * allowed it. Takes `format` and `batch` from the address and nothing else:
 * a client gets neither unfinished tasks nor who did the work.
 */
export async function clientExport(
  current: CurrentUser,
  project: Project,
  request: Request,
): Promise<Response> {
  if (!project.clientsMayExport) throw forbidden('Downloads are not open for this project.');
  const url = new URL(request.url);
  const schema = projectSchema(project);
  const wanted = url.searchParams.get('format') ?? 'jsonl';
  const format = clientFormatsFor(schema.kind).find((f) => f.name === wanted);
  if (!format) throw badRequest('Unknown export format');
  const batchId = url.searchParams.get('batch') || null;
  if (batchId) {
    const batch = await prisma.batch.count({ where: { id: batchId, projectId: project.id } });
    if (batch === 0) throw notFound('Batch not found');
  }
  if (
    format.archive &&
    (await countExportTasks(project, 'complete', batchId)) > MAX_ZIP_ENTRIES - 2
  ) {
    throw badRequest(
      `A ${format.label} file holds at most ${MAX_ZIP_ENTRIES - 2} tasks. Download one batch at a time.`,
    );
  }
  const headers = {
    'Content-Type': format.contentType,
    'Content-Disposition': `attachment; filename="${slug(project.name)}-finished.${format.extension}"`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  };
  if (request.method.toUpperCase() === 'HEAD') return new Response(null, { headers });

  await logActivity(prisma, {
    orgId: project.orgId,
    projectId: project.id,
    actorId: current.user.id,
    action: 'export.labels',
    detail: {
      projectName: project.name,
      format: format.name,
      scope: 'complete',
      batch: batchId,
      annotators: 'pseudonym',
      via: 'client',
    },
  });
  const context = { schema, projectName: project.name, now: new Date() };
  return new Response(stream(format.write(context, clientTasks(project, batchId))), { headers });
}
