import { Fragment } from 'react';

import type { LinePiece, LineRow, TextDiff } from '~/domain/text-diff';

import { cx } from '../ui';

const SIGNS = { same: '', removed: '−', added: '+', moved: '↕' } as const;

const STYLE = {
  same: 'text-slate-700',
  removed: 'bg-rose-50 text-rose-900',
  added: 'bg-emerald-50 text-emerald-900',
  moved: 'bg-sky-50 text-sky-900',
} as const;

/** What a line is, said before it: the sign and the colour are not read aloud. */
function spoken(row: Exclude<LineRow, { kind: 'gap' }>): string {
  if (row.kind === 'same') return `Line ${row.after}, unchanged: `;
  const changed = row.words !== undefined || row.spacing;
  if (row.kind === 'removed') {
    if (row.movedTo) return `Line ${row.line}, moved to line ${row.movedTo}: `;
    return changed ? `Line ${row.line}, before the change: ` : `Line ${row.line}, removed: `;
  }
  if (row.movedFrom) return `Line ${row.line}, moved from line ${row.movedFrom}: `;
  return changed ? `Line ${row.line}, after the change: ` : `Line ${row.line}, added: `;
}

/**
 * A comparison line by line. The lines are the Markdown source, shown as
 * text: nothing here is rendered, so a comparison is no way around the rules
 * of `renderMarkdown`. One column, so that it reads the same on a phone.
 */
export function TextDiffView({
  diff,
  summary,
  compact = false,
}: {
  diff: TextDiff;
  summary: string;
  /** in a narrow panel: smaller, without the line numbers */
  compact?: boolean;
}) {
  const went = diff.rows.some((row) => row.kind === 'removed' && !row.movedTo);
  const came = diff.rows.some((row) => row.kind === 'added' && !row.movedFrom);
  return (
    <div className={compact ? 'text-xs leading-5' : 'text-sm leading-6'}>
      <p className="font-medium text-slate-800">{summary}</p>
      {diff.coarse && (
        <p className="mt-1 text-slate-600">
          The two texts have too little in common to compare them line by line: the earlier one is
          shown in full, then the new one.
        </p>
      )}
      {(went || came || diff.moved > 0) && (
        <>
          <ol
            role="list"
            aria-label="Changes, line by line"
            className="mt-2 overflow-hidden rounded-md font-mono text-[0.92em] ring-1 ring-slate-200"
          >
            {diff.rows.map((row, i) => (
              <Row key={i} row={row} compact={compact} />
            ))}
          </ol>
          {diff.rest > 0 && (
            <p className="mt-1 text-slate-600">
              {diff.rest} more lines are not shown. Read the full text.
            </p>
          )}
          <p className="mt-2 text-xs text-slate-600">
            <span aria-hidden>
              {[
                went && `${SIGNS.removed} was there before`,
                came && `${SIGNS.added} is there now`,
                diff.moved > 0 && `${SIGNS.moved} moved`,
              ]
                .filter(Boolean)
                .join(', ')}
              .{' '}
            </span>
            {diff.changed > 0 && (
              <>
                In a changed line the words that went are{' '}
                <span className="line-through">struck through</span> and the new ones are{' '}
                <span className="underline decoration-2 underline-offset-2">underlined</span>.
              </>
            )}
          </p>
        </>
      )}
    </div>
  );
}

function Row({ row, compact }: { row: LineRow; compact: boolean }) {
  if (row.kind === 'gap') {
    return (
      <li className="bg-slate-50 px-3 py-0.5 font-sans text-xs text-slate-600">
        {row.lines} unchanged lines
      </li>
    );
  }
  const moved =
    (row.kind === 'removed' && row.movedTo) || (row.kind === 'added' && row.movedFrom) || null;
  const look = moved ? 'moved' : row.kind;
  const line = row.kind === 'same' ? row.after : row.line;
  return (
    <li
      className={cx(
        'grid gap-x-1 px-2 py-0.5',
        compact ? 'grid-cols-[1ch_minmax(0,1fr)]' : 'grid-cols-[4ch_1ch_minmax(0,1fr)]',
        STYLE[look],
      )}
    >
      {!compact && (
        <span aria-hidden className="select-none pr-1 text-right text-slate-600">
          {line}
        </span>
      )}
      <span aria-hidden className="select-none font-semibold">
        {SIGNS[look]}
      </span>
      {/* spaces at the start of a line mean something in Markdown */}
      <span className="min-w-0 whitespace-pre-wrap break-words">
        <span className="sr-only">{spoken(row)}</span>
        {row.kind !== 'same' && row.words ? (
          <Words pieces={row.words} />
        ) : row.text.trim() === '' ? (
          <Note>empty line</Note>
        ) : (
          row.text
        )}
        {moved !== null && (
          <Note>
            {row.kind === 'removed' ? ` moved to line ${moved}` : ` moved from line ${moved}`}
          </Note>
        )}
        {row.kind === 'added' && row.spacing && <Note> only the spaces changed</Note>}
      </span>
    </li>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return <span className="font-sans text-xs italic">{children}</span>;
}

function Words({ pieces }: { pieces: LinePiece[] }) {
  return pieces.map((piece, i) => {
    switch (piece.change) {
      case 'same':
        return <Fragment key={i}>{piece.text}</Fragment>;
      case 'cut':
        return (
          <span key={i} className="font-sans text-xs italic">
            {' '}
            [{piece.characters} characters that stayed]{' '}
          </span>
        );
      case 'added':
        return (
          <ins
            key={i}
            className="bg-emerald-200 text-emerald-950 underline decoration-2 underline-offset-2"
          >
            <span className="sr-only">[new: </span>
            {piece.text}
            <span className="sr-only">]</span>
          </ins>
        );
      case 'removed':
        return (
          <del key={i} className="bg-rose-200 text-rose-950 line-through decoration-2">
            <span className="sr-only">[gone: </span>
            {piece.text}
            <span className="sr-only">]</span>
          </del>
        );
    }
  });
}
