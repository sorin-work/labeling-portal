import type { PayEntry } from '~/domain/pay-lines';

const TITLES: Record<PayEntry['kind'], string> = {
  line: '',
  carried_in: 'From an earlier period',
  carried_out: 'Carried over to the next period',
};

/** A bonus, a correction or a carried amount in words: what it is, why, when and from whom. */
export function EntryText({ entry }: { entry: PayEntry }) {
  const title = TITLES[entry.kind] || (entry.amountCents > 0 ? 'Added' : 'Taken off');
  const about = [
    entry.projectName,
    entry.day,
    entry.madeBy === null ? null : `by ${entry.madeBy}`,
  ].filter(Boolean);
  return (
    <>
      <span className="break-words">
        {title}: {entry.reason}
      </span>
      <span className="block text-xs text-slate-500">{about.join(' · ')}</span>
    </>
  );
}
