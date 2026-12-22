import {
  COMPARED,
  ENOUGH_CASES,
  leansOnSuggestion,
  thinFigures,
  type Figure,
  type SuggestionGroup,
} from '~/domain/llm-suggest';

import { formatDuration } from './use-active-time';

const inWords = (items: string[]) =>
  new Intl.ListFormat('en-GB', { type: 'conjunction' }).format(items);
const numbers = new Intl.NumberFormat('en-GB');

function show(key: (typeof COMPARED)[number]['key'], figure: Figure): string {
  if (figure.value === null || figure.of === 0) return '–';
  return key === 'seconds'
    ? formatDuration(Math.round(figure.value))
    : `${Math.round(figure.value * 100)}%`;
}

/**
 * The quality page's comparison of tasks a language model was asked about with
 * those that were drawn to get no suggestion, each number with its cases.
 */
export function SuggestionComparison({
  withOne,
  without,
}: {
  withOne: SuggestionGroup;
  without: SuggestionGroup;
}) {
  const thin = thinFigures(withOne, without);
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">
        With and without the model&apos;s suggestion
      </h2>
      <p className="mb-2 text-sm text-slate-600">
        A language model was asked about {numbers.format(withOne.tasks)} task
        {withOne.tasks === 1 ? '' : 's'}; {numbers.format(without.tasks)} more{' '}
        {without.tasks === 1 ? 'was' : 'were'} drawn at random to get no suggestion. Tasks for which
        the model had no usable answer count with the first group, or the harder ones would be
        missing from it. Annotators are not told of the draw.
      </p>
      {without.tasks === 0 ? (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
          No task was kept without a suggestion, so nothing shows whether people agree with the
          model too easily. Set a share in the settings before the next run.
        </p>
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
            <table className="w-full text-sm">
              <caption className="sr-only">
                Tasks the model was asked about beside tasks kept without a suggestion
              </caption>
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th scope="col" className="px-4 py-2">
                    Measure
                  </th>
                  <th scope="col" className="px-4 py-2 text-right">
                    Model was asked
                  </th>
                  <th scope="col" className="px-4 py-2 text-right">
                    Kept without
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {COMPARED.map(({ key, label, what }) => (
                  <tr key={key}>
                    <th scope="row" className="px-4 py-2 text-left font-medium">
                      {label}
                    </th>
                    {[withOne, without].map((group, i) => (
                      <td key={i} className="px-4 py-2 text-right tabular-nums">
                        {show(key, group[key])}
                        <span className="block text-xs text-slate-500">
                          {numbers.format(group[key].of)} {what}
                        </span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {thin.length > 0 && (
            <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
              Too little to go by yet for {inWords(thin.map((label) => label.toLowerCase()))}: under{' '}
              {ENOUGH_CASES} cases in one of the groups. A difference there is most likely chance.
            </p>
          )}
          {leansOnSuggestion(withOne, without) && (
            <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
              People agree more with each other where they saw a suggestion, and are not more often
              right on gold tasks. That is what agreeing with the suggestion looks like. Read the
              agreement of this project with that in mind.
            </p>
          )}
          <p className="mt-2 text-sm text-slate-600">
            More agreement alone is no proof of better work: everybody saw the same suggestion. Look
            for higher gold accuracy, or less time at the same accuracy.
          </p>
        </>
      )}
    </section>
  );
}
