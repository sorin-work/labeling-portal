import type { ReactNode } from 'react';

import {
  describeInterval,
  MIN_FOR_RATE,
  percent,
  readingNotes,
  type AuditResults,
  type CategoryResult,
  type GroupResult,
} from '~/domain/quality-audit';

import { Card, StatCard } from './ui';

const TH = 'px-4 py-2 font-medium';

function Table({ title, head, children }: { title: string; head: string[]; children: ReactNode }) {
  return (
    <section className="min-w-0">
      <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">{title}</h3>
      <div className="overflow-x-auto rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
        <table className="w-full text-sm" aria-label={title}>
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              {head.map((label, i) => (
                <th key={label} scope="col" className={i === 0 ? TH : `${TH} text-right`}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">{children}</tbody>
        </table>
      </div>
    </section>
  );
}

function Groups({ title, rows, census }: { title: string; rows: GroupResult[]; census: boolean }) {
  return (
    <Table title={title} head={['Name', 'Audited', 'Wrong', 'Error rate', 'Likely between']}>
      {rows.map((g) => (
        <tr key={g.id}>
          <th scope="row" className="px-4 py-2 text-left font-medium">
            {g.name}
          </th>
          <td className="px-4 py-2 text-right">
            {g.audited}
            {g.audited < g.drawn && <span className="text-slate-500"> of {g.drawn}</span>}
          </td>
          <td className="px-4 py-2 text-right">{g.wrong}</td>
          <td className="px-4 py-2 text-right">
            {g.rate === null ? (
              '–'
            ) : g.few && !census ? (
              <span className="whitespace-nowrap text-slate-500">too few to say</span>
            ) : (
              percent(g.rate)
            )}
          </td>
          <td className="px-4 py-2 text-right text-slate-600">
            {census ? 'all audited' : g.interval ? describeInterval(g.interval) : '–'}
          </td>
        </tr>
      ))}
    </Table>
  );
}

/** The results of an audit, with what they can and cannot say next to them. */
export function QualityAuditResults({
  results,
  population,
  closed,
}: {
  /** the categories with the names the audit gives them */
  results: Omit<AuditResults, 'categories'> & {
    categories: Array<CategoryResult & { label: string }>;
  };
  population: number;
  closed: boolean;
}) {
  const { rate, interval, census } = results;
  if (rate === null || interval === null) {
    return (
      <Card>
        <p className="text-sm text-slate-600">
          {closed
            ? 'Nobody audited an item before this was closed, so there is no result.'
            : 'Results show here once the first item is audited.'}
        </p>
      </Card>
    );
  }
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard
          label={closed ? 'Error rate' : 'Error rate so far'}
          value={percent(rate)}
          hint={`${results.wrong} of ${results.audited} audited items wrong${results.few && !census ? ', too few to rely on' : ''}`}
        />
        <StatCard
          label="Likely between"
          value={census ? 'exact' : describeInterval(interval)}
          hint={census ? 'everything was audited' : '95% confidence'}
        />
        <StatCard
          label="Audited"
          value={`${results.audited} of ${results.drawn}`}
          hint={`drawn from ${population} submissions`}
        />
      </div>
      <Card>
        <h3 className="text-sm font-semibold">What this sample can and cannot say</h3>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-600">
          {readingNotes(results, { population, closed }).map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      </Card>
      {results.categories.length > 0 && (
        <Table
          title="By category"
          head={['Category', 'Items', 'Share of audited', 'Minor', 'Major', 'Critical']}
        >
          {results.categories.map((c) => (
            <tr key={c.category}>
              <th scope="row" className="px-4 py-2 text-left font-medium">
                {c.label}
              </th>
              <td className="px-4 py-2 text-right">{c.items}</td>
              <td className="px-4 py-2 text-right">{percent(c.items / results.audited)}</td>
              <td className="px-4 py-2 text-right">{c.bySeverity.MINOR}</td>
              <td className="px-4 py-2 text-right">{c.bySeverity.MAJOR}</td>
              <td className="px-4 py-2 text-right">{c.bySeverity.CRITICAL}</td>
            </tr>
          ))}
        </Table>
      )}
      <div className="space-y-3">
        <div className="grid gap-6 xl:grid-cols-2">
          <Groups title="By annotator" rows={results.annotators} census={census} />
          <Groups title="By reviewer who accepted it" rows={results.reviewers} census={census} />
        </div>
        {!census && (
          <p className="text-sm text-slate-600">
            These are parts of the same sample, so each has fewer items and a wider range. Under{' '}
            {MIN_FOR_RATE} audited items no rate is shown. When two ranges overlap, the difference
            may be chance. To say something about one person, make an audit of their work alone.
          </p>
        )}
      </div>
    </div>
  );
}
