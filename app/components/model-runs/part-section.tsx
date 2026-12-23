import { useId, useState } from 'react';

import { cx } from '~/components/ui';
import {
  ANY_VALUE,
  cellCount,
  shareText,
  type LabelResult,
  type PartResult,
  type PartType,
} from '~/domain/model-runs';

import { cellClass, CountLink, formatCount, headClass, tableClass } from './common';

/** With more values than this the table of what was taken for what is a list. */
export const MAX_GRID = 12;
/** Of those, how many are listed in one go, and next to each label. */
const LISTED = 15;
const PER_LABEL = 3;
/** Lines of the table of labels in one go: a tree has more labels than a list can. */
const LABELS_LISTED = 100;

/** What a part counts, for the sentences about it. */
const THINGS: Record<PartType, [one: string, many: string]> = {
  one: ['answer', 'answers'],
  many: ['label', 'labels'],
  spans: ['entity', 'entities'],
  boxes: ['box', 'boxes'],
  rating: ['rating', 'ratings'],
  value: ['answer', 'answers'],
};
const things = (type: PartType, n: number) => `${formatCount(n)} ${THINGS[type][n === 1 ? 0 : 1]}`;

/** Things of these are there or not, so the model can leave one out or add one. */
const isCounted = (type: PartType) => type === 'many' || type === 'spans' || type === 'boxes';

type Order = 'schema' | 'f1' | 'missed' | 'items';
const ORDERS: Record<Order, string> = {
  schema: 'As in the project',
  f1: 'Worst first',
  missed: 'Most missed first',
  items: 'Most frequent first',
};

function inOrder(labels: LabelResult[], order: Order): LabelResult[] {
  const by: Record<Order, ((a: LabelResult, b: LabelResult) => number) | null> = {
    schema: null,
    f1: (a, b) => (a.f1 ?? 0) - (b.f1 ?? 0),
    missed: (a, b) => b.missed - a.missed,
    items: (a, b) => b.found + b.missed - (a.found + a.missed),
  };
  const compare = by[order];
  return compare ? [...labels].sort(compare) : labels;
}

/** One line per label: how often it was found, and what it was taken for. */
function LabelTable({ base, result }: { base: string; result: PartResult }) {
  const [order, setOrder] = useState<Order>('schema');
  const [all, setAll] = useState(false);
  const id = useId();
  const { part, labels, confusions } = result;
  const nameOf = (value: string) => part.values.find((v) => v.value === value)?.label ?? value;
  // several labels on one task: nobody can say which one the model took for which
  const mixed = part.type !== 'many';
  const hint = isCounted(part.type) ? 'in the results' : 'tasks';
  return (
    <div>
      {labels.length > 5 && (
        <label htmlFor={id} className="mb-2 flex flex-wrap items-center gap-2 text-sm">
          Order
          <select
            id={id}
            value={order}
            onChange={(event) => setOrder(event.target.value as Order)}
            className="rounded-md border-0 bg-white py-1.5 pl-2 pr-8 text-sm ring-1 ring-slate-300"
          >
            {(Object.keys(ORDERS) as Order[]).map((key) => (
              <option key={key} value={key}>
                {ORDERS[key]}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className={tableClass}>
        <table className="w-full">
          <caption className="sr-only">{part.title}, label by label</caption>
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              <th scope="col" className="px-3 py-2 text-left font-medium">
                Label
              </th>
              <th scope="col" className={headClass} title={`How often it is ${hint}`}>
                In the results
              </th>
              <th scope="col" className={headClass}>
                Found
              </th>
              <th scope="col" className={headClass}>
                Missed
              </th>
              <th scope="col" className={headClass}>
                Wrongly said
              </th>
              <th scope="col" className={headClass}>
                Precision
              </th>
              <th scope="col" className={headClass}>
                Recall
              </th>
              <th scope="col" className={headClass}>
                F1
              </th>
              {mixed && (
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  Taken for
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {inOrder(labels, order)
              .slice(0, all ? undefined : LABELS_LISTED)
              .map((row) => {
                const slice = (of: 'found' | 'missed' | 'extra') =>
                  ({ of, part: part.key, value: row.value }) as const;
                const taken = confusions.filter((c) => c.truth === row.value);
                return (
                  <tr key={row.value}>
                    <th
                      scope="row"
                      className="max-w-60 min-w-28 px-3 py-2 text-left font-medium break-words"
                    >
                      {row.label}
                    </th>
                    <td className={cellClass}>{formatCount(row.found + row.missed)}</td>
                    <td className={cellClass}>
                      <CountLink
                        n={row.found}
                        base={base}
                        slice={slice('found')}
                        label={`${row.label} found`}
                      />
                    </td>
                    <td className={cellClass}>
                      <CountLink
                        n={row.missed}
                        base={base}
                        slice={slice('missed')}
                        label={`${row.label} missed`}
                      />
                    </td>
                    <td className={cellClass}>
                      <CountLink
                        n={row.extra}
                        base={base}
                        slice={slice('extra')}
                        label={`${row.label} wrongly said`}
                      />
                    </td>
                    <td className={cellClass}>{shareText(row.precision)}</td>
                    <td className={cellClass}>{shareText(row.recall)}</td>
                    <td className={cx(cellClass, 'font-medium')}>{shareText(row.f1)}</td>
                    {mixed && (
                      <td className="min-w-48 px-3 py-2">
                        {taken.length === 0 ? (
                          <span className="text-slate-500">–</span>
                        ) : (
                          <ul className="space-y-0.5">
                            {taken.slice(0, PER_LABEL).map((c) => (
                              <li key={c.model} className="break-words">
                                {nameOf(c.model)}{' '}
                                <CountLink
                                  n={c.n}
                                  base={base}
                                  slice={{
                                    of: 'cell',
                                    part: part.key,
                                    truth: c.truth,
                                    model: c.model,
                                  }}
                                  label={`${row.label} taken for ${nameOf(c.model)}`}
                                />
                              </li>
                            ))}
                            {taken.length > PER_LABEL && (
                              <li className="text-slate-500">
                                and {taken.length - PER_LABEL} more
                              </li>
                            )}
                          </ul>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>
      {labels.length > LABELS_LISTED && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="mt-2 text-sm text-indigo-700 hover:underline"
        >
          {all ? 'Show fewer labels' : `Show all ${formatCount(labels.length)} labels`}
        </button>
      )}
    </div>
  );
}

/** What stands in the results by what the model said, for a few values. */
function Grid({ base, result }: { base: string; result: PartResult }) {
  const { part } = result;
  const used = part.values.filter(({ value }) =>
    result.labels.some((label) => label.value === value),
  );
  const nothing = { value: null, label: 'Nothing' };
  const countOf = (truth: string | null, model: string | null) => cellCount(result, truth, model);
  const columns = [
    ...used,
    ...(used.some(({ value }) => countOf(value, null) > 0) || isCounted(part.type)
      ? [nothing]
      : []),
  ];
  const rows = [...used, ...(used.some(({ value }) => countOf(null, value) > 0) ? [nothing] : [])];
  const most = Math.max(
    1,
    ...rows.flatMap((r) =>
      columns.map((c) => (r.value === c.value ? 0 : countOf(r.value, c.value))),
    ),
  );
  return (
    <div className={tableClass}>
      <table className="w-full">
        <caption className="px-3 py-2 text-left text-slate-600">
          What was taken for what: a line for each value of the results, a column for each of the
          model
        </caption>
        <thead className="bg-slate-50 text-slate-600">
          <tr>
            <th scope="col" className="px-3 py-2 text-left font-medium">
              Result
            </th>
            {columns.map((column) => (
              <th
                key={column.value ?? ''}
                scope="col"
                className="max-w-40 min-w-16 px-3 py-2 text-right font-medium break-words"
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((row) => (
            <tr key={row.value ?? ''}>
              <th
                scope="row"
                className="max-w-60 min-w-24 px-3 py-2 text-left font-medium break-words"
              >
                {row.label}
              </th>
              {columns.map((column) => {
                if (row.value === null && column.value === null) {
                  return <td key="" className={cellClass} />;
                }
                const n = countOf(row.value, column.value);
                const same = row.value === column.value;
                return (
                  <td
                    key={column.value ?? ''}
                    className={cx(cellClass, same && 'bg-emerald-50 font-medium')}
                    // the more, the darker; the number says it too
                    style={
                      same || n === 0
                        ? undefined
                        : { backgroundColor: `rgb(244 63 94 / ${0.06 + 0.16 * (n / most)})` }
                    }
                  >
                    <CountLink
                      n={n}
                      base={base}
                      slice={{
                        of: 'cell',
                        part: part.key,
                        truth: row.value,
                        model: column.value,
                      }}
                      label={
                        same
                          ? `${row.label}, the same in both`
                          : `${row.label} in the result, ${column.label} from the model`
                      }
                    />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The most frequent mix-ups, where a table of all values would be too wide to read. */
function MixUps({ base, result }: { base: string; result: PartResult }) {
  const [all, setAll] = useState(false);
  const { part, confusions } = result;
  if (confusions.length === 0) return null;
  const nameOf = (value: string) => part.values.find((v) => v.value === value)?.label ?? value;
  const shown = all ? confusions : confusions.slice(0, LISTED);
  return (
    <div className="rounded-lg bg-white p-4 text-sm shadow-sm ring-1 ring-slate-200">
      <h4 className="font-medium">Most often taken for something else</h4>
      <ol className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2">
        {shown.map((c) => (
          <li key={JSON.stringify([c.truth, c.model])} className="flex gap-2">
            <span className="w-10 shrink-0 text-right tabular-nums">
              <CountLink
                n={c.n}
                base={base}
                slice={{ of: 'cell', part: part.key, truth: c.truth, model: c.model }}
                label={`${nameOf(c.truth)} taken for ${nameOf(c.model)}`}
              />
            </span>
            <span className="min-w-0 break-words">
              {nameOf(c.truth)} <span className="text-slate-500">taken for</span> {nameOf(c.model)}
            </span>
          </li>
        ))}
      </ol>
      {confusions.length > LISTED && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="mt-2 text-indigo-700 hover:underline"
        >
          {all ? 'Show fewer' : `Show all ${formatCount(confusions.length)}`}
        </button>
      )}
    </div>
  );
}

const OFF_WORDS: Partial<Record<PartType, string>> = {
  one: 'at another turn than in the result',
  spans: 'with other edges than in the result',
};

/** Everything about one part: the numbers, the labels, and what was taken for what. */
export function PartSection({ base, result }: { base: string; result: PartResult }) {
  const { part, items, said, found, labels } = result;
  const id = useId();
  const off = result.off.reduce((sum, entry) => sum + entry.n, 0);
  const summary: string[] = [];
  if (isCounted(part.type)) {
    summary.push(
      `${things(part.type, items)} in the results, ${formatCount(said)} from the model, ${formatCount(found)} in both.`,
      `Precision ${shareText(result.precision)}, recall ${shareText(result.recall)}, F1 ${shareText(result.f1)}.`,
    );
  } else {
    summary.push(
      `${things(part.type, items)}, ${formatCount(found)} of them the same (${shareText(result.recall)}).`,
    );
  }
  if (part.type === 'rating' && result.distance !== null) {
    summary.push(
      `The model is ${result.distance.toFixed(2)} steps away from the result on average, and at most one step for ${shareText(result.withinOne)} of the ratings.`,
    );
  } else if (labels.length > 1 && result.meanF1 !== null) {
    summary.push(
      `Mean F1 of the labels, the rare ones counting as much as the others: ${shareText(result.meanF1)}.`,
    );
  }
  const few = labels.length <= MAX_GRID;
  return (
    <section aria-labelledby={id} className="min-w-0 space-y-3">
      <div>
        <h3 id={id} className="font-semibold break-words">
          {part.title}
        </h3>
        {items + said === 0 ? (
          <p className="text-sm text-slate-600">
            {isCounted(part.type)
              ? `There are none in the results, and the model gave none.`
              : 'No result has an answer to this.'}
          </p>
        ) : (
          <p className="max-w-3xl text-sm text-slate-600">{summary.join(' ')}</p>
        )}
      </div>
      {items + said > 0 && (
        <>
          {part.type === 'value' ? (
            <p className="text-sm">
              Answered differently or not at all:{' '}
              <CountLink
                n={items - found}
                base={base}
                slice={{ of: 'cell', part: part.key, truth: ANY_VALUE, model: null }}
                label="answered differently or not at all"
              />
            </p>
          ) : (
            <>
              {part.type !== 'rating' && <LabelTable base={base} result={result} />}
              {part.type !== 'many' &&
                (few ? (
                  <Grid base={base} result={result} />
                ) : (
                  <MixUps base={base} result={result} />
                ))}
            </>
          )}
          {off > 0 && (
            <p className="text-sm text-slate-600">
              Counted as missed and as wrongly said, but the model was near: the same{' '}
              {OFF_WORDS[part.type] ?? 'in another place'},{' '}
              {result.off.map((entry, i) => (
                <span key={entry.value}>
                  {i > 0 && ', '}
                  {part.values.find((v) => v.value === entry.value)?.label ?? entry.value}{' '}
                  <CountLink
                    n={entry.n}
                    base={base}
                    slice={{ of: 'off', part: part.key, value: entry.value }}
                    label={`${entry.value} in another place`}
                  />
                </span>
              ))}
              .
            </p>
          )}
        </>
      )}
    </section>
  );
}
