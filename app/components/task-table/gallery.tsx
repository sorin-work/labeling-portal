import { Link } from 'react-router';

import { useImageFailed } from '~/components/labeling/task-image';
import { Badge, cx } from '~/components/ui';
import { BOX_COLORS } from '~/domain/palette';
import type { TaskPicture } from '~/domain/task-picture';
import { restInWords, TASK_STAGES } from '~/domain/task-stage';
import { TASK_STATUS_BADGES } from '~/lib/format';
import type { TaskRow } from '~/models/task-query.server';

import { PageCheckbox } from './page-checkbox';
import { useRowPicks, type RowSelection } from './use-row-picks';

/**
 * The picture of a card, in a frame of fixed proportions so that nothing
 * moves when it arrives. The browser loads it from where it is, as on the
 * labeling page, and only once it comes near the screen. A picture that fails
 * says so in its frame: with a page full of them, an alert for each (as on
 * the labeling page) would only be noise.
 */
function Picture({
  picture,
  position,
  labels,
}: {
  picture: TaskPicture;
  position: number;
  labels: string[];
}) {
  const image = useImageFailed(picture.src ?? '');
  const { boxes } = picture;
  const missing = !picture.src
    ? 'This task has no picture'
    : image.failed
      ? 'The picture did not load'
      : null;
  return (
    <div
      className={cx(
        'relative aspect-[4/3] overflow-hidden rounded-t-lg bg-slate-100',
        // around a picture it is light in dark too, as the picture may be see-through
        !missing && 'theme-light',
      )}
    >
      {missing || !picture.src ? (
        <p className="flex h-full items-center justify-center px-3 text-center text-xs text-slate-700">
          {missing}
        </p>
      ) : (
        <>
          <img
            ref={image.ref}
            src={image.src}
            alt={`Picture of task ${position}${boxes ? ', with the boxes of its result' : ''}`}
            loading="lazy"
            decoding="async"
            onError={image.onError}
            className="absolute inset-0 h-full w-full bg-transparent object-contain"
          />
          {boxes && (
            // fits its picture into the frame the way `object-contain` does
            <svg
              aria-hidden
              viewBox={`0 0 ${boxes.width} ${boxes.height}`}
              className="pointer-events-none absolute inset-0 h-full w-full"
            >
              {boxes.list.map((box, i) =>
                [
                  '#ffffff',
                  BOX_COLORS[Math.max(0, labels.indexOf(box.label)) % BOX_COLORS.length],
                ].map((stroke, line) => (
                  <rect
                    key={`${i}-${line}`}
                    x={box.x}
                    y={box.y}
                    width={box.w}
                    height={box.h}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={line === 0 ? 4 : 2}
                    vectorEffect="non-scaling-stroke"
                  />
                )),
              )}
            </svg>
          )}
        </>
      )}
      {picture.more > 0 && (
        <span className="absolute bottom-1 right-1 rounded bg-white px-1.5 py-0.5 text-xs font-medium text-slate-800 shadow-sm">
          +{picture.more}
          <span className="sr-only"> more pictures</span>
        </span>
      )}
    </div>
  );
}

function StageBadge({ row }: { row: TaskRow }) {
  if (row.isQualification) return <Badge tone="sky">Qualification</Badge>;
  if (row.isGold) return <Badge tone="amber">{row.goldRetired ? 'Gold, retired' : 'Gold'}</Badge>;
  return (
    <Badge tone={TASK_STATUS_BADGES[row.status].tone}>
      {row.stage ? TASK_STAGES[row.stage].label : TASK_STATUS_BADGES[row.status].label}
    </Badge>
  );
}

/**
 * The tasks as cards with their picture. Rows, pages and picking are those
 * of the table; the whole card leads to the task, except its checkbox.
 */
export function TaskGallery({
  projectId,
  rows,
  pictures,
  labels,
  captions,
  selection,
}: {
  projectId: string;
  rows: TaskRow[];
  pictures: Record<string, TaskPicture>;
  /** the labels of the project, for the colours the labeling page gives their boxes */
  labels: string[];
  /** the main field is a text, not the address of the picture */
  captions: boolean;
  /** null for people who have nothing to do with a selection */
  selection: RowSelection | null;
}) {
  const { list, onKeyDown, onRow, isPicked, page } = useRowPicks<HTMLUListElement>(
    rows,
    selection,
    { cards: true },
  );
  return (
    <div>
      {selection && (
        <label className="mb-2 inline-flex items-center gap-2 text-sm text-slate-700">
          <PageCheckbox {...page} disabled={selection.everything} />
          <span aria-hidden>Select all tasks on this page</span>
        </label>
      )}
      <ul
        ref={list}
        onKeyDown={onKeyDown}
        aria-label="Tasks"
        className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4"
      >
        {rows.map((row, i) => {
          const picture = pictures[row.id] ?? { src: null, more: 0, boxes: null };
          return (
            <li
              key={row.id}
              className={cx(
                'relative min-w-0 rounded-lg shadow-sm ring-1 focus-within:ring-2 focus-within:ring-indigo-600 hover:ring-indigo-400',
                isPicked(row.id) ? 'bg-indigo-50 ring-indigo-400' : 'bg-white ring-slate-200',
              )}
            >
              <Picture picture={picture} position={row.position} labels={labels} />
              <div className="space-y-1 p-2 text-xs text-slate-600">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  {selection && (
                    <input
                      type="checkbox"
                      checked={isPicked(row.id)}
                      disabled={selection.everything}
                      onChange={onRow(i)}
                      aria-label={`Select task ${row.position}`}
                      className="relative z-10"
                    />
                  )}
                  <Link
                    to={`/projects/${projectId}/tasks/${row.id}`}
                    aria-label={`Task ${row.position}`}
                    className="text-sm font-medium text-indigo-700 outline-none after:absolute after:inset-0"
                  >
                    #{row.position}
                  </Link>
                  <StageBadge row={row} />
                </div>
                {captions && row.preview && (
                  <p className="line-clamp-2 break-words text-slate-800">{row.preview}</p>
                )}
                {row.result !== null && (
                  <p className="line-clamp-2 break-words text-slate-800">
                    {row.result}
                    {row.agreement !== null && (
                      <span className="text-slate-600">
                        {' '}
                        ({Math.round(row.agreement * 100)}% agree)
                      </span>
                    )}
                  </p>
                )}
                {row.rest.length > 0 && <p>Also: {restInWords(row.rest)}</p>}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
