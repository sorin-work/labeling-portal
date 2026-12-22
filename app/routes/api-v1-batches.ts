import { checkChoice, type AudienceChoice } from '~/domain/audience';
import { DUPLICATE_CHOICES, parseDuplicateChoice } from '~/domain/duplicates';
import { MAX_IMPORT_BYTES } from '~/domain/import';
import { apiRoute } from '~/lib/api.server';
import { apiError } from '~/lib/auth.server';
import { readBoundedBody } from '~/lib/upload.server';
import { importFile } from '~/models/import.server';
import { teamIdsByName } from '~/models/teams.server';
import { requireProject } from '~/models/projects.server';

const MAX_KEY = 200;

/**
 * POST /api/v1/projects/:projectId/batches: the body is the file itself (CSV,
 * TSV, JSON Lines or a JSON array), read the same way as on the import page,
 * all or nothing, with the same limits and the same `{ line, message }`
 * problems. `?name=` names the batch and `?filename=` helps tell the format;
 * `?qualification=1` makes the rows qualification questions. `?team=` and
 * `?tag=`, each as often as needed, say who the batch is for.
 * `?duplicates=` says what to do with rows that are there already: `import`
 * takes them in, which is also what happens without it, `skip` leaves them
 * out and `stop` imports nothing when there are any. With an
 * `Idempotency-Key` header, sending the same upload again answers with the
 * batch the first one made, and nothing is imported twice.
 */
export const action = apiRoute('write', async ({ request, params, current }) => {
  const projectId = params.projectId ?? '';
  // who may import is checked before the body is read
  await requireProject(current, projectId, 'manageProjects');
  const key = request.headers.get('Idempotency-Key');
  if (key !== null && (key.trim() === '' || key.length > MAX_KEY)) {
    return apiError(400, `Idempotency-Key must be 1 to ${MAX_KEY} characters.`);
  }
  const url = new URL(request.url);
  const said = url.searchParams.get('duplicates');
  const duplicates = said === null ? 'import' : parseDuplicateChoice(said);
  if (duplicates === null) {
    return apiError(400, `duplicates can be ${DUPLICATE_CHOICES.join(', ')}.`);
  }
  let audience: AudienceChoice = null;
  if (url.searchParams.has('team') || url.searchParams.has('tag')) {
    const teams = await teamIdsByName(current.membership.orgId, url.searchParams.getAll('team'));
    if (!teams.ok) return apiError(400, teams.error);
    const choice = checkChoice({
      teamIds: teams.ids,
      tags: url.searchParams.getAll('tag'),
      userIds: [],
    });
    if (!choice.ok) return apiError(400, choice.error);
    audience = choice.choice;
  }
  const bytes = await readBoundedBody(request, MAX_IMPORT_BYTES);
  if (bytes === 'too_large') return apiError(413, 'Files can be at most 5 MB.');
  const contentType = request.headers.get('Content-Type') ?? '';
  const filename =
    url.searchParams.get('filename') ||
    (contentType.includes('csv')
      ? 'upload.csv'
      : contentType.includes('tab-separated')
        ? 'upload.tsv'
        : contentType.includes('ndjson') || contentType.includes('jsonl')
          ? 'upload.jsonl'
          : contentType.includes('json')
            ? 'upload.json'
            : 'upload');
  const result = await importFile(current, projectId, {
    bytes,
    filename,
    name: url.searchParams.get('name') ?? '',
    qualification: url.searchParams.get('qualification') === '1',
    idempotencyKey: key,
    via: 'api',
    audience,
    duplicates,
  });
  // asked to leave them out, and that was every row: done, with nothing to add
  if (!result.ok && result.nothingLeft) {
    return Response.json(
      { batch: null, repeated: false, duplicates: result.duplicates },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }
  if (!result.ok) {
    const { status, ...body } = result;
    return Response.json(
      {
        error: body.error,
        errors: body.errors ?? [],
        more: body.more ?? 0,
        unit: body.unit ?? 'line',
        validRows: body.validRows ?? 0,
        ...(body.duplicates ? { duplicates: body.duplicates } : {}),
      },
      { status, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  return Response.json(
    {
      batch: {
        id: result.batch.id,
        name: result.batch.name,
        format: result.batch.format,
        tasks: result.tasks,
        createdAt: result.batch.createdAt.toISOString(),
      },
      repeated: result.repeated,
      duplicates: result.duplicates,
    },
    { status: result.repeated ? 200 : 201, headers: { 'Cache-Control': 'no-store' } },
  );
});
