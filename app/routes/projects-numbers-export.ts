import { addMonths, MONTHS_SHOWN, readNumbersView, sortRows } from '~/domain/project-numbers';
import { monthsCsv, numbersCsv } from '~/domain/project-numbers-csv';
import { requireUser } from '~/lib/auth.server';
import { toDay } from '~/lib/dates';
import { prisma } from '~/lib/db.server';
import { forbidden } from '~/lib/http';
import { can } from '~/lib/permissions';
import { logActivity } from '~/models/activity.server';
import { allMonths, allProjects } from '~/models/all-projects.server';

import type { Route } from './+types/projects-numbers-export';

/** The page over all projects as CSV: the projects its filter leaves, or the months. */
export async function loader({ request }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const { orgId, role } = current.membership;
  if (!can(role, 'manageProjects')) throw forbidden();
  const params = new URL(request.url).searchParams;
  const now = new Date();
  const money = can(role, 'viewPayouts');
  const table = params.get('by') === 'month' ? 'months' : 'projects';
  let csv: string;
  if (table === 'months') {
    const from = addMonths(toDay(now).slice(0, 7), 1 - MONTHS_SHOWN);
    const all = params.get('months') === 'all';
    csv = monthsCsv(await allMonths(current, all ? undefined : from, now), money);
  } else {
    const view = readNumbersView(params);
    const { rows } = await allProjects(current, view, now);
    csv = numbersCsv(sortRows(rows, view.sort), money);
  }
  await logActivity(prisma, {
    orgId,
    actorId: current.user.id,
    action: 'export.numbers',
    detail: { table },
  });
  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${table}-${toDay(now)}.csv"`,
    },
  });
}
