import { useState } from 'react';

import { markText, type AnswerDiff, type DiffEntry, type WordPiece } from '~/domain/answer-diff';
import type { Box } from '~/domain/answers';
import type { TaskSchema } from '~/domain/task-schema';
import type { CompareKind } from '~/models/review-view.server';

import { useImageFailed } from '../labeling/task-image';
import { cx } from '../ui';

/**
 * How differences are worded. An earlier version and a suggestion came first,
 * so things were added, removed and changed; somebody else's answer did not.
 */
type Wording = {
  added: string;
  removed: string;
  changed: string;
  /** "4, was 2" */
  values: (before: string, after: string) => string;
  /** in front of an entity type next to its mark in the text */
  now: string;
  then: string;
  /** what the lines around a mark stand for */
  solid: string;
  dashed: string;
};

const CHANGES: Wording = {
  added: 'Added',
  removed: 'Removed',
  changed: 'Changed',
  values: (before, after) => `${after}, was ${before}`,
  now: 'now',
  then: 'was',
  solid: 'as it is now',
  dashed: 'as it was',
};

/**
 * What an answer is compared with; `model` is the answer of a model run next to
 * the result, `practice` the own answer next to the right one.
 */
type DiffKind = CompareKind | 'model' | 'practice';

const WORDING: Record<DiffKind, Wording> = {
  round: CHANGES,
  original: CHANGES,
  suggestion: CHANGES,
  answer: {
    added: 'Only in this submission',
    removed: 'Only in the other answer',
    changed: 'Different',
    values: (before, after) => `${after} here, ${before} in the other answer`,
    now: 'here',
    then: 'other',
    solid: 'this submission',
    dashed: 'the other answer',
  },
  model: {
    added: 'Only the model has',
    removed: 'The model left out',
    changed: 'Different',
    values: (before, after) => `${after} from the model, ${before} in the result`,
    now: 'model',
    then: 'result',
    solid: 'the model',
    dashed: 'the result',
  },
  practice: {
    added: 'Should not be there',
    removed: 'You missed',
    changed: 'Different',
    values: (before, after) => `you said ${after}, right is ${before}`,
    now: 'you',
    then: 'right',
    solid: 'your answer',
    dashed: 'the right answer',
  },
};

/** The number that ties a line of the list to its mark in the text or the picture. */
function Num({ n }: { n: number }) {
  return (
    <span className="inline-grid h-5 min-w-5 place-items-center rounded-full bg-slate-800 px-1 text-xs font-semibold text-white">
      {n}
    </span>
  );
}

/**
 * The differences between a submission and what it is compared with: a list
 * that says each one in words and, for entities and boxes, the text or the
 * picture with the same numbers in it. Solid lines and underlines are the
 * submission, dashed lines and struck words the other side, so no colour is
 * needed to tell them apart.
 */
export function DiffView({
  schema,
  data,
  diff,
  kind,
}: {
  schema: TaskSchema;
  data: Record<string, unknown>;
  diff: AnswerDiff;
  kind: DiffKind;
}) {
  const wording = WORDING[kind];
  const { entries, same } = diff;
  return (
    <div className="space-y-4">
      {entries.length === 0 ? (
        <p className="text-sm text-slate-600">Both answers say the same.</p>
      ) : (
        <ol className="space-y-2 text-sm">
          {entries.map((entry, i) => (
            <li key={i} className="flex gap-2">
              <Num n={i + 1} />
              <div className="min-w-0 break-words">
                <span className="font-semibold">{wording[entry.change]}:</span> {entry.what}
                {entry.before !== undefined && entry.after !== undefined && (
                  <>
                    : <span>{wording.values(entry.before, entry.after)}</span>
                  </>
                )}
                {entry.words && <Words pieces={entry.words} wording={wording} />}
              </div>
            </li>
          ))}
        </ol>
      )}
      {entries.some((e) => e.spans) && schema.kind === 'ner' && (
        <MarkedText
          text={String(data[schema.textField] ?? '')}
          entries={entries}
          wording={wording}
        />
      )}
      {entries.some((e) => e.boxes) && schema.kind === 'bbox' && (
        <MarkedPicture
          src={String(data[schema.imageField] ?? '')}
          entries={entries}
          wording={wording}
        />
      )}
      {same.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-slate-600">
            The same in both ({same.length})
          </summary>
          <ul className="mt-2 list-inside list-disc space-y-1 break-words text-slate-700">
            {same.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** A text with what came in underlined and what went struck through. */
function Words({ pieces, wording }: { pieces: WordPiece[]; wording: Wording }) {
  return (
    <>
      <p className="mt-1 whitespace-pre-wrap rounded-md bg-slate-50 p-3 leading-6">
        {pieces.map((piece, i) =>
          piece.change === 'same' ? (
            <span key={i}>{piece.text}</span>
          ) : piece.change === 'added' ? (
            <ins
              key={i}
              className="bg-emerald-100 text-emerald-900 underline decoration-2 underline-offset-2"
            >
              <span className="sr-only">[{wording.added}: </span>
              {piece.text}
              <span className="sr-only">]</span>
            </ins>
          ) : (
            <del key={i} className="bg-rose-100 text-rose-900 line-through decoration-2">
              <span className="sr-only">[{wording.removed}: </span>
              {piece.text}
              <span className="sr-only">]</span>
            </del>
          ),
        )}
      </p>
      <p className="mt-1 text-xs text-slate-500">
        <span className="underline decoration-2 underline-offset-2">Underlined</span>:{' '}
        {wording.added.toLowerCase()}. <span className="line-through">Struck through</span>:{' '}
        {wording.removed.toLowerCase()}.
      </p>
    </>
  );
}

const Legend = ({ wording }: { wording: Wording }) => (
  <p className="mt-1 text-xs text-slate-500">
    Solid lines: {wording.solid}. Dashed lines: {wording.dashed}. The numbers are the ones in the
    list.
  </p>
);

/** What stands next to a span: "added PERSON", "was ORG", "now PERSON, was ORG". */
function spanNote(entry: DiffEntry, side: 'before' | 'after' | 'both', wording: Wording): string {
  const before = entry.spans?.before?.label;
  const after = entry.spans?.after?.label;
  if (side === 'both') {
    // the same span with the same type: what is said about it differs
    return after === before
      ? `${after}: attributes`
      : `${wording.now} ${after}, ${wording.then} ${before}`;
  }
  if (entry.change !== 'changed')
    return `${wording[entry.change].toLowerCase()}: ${after ?? before}`;
  return side === 'after' ? `${wording.now} ${after}` : `${wording.then} ${before}`;
}

/** The task's text with the entities that differ, and only those. */
function MarkedText({
  text,
  entries,
  wording,
}: {
  text: string;
  entries: DiffEntry[];
  wording: Wording;
}) {
  return (
    <div>
      <p className="whitespace-pre-wrap rounded-md bg-slate-50 p-3 text-base leading-9">
        {markText(text, entries).map((piece) => {
          if (piece.marks.length === 0) return <span key={piece.start}>{piece.text}</span>;
          const now = piece.marks.some((m) => m.side !== 'before');
          const then = piece.marks.some((m) => m.side !== 'after');
          return (
            <span key={piece.start}>
              <span
                className={cx(
                  'border-0 py-0.5',
                  now && 'border-b-2 border-b-emerald-700 [border-bottom-style:solid]',
                  then && 'border-t-2 border-t-rose-700 [border-top-style:dashed]',
                )}
              >
                {piece.text}
              </span>
              {piece.marks
                .filter((m) => m.last)
                .map((m) => (
                  <sup
                    key={`${m.number}${m.side}`}
                    className="mx-0.5 inline-block whitespace-nowrap rounded bg-white px-1 text-xs text-slate-700 ring-1 ring-slate-300"
                  >
                    {m.number} {spanNote(entries[m.number - 1], m.side, wording)}
                  </sup>
                ))}
            </span>
          );
        })}
      </p>
      <Legend wording={wording} />
    </div>
  );
}

function sameRect({ before, after }: { before?: Box; after?: Box }): boolean {
  if (!before || !after) return false;
  return (['x', 'y', 'w', 'h'] as const).every((side) => before[side] === after[side]);
}

/** The task's image with the boxes that differ, and only those. */
function MarkedPicture({
  src,
  entries,
  wording,
}: {
  src: string;
  entries: DiffEntry[];
  wording: Wording;
}) {
  // the picture's own size, in whose pixels the boxes are stored
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const { ref, src: shown, failed, onError } = useImageFailed(src);
  const measure = (img: HTMLImageElement | null) => {
    // an image from the cache can be there before React listens for `load`
    if (!size && img?.complete && img.naturalWidth > 0) {
      setSize({ w: img.naturalWidth, h: img.naturalHeight });
    }
  };
  // the list says everything; the picture above already says it did not load
  if (failed) return null;
  const unit = size ? Math.max(size.w, size.h) / 500 : 1;
  const draw = (box: Box, n: number, now: boolean) => (
    <g key={`${n}${now ? 'now' : 'then'}`}>
      {[
        { stroke: '#ffffff', width: 5 },
        { stroke: now ? '#047857' : '#be123c', width: 2.5 },
      ].map(({ stroke, width }) => (
        <rect
          key={stroke}
          x={box.x}
          y={box.y}
          width={box.w}
          height={box.h}
          fill="none"
          stroke={stroke}
          strokeWidth={width * unit}
          strokeDasharray={now ? undefined : `${8 * unit} ${5 * unit}`}
        />
      ))}
      <text
        x={box.x + 2 * unit}
        // above the box, or in it at the top of the picture; the other side's
        // note goes to the bottom edge, so that the two do not meet
        y={
          now
            ? box.y > 18 * unit
              ? box.y - 5 * unit
              : box.y + 15 * unit
            : box.y + box.h - 5 * unit
        }
        fontSize={14 * unit}
        fontWeight={700}
        fill="#0f172a"
        stroke="#ffffff"
        strokeWidth={4 * unit}
        paintOrder="stroke"
      >
        {now ? n : `${n} ${wording.then}`}
      </text>
    </g>
  );
  return (
    <div>
      <div className="relative inline-block max-w-full">
        <img
          ref={(img) => {
            ref.current = img;
            measure(img);
          }}
          src={shown}
          alt="The boxes that differ, with the numbers of the list"
          className="block max-h-[60vh] max-w-full rounded-md ring-1 ring-slate-200"
          onLoad={(event) => measure(event.currentTarget)}
          onError={onError}
        />
        {size && (
          <svg
            aria-hidden
            viewBox={`0 0 ${size.w} ${size.h}`}
            className="pointer-events-none absolute inset-0 h-full w-full"
          >
            {entries.map(
              ({ boxes }, i) =>
                // a box that only got another label is drawn once
                boxes?.before && !sameRect(boxes) && draw(boxes.before, i + 1, false),
            )}
            {entries.map((entry, i) => entry.boxes?.after && draw(entry.boxes.after, i + 1, true))}
          </svg>
        )}
      </div>
      <Legend wording={wording} />
    </div>
  );
}
