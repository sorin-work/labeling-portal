import type { ReactNode } from 'react';

import {
  ENOUGH_TASKS,
  MAX_MODELS,
  type Group,
  type ModelResults,
  type ModelScore,
  type PairCount,
  type Range,
  type SideCount,
  type Standing,
} from '~/domain/model-results';
import type { RankingResults } from '~/domain/ranking-results';

import { Alert } from './ui';

const pct = (value: number) => `${Math.round(value * 100)}%`;
const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
/** One number when both ends are the same. */
const span = ({ from, to }: Range, write: (value: number) => string) =>
  write(from) === write(to) ? write(from) : `${write(from)} to ${write(to)}`;

const HEADING = 'text-sm font-semibold uppercase tracking-wide text-slate-500';
const TH = 'px-4 py-2 font-medium';
const TD = 'px-4 py-2 text-right tabular-nums';
const ROW_HEAD = 'min-w-32 max-w-64 px-4 py-2 text-left font-medium break-words';

function Table({ label, head, children }: { label: string; head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
      <table className="w-full text-sm" aria-label={label}>
        <thead className="bg-slate-50 text-left text-xs text-slate-500">
          <tr>
            {head.map((name, i) => (
              <th key={i} scope="col" className={i === 0 ? TH : `${TH} text-right`}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">{children}</tbody>
      </table>
    </div>
  );
}

/** Where a share lies between 0 and 100%, with its range. The same numbers stand beside it. */
function ShareBar({ share, range }: { share: number; range: Range | null }) {
  return (
    <span aria-hidden="true" className="relative inline-block h-3 w-24 rounded bg-slate-100">
      <span className="absolute inset-y-0 left-1/2 w-px bg-slate-300" />
      {range && (
        <span
          className="absolute inset-y-1 rounded bg-indigo-300"
          style={{ left: pct(range.from), width: `${(range.to - range.from) * 100}%` }}
        />
      )}
      <span
        className="absolute inset-y-0 -ml-0.5 w-1 rounded bg-indigo-700"
        style={{ left: `${share * 100}%` }}
      />
    </span>
  );
}

function PlaceCell({ standing: s }: { standing: Standing }) {
  return (
    <td className={TD}>
      <span className="font-medium">{s.place}</span>
      <span className="block whitespace-nowrap text-xs text-slate-500">
        {s.places === null
          ? 'too few tasks'
          : s.places.from === s.places.to
            ? 'in 95% of the draws'
            : `between ${s.places.from} and ${s.places.to}`}
      </span>
    </td>
  );
}

function Order({ group, title }: { group: Group; title: string }) {
  return (
    <div className="space-y-2">
      <Table
        label={title}
        head={['Model', 'Place', 'Would be preferred', 'Won', 'Lost', 'Tied', 'Tasks', 'On side A']}
      >
        {group.standings.map((s) => (
          <tr key={s.model}>
            <th scope="row" className={ROW_HEAD}>
              {s.model}
              {s.always && (
                <span className="block text-xs font-normal text-slate-500">
                  {s.always} every time
                </span>
              )}
            </th>
            <PlaceCell standing={s} />
            <td className={TD}>
              <span className="flex items-center justify-end gap-2">
                <ShareBar share={s.share} range={s.shares} />
                <span className="min-w-10 font-medium">{pct(s.share)}</span>
              </span>
              {s.shares && (
                <span className="block whitespace-nowrap text-xs text-slate-500">
                  {span(s.shares, pct)}
                </span>
              )}
            </td>
            <td className={TD}>{s.wins}</td>
            <td className={TD}>{s.losses}</td>
            <td className={TD}>{s.ties}</td>
            <td className={TD}>{s.tasks}</td>
            <td className={TD}>{pct(s.onSideA)}</td>
          </tr>
        ))}
      </Table>
    </div>
  );
}

function Pairs({ pairs }: { pairs: PairCount[] }) {
  return (
    <section className="space-y-2">
      <h3 className={HEADING}>Pair by pair</h3>
      <Table
        label="Wins, losses and ties of each pair of models"
        head={['Models', 'First won', 'Second won', 'Tied', 'First won, of those decided', 'Tasks']}
      >
        {pairs.map((p) => (
          <tr key={`${p.first}\n${p.second}`}>
            <th scope="row" className={ROW_HEAD}>
              {p.first} <span className="font-normal text-slate-500">against</span> {p.second}
            </th>
            <td className={TD}>{p.wins}</td>
            <td className={TD}>{p.losses}</td>
            <td className={TD}>{p.ties}</td>
            <td className={TD}>
              {p.wins + p.losses === 0 ? '–' : pct(p.wins / (p.wins + p.losses))}
            </td>
            <td className={TD}>{p.tasks}</td>
          </tr>
        ))}
      </Table>
    </section>
  );
}

function Scores({
  scores,
  dimensions,
}: {
  scores: ModelScore[];
  dimensions: Array<{ key: string; label: string }>;
}) {
  if (dimensions.length === 0 || scores.length === 0) return null;
  return (
    <section className="space-y-2">
      <h3 className={HEADING}>Mean scores</h3>
      <p className="text-sm text-slate-600">
        From 1 to 5, over the answers that scored the dimension. A model that was mostly compared on
        hard tasks has lower scores for it, so read these beside the order and not instead of it.
      </p>
      <Table label="Mean score of each model" head={['Model', ...dimensions.map((d) => d.label)]}>
        {scores.map((s) => (
          <tr key={s.model}>
            <th scope="row" className={ROW_HEAD}>
              {s.model}
            </th>
            {dimensions.map(({ key }) => {
              const mean = s.means[key];
              return (
                <td key={key} className={TD}>
                  {mean ? (
                    <>
                      {mean.mean.toFixed(2)}
                      <span className="block whitespace-nowrap text-xs text-slate-500">
                        {count(mean.answers, 'answer')}
                      </span>
                    </>
                  ) : (
                    '–'
                  )}
                </td>
              );
            })}
          </tr>
        ))}
      </Table>
    </section>
  );
}

function Sides({ sides }: { sides: SideCount }) {
  const decided = sides.a + sides.b;
  if (sides.shareA === null) return null;
  return (
    <section className="space-y-2">
      <h3 className={HEADING}>Side A or side B</h3>
      <p className="text-sm text-slate-600">
        Response A was preferred in {pct(sides.shareA)} of the {count(decided, 'answer')} that chose
        a side{sides.range && ` (${span(sides.range, pct)})`}, and{' '}
        {count(sides.ties, 'answer was a tie', 'answers were ties')}. With the models shared out
        evenly between the sides this is close to one half.
      </p>
      {sides.pull && (
        <Alert tone="info">
          {sides.lopsided.length > 0
            ? `People lean towards response ${sides.pull}, or the better models are more often on that side. The answers cannot tell which, so the order is worth less for the models that were mostly on one side: ${sides.lopsided.join(', ')}.`
            : `People lean towards response ${sides.pull}. Every model was on both sides about equally often, so it helped none of them, but it blurs the differences.`}{' '}
          Swap the two responses in half of the rows of the next file.
        </Alert>
      )}
    </section>
  );
}

/** What was left out of the comparison, in sentences. */
function leftOut(results: ModelResults): string[] {
  const { unnamed, same } = results;
  return [
    ...(unnamed > 0
      ? [
          `${count(unnamed, 'answer is', 'answers are')} to tasks whose row does not name both models.`,
        ]
      : []),
    ...(same > 0
      ? [
          `${count(same, 'answer compares', 'answers compare')} a model with itself. Only the scores and the sides count those.`,
        ]
      : []),
  ];
}

function counted({ answers, tasks }: { answers: number; tasks: number }): string {
  return `${count(answers, 'accepted answer')} to ${count(tasks, 'task')}. Each answer counts as it stands after review; gold tasks and test questions are left out.`;
}

function TooManyNames({ names }: { names: number }) {
  return (
    <Alert tone="info">
      The columns hold {names.toLocaleString('en-US')} different names. With more than {MAX_MODELS}{' '}
      they most likely do not say which model it was. Check the columns in the settings, or look at
      a part of the tasks.
    </Alert>
  );
}

const place = (value: number) => value.toFixed(2);

/** The results of a ranking: where each model came, on average. */
export function RankingResultsView({
  results,
  dimensions,
}: {
  results: RankingResults;
  dimensions: Array<{ key: string; label: string }>;
}) {
  if (results.tooMany) return <TooManyNames names={results.names} />;
  const range = (value: Range | null, tasks: number, write: (value: number) => string) => (
    <span className="block whitespace-nowrap text-xs text-slate-500">
      {value ? span(value, write) : tasks < ENOUGH_TASKS ? 'too few tasks' : 'the same every time'}
    </span>
  );
  return (
    <div className="space-y-6">
      <div className="space-y-1 text-sm text-slate-600">
        <p>{counted(results)}</p>
        {results.unnamed > 0 && (
          <p>
            {count(results.unnamed, 'response')} came from a row that does not say which model it
            was. The others keep their places beside {results.unnamed === 1 ? 'it' : 'them'}.
          </p>
        )}
      </div>
      {results.models.length > 0 && (
        <section className="space-y-3">
          <h3 className={HEADING}>Order of the models</h3>
          {results.uneven && (
            <Alert tone="info">
              The tasks do not all have the same number of responses, so an average place of 2 can
              mean second of six or last of two. Go by the share a model was placed above.
            </Alert>
          )}
          <Table
            label="Order of the models"
            head={['Model', 'Average place', 'Came first', 'Placed above', 'Responses', 'Tasks']}
          >
            {results.models.map((m) => (
              <tr key={m.model}>
                <th scope="row" className={ROW_HEAD}>
                  {m.model}
                </th>
                <td className={TD}>
                  <span className="font-medium">{place(m.place)}</span>
                  {range(m.places, m.tasks, place)}
                </td>
                <td className={TD}>
                  <span className="font-medium">{pct(m.first)}</span>
                  {range(m.firsts, m.tasks, pct)}
                </td>
                <td className={TD}>{pct(m.above)}</td>
                <td className={TD}>{m.responses}</td>
                <td className={TD}>{m.tasks}</td>
              </tr>
            ))}
          </Table>
          <details className="text-sm text-slate-600">
            <summary className="cursor-pointer font-medium text-slate-700">
              How to read this
            </summary>
            <div className="mt-2 max-w-prose space-y-2">
              <p>
                <strong>Average place</strong> is 1 for a model that always came first. Two that
                share a place get the mean of the places they fill, so two that share the first both
                have 1.5.
              </p>
              <p>
                <strong>Came first</strong> is the share of its responses that did. A first place
                that two share counts one half for each.
              </p>
              <p>
                <strong>Placed above</strong> is the share of the other responses of the same tasks
                that people put below it, with a shared place as one half. The table is in this
                order.
              </p>
              <p>
                <strong>The ranges</strong> say how far chance alone could move a number, with the
                tasks as what was drawn (95%). When those of two models overlap, the answers may not
                settle which is better. Under {ENOUGH_TASKS} tasks a model gets none.
              </p>
            </div>
          </details>
        </section>
      )}
      <Scores scores={results.scores} dimensions={dimensions} />
    </div>
  );
}

export function ModelResultsView({
  results,
  dimensions,
}: {
  results: ModelResults;
  dimensions: Array<{ key: string; label: string }>;
}) {
  const { groups, tooMany } = results;
  const notes = leftOut(results);
  return (
    <div className="space-y-6">
      <div className="space-y-1 text-sm text-slate-600">
        <p>{counted(results)}</p>
        {notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
      </div>
      {tooMany ? (
        <TooManyNames names={results.models} />
      ) : (
        <>
          {groups.length > 0 && (
            <section className="space-y-3">
              <h3 className={HEADING}>Order of the models</h3>
              {groups.length > 1 && (
                <Alert tone="info">
                  These models are in {groups.length} groups that were never compared with each
                  other, so there is no order across them. A few tasks that compare a model of one
                  group with one of another would join them.
                </Alert>
              )}
              {groups.map((group, i) => {
                const title =
                  groups.length > 1 ? `Group ${i + 1}: order of the models` : 'Order of the models';
                return (
                  <div key={group.standings[0].model} className="space-y-1">
                    {groups.length > 1 && <h4 className="text-sm font-medium">Group {i + 1}</h4>}
                    <Order group={group} title={title} />
                  </div>
                );
              })}
              <details className="text-sm text-slate-600">
                <summary className="cursor-pointer font-medium text-slate-700">
                  How to read this
                </summary>
                <div className="mt-2 max-w-prose space-y-2">
                  <p>
                    <strong>Would be preferred</strong> is how often people would prefer the model
                    over the others in the table if it met each of them equally often. It is worked
                    out from who won against whom (a Bradley-Terry model), so a model that only met
                    strong ones is not punished for it. A tie is half a win for each side.
                  </p>
                  <p>
                    <strong>The ranges</strong> say how far chance alone could move the numbers: the
                    tasks are drawn again many times, and 95% of the draws lie in the range. When
                    the places of two models overlap, the answers do not settle which is better.
                    Under {ENOUGH_TASKS} tasks a model gets no range.
                  </p>
                  <p>
                    A model that won or lost every time is counted with one more tie, like all the
                    others, because nothing else would say how much better or worse it is.
                  </p>
                </div>
              </details>
            </section>
          )}
          <Sides sides={results.sides} />
          {results.pairs.length > 0 && <Pairs pairs={results.pairs} />}
          <Scores scores={results.scores} dimensions={dimensions} />
        </>
      )}
    </div>
  );
}
