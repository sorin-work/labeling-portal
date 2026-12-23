import { MAX_ATTRIBUTES, type AttributeType } from '~/domain/attributes';
import {
  freshId,
  idFrom,
  insertAt,
  moveItem,
  problemAt,
  removeAt,
  replaceAt,
  type DraftAttribute,
  type DraftProblem,
} from '~/domain/task-builder';

import { Input } from '../ui';

import { UsedNote } from './changes';
import { boxClass, Labelled, SelectBox, TickBox } from './fields';
import { RowList } from './row-list';
import type { EditOptions } from './use-task-builder';

const TYPES: ReadonlyArray<{ value: AttributeType; label: string }> = [
  { value: 'yes_no', label: 'Yes or no' },
  { value: 'single_choice', label: 'One of several' },
  { value: 'short_text', label: 'A short text' },
];

/**
 * What is asked about one label's boxes or entities, folded away under the
 * label. Each has a name, a key that follows it until answers use it, and one
 * of three types.
 */
export function AttributeList({
  label,
  path,
  items,
  problems,
  used,
  say,
  onChange,
}: {
  /** the label the questions are about */
  label: string;
  /** where the list is in the schema */
  path: PropertyKey[];
  items: DraftAttribute[];
  problems: readonly DraftProblem[];
  /** how many stored answers have a value for an attribute, or this value */
  used: (key: string, value?: string) => number;
  say: (said: string) => void;
  onChange: (items: DraftAttribute[], options?: EditOptions) => void;
}) {
  const others = (index: number) => removeAt(items, index).map((a) => a.key);
  const where = path.join('.');
  const edit = (index: number, item: DraftAttribute, tag?: string) =>
    onChange(replaceAt(items, index, item), tag ? { tag: `${where}.${tag}.${index}` } : {});
  const wrong = problemAt(problems, path, true);
  return (
    <details className="mt-1 text-sm">
      <summary className="cursor-pointer text-xs text-slate-600">
        Questions about each <span className="font-medium">{label}</span> ({items.length})
        {wrong && <span className="text-rose-700">: {wrong}</span>}
      </summary>
      <div className="mt-2 border-l-2 border-slate-200 pl-2">
        <RowList
          legend={`Questions about each ${label}`}
          hint="Asked beside the object: “Half hidden”, “View”, the number on the plate."
          noun="question"
          names={items.map((a) => a.label)}
          max={MAX_ATTRIBUTES}
          problem={problemAt(problems, path)}
          say={say}
          onAdd={(at, pasted) => {
            const taken = items.map((a) => a.key);
            const added = (pasted ?? ['']).slice(0, MAX_ATTRIBUTES - items.length).map((name) => {
              const key = freshId(idFrom(name, 'question'), taken);
              taken.push(key);
              return { key, label: name, type: 'yes_no' as const };
            });
            onChange(
              insertAt(items, at, ...added),
              pasted ? {} : { said: `Added question ${at + 1}.` },
            );
          }}
          onMove={(from, to, said) => onChange(moveItem(items, from, to), { said })}
          onRemove={(index) =>
            onChange(removeAt(items, index), {
              said: `Removed ${items[index].label.trim() || `question ${index + 1}`}.`,
            })
          }
          row={(index, box) => {
            const item = items[index];
            return (
              <Input
                {...box}
                aria-label={`Question ${index + 1} about ${label}`}
                aria-invalid={problemAt(problems, [...path, index], true) ? true : undefined}
                placeholder="Half hidden"
                value={item.label}
                maxLength={80}
                autoComplete="off"
                onChange={(event) => {
                  const next = event.target.value;
                  // the key follows the name until answers have a value under it
                  const follows =
                    used(item.key) === 0 &&
                    freshId(idFrom(item.label, 'question'), others(index)) === item.key;
                  const key = follows ? freshId(idFrom(next, 'question'), others(index)) : item.key;
                  edit(index, { ...item, label: next, key }, 'label');
                }}
              />
            );
          }}
          under={(index) => {
            const item = items[index];
            const name = item.label.trim() || `question ${index + 1}`;
            const rowProblem = problemAt(problems, [...path, index], true);
            return (
              <div className="mb-4 mt-2 space-y-2">
                {rowProblem && <p className="text-xs text-rose-700">{rowProblem}</p>}
                <SelectBox
                  label={`Answer to ${name}`}
                  value={item.type}
                  options={TYPES}
                  onChange={(type) => edit(index, withType(item, type as AttributeType))}
                />
                {item.type === 'single_choice' && (
                  <Choices
                    label={`Choices of ${name}`}
                    choices={item.choices}
                    used={item.choices.filter((choice) => used(item.key, choice) > 0)}
                    onChange={(choices, typing) =>
                      edit(index, { ...item, choices }, typing ? 'choices' : undefined)
                    }
                  />
                )}
                <TickBox
                  label="Has to be answered"
                  checked={item.required ?? false}
                  onChange={(required) => edit(index, { ...item, required: required || undefined })}
                />
                <p className="text-xs text-slate-600">
                  Stored as <code>{item.key || '(nothing)'}</code>
                </p>
                <UsedNote
                  count={used(item.key)}
                  can="it can be renamed or moved, but not removed or given another type"
                />
              </div>
            );
          }}
        />
      </div>
    </details>
  );
}

function withType(
  { choices: _, ...item }: DraftAttribute & { choices?: unknown },
  type: AttributeType,
) {
  return (
    type === 'single_choice' ? { ...item, type, choices: [] } : { ...item, type }
  ) as DraftAttribute;
}

/** The choices as lines of a text, so that a column can be pasted. */
function Choices({
  label,
  choices,
  used,
  onChange,
}: {
  label: string;
  choices: string[];
  /** choices that stored answers use */
  used: string[];
  onChange: (choices: string[], typing: boolean) => void;
}) {
  return (
    <Labelled label={label} hint="One on each line.">
      {(control) => (
        <>
          <textarea
            {...control}
            rows={Math.min(8, Math.max(3, choices.length + 1))}
            value={choices.join('\n')}
            onChange={(event) => {
              const typed = event.target.value;
              onChange(typed === '' ? [] : typed.split('\n'), true);
            }}
            // an empty line is a step on the way and no choice
            onBlur={() => {
              const kept = choices.map((c) => c.trim()).filter(Boolean);
              if (kept.join('\n') !== choices.join('\n')) onChange(kept, true);
            }}
            className={boxClass}
          />
          {used.length > 0 && (
            <p className="text-xs text-slate-600">
              Used by stored answers, so they have to stay: {used.join(', ')}.
            </p>
          )}
        </>
      )}
    </Labelled>
  );
}
