import { useId, type ReactNode } from 'react';

import type { ClassificationAnswer } from '~/domain/answers';
import { labelKeys } from '~/domain/hotkeys';
import { isTree, togglePick, type LabelNode, type LabelSet } from '~/domain/label-tree';
import type { ClassificationSchema } from '~/domain/task-schema';

import { cx } from '../ui';

import type { LabelingProps } from './index';
import { TaskAnswer, TaskPanes } from './panes';
import { PickedPaths, TreeChoices, useTreeBrowser } from './tree-choices';
import { useInterfaceHotkeys } from './use-hotkeys';

type Choosing<Labels extends LabelSet> = Pick<
  LabelingProps<ClassificationSchema & { labels: Labels }, ClassificationAnswer>,
  'value' | 'onChange' | 'readOnly'
> & { schema: ClassificationSchema & { labels: Labels } };

/**
 * What texts and images have in common: the source, and under it the labels
 * to choose from, as a list or level by level.
 */
export function ClassificationPanes({
  schema,
  children,
  ...props
}: Pick<
  LabelingProps<ClassificationSchema, ClassificationAnswer>,
  'schema' | 'value' | 'onChange' | 'readOnly'
> & { children: ReactNode }) {
  const { labels } = schema;
  return isTree(labels) ? (
    <TreePanes {...props} schema={{ ...schema, labels }} source={children} />
  ) : (
    <ListPanes {...props} schema={{ ...schema, labels }} source={children} />
  );
}

function ListPanes({ source, ...props }: Choosing<string[]> & { source: ReactNode }) {
  const { selected, toggle, inUse } = useLabelChoices(props);
  return (
    <TaskPanes {...inUse}>
      {source}
      <TaskAnswer>
        <LabelChoices
          schema={props.schema}
          selected={selected}
          toggle={toggle}
          readOnly={props.readOnly}
        />
      </TaskAnswer>
    </TaskPanes>
  );
}

function TreePanes({ source, ...props }: Choosing<LabelNode[]> & { source: ReactNode }) {
  const { schema, onChange, readOnly } = props;
  const picked = props.value?.labels ?? [];
  const pick = (id: string) => {
    if (!readOnly) onChange({ labels: togglePick(schema, picked, id) });
  };
  const browser = useTreeBrowser(schema, picked, pick);
  const inUse = useInterfaceHotkeys(schema, readOnly, browser.onKey);
  return (
    <TaskPanes {...inUse}>
      {source}
      <TaskAnswer>
        {readOnly ? (
          <PickedPaths labels={schema.labels} picked={picked} />
        ) : (
          <TreeChoices schema={schema} picked={picked} pick={pick} browser={browser} />
        )}
      </TaskAnswer>
    </TaskPanes>
  );
}

/**
 * The labels of a classification, for texts and images alike: real radio
 * buttons (checkboxes when `multiple`), with the label keys of the key map.
 * Returns the props for the interface's root element, so that a page with
 * several interfaces knows which one is in use.
 */
function useLabelChoices({ schema, value, onChange, readOnly }: Choosing<string[]>) {
  const selected = value?.labels ?? [];
  const toggle = (label: string) => {
    if (readOnly) return;
    if (!schema.multiple) return onChange({ labels: [label] });
    const next = selected.includes(label)
      ? selected.filter((l) => l !== label)
      : [...selected, label];
    onChange({ labels: next });
  };
  const inUse = useInterfaceHotkeys(schema, readOnly, (hit) => {
    if (hit.action !== 'label') return false;
    toggle(schema.labels[hit.index]);
    return true;
  });
  return { selected, toggle, inUse };
}

function LabelChoices({
  schema,
  selected,
  toggle,
  readOnly,
}: {
  schema: ClassificationSchema & { labels: string[] };
  selected: string[];
  toggle: (label: string) => void;
  readOnly?: boolean;
}) {
  const name = useId();
  const keys = labelKeys(schema.labels.length);
  return (
    <fieldset>
      <legend className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-500">
        {schema.multiple ? 'Pick every label that applies' : 'Pick one label'}
        {!readOnly && <span className="ml-2 normal-case text-slate-500">(or press its key)</span>}
      </legend>
      {/* Real radio buttons and checkboxes: one tab stop for a radio group,
          the arrow keys choose, Space ticks a checkbox. */}
      <div className="task-choices flex flex-wrap gap-2">
        {schema.labels.map((label, index) => {
          const active = selected.includes(label);
          return (
            <label key={label} className="relative">
              <input
                type={schema.multiple ? 'checkbox' : 'radio'}
                name={name}
                value={label}
                checked={active}
                disabled={readOnly}
                onChange={() => toggle(label)}
                className="peer sr-only"
              />
              <span
                className={cx(
                  'inline-flex items-center rounded-md px-3 py-1.5 text-sm font-medium ring-1 transition-colors',
                  'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-indigo-600',
                  active
                    ? 'bg-indigo-600 text-white ring-indigo-600'
                    : 'bg-white text-slate-700 ring-slate-300',
                  !readOnly && 'cursor-pointer',
                  !readOnly && !active && 'hover:bg-slate-50',
                )}
              >
                {keys[index] && !readOnly && (
                  <kbd
                    className={cx(
                      'mr-1.5 font-mono text-xs',
                      active ? 'text-indigo-100' : 'text-slate-500',
                    )}
                  >
                    {keys[index]}
                  </kbd>
                )}
                {label}
                {/* chosen is told by a mark as well, not by the colour alone */}
                {active && (
                  <span aria-hidden className="ml-1.5">
                    ✓
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
