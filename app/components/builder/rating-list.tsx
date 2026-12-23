import { MAX_DIMENSIONS } from '~/domain/conversation-schema';
import {
  freshId,
  idFrom,
  insertAt,
  moveItem,
  problemAt,
  removeAt,
  replaceAt,
  type DraftOf,
  type DraftProblem,
} from '~/domain/task-builder';

import { Input } from '../ui';

import { RowList } from './row-list';
import type { EditOptions } from './use-task-builder';

type Item = NonNullable<DraftOf<'conversation'>['dimensions']>[number];

/** The ratings of a conversation: each has a name, a key that follows it, and what to look at. */
export function RatingList({
  legend,
  hint,
  field,
  items,
  problems,
  max = MAX_DIMENSIONS,
  stored,
  say,
  onChange,
}: {
  legend: string;
  hint: string;
  /** where the list is in the schema */
  field: string;
  items: Item[];
  problems: readonly DraftProblem[];
  max?: number;
  /** how many stored answers have a rating under a key */
  stored: (key: string) => number;
  say: (said: string) => void;
  onChange: (items: Item[], options?: EditOptions) => void;
}) {
  const others = (index: number) => removeAt(items, index).map((d) => d.key);
  const edit = (index: number, item: Item, tag: string) =>
    onChange(replaceAt(items, index, item), { tag: `${field}.${tag}.${index}` });
  return (
    <RowList
      legend={legend}
      hint={hint}
      noun="rating"
      names={items.map((d) => d.label)}
      max={max}
      problem={problemAt(problems, [field])}
      say={say}
      onAdd={(at, pasted) => {
        const taken = items.map((d) => d.key);
        const added = (pasted ?? ['']).slice(0, max - items.length).map((label) => {
          const key = freshId(idFrom(label, 'rating'), taken);
          taken.push(key);
          return { key, label };
        });
        onChange(insertAt(items, at, ...added), pasted ? {} : { said: `Added rating ${at + 1}.` });
      }}
      onMove={(from, to, said) => onChange(moveItem(items, from, to), { said })}
      onRemove={(index) =>
        onChange(removeAt(items, index), {
          said: `Removed ${items[index].label || `rating ${index + 1}`}.`,
        })
      }
      row={(index, box) => {
        const item = items[index];
        const wrong = problemAt(problems, [field, index], true);
        return (
          <div className="space-y-2 rounded-md p-2 ring-1 ring-slate-200">
            <Input
              {...box}
              aria-label={`Name of rating ${index + 1}, ${legend.toLowerCase()}`}
              aria-invalid={wrong ? true : undefined}
              placeholder="Helpfulness"
              value={item.label}
              maxLength={80}
              autoComplete="off"
              onChange={(event) => {
                const label = event.target.value;
                // the key follows the name until answers have ratings under it
                const follows =
                  stored(item.key) === 0 &&
                  freshId(idFrom(item.label, 'rating'), others(index)) === item.key;
                const key = follows ? freshId(idFrom(label, 'rating'), others(index)) : item.key;
                edit(index, { ...item, label, key }, 'label');
              }}
            />
            <Input
              aria-label={`What annotators should look at for ${item.label.trim() || `rating ${index + 1}`}`}
              placeholder="What to look at (optional)"
              value={item.description ?? ''}
              maxLength={500}
              autoComplete="off"
              onChange={(event) =>
                edit(index, { ...item, description: event.target.value || undefined }, 'about')
              }
            />
            <p className="text-xs text-slate-600">
              Stored as <code>{item.key || '(nothing)'}</code>
            </p>
            {stored(item.key) > 0 && (
              <p className="text-xs text-slate-600">
                In {stored(item.key)} stored {stored(item.key) === 1 ? 'answer' : 'answers'}: the
                name can change, and the key stays.
              </p>
            )}
            {wrong && <p className="text-xs text-rose-700">{wrong}</p>}
          </div>
        );
      }}
    />
  );
}
