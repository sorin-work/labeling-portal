import { Badge } from './ui';

/** The quality page's table of rule checks: how often each found something and was ignored. */
export function CheckCounts({
  counts,
}: {
  counts: Array<{
    id: string;
    title: string;
    about: string;
    severity: 'warning' | 'block' | null;
    fired: number;
    ignored: number;
  }>;
}) {
  if (counts.length === 0) return null;
  return (
    <section>
      <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-slate-500">
        Checks before a submission
      </h2>
      <p className="mb-2 text-sm text-slate-600">
        On how many claims each check found something when the work was handed in, and how many of
        those were handed in over the warning. A claim counts once for a check, however often it was
        tried. A check most people ignore is usually set too strictly.
      </p>
      <div className="overflow-x-auto rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-2">Check</th>
              <th className="px-4 py-2">Does</th>
              <th className="px-4 py-2 text-right">Found something</th>
              <th className="px-4 py-2 text-right">Handed in anyway</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {counts.map((c) => (
              <tr key={c.id}>
                <td className="px-4 py-2">
                  <span className="font-medium">{c.title}</span>
                  {c.about && <span className="text-slate-500"> ({c.about})</span>}
                </td>
                <td className="px-4 py-2">
                  {c.severity === null ? (
                    <span className="text-slate-500">removed</span>
                  ) : (
                    <Badge tone={c.severity === 'block' ? 'rose' : 'amber'}>
                      {c.severity === 'block' ? 'blocks' : 'warns'}
                    </Badge>
                  )}
                </td>
                <td className="px-4 py-2 text-right">{c.fired}</td>
                <td className="px-4 py-2 text-right">
                  {c.ignored === 0
                    ? '–'
                    : `${c.ignored} (${Math.round((c.ignored / c.fired) * 100)}%)`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
