import { Link } from 'react-router';

import { Badge, Button, EmptyState } from '~/components/ui';
import { coverageProblem, describeAudience } from '~/domain/audience';
import { toolName } from '~/domain/moving/common';
import { requireUser } from '~/lib/auth.server';
import { projectTitle } from '~/lib/meta';
import { formatDate } from '~/lib/format';
import { listBatches } from '~/models/batches.server';
import { requireProject } from '~/models/projects.server';

import type { Route } from './+types/project-batches';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Batches');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  return { projectId: project.id, batches: await listBatches(project.id) };
}

export default function ProjectBatches({ loaderData }: Route.ComponentProps) {
  const { projectId, batches } = loaderData;
  const importButton = (
    <div className="flex flex-wrap items-center justify-center gap-4">
      <Link
        to={`/projects/move?project=${projectId}`}
        className="text-sm text-indigo-700 hover:underline"
      >
        Move work over from another tool
      </Link>
      <Link to={`/projects/${projectId}/batches/new`}>
        <Button>Import tasks</Button>
      </Link>
    </div>
  );

  if (batches.length === 0) {
    return (
      <EmptyState title="No tasks imported yet" action={importButton}>
        Upload a CSV or JSONL file with one task per row.
      </EmptyState>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end">{importButton}</div>
      <div className="overflow-x-auto rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
        <table className="w-full min-w-[36rem] text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-2">Batch</th>
              <th className="px-4 py-2">Format</th>
              <th className="px-4 py-2">Imported</th>
              <th className="px-4 py-2 text-right">Progress</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {batches.map((batch) => {
              const pct = batch.total ? Math.round((batch.complete / batch.total) * 100) : 0;
              return (
                <tr key={batch.id}>
                  <td className="px-4 py-3">
                    <Link
                      to={`/projects/${projectId}/batches/${batch.id}`}
                      className="font-medium text-indigo-700 hover:underline"
                    >
                      {batch.name}
                    </Link>
                    {batch.pausedAt && (
                      <span className="ml-2">
                        <Badge tone="amber">Paused</Badge>
                      </span>
                    )}
                    {batch.priority !== 0 && (
                      <span className="ml-2">
                        <Badge tone="indigo">Priority {batch.priority}</Badge>
                      </span>
                    )}
                    {batch.audienceNames && (
                      <div className="text-xs text-slate-500">
                        For {describeAudience(batch.audienceNames, 4)}
                      </div>
                    )}
                    {batch.coverage && coverageProblem(batch.coverage) && (
                      <div className="max-w-md min-w-56 text-xs text-rose-700">
                        {coverageProblem(batch.coverage)}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-slate-500">
                    {batch.format === 'TASKS'
                      ? '–'
                      : batch.importedFrom
                        ? toolName(batch.importedFrom)
                        : batch.format}
                  </td>
                  <td className="px-4 py-3 text-slate-500">{formatDate(batch.createdAt)}</td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex items-center justify-end gap-2">
                      <div className="h-1.5 w-24 overflow-hidden rounded bg-slate-100">
                        <div className="h-full bg-emerald-500" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="w-40 text-xs text-slate-500">
                        {batch.complete}/{batch.total} done
                        {batch.adjudication > 0 && `, ${batch.adjudication} to adjudicate`}
                        {batch.gold > 0 && `, ${batch.gold} gold`}
                        {batch.qualification > 0 && `, ${batch.qualification} test`}
                      </span>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
