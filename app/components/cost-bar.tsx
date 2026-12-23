import { COST_COLORS, paint } from '~/domain/palette';

/**
 * Money as one bar on a scale that also holds the budget. The table under it
 * names every part and holds the amounts, so the bar itself is for the eye.
 */
export function CostBar({ parts, budgetCents }: { parts: number[]; budgetCents: number | null }) {
  const total = parts.reduce((sum, part) => sum + part, 0);
  const scale = Math.max(total, budgetCents ?? 0);
  if (scale === 0) return null;
  const at = budgetCents === null ? null : (budgetCents / scale) * 100;
  return (
    <div aria-hidden>
      <div className="relative">
        <div className="flex h-6 gap-0.5 overflow-hidden rounded bg-slate-100">
          {parts.map((part, i) =>
            part === 0 ? null : (
              <div
                key={i}
                className="paint-bg"
                style={{ width: `${(part / scale) * 100}%`, ...paint(COST_COLORS[i]) }}
              />
            ),
          )}
        </div>
        {at !== null && (
          <div
            className="absolute -inset-y-1 border-l-2 border-dashed border-slate-700"
            style={{ left: `calc(${at}% - ${at > 50 ? 2 : 0}px)` }}
          />
        )}
      </div>
      {at !== null && (
        <div className="relative mt-1 h-4 text-xs text-slate-600">
          <span
            className="absolute"
            style={at > 50 ? { right: `${100 - at}%` } : { left: `${at}%` }}
          >
            Budget
          </span>
        </div>
      )}
    </div>
  );
}
