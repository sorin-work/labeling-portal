/** How many tasks are finished, as a bar with the numbers in words. */
export function ProgressLine({
  label,
  finished,
  total,
}: {
  label: string;
  finished: number;
  total: number;
}) {
  const share = total === 0 ? 0 : Math.floor((finished / total) * 100);
  return (
    <div>
      <div className="flex flex-wrap justify-between gap-x-4 text-sm text-slate-600">
        <span>{label}</span>
        <span>{total === 0 ? 'No tasks yet' : `${finished} of ${total} finished (${share}%)`}</span>
      </div>
      <progress
        aria-label={`${label}: finished tasks`}
        value={finished}
        max={Math.max(total, 1)}
        className="mt-1 block h-2 w-full appearance-none overflow-hidden rounded-full bg-slate-200 [&::-moz-progress-bar]:bg-indigo-600 [&::-webkit-progress-bar]:bg-slate-200 [&::-webkit-progress-value]:bg-indigo-600"
      />
    </div>
  );
}
