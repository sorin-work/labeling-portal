const WIDTH = 96;
const HEIGHT = 24;
const ROOM = 3;

/**
 * Answers per week as a small line, each on a scale of its own: it shows
 * whether a project speeds up or slows down, and not how large it is. The
 * numbers are there as text for who does not see the line.
 */
export function WeekLine({ weeks }: { weeks: readonly number[] }) {
  const top = Math.max(1, ...weeks);
  const points = weeks.map((value, i) => ({
    x: ROOM + (i / Math.max(1, weeks.length - 1)) * (WIDTH - 2 * ROOM),
    y: HEIGHT - ROOM - (value / top) * (HEIGHT - 2 * ROOM),
  }));
  const last = points.at(-1);
  const text = weeks.map((n) => n.toLocaleString('en-US')).join(', ');
  return (
    <>
      <span className="sr-only">
        {weeks.every((n) => n === 0) ? 'No answers' : `Per week, the oldest first: ${text}`}
      </span>
      {last && weeks.some((n) => n > 0) && (
        <svg
          width={WIDTH}
          height={HEIGHT}
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          aria-hidden
          className="text-indigo-600"
        >
          <title>{text}</title>
          <polyline
            points={points.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          <circle cx={last.x} cy={last.y} r="2.5" fill="currentColor" />
        </svg>
      )}
    </>
  );
}
