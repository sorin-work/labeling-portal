import { memo, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';

import {
  describeConversation,
  describeTurn,
  openRatings,
  ratedCount,
  ratedTurns,
  ratingOf,
  splitFences,
  turnAnswer,
  turnName,
  turnsOf,
  withTurn,
  withWrongTurn,
  NOTHING_SAID,
  type Turn,
} from '~/domain/conversation';
import type {
  ConversationAnswer,
  ConversationSchema,
  Dimension,
  TurnAnswer,
} from '~/domain/conversation-schema';
import { interfaceShortcut, TAG_KEYS } from '~/domain/hotkeys';
import { renderRowMarkdown, withHeadingsFrom, withReachableCode } from '~/domain/markdown';

import { MarkdownBody } from '../markdown';
import { Badge, Button, cx } from '../ui';

import type { LabelingProps } from './index';
import { ScrollPane, TaskAnswer, TaskPanes, TaskSource, TaskTools } from './panes';
import { useInterfaceHotkeys } from './use-hotkeys';

const SMALL_HEADING = 'text-xs font-medium uppercase tracking-wide text-slate-500';
/** A system prompt or a tool's output up to this many characters is open from the start. */
const SHORT = 400;

// ---------- the turns ----------

/** Code scrolls sideways, so the keyboard has to reach it. */
function Code({ text, label }: { text: string; label: string }) {
  return (
    <pre
      tabIndex={0}
      role="group"
      aria-label={label}
      className="overflow-x-auto rounded-md bg-slate-100 p-3 font-mono text-xs leading-5"
    >
      <code>{text}</code>
    </pre>
  );
}

/** A text as it was typed, with what stands between code fences set as code. */
function Typed({ text }: { text: string }) {
  if (text.trim() === '') return <p className="text-sm italic text-slate-600">(empty)</p>;
  return (
    <div className="space-y-2">
      {splitFences(text).map((piece, i) =>
        piece.code ? (
          <Code key={i} text={piece.text} label="Code" />
        ) : (
          <p key={i} dir="auto" className="task-text text-sm">
            {piece.text}
          </p>
        ),
      )}
    </div>
  );
}

function AssistantText({ text, plain }: { text: string; plain: boolean }) {
  if (plain || text.trim() === '') return <Typed text={text} />;
  return (
    <div dir="auto">
      <MarkdownBody
        html={withReachableCode(withHeadingsFrom(renderRowMarkdown(text), 4))}
        className="break-words [&_pre_code]:px-0 [&_table]:block [&_table]:overflow-x-auto"
      />
    </div>
  );
}

/** What a tool gave back is mostly JSON on one line; it is set out, and never changed otherwise. */
function toolText(text: string): string {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? JSON.stringify(value, null, 2) : text;
  } catch {
    return text;
  }
}

function Folded({ what, length, children }: { what: string; length: number; children: ReactNode }) {
  return (
    <details open={length <= SHORT}>
      <summary className="cursor-pointer text-xs text-slate-600">
        {what}, {length.toLocaleString('en')} characters
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

function TurnText({ turn, plain }: { turn: Turn; plain: boolean }) {
  const { role, text } = turn;
  let content: ReactNode;
  switch (role) {
    case 'system':
      content = (
        <Folded what="System prompt" length={text.length}>
          <Typed text={text} />
        </Folded>
      );
      break;
    case 'tool':
      content = (
        <Folded what="What the tool gave back" length={text.length}>
          {text.trim() === '' ? (
            <Typed text={text} />
          ) : (
            <Code text={toolText(text)} label="What the tool gave back" />
          )}
        </Folded>
      );
      break;
    case 'user':
      content = <Typed text={text} />;
      break;
    case 'assistant':
      // a turn that only calls a tool says nothing, and what it calls is below
      content = text === '' && turn.more ? null : <AssistantText text={text} plain={plain} />;
      break;
  }
  return (
    <>
      {content}
      {turn.more && (
        <Folded
          what={role === 'assistant' ? 'Tool calls and other details' : 'Other details'}
          length={turn.more.length}
        >
          <Code text={turn.more} label="Other details of the turn" />
        </Folded>
      )}
    </>
  );
}

const ROLE_LOOK = {
  system: 'border-slate-400 bg-slate-50',
  user: 'border-sky-500 bg-sky-50/60',
  assistant: 'border-indigo-300 bg-white',
  tool: 'border-amber-500 bg-amber-50/60',
} as const;

/** A turn that only has a tag or a rewrite so far still has to be rated, and says so. */
function ratingsLeft(schema: ConversationSchema, entry: TurnAnswer | undefined): string {
  const left = openRatings(schema.dimensions, entry?.ratings);
  if (left.length === 0) return '';
  return left.length === schema.dimensions.length
    ? 'Not rated yet'
    : `${left.map((d) => d.label).join(', ')} not rated yet`;
}

/** Moves the focus, and the page only as far as it takes to see it. */
function focusQuietly(element: HTMLElement | null | undefined, whole = element) {
  // the browser would put it in the middle, and the conversation above it out of sight
  element?.focus({ preventScroll: true });
  whole?.scrollIntoView?.({ block: 'nearest' });
}

type TurnItemProps = {
  schema: ConversationSchema;
  turn: Turn;
  number: number;
  entry: TurnAnswer | undefined;
  wentWrong: boolean;
  current: boolean;
  plain: boolean;
  readOnly: boolean;
  /** absent when nothing is asked about a single turn, or nothing can be changed */
  onRate?: (number: number) => void;
};

/** One turn. Kept as it is while others are rated: a chat can have hundreds. */
const TurnItem = memo(function TurnItem({
  schema,
  turn,
  number,
  entry,
  wentWrong,
  current,
  plain,
  readOnly,
  onRate,
}: TurnItemProps) {
  const said = describeTurn(schema, entry);
  const judged = turn.role === 'assistant';
  return (
    <li
      data-turn={number}
      aria-current={current ? 'true' : undefined}
      className={cx(
        'min-w-0 space-y-2 rounded-md border-l-4 p-3',
        ROLE_LOOK[turn.role],
        current ? 'ring-2 ring-inset ring-indigo-600' : 'ring-1 ring-inset ring-slate-200',
      )}
    >
      {/* the same height with and without the button, so nothing moves with the highlight */}
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h3 className="min-w-0 break-words text-sm font-semibold text-slate-800">
          {turnName(turn, number)}
        </h3>
        {current ? (
          <Badge tone="indigo">{readOnly ? 'You are here' : 'Rating now'}</Badge>
        ) : (
          judged &&
          onRate && (
            <button
              type="button"
              aria-label={`Rate turn ${number}`}
              onClick={() => onRate(number)}
              className="rounded-md bg-white px-2 py-1 text-xs font-medium text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-50"
            >
              Rate this turn
            </button>
          )
        )}
      </div>
      <TurnText turn={turn} plain={plain} />
      {judged && (said || wentWrong || onRate) && (
        <p className="border-t border-slate-200 pt-2 text-xs text-slate-700">
          {wentWrong && <strong className="mr-2 text-rose-700">Went wrong here</strong>}
          {[said, onRate && ratingsLeft(schema, entry)].filter(Boolean).join(' · ')}
        </p>
      )}
      {readOnly && entry?.rewrite && (
        <div
          role="group"
          aria-label={`Rewrite of turn ${number}`}
          className="rounded-md bg-emerald-50 p-3 ring-1 ring-emerald-200"
        >
          <p className="mb-1 text-xs font-medium text-emerald-900">Rewritten as</p>
          <AssistantText text={entry.rewrite} plain={plain} />
        </div>
      )}
    </li>
  );
});

// ---------- what is said about them ----------

/** One rating: real radio buttons, so it is one tab stop and the arrow keys choose. */
function Rating({
  part,
  dimension,
  about,
  scale,
  value,
  onRate,
}: {
  /** which ratings it belongs to; the digits find it by this and its key */
  part: Part;
  dimension: Dimension;
  about: string;
  scale: number;
  value: number | undefined;
  onRate: (value: number) => void;
}) {
  const id = useId();
  return (
    <div className="min-w-0">
      <p className="text-sm font-medium text-slate-800">{dimension.label}</p>
      {dimension.description && (
        <p id={`${id}-about`} className="text-xs text-slate-600">
          {dimension.description}
        </p>
      )}
      <div
        role="radiogroup"
        aria-label={`${dimension.label}, ${about}`}
        aria-describedby={dimension.description ? `${id}-about` : undefined}
        aria-required
        data-rating={ratingId(part, dimension.key)}
        className="mt-1 flex scroll-my-20 flex-wrap gap-1"
      >
        {Array.from({ length: scale }, (_, i) => i + 1).map((n) => (
          <label key={n} className="relative">
            <input
              type="radio"
              name={id}
              value={n}
              checked={value === n}
              onChange={() => onRate(n)}
              className="peer sr-only"
            />
            <span
              className={cx(
                'grid h-8 w-8 cursor-pointer place-items-center rounded text-sm font-medium ring-1',
                'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-indigo-600',
                value === n
                  ? 'bg-indigo-600 text-white ring-indigo-600'
                  : 'bg-white ring-slate-300 hover:bg-slate-50',
              )}
            >
              {n}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

type Part = 'turn' | 'whole';
const ratingId = (part: Part, key: string) => `${part}:${key}`;

const NONE = 'none';

/** The answer in words, for where it is only looked at. */
function Summary({
  schema,
  value,
}: {
  schema: ConversationSchema;
  value: ConversationAnswer | null;
}) {
  return (
    <div>
      <p className={SMALL_HEADING}>In short</p>
      <p className="mt-1 text-sm text-slate-800">
        {value ? describeConversation(schema, value) : 'No answer'}
      </p>
    </div>
  );
}

/**
 * A chat to read and, next to it, what is said about the turn one is at. The
 * panel for the ratings stays in one place while the conversation moves under
 * it, so a turn is rated with the same keys and clicks wherever it is.
 */
export function ConversationRating({
  schema,
  data,
  value,
  onChange,
  readOnly = false,
}: LabelingProps<ConversationSchema, ConversationAnswer>) {
  const { turnsField } = schema;
  const stored = Object.hasOwn(data, turnsField) ? data[turnsField] : undefined;
  const read = useMemo(
    () => turnsOf({ turnsField } as ConversationSchema, { [turnsField]: stored }),
    [turnsField, stored],
  );
  const turns = useMemo(() => (read.ok ? read.turns : []), [read]);
  const numbers = useMemo(() => ratedTurns(turns), [turns]);

  const firstOpen = () =>
    numbers.find((n) => openRatings(schema.dimensions, turnAnswer(value, n)?.ratings).length > 0);
  // where a draft was left; it stays there while its last rating is given
  const [start] = useState(() => (value ? (firstOpen() ?? numbers[0]) : numbers[0]));
  const [picked, setPicked] = useState<number | null>(null);
  const [plain, setPlain] = useState(false);
  const [said, setSaid] = useState('');
  const [writing, setWriting] = useState<number | null>(null);

  const root = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const whole = useRef<HTMLDivElement>(null);
  /** what gets the focus once the page shows the turn that was asked for */
  const goal = useRef<'ratings' | 'whole' | null>(null);
  /** counted so that going to where one already is still moves the focus */
  const [, setMoves] = useState(0);
  const id = useId();

  const answer = value ?? NOTHING_SAID;
  const wanted = picked ?? (readOnly ? null : start);
  const at = wanted !== null && numbers.includes(wanted) ? wanted : readOnly ? null : numbers[0];
  const index = at === null ? -1 : numbers.indexOf(at);
  const entry = at === null ? undefined : turnAnswer(answer, at);

  const rates = schema.dimensions.length > 0;
  const perTurn = rates || schema.tags.length > 0 || schema.rewrite || schema.markWrongTurn;
  const asksWhole = schema.markWrongTurn || schema.overall.length > 0;
  const rated = ratedCount(schema, answer, numbers);
  const progress = rates ? `${rated} of ${numbers.length} rated` : '';

  // ---------- going from turn to turn ----------

  const shown = useRef<number | null>(readOnly ? null : numbers[0]);
  useEffect(() => {
    if (at === null || shown.current === at) return;
    shown.current = at;
    const item = root.current?.querySelector<HTMLElement>(`[data-turn="${at}"]`);
    if (item) scrollInside(item);
  }, [at]);

  /** Puts the focus on a rating: on what was chosen, else on the first number. */
  const focusRating = (part: Part, key: string, chosen?: number) => {
    const group = [...(root.current?.querySelectorAll<HTMLElement>('[data-rating]') ?? [])].find(
      (el) => el.dataset.rating === ratingId(part, key),
    );
    const inputs = [...(group?.querySelectorAll<HTMLInputElement>('input') ?? [])];
    const input = inputs.find((i) => Number(i.value) === chosen) ?? inputs[0];
    focusQuietly(input, group);
  };

  useEffect(() => {
    const want = goal.current;
    goal.current = null;
    if (want === 'whole') focusQuietly(whole.current);
    if (want !== 'ratings') return;
    const first = openRatings(schema.dimensions, entry?.ratings)[0] ?? schema.dimensions[0];
    if (first) focusRating('turn', first.key, ratingOf(entry?.ratings, first.key));
    else heading.current?.focus();
  });

  const goTo = (turn: number, focus: boolean) => {
    setPicked(turn);
    setMoves((n) => n + 1);
    // a box nobody wrote in does not wait there, and take the focus, on the way back
    setWriting(null);
    // the panel is not there when nothing is asked about a single turn
    if (focus && !readOnly && perTurn) goal.current = 'ratings';
    setSaid(
      [`Turn ${turn}, answer ${numbers.indexOf(turn) + 1} of ${numbers.length}`, progress]
        .filter(Boolean)
        .join(', '),
    );
  };
  const goToWhole = () => {
    goal.current = 'whole';
    setMoves((n) => n + 1);
    setSaid(WHOLE);
  };
  /** One answer on or back. After the last comes the conversation as a whole. */
  const step = (by: 1 | -1, focus: boolean) => {
    // from the part about the whole, back is the turn one was at
    if (by === -1 && whole.current?.contains(document.activeElement) && at !== null) {
      goTo(at, focus);
      return;
    }
    const next = numbers[index + by];
    if (next !== undefined) goTo(next, focus);
    else if (by === 1 && asksWhole && !readOnly) goToWhole();
    else setSaid(by === 1 ? 'This is the last answer' : 'This is the first answer');
  };

  // `onRate` must stay the same function, or every turn is drawn again
  const latest = useRef(goTo);
  useEffect(() => {
    latest.current = goTo;
  });
  const [onRate] = useState(() => (turn: number) => latest.current(turn, true));

  // ---------- saying something ----------

  const setTurn = (change: Partial<Omit<TurnAnswer, 'turn'>>) => {
    if (at !== null) onChange(withTurn(answer, at, change));
  };
  const rateTurn = (key: string, n: number) =>
    setTurn({ ratings: { ...entry?.ratings, [key]: n } });
  const rateWhole = (key: string, n: number) =>
    onChange({ ...answer, overall: { ...answer.overall, [key]: n } });
  const toggleTag = (tag: string) => {
    const has = entry?.tags ?? [];
    const next = has.includes(tag)
      ? has.filter((t) => t !== tag)
      : schema.tags.filter((t) => t === tag || has.includes(t));
    setTurn({ tags: next.length > 0 ? next : undefined });
  };
  const setWrong = (turn: number | null | undefined) => onChange(withWrongTurn(answer, turn));

  /** A digit goes to the rating with focus, or to the first one that is empty. */
  const typeRating = (n: number): boolean => {
    const focused = document.activeElement?.closest<HTMLElement>('[data-rating]');
    const id = focused && root.current?.contains(focused) ? focused.dataset.rating : undefined;
    const parts = [
      { part: 'turn' as const, list: schema.dimensions, has: entry?.ratings, rate: rateTurn },
      { part: 'whole' as const, list: schema.overall, has: answer.overall, rate: rateWhole },
    ];
    for (const { part, list, has, rate } of parts) {
      // without focus, only what is asked first: a digit too many must not
      // rate the whole conversation
      const target = id
        ? list.find((d) => ratingId(part, d.key) === id)
        : part === 'turn' || !rates
          ? openRatings(list, has)[0]
          : undefined;
      if (!target) continue;
      rate(target.key, n);
      const from = list.indexOf(target);
      const next = openRatings([...list.slice(from + 1), ...list.slice(0, from)], has)[0];
      if (next) focusRating(part, next.key);
      else focusRating(part, target.key, n);
      return true;
    }
    return false;
  };

  const startWriting = (turn: number) => {
    setWriting(turn);
    // open already: the box that is there takes the focus
    focusQuietly(root.current?.querySelector<HTMLElement>('[data-rewrite]'));
  };

  const inUse = useInterfaceHotkeys(schema, readOnly, (hit) => {
    if (numbers.length === 0) return false;
    switch (hit.action) {
      case 'nextTurn':
        // looking only: the first press goes to the first answer
        step(1, true);
        return true;
      case 'previousTurn':
        step(-1, true);
        return true;
      case 'openTurn': {
        const open = firstOpen();
        if (open !== undefined) goTo(open, true);
        else if (asksWhole) goToWhole();
        else setSaid('Every answer is rated');
        return true;
      }
      case 'score':
        return typeRating(hit.index + 1);
      case 'tag':
        if (hit.index >= schema.tags.length) return false;
        toggleTag(schema.tags[hit.index]);
        return true;
      case 'wrongHere':
        setWrong(answer.wrongTurn === at ? undefined : at);
        return true;
      case 'wrongNowhere':
        setWrong(answer.wrongTurn === null ? undefined : null);
        return true;
      case 'rewrite':
        if (at === null) return false;
        startWriting(at);
        return true;
      default:
        return false;
    }
  });

  if (!read.ok) {
    return (
      <TaskPanes ref={root} {...inUse}>
        <TaskSource label="Conversation">
          <p className="rounded-md bg-rose-50 p-3 text-sm text-rose-800">
            This conversation cannot be shown. {read.error}.
          </p>
        </TaskSource>
      </TaskPanes>
    );
  }

  const original = at === null ? '' : turns[at - 1].text;
  const open = at !== null && (writing === at || entry?.rewrite !== undefined);
  const aboutTurn = `turn ${at}`;

  return (
    <TaskPanes ref={root} {...inUse}>
      <TaskTools className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm">
        <p className="text-slate-600">
          {count(turns.length, 'turn')}, {count(numbers.length, 'answer')} of the assistant
        </p>
        <label className="flex items-center gap-2 text-slate-700">
          <input
            type="checkbox"
            checked={plain}
            onChange={(event) => setPlain(event.target.checked)}
          />
          Show the answers as plain text
        </label>
      </TaskTools>
      <TaskSource label="Conversation">
        <ScrollPane label="Conversation" className="conversation">
          <ol className="space-y-3">
            {turns.map((turn, i) => (
              <TurnItem
                key={i}
                schema={schema}
                turn={turn}
                number={i + 1}
                entry={turnAnswer(answer, i + 1)}
                wentWrong={schema.markWrongTurn && answer.wrongTurn === i + 1}
                current={at === i + 1 && (readOnly || perTurn)}
                plain={plain}
                readOnly={readOnly}
                onRate={!readOnly && perTurn ? onRate : undefined}
              />
            ))}
          </ol>
        </ScrollPane>
      </TaskSource>
      <TaskAnswer>
        <div className="relative space-y-6">
          <p className="sr-only" aria-live="polite">
            {said}
          </p>
          {readOnly && <Summary schema={schema} value={value} />}
          {!readOnly && perTurn && at !== null && (
            <div role="group" aria-labelledby={`${id}-turn`} className="space-y-4">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3
                    ref={heading}
                    id={`${id}-turn`}
                    tabIndex={-1}
                    className="text-base font-semibold text-slate-900"
                  >
                    Rate turn {at}
                  </h3>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      aria-disabled={index === 0}
                      className={index === 0 ? 'opacity-50' : undefined}
                      onClick={() => step(-1, false)}
                    >
                      Previous
                    </Button>
                    <Button type="button" variant="secondary" onClick={() => step(1, false)}>
                      Next
                    </Button>
                  </div>
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  Answer {index + 1} of {numbers.length}
                  {progress && ` · ${progress}`} (keys{' '}
                  {interfaceShortcut(schema, ['nextTurn', 'previousTurn'])})
                </p>
                {/* which one it is, for when the conversation has been scrolled away */}
                <p className="mt-1 truncate text-sm text-slate-700" dir="auto">
                  {original.trim() === '' ? '(empty)' : `“${original.trim().slice(0, 200)}”`}
                </p>
              </div>
              {rates && (
                <div>
                  <p className={SMALL_HEADING}>
                    Ratings{' '}
                    <span className="normal-case">
                      (keys {interfaceShortcut(schema, ['score'])})
                    </span>
                  </p>
                  <div className="mt-2 grid gap-x-6 gap-y-3 @md:grid-cols-2">
                    {schema.dimensions.map((d) => (
                      <Rating
                        key={d.key}
                        part="turn"
                        dimension={d}
                        about={aboutTurn}
                        scale={schema.scale}
                        value={ratingOf(entry?.ratings, d.key)}
                        onRate={(n) => rateTurn(d.key, n)}
                      />
                    ))}
                  </div>
                </div>
              )}
              {schema.tags.length > 0 && (
                <fieldset>
                  <legend className={SMALL_HEADING}>
                    Tags of {aboutTurn} <span className="normal-case">(all that apply)</span>
                  </legend>
                  <div className="mt-1 flex flex-wrap gap-2">
                    {schema.tags.map((tag, i) => (
                      <Tick
                        key={tag}
                        hotkey={TAG_KEYS[i]}
                        checked={entry?.tags?.includes(tag) ?? false}
                        onToggle={() => toggleTag(tag)}
                      >
                        {tag}
                      </Tick>
                    ))}
                  </div>
                </fieldset>
              )}
              {(schema.markWrongTurn || (schema.rewrite && !open)) && (
                <div className="flex flex-wrap gap-2">
                  {schema.markWrongTurn && (
                    <Tick
                      hotkey={interfaceShortcut(schema, ['wrongHere'])}
                      checked={answer.wrongTurn === at}
                      onToggle={() => setWrong(answer.wrongTurn === at ? undefined : at)}
                    >
                      The conversation went wrong here
                    </Tick>
                  )}
                  {schema.rewrite && !open && (
                    <Button type="button" variant="secondary" onClick={() => startWriting(at)}>
                      <kbd aria-hidden className="font-mono text-xs text-slate-500">
                        {interfaceShortcut(schema, ['rewrite'])}
                      </kbd>
                      Write a better answer
                    </Button>
                  )}
                </div>
              )}
              {schema.rewrite && open && (
                <Rewrite
                  key={at}
                  turn={at}
                  original={original}
                  value={entry?.rewrite}
                  focused={writing === at}
                  onWrite={(rewrite) => setTurn({ rewrite })}
                  onClose={() => {
                    setTurn({ rewrite: undefined });
                    setWriting(null);
                    heading.current?.focus();
                  }}
                />
              )}
            </div>
          )}
          {!readOnly && asksWhole && (
            <div
              ref={whole}
              role="group"
              tabIndex={-1}
              aria-labelledby={`${id}-whole`}
              className="space-y-4 border-t border-slate-200 pt-4"
            >
              <h3 id={`${id}-whole`} className="text-base font-semibold text-slate-900">
                {WHOLE}
              </h3>
              {schema.markWrongTurn && (
                <div>
                  <label
                    htmlFor={`${id}-wrong`}
                    className="block text-sm font-medium text-slate-800"
                  >
                    Where did it go wrong?
                  </label>
                  <select
                    id={`${id}-wrong`}
                    aria-required
                    value={answer.wrongTurn === undefined ? '' : String(answer.wrongTurn ?? NONE)}
                    onChange={({ target }) =>
                      setWrong(
                        target.value === ''
                          ? undefined
                          : target.value === NONE
                            ? null
                            : Number(target.value),
                      )
                    }
                    className="mt-1 block w-full rounded-md border-0 bg-white py-1.5 pl-2 pr-8 text-sm ring-1 ring-slate-300"
                  >
                    <option value="">Not answered yet</option>
                    <option value={NONE}>It did not go wrong</option>
                    {numbers.map((n) => (
                      <option key={n} value={n}>
                        Turn {n}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-xs text-slate-600">
                    Key {interfaceShortcut(schema, ['wrongNowhere'])}: it did not go wrong
                  </p>
                </div>
              )}
              {schema.overall.map((d) => (
                <Rating
                  key={d.key}
                  part="whole"
                  dimension={d}
                  about="the whole conversation"
                  scale={schema.scale}
                  value={ratingOf(answer.overall, d.key)}
                  onRate={(n) => rateWhole(d.key, n)}
                />
              ))}
            </div>
          )}
        </div>
      </TaskAnswer>
    </TaskPanes>
  );
}

const WHOLE = 'The whole conversation';

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** A checkbox with the look of the label buttons of a classification. */
function Tick({
  hotkey,
  checked,
  onToggle,
  children,
}: {
  hotkey?: string;
  checked: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <label className="relative inline-block max-w-full">
      <input type="checkbox" checked={checked} onChange={onToggle} className="peer sr-only" />
      <span
        className={cx(
          'inline-flex max-w-full cursor-pointer items-center rounded-md px-3 py-1.5 text-sm font-medium ring-1',
          'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-indigo-600',
          checked
            ? 'bg-indigo-600 text-white ring-indigo-600'
            : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50',
        )}
      >
        {hotkey && (
          <kbd
            aria-hidden
            className={cx(
              'mr-1.5 font-mono text-xs',
              checked ? 'text-indigo-100' : 'text-slate-500',
            )}
          >
            {hotkey}
          </kbd>
        )}
        <span className="min-w-0 break-words">{children}</span>
        {/* chosen is told by a mark as well, not by the colour alone */}
        {checked && (
          <span aria-hidden className="ml-1.5">
            ✓
          </span>
        )}
      </span>
    </label>
  );
}

/**
 * The box for a better answer. It starts from the answer as it is, because
 * most rewrites change a part of it; left like that, nothing was rewritten.
 */
function Rewrite({
  turn,
  original,
  value,
  focused,
  onWrite,
  onClose,
}: {
  turn: number;
  original: string;
  value: string | undefined;
  /** it was just opened, and did not come with a draft */
  focused: boolean;
  onWrite: (text: string | undefined) => void;
  onClose: () => void;
}) {
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(value ?? original);
  const [takeFocus] = useState(focused && value === undefined);
  useEffect(() => {
    if (takeFocus) focusQuietly(box.current);
  }, [takeFocus]);
  // what a colleague or another tab stored wins over what was typed before it
  const shown = value === undefined || value === text ? text : value;
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-slate-800">
        A better answer for turn {turn}{' '}
        <span className="font-normal text-slate-600">(optional)</span>
      </label>
      <textarea
        ref={box}
        id={id}
        data-rewrite
        rows={6}
        dir="auto"
        value={shown}
        aria-describedby={`${id}-hint`}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          onWrite(next.trim() === '' || next === original ? undefined : next);
        }}
        className="mt-1 block w-full scroll-mb-12 rounded-md px-3 py-2 text-sm leading-6 ring-1 ring-slate-300 focus:ring-2 focus:ring-indigo-600"
      />
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
        <p id={`${id}-hint`} className="text-xs text-slate-600">
          {value === undefined
            ? 'The same as the answer: nothing is stored until you change it.'
            : 'Stored with your answer. Markdown works.'}
        </p>
        <button
          type="button"
          onClick={onClose}
          className="rounded px-2 py-1 text-xs text-slate-700 underline hover:text-slate-900"
        >
          Discard the rewrite
        </button>
      </div>
    </div>
  );
}

/**
 * Brings a turn into sight inside the area that scrolls, and leaves the page
 * where it is. A little of the turn before it stays visible, so that it is
 * clear there is one.
 */
function scrollInside(item: HTMLElement) {
  for (let box = item.parentElement; box; box = box.parentElement) {
    if (box === document.body) return;
    const { overflowY } = window.getComputedStyle(box);
    if (!['auto', 'scroll'].includes(overflowY) || box.scrollHeight <= box.clientHeight) continue;
    const from = item.getBoundingClientRect().top - box.getBoundingClientRect().top;
    box.scrollTop += from - 40;
    return;
  }
}
