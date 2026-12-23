import { useState, type PointerEvent } from 'react';

import { CHART_BASELINE, CHART_COLUMN, CHART_LINE, CHART_POINTED, paint } from '~/domain/palette';

export type DaySeries = { title: string; values: number[] };

const PLOT = 96;

const axisDay = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const longDay = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

/** The next round number (one digit and zeros) that is not below `value`. */
export function axisTop(value: number): number {
  const power = 10 ** Math.floor(Math.log10(Math.max(1, value)));
  return [1, 2, 3, 4, 5, 6, 8, 10].map((n) => n * power).find((n) => n >= value) ?? value;
}

/**
 * Counts per day as columns, one plot per series on one scale, so that two
 * series can be compared without a second axis or a second colour. Pointing at
 * a day reads out every series for it. The picture is for the eye: the page
 * puts a table with the same numbers under it.
 */
export function DayColumns({ days, series }: { days: string[]; series: DaySeries[] }) {
  const [at, setAt] = useState<number | null>(null);
  const top = axisTop(Math.max(1, ...series.flatMap((s) => s.values)));
  const slot = 100 / Math.max(1, days.length);
  const point = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const i = Math.floor(((event.clientX - box.left) / box.width) * days.length);
    setAt(i >= 0 && i < days.length ? i : null);
  };
  const date = (i: number) => new Date(`${days[i]}T00:00:00Z`);
  return (
    <div className="space-y-4" aria-hidden>
      {series.map(({ title, values }) => (
        <div key={title}>
          <div className="mb-1 flex justify-between gap-2 text-sm">
            <span className="font-medium text-slate-700">{title}</span>
            {at !== null && (
              <span className="text-slate-600">
                <span className="font-semibold text-slate-900">
                  {values[at].toLocaleString('en-US')}
                </span>{' '}
                on {longDay.format(date(at))}
              </span>
            )}
          </div>
          <div className="flex gap-2">
            <div className="flex w-10 shrink-0 flex-col justify-between text-right text-xs leading-none tabular-nums text-slate-500">
              <span>{top.toLocaleString('en-US')}</span>
              <span>0</span>
            </div>
            <div
              className="min-w-0 flex-1"
              onPointerMove={point}
              onPointerDown={point}
              onPointerLeave={() => setAt(null)}
            >
              <svg width="100%" height={PLOT} className="block overflow-hidden">
                <line
                  x1="0"
                  x2="100%"
                  y1="0.5"
                  y2="0.5"
                  className="paint-stroke"
                  style={paint(CHART_LINE)}
                />
                {at !== null && (
                  <rect
                    x={`${at * slot}%`}
                    width={`${slot}%`}
                    y="0"
                    height={PLOT}
                    className="paint-fill"
                    style={paint(CHART_POINTED)}
                  />
                )}
                {values.map((value, i) => {
                  // a day with any work never rounds down to nothing
                  const height = value === 0 ? 0 : Math.max(2, (value / top) * (PLOT - 2));
                  return height === 0 ? null : (
                    <rect
                      key={days[i]}
                      x={`${(i + 0.2) * slot}%`}
                      width={`${slot * 0.6}%`}
                      y={PLOT - height}
                      // runs past the baseline, so that only the top is round
                      height={height + 4}
                      rx={Math.min(4, height)}
                      className="paint-fill"
                      style={paint(CHART_COLUMN)}
                    />
                  );
                })}
                <line
                  x1="0"
                  x2="100%"
                  y1={PLOT - 0.5}
                  y2={PLOT - 0.5}
                  className="paint-stroke"
                  style={paint(CHART_BASELINE)}
                />
              </svg>
            </div>
          </div>
        </div>
      ))}
      <div className="ml-12 flex justify-between text-xs text-slate-500">
        {days.length > 0 && (
          <>
            <span>{axisDay.format(date(0))}</span>
            <span>{axisDay.format(date(Math.floor((days.length - 1) / 2)))}</span>
            <span>today</span>
          </>
        )}
      </div>
    </div>
  );
}
