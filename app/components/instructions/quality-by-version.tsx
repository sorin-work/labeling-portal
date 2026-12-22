import type { VersionQuality } from '~/models/instructions.server';

const pct = (value: number | null) => (value === null ? '–' : `${Math.round(value * 100)}%`);

/** The quality page's table per version of the instructions: did the change help? */
export function QualityByVersion({ rows }: { rows: VersionQuality[] | undefined }) {
  if (!rows?.length) return null;
  return (
    <section>
      <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-slate-500">
        By version of the instructions
      </h2>
      <p className="mb-2 text-sm text-slate-600">
        Work counts for the version the project had when it was last handed in. Counted by the same
        rules as the table of annotators.
      </p>
      <div className="overflow-x-auto rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-2">Version</th>
              <th className="px-4 py-2 text-right">Submitted</th>
              <th className="px-4 py-2 text-right">Approval</th>
              <th className="px-4 py-2 text-right">QA score</th>
              <th className="px-4 py-2 text-right">Gold</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((row) => (
              <tr key={row.version ?? 'none'}>
                <td className="px-4 py-2 font-medium">
                  {row.version === null ? 'Before versions were kept' : `Version ${row.version}`}
                </td>
                <td className="px-4 py-2 text-right">{row.submitted}</td>
                <td className="px-4 py-2 text-right">{pct(row.approvalRate)}</td>
                <td className="px-4 py-2 text-right">{row.avgQaScore?.toFixed(1) ?? '–'}</td>
                <td className="px-4 py-2 text-right">{pct(row.goldAccuracy)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
