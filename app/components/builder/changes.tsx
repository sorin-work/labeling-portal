import { REDESIGN_HINT, type AnswerCounts, type SchemaChange } from '~/domain/schema-diff';

import { cx } from '../ui';

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const CHANGE_STYLE: Record<SchemaChange['impact'], string> = {
  safe: 'text-slate-600',
  warning: 'text-amber-700',
  breaking: 'text-rose-700',
};

const words = (change: SchemaChange) => `${capitalize(change.reason || change.summary)}.`;

/** What the edited schema changes compared with the saved one, before the save. */
export function SchemaChanges({ changes }: { changes: SchemaChange[] }) {
  if (changes.length === 0) return null;
  const blocked = changes.some((change) => change.impact === 'breaking');
  return (
    <div className="rounded-md p-3 text-xs ring-1 ring-slate-200" aria-live="polite">
      <p className={cx('font-medium', blocked ? 'text-rose-700' : 'text-slate-700')}>
        {blocked
          ? 'This edit cannot be saved because it would break work that already exists:'
          : 'Compared with the saved schema:'}
      </p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {changes.map((change) => (
          <li key={change.summary} className={CHANGE_STYLE[change.impact]}>
            {words(change)}
          </li>
        ))}
      </ul>
      {blocked && <p className="mt-1 text-slate-600">{REDESIGN_HINT}</p>}
    </div>
  );
}

/**
 * The changes that need attention, next to the control they are about. The
 * list under the builder is the one that is read aloud.
 */
export function ChangeNotes({ changes }: { changes: SchemaChange[] }) {
  const notable = changes.filter((change) => change.impact !== 'safe');
  if (notable.length === 0) return null;
  return (
    <ul className="mt-1 space-y-0.5 text-xs">
      {notable.map((change) => (
        <li key={change.summary} className={CHANGE_STYLE[change.impact]}>
          {words(change)}
        </li>
      ))}
    </ul>
  );
}

export const usedBy = (counts: AnswerCounts | undefined): number =>
  Object.values(counts ?? {}).reduce((sum, n) => sum + n, 0);

/** How many stored answers use a name, so that it is known before it is edited. */
export function UsedNote({
  count,
  can = 'it can move, but not be renamed or removed',
}: {
  count: number;
  /** what that leaves possible */
  can?: string;
}) {
  if (count === 0) return null;
  return (
    <p className="mt-0.5 text-xs text-slate-500">
      In {count === 1 ? '1 stored answer' : `${count} stored answers`}: {can}.
    </p>
  );
}
