import { isDatasetPart, PART_LABELS, type DatasetPart } from '~/domain/dataset-versions';
import type { ExportContext } from '~/domain/export';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { badRequest } from '~/lib/http';

import { logActivity } from './activity.server';
import { countVersionTasks, requireVersion, versionTasks } from './dataset-versions.server';
import { pseudonym } from './export.server';
import { askedFormat, fileHeaders, refuseOverfull, slug, stream } from './label-export.server';
import { projectSchema, requireProject } from './projects.server';

/** Says how many tasks of the version were deleted since and are missing from the file. */
export const MISSING_HEADER = 'X-Missing-Tasks';

/**
 * A version of the dataset as a file, for the version's page and the API. The
 * formats, their writers and who may have the file are those of the export of
 * the project (`labelExport`); the tasks, the answers and the schema are the
 * version's. The dates inside a file are the version's too, so the same
 * download gives the same bytes at any time, until a task of it is deleted.
 *
 * Takes `format`, `part`, `annotators`, `versions` and `split` from the address.
 */
export async function versionExport(
  current: CurrentUser,
  projectId: string,
  number: string | undefined,
  request: Request,
  via: 'page' | 'api' = 'page',
): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const project = await requireProject(current, projectId, 'exportLabels');
  const version = await requireVersion(project.id, number);
  if (version.state !== 'READY' || !version.takenAt) {
    throw new Response(`Version ${version.number} is not ready.`, { status: 409 });
  }
  const schema = projectSchema(version);
  const format = askedFormat(query.get('format'), schema);
  const asked = query.get('part') || null;
  if (asked !== null && !isDatasetPart(asked)) {
    throw badRequest(`Unknown part: use ${Object.keys(PART_LABELS).join(', ')}, or leave it out`);
  }
  const part: DatasetPart | null = asked;
  const annotators = query.get('annotators') === 'email' ? 'email' : 'pseudonym';
  const detailed = format.needs === 'annotations';
  const versions = detailed && query.get('versions') === 'yes';
  const split = detailed && query.get('split') === 'yes';

  const count = await countVersionTasks(version, part);
  refuseOverfull(format, count.present, 'Take one part at a time.');
  const headers = {
    ...fileHeaders(
      format,
      `${slug(version.projectName)}-v${version.number}${part ? `-${part}` : ''}`,
    ),
    [MISSING_HEADER]: String(count.all - count.present),
  };
  if (request.method.toUpperCase() === 'HEAD') return new Response(null, { headers });

  await logActivity(prisma, {
    orgId: project.orgId,
    projectId: project.id,
    actorId: current.user.id,
    token: current.token,
    action: 'export.labels',
    detail: {
      projectName: project.name,
      format: format.name,
      version: version.number,
      versionId: version.id,
      ...(part ? { part } : {}),
      annotators,
      via,
      ...(versions ? { versions } : {}),
      ...(split ? { split } : {}),
    },
  });
  const context: ExportContext = {
    schema,
    projectName: version.projectName,
    now: version.takenAt,
    versions,
    split,
  };
  const tasks = versionTasks(version, {
    part,
    annotator: async (userIds) => {
      if (!detailed || annotators !== 'email') return (id) => pseudonym(project.id, id);
      // the address is the person's, not the version's: it is read when it is asked for
      const people = await prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, email: true },
      });
      const emails = new Map(people.map((person) => [person.id, person.email]));
      return (id) => emails.get(id) ?? pseudonym(project.id, id);
    },
    versions,
    split,
    all: count.all,
  });
  return new Response(stream(format.write(context, tasks)), { headers });
}
