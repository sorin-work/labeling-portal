import type { AttributeQuality as Quality } from '~/models/attribute-quality.server';

/** The quality page's table of attributes, apart from the scores for places and labels. */
export function AttributeQuality({ quality }: { quality: Quality }) {
  const { rows, capped } = quality;
  return (
    <section>
      <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-slate-500">
        Attributes
      </h2>
      <p className="mb-2 text-sm text-slate-600">
        What is said about a box or an entity has numbers of its own: agreement and gold accuracy on
        this page are about the place and the label only. An object counts here when both answers
        have it, so one that was missed is not counted twice. What a gold answer leaves open is not
        scored.
        {capped && ' Worked out from the latest tasks, not from all of them.'}
      </p>
      <div className="overflow-x-auto rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-2">Label</th>
              <th className="px-4 py-2">Attribute</th>
              <th className="px-4 py-2 text-right">Annotators agree</th>
              <th className="px-4 py-2 text-right">Right on gold tasks</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((row) => (
              <tr key={`${row.label}/${row.key}`}>
                <td className="px-4 py-2">{row.label}</td>
                <td className="px-4 py-2 font-medium">{row.name}</td>
                <td className="px-4 py-2 text-right">{share(row.agreement)}</td>
                <td className="px-4 py-2 text-right">{share(row.gold)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const share = (value: { same: number; total: number } | null) =>
  value === null
    ? '–'
    : `${Math.round((value.same / value.total) * 100)}% (${value.same} of ${value.total})`;
