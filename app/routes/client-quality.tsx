import { Card, EmptyState, StatCard } from '~/components/ui';
import { describeInterval, percent } from '~/domain/quality-audit';
import { requireUser } from '~/lib/auth.server';
import { formatDate } from '~/lib/format';
import { clientTitle } from '~/lib/meta';
import { requireClientProject } from '~/models/client-access.server';
import { clientAudits, type ClientAudit } from '~/models/client-view.server';

import type { Route } from './+types/client-quality';

export function meta({ matches }: Route.MetaArgs) {
  return clientTitle(matches, 'Quality');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request, { clients: true });
  const project = await requireClientProject(current, params.projectId);
  return { audits: await clientAudits(project) };
}

export default function ClientQuality({ loaderData }: Route.ComponentProps) {
  const { audits } = loaderData;
  if (audits.length === 0) {
    return (
      <EmptyState title="No audit results yet">
        When a random sample of the finished work was checked and its result is shared with you, it
        shows up here.
      </EmptyState>
    );
  }
  return (
    <div className="space-y-8">
      <p className="text-sm text-slate-600">
        For an audit somebody takes a random sample of the finished work and checks each piece of
        it. The numbers say how much of the sample was wrong at that time, and how far off the rest
        may be.
      </p>
      {audits.map((audit) => (
        <Audit key={audit.id} audit={audit} />
      ))}
    </div>
  );
}

function Audit({ audit }: { audit: ClientAudit }) {
  const { rate, interval, census } = audit;
  return (
    <section className="space-y-4">
      <h2 className="font-semibold break-words">
        {audit.scope}
        {audit.closedAt && (
          <span className="block text-sm font-normal text-slate-600">
            Finished {formatDate(audit.closedAt)}
          </span>
        )}
      </h2>
      {rate === null || interval === null ? (
        <Card>
          <p className="text-sm text-slate-600">Nothing was checked, so there is no result.</p>
        </Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <StatCard
              label="Wrong"
              value={percent(rate)}
              hint={`${audit.wrong} of ${audit.audited} checked${audit.few && !census ? ', too few to rely on' : ''}`}
            />
            <StatCard
              label="Likely between"
              value={census ? 'exact' : describeInterval(interval)}
              hint={census ? 'everything was checked' : '95% confidence'}
            />
            <StatCard
              label="Checked"
              value={audit.audited}
              hint={`from ${audit.population} pieces of finished work`}
            />
          </div>
          {audit.categories.length > 0 && (
            <div className="overflow-x-auto rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
              <table className="w-full text-sm">
                <caption className="px-4 py-2 text-left text-sm font-medium">
                  What was wrong
                </caption>
                <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-600">
                  <tr>
                    <th scope="col" className="px-4 py-2 font-medium">
                      Kind of mistake
                    </th>
                    {['Found in', 'Minor', 'Major', 'Critical'].map((head) => (
                      <th key={head} scope="col" className="px-4 py-2 text-right font-medium">
                        {head}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {audit.categories.map((c) => (
                    <tr key={c.label}>
                      <th scope="row" className="px-4 py-2 text-left font-medium">
                        {c.label}
                      </th>
                      <td className="px-4 py-2 text-right">{c.items}</td>
                      <td className="px-4 py-2 text-right">{c.bySeverity.MINOR}</td>
                      <td className="px-4 py-2 text-right">{c.bySeverity.MAJOR}</td>
                      <td className="px-4 py-2 text-right">{c.bySeverity.CRITICAL}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
