import { toCsv } from '~/domain/csv';
import { RESULT_TABLES, resultTable } from '~/domain/model-results';
import { rankingTable } from '~/domain/ranking-results';
import { requireUser } from '~/lib/auth.server';
import { badRequest, notFound } from '~/lib/http';
import { logResultsExport, projectResults, readResultsFilter } from '~/models/model-results.server';
import { projectSchema, requireProject } from '~/models/projects.server';

import type { Route } from './+types/project-results-export';

/** A table of the results page as CSV, under the same filter: `?table=models` or `?table=pairs`. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'exportLabels');
  const query = new URL(request.url).searchParams;
  const asked = query.get('table') ?? 'models';
  const table = RESULT_TABLES.find((name) => name === asked);
  if (!table) throw badRequest('There is no such table');
  // a ranking holds a place for every model and no pairs that somebody compared
  if (table === 'pairs' && projectSchema(project).kind === 'ranking') {
    throw notFound('A ranking has no table of pairs');
  }
  const filter = readResultsFilter(query);
  const found = await projectResults(project, filter);
  if (!found) throw notFound('This project has no results by model');
  await logResultsExport(project, current.user.id, table, filter);
  const dimensions = found.dimensions.map((d) => d.key);
  const { header, rows } =
    found.kind === 'ranking'
      ? rankingTable(found.results, dimensions)
      : resultTable(found.results, dimensions, table);
  return new Response(toCsv(header, rows), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="results-${table}.csv"`,
    },
  });
}
