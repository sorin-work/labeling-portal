import { useEffect, useId, useRef, useState, type DragEvent, type ReactNode } from 'react';

import type { RankingAnswer } from '~/domain/answers';
import { interfaceShortcut } from '~/domain/hotkeys';
import {
  isPlaced,
  joinPlace,
  moveBy,
  ordinal,
  ownOrder,
  placeAt,
  placeOf,
  responseText,
  rowProblem,
  scoreOf,
  shownResponses,
  takeOut,
  toggleTie,
  type ShownResponse,
} from '~/domain/ranking';
import type { Ranking, RankingSchema } from '~/domain/ranking-schema';

import { Alert, cx } from '../ui';

import type { LabelingProps } from './index';
import { ScrollPane, TaskAnswer, TaskPanes, TaskSource, TaskTools } from './panes';
import { focusedScores, focusScores, Rationale, ScoreButtons } from './rubric';
import { useInterfaceHotkeys } from './use-hotkeys';
import { useRemembered } from './use-remembered';

const EMPTY: RankingAnswer = { ranking: [], scores: {}, rationale: '' };

const HEADING = 'text-xs font-medium uppercase tracking-wide text-slate-500';
const CHIP =
  'inline-flex max-w-52 items-center rounded-md px-2.5 py-1 text-sm font-semibold ring-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600';

/** What a letter stands for, where the reader may know: a reviewer, not the annotator. */
const columnOf = ({ letter, name, field }: ShownResponse) =>
  letter !== null && name === field ? field : null;
const shortName = ({ letter, name }: ShownResponse) => letter ?? name;

/**
 * Ranking several responses. Nothing is placed to begin with: an order that
 * nobody made would look like one that somebody did. The order stays in sight
 * above the responses, and everything works with the keyboard, with buttons
 * and by dragging.
 */
export function ResponseRanking({
  schema: whole,
  data,
  value,
  onChange,
  readOnly,
  orderOnly = false,
}: LabelingProps<RankingSchema, RankingAnswer> & {
  /** leaves out the scores and the reason, which a gold answer does not have */
  orderOnly?: boolean;
}) {
  // without scores there are no keys for them either
  const schema = orderOnly ? { ...whole, dimensions: [] } : whole;
  const draft = value ?? EMPTY;
  const { ranking } = draft;
  const responses = shownResponses(schema, data, value);
  const blind = ownOrder(schema, data) !== null;
  const open = responses.filter(({ field }) => !isPlaced(ranking, field));
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const [said, setSaid] = useState({ text: '', turn: 0 });
  const [selected, setSelected] = useState<string | null>(null);
  const [layout, setLayout] = useRemembered('ranking-layout', 'beside', ['beside', 'under']);
  const byField = new Map(responses.map((r) => [r.field, r]));
  const nameOf = (field: string) => {
    const response = byField.get(field);
    if (!response) return field;
    return columnOf(response) ? `Response ${response.letter}, ${field}` : response.name;
  };

  // where the focus goes once the new order is on the page
  const wanted = useRef<string | null>(null);
  const chip = (field: string) =>
    Array.from(root.current?.querySelectorAll<HTMLElement>('[data-response]') ?? []).find(
      (el) => el.dataset.response === field,
    );
  useEffect(() => {
    if (wanted.current === null) return;
    chip(wanted.current)?.focus();
    wanted.current = null;
  });

  const update = (patch: Partial<RankingAnswer>) =>
    onChange({
      ...draft,
      ...patch,
      // what the letters in the rationale stand for
      ...(blind ? { shown: responses.map(({ field }) => field) } : {}),
    });
  const say = (text: string) => setSaid(({ turn }) => ({ text, turn: turn + 1 }));

  /** One change of the order: stored, said aloud, and the focus stays on the response. */
  const reorder = (field: string, next: Ranking, stuck = '') => {
    wanted.current = field;
    setSelected(field);
    if (next === ranking) {
      say(stuck);
      chip(field)?.focus();
      return;
    }
    const at = placeOf(next, field);
    say(
      at === null
        ? `${nameOf(field)} is out of the order.`
        : `${nameOf(field)} is ${ordinal(at.place)} of ${next.flat().length}${
            at.sharedWith.length > 0
              ? `, shared with ${at.sharedWith.map(nameOf).join(' and ')}`
              : ''
          }.`,
    );
    update({ ranking: next });
  };
  const place = (field: string) =>
    isPlaced(ranking, field)
      ? reorder(field, ranking, whereIs(field))
      : reorder(field, placeAt(ranking, field));
  const whereIs = (field: string) => {
    const at = placeOf(ranking, field);
    return at ? `${nameOf(field)} is ${ordinal(at.place)}.` : `${nameOf(field)} has no place yet.`;
  };
  const move = (field: string, by: -1 | 1) =>
    reorder(
      field,
      moveBy(ranking, field, by),
      `${nameOf(field)} is ${by === -1 ? 'first' : 'last'} already.`,
    );
  const tie = (field: string) =>
    reorder(field, toggleTie(ranking, field), `There is no place above ${nameOf(field)}.`);

  const groups = schema.dimensions.flatMap(({ key }) =>
    responses.map(({ field }) => ({ id: `${field}:${key}`, field, key })),
  );
  const setScore = (field: string, key: string, score: number) =>
    update({
      scores: { ...draft.scores, [field]: { ...draft.scores[field], [key]: score } },
    });

  const inUse = useInterfaceHotkeys(schema, readOnly, (hit) => {
    if (hit.action === 'pick') {
      const response = responses.at(hit.index);
      if (!response) return false;
      place(response.field);
      return true;
    }
    if (hit.action === 'scores') {
      const next =
        groups.find(({ field, key }) => scoreOf(draft, field, key) === undefined) ?? groups[0];
      focusScores(root.current, next.id, scoreOf(draft, next.field, next.key));
      return true;
    }
    if (hit.action === 'score') {
      const at = groups.findIndex((g) => g.id === focusedScores(root.current));
      if (at < 0) return false;
      setScore(groups[at].field, groups[at].key, hit.index + 1);
      const next = groups[at + 1];
      if (next) focusScores(root.current, next.id, scoreOf(draft, next.field, next.key));
      else focusScores(root.current, groups[at].id, hit.index + 1);
      return true;
    }
    if (hit.action === 'order') {
      const field = selected ?? ranking[0]?.[0] ?? responses[0]?.field;
      if (field !== undefined) chip(field)?.focus();
      return true;
    }
    // the rest is about the response in the order that has the focus
    const at = document.activeElement?.closest<HTMLElement>('[data-response]');
    const field = at && root.current?.contains(at) ? at.dataset.response : undefined;
    if (field === undefined || !isPlaced(ranking, field)) return false;
    switch (hit.action) {
      case 'better':
        move(field, -1);
        return true;
      case 'worse':
        move(field, 1);
        return true;
      case 'tie':
        tie(field);
        return true;
      case 'remove':
        reorder(field, takeOut(ranking, field));
        return true;
      default:
        return false;
    }
  });

  // dragging is an extra: the buttons and the keys do the same
  const [held, setHeld] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const dropOn = (spot: string, next: (field: string) => Ranking) =>
    readOnly
      ? {}
      : {
          onDragOver: (event: DragEvent) => {
            if (held === null) return; // a file, or text from elsewhere
            event.preventDefault();
            if (over !== spot) setOver(spot);
          },
          onDragLeave: () => setOver((at) => (at === spot ? null : at)),
          onDrop: (event: DragEvent) => {
            if (held === null) return;
            event.preventDefault();
            reorder(held, next(held));
            setHeld(null);
            setOver(null);
          },
        };

  const problem = rowProblem(schema, data);
  if (problem) return <Alert tone="error">{problem}.</Alert>;

  const chosen = selected !== null && isPlaced(ranking, selected) ? selected : null;
  const chosenAt = chosen === null ? null : placeOf(ranking, chosen);

  const chipFor = (field: string) => {
    const response = byField.get(field);
    const column = response && columnOf(response);
    const label = (
      <>
        {response ? shortName(response) : field}
        {column && <span className="ml-1.5 truncate font-normal">{column}</span>}
      </>
    );
    const at = placeOf(ranking, field);
    const tone =
      at === null
        ? 'bg-white text-slate-700 ring-slate-300'
        : field === chosen && !readOnly
          ? 'bg-indigo-600 text-white ring-indigo-600'
          : 'bg-indigo-50 text-indigo-900 ring-indigo-200';
    if (readOnly) {
      return (
        <span key={field} className={cx(CHIP, tone)}>
          {label}
        </span>
      );
    }
    return (
      <button
        key={field}
        type="button"
        data-response={field}
        aria-label={
          at
            ? `${nameOf(field)}, ${ordinal(at.place)} of ${ranking.flat().length}`
            : `Place ${nameOf(field)}`
        }
        aria-describedby={at ? `${id}-keys` : undefined}
        className={cx(CHIP, tone, 'cursor-pointer', held === field && 'opacity-50')}
        draggable
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = 'move';
          // Firefox only drags what carries data; it is of no use outside
          event.dataTransfer.setData('text/x-labeling-portal', '');
          setHeld(field);
        }}
        onDragEnd={() => {
          setHeld(null);
          setOver(null);
        }}
        onFocus={() => setSelected(field)}
        onClick={() => (at ? setSelected(field) : place(field))}
      >
        {label}
      </button>
    );
  };

  const gap = (index: number) => (
    <span
      aria-hidden
      {...dropOn(`gap ${index}`, (field) => placeAt(ranking, field, index))}
      className={cx(
        'grid min-h-8 min-w-5 place-items-center self-stretch rounded text-slate-500',
        over === `gap ${index}` && 'bg-indigo-200',
      )}
    >
      {index > 0 && index < ranking.length ? '›' : ''}
    </span>
  );

  const action = (label: string, text: ReactNode, off: boolean, act: () => void) => (
    <button
      type="button"
      aria-label={label}
      aria-disabled={off || undefined}
      onClick={() => {
        if (!off) act();
      }}
      className={cx(
        'rounded-md bg-white px-2 py-1 text-xs font-medium ring-1 ring-slate-300',
        off ? 'cursor-not-allowed text-slate-500 opacity-60' : 'text-slate-700 hover:bg-slate-50',
      )}
    >
      {text}
    </button>
  );
  const who = chosen === null ? 'the chosen response' : nameOf(chosen);

  return (
    <TaskPanes ref={root} {...inUse}>
      {/* not in a low or zoomed window, where it would leave nothing to read */}
      <TaskTools className="ranking-order [@media(min-height:32rem)]:sticky [@media(min-height:32rem)]:top-0 [@media(min-height:32rem)]:z-10">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h3 id={`${id}-order`} className={HEADING}>
            {readOnly ? 'Order, best first' : 'Your order, best first'}
          </h3>
          {ranking.length > 0 ? (
            <ol
              aria-labelledby={`${id}-order`}
              className="flex min-w-0 flex-wrap items-center gap-y-2"
            >
              {ranking.map((group, i) => (
                <li key={group.join('\n')} className="flex min-w-0 items-center">
                  {i === 0 && gap(0)}
                  <span
                    {...(schema.allowTies
                      ? dropOn(`place ${i}`, (field) => joinPlace(ranking, field, group[0]))
                      : {})}
                    className={cx(
                      'flex min-w-0 flex-wrap items-center gap-1 rounded-md p-1 ring-1',
                      group.length > 1 ? 'ring-slate-300' : 'ring-transparent',
                      over === `place ${i}` && 'bg-indigo-200',
                    )}
                  >
                    <span className="px-1 text-xs text-slate-600">
                      {ordinal(placeOf(ranking, group[0])!.place)}
                      {group.length > 1 && <span className="sr-only">, shared</span>}
                    </span>
                    {group.map((field, j) => (
                      <span key={field} className="flex min-w-0 items-center gap-1">
                        {j > 0 && (
                          <span aria-hidden className="text-slate-500">
                            =
                          </span>
                        )}
                        {chipFor(field)}
                      </span>
                    ))}
                  </span>
                  {gap(i + 1)}
                </li>
              ))}
            </ol>
          ) : (
            <p
              {...dropOn('gap 0', (field) => placeAt(ranking, field))}
              className={cx(
                'rounded-md px-2 py-1 text-sm text-slate-600',
                over === 'gap 0' && 'bg-indigo-200',
              )}
            >
              {readOnly ? 'Nothing is placed.' : 'Nothing is placed yet. Pick the best one first.'}
            </p>
          )}
        </div>
        {open.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className={HEADING}>Not placed yet</span>
            {open.map(({ field }) => chipFor(field))}
          </div>
        )}
        {!readOnly && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {action(`Move ${who} up`, '← Better', chosen === null, () => move(chosen!, -1))}
            {action(`Move ${who} down`, 'Worse →', chosen === null, () => move(chosen!, 1))}
            {schema.allowTies &&
              (chosenAt !== null && chosenAt.sharedWith.length > 0
                ? action(`Give ${who} a place of its own`, 'Own place', false, () => tie(chosen!))
                : action(
                    `Let ${who} share the place above`,
                    'Tie with the one above',
                    chosenAt === null || chosenAt.place === 1,
                    () => tie(chosen!),
                  ))}
            {action(`Take ${who} out of the order`, 'Take out', chosen === null, () =>
              reorder(chosen!, takeOut(ranking, chosen!)),
            )}
            <span id={`${id}-keys`} className="hidden text-xs text-slate-500 md:inline">
              Keys: {interfaceShortcut(schema, ['pick'])} place a response; then the arrows move it
              {schema.allowTies && `, ${interfaceShortcut(schema, ['tie'])} ties`}, Delete takes it
              out
            </span>
          </div>
        )}
        <span role="status" className="sr-only">
          {/* the same words twice in a row are only read again when the text differs */}
          {said.text}
          {said.turn % 2 === 1 ? '\u00a0' : ''}
        </span>
      </TaskTools>
      <TaskSource label="Prompt and responses">
        <section>
          <h3 className={cx('mb-1', HEADING)}>Prompt</h3>
          <p className="task-text rounded-md bg-slate-50 p-3 text-sm [--task-pad:0.75rem]">
            {responseText(data, schema.promptField)}
          </p>
        </section>
        <div className="mt-5 flex justify-end gap-1" role="group" aria-label="Show the responses">
          {(
            [
              ['beside', 'Side by side'],
              ['under', 'One under the other'],
            ] as const
          ).map(([which, text]) => (
            <button
              key={which}
              type="button"
              aria-pressed={layout === which}
              onClick={() => setLayout(which)}
              className={cx(
                'hidden rounded-md px-2 py-1 text-xs font-medium ring-1 md:block',
                layout === which
                  ? 'bg-indigo-50 text-indigo-700 ring-indigo-200'
                  : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50',
              )}
            >
              {text}
            </button>
          ))}
        </div>
        <div
          className={cx(
            'mt-2 grid gap-4',
            layout === 'beside' &&
              (responses.length === 2 || responses.length === 4
                ? 'md:grid-cols-2'
                : 'md:grid-cols-2 xl:grid-cols-3'),
          )}
        >
          {responses.map((response, i) => {
            const { field, letter } = response;
            const text = responseText(data, field);
            const words = text.trim().split(/\s+/).length;
            const at = placeOf(ranking, field);
            const column = columnOf(response);
            const name = letter === null ? field : `Response ${letter}`;
            return (
              <section key={field} className="min-w-0 rounded-md ring-1 ring-slate-200">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-sm">
                  <h3 className="min-w-0 font-semibold break-words">
                    {name}
                    {column && (
                      <>
                        {' '}
                        <span className="ml-1 font-mono text-xs font-normal text-slate-600">
                          {column}
                        </span>
                      </>
                    )}
                  </h3>
                  <span className="flex items-center gap-2 text-slate-500">
                    {words} word{words === 1 ? '' : 's'}
                    {at ? (
                      <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-xs font-semibold text-indigo-700">
                        {ordinal(at.place)}
                        {at.sharedWith.length > 0 && ', shared'}
                      </span>
                    ) : (
                      !readOnly && (
                        <button
                          type="button"
                          aria-label={`Place ${ordinal(ranking.flat().length + 1)}: ${name}`}
                          onClick={() => place(field)}
                          className="rounded-md bg-white px-2 py-0.5 text-xs font-medium text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-50"
                        >
                          Place {ordinal(ranking.flat().length + 1)}
                          <kbd aria-hidden className="ml-1.5 font-mono text-slate-500">
                            {i + 1}
                          </kbd>
                        </button>
                      )
                    )}
                  </span>
                </div>
                <ScrollPane label={name} className="task-response p-3">
                  <p className="task-text text-sm">{text}</p>
                </ScrollPane>
              </section>
            );
          })}
        </div>
      </TaskSource>
      {!orderOnly && (
        <TaskAnswer>
          <div className="task-stack">
            {schema.dimensions.length > 0 && (
              <div data-scores className="space-y-4">
                <h3 className={HEADING}>
                  Scores, 1 to 5
                  {!readOnly && (
                    <span className="ml-2 normal-case">
                      (key {interfaceShortcut(schema, ['scores'])} goes here and back)
                    </span>
                  )}
                </h3>
                {schema.dimensions.map((dim) => (
                  <div key={dim.key}>
                    <div className="text-sm font-medium">{dim.label}</div>
                    {dim.description && (
                      <div className="text-xs text-slate-500">{dim.description}</div>
                    )}
                    <div className="mt-2 grid grid-cols-[repeat(auto-fill,minmax(min(100%,13.5rem),1fr))] gap-x-4 gap-y-2">
                      {responses.map((response) => (
                        <div key={response.field} className="flex items-center gap-2">
                          <span
                            className="min-w-5 max-w-24 truncate text-sm"
                            title={response.field === response.name ? response.field : undefined}
                            aria-hidden
                          >
                            {shortName(response)}
                          </span>
                          <ScoreButtons
                            name={`${id}-${response.field}-${dim.key}`}
                            label={`${dim.label} for ${nameOf(response.field)}`}
                            group={`${response.field}:${dim.key}`}
                            value={scoreOf(draft, response.field, dim.key)}
                            onPick={(n) => setScore(response.field, dim.key, n)}
                            readOnly={readOnly}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <Rationale
              id={`${id}-rationale`}
              value={draft.rationale}
              onChange={(rationale) => update({ rationale })}
              minLength={schema.minRationaleLength}
              placeholder="What decided the first and the last place? Point to specific problems."
              readOnly={readOnly}
            />
          </div>
        </TaskAnswer>
      )}
    </TaskPanes>
  );
}
