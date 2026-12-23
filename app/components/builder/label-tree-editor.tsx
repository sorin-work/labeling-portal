import { useContext, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';

import type { SchemaUsage } from '~/domain/schema-diff';
import {
  answerLabels,
  isTree,
  labelIds,
  labelText,
  labelTree,
  type LabelNode,
  type LabelSet,
} from '~/domain/label-tree';
import {
  describeTree,
  listFromTree,
  outlineOf,
  readOutline,
  readTreeCsv,
  treeFromList,
  type TreeRead,
} from '~/domain/label-tree-text';

import { cx } from '../ui';

import { usedBy } from './changes';
import { boxClass, Labelled, ProjectFormId, TickBox } from './fields';
import type { EditOptions } from './use-task-builder';

/** What a schema with labels in a tree says about them. */
type TreeDraft = { labels: LabelNode[]; stopAtBranch?: boolean; multiple?: boolean };
type SetLabels = (
  change: { labels?: LabelSet; stopAtBranch?: boolean | undefined },
  options?: EditOptions,
) => void;

/** As many as a list may have (`task-schema.ts`). */
const LIST_MAX = 30;
/** A file larger than this is no list of labels. */
const MAX_FILE = 1_000_000;
/** The summary shows this many labels; the text next to it has all. */
const MAX_SHOWN = 300;
const MAX_PROBLEMS = 5;

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Whether the labels are a list or a tree. What is there is taken along in both directions. */
export function LabelForm({
  draft,
  set,
}: {
  draft: { labels: LabelSet; stopAtBranch?: boolean };
  set: SetLabels;
}) {
  const name = useId();
  const { labels } = draft;
  const tree = isTree(labels);
  const tooMany = tree && answerLabels({ ...draft, labels }).length > LIST_MAX;
  const choice = (asTree: boolean, label: string, about: string, onPick: () => void) => (
    <label className="flex items-start gap-2 text-sm text-slate-700">
      <input
        type="radio"
        name={name}
        checked={tree === asTree}
        disabled={!asTree && tooMany}
        onChange={onPick}
        className="mt-0.5"
      />
      <span>
        {label} <span className="block text-xs text-slate-500">{about}</span>
      </span>
    </label>
  );
  return (
    <fieldset className="space-y-1.5">
      <legend className="mb-1 text-sm font-medium text-slate-700">The labels are</legend>
      {choice(
        false,
        'A list',
        tooMany ? `Has at most ${LIST_MAX} labels, so this tree cannot be one.` : 'Up to 30 names.',
        () => {
          if (!isTree(labels)) return;
          set(
            { labels: listFromTree({ ...draft, labels }), stopAtBranch: undefined },
            { said: 'Made the tree a list of what could be picked.' },
          );
        },
      )}
      {choice(
        true,
        'A tree with levels',
        'For hundreds of labels. Annotators see one level at a time and can search.',
        () => {
          if (isTree(labels)) return;
          set({ labels: treeFromList(labels) }, { said: 'Made the list a tree.' });
        },
      )}
    </fieldset>
  );
}

/**
 * The tree as text. Indented lines are the tree itself and count once the
 * focus leaves them, like the other texts of the builder that are read as a
 * whole. A CSV takes the place of everything that is there, so it is used at
 * the press of a button. Under both stands what was understood.
 */
export function LabelTreeEditor({
  draft,
  usage,
  problem,
  set,
}: {
  draft: TreeDraft;
  usage: SchemaUsage | null;
  /** what is wrong with the tree the draft has */
  problem?: string;
  set: SetLabels;
}) {
  const { labels } = draft;
  const [from, setFrom] = useState<'lines' | 'csv'>('lines');
  const name = useId();

  const current = useMemo(() => outlineOf(labels), [labels]);
  const [lines, setLines] = useState(current);
  const [shown, setShown] = useState(current);
  // changed from outside: undo, the JSON, or a CSV
  if (shown !== current) {
    setShown(current);
    setLines(current);
  }
  const [csv, setCsv] = useState('');
  const [fileProblem, setFileProblem] = useState('');

  const late = useDeferredValue(from === 'csv' ? csv : lines);
  const read = useMemo(
    () =>
      from === 'csv' ? readTreeCsv(late, labels) : { ...readOutline(late, labels), columns: null },
    [from, late, labels],
  );
  const use = (taken: TreeRead) => {
    if (taken.problems.length > 0 || taken.tree.length === 0) return false;
    set(
      { labels: taken.tree },
      { said: `Took over ${count(labelIds(taken.tree).length, 'label')}.` },
    );
    return true;
  };

  // Lines that cannot be read are not in the draft, so the form is not to be
  // saved as if they were.
  const form = useContext(ProjectFormId);
  const box = useRef<HTMLTextAreaElement>(null);
  const unread = from === 'lines' && lines !== current ? read.problems[0] : undefined;
  useEffect(() => {
    box.current?.setCustomValidity(
      unread ? `Line ${unread.line ?? 1}: ${unread.message}. Escape brings back the labels.` : '',
    );
  }, [unread, from]);

  const openFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_FILE)
      return setFileProblem('This file is too large to be a list of labels.');
    setFileProblem('');
    setCsv(await file.text());
  };

  return (
    <div className="space-y-3">
      <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
        <legend className="mb-1 text-sm font-medium text-slate-700">Write the tree as</legend>
        {(
          [
            ['lines', 'Indented lines'],
            ['csv', 'CSV'],
          ] as const
        ).map(([value, label]) => (
          <label key={value} className="flex items-center gap-2 text-sm text-slate-700">
            <input
              type="radio"
              name={name}
              checked={from === value}
              onChange={() => setFrom(value)}
            />
            {label}
          </label>
        ))}
      </fieldset>
      {from === 'lines' ? (
        <Labelled
          label="Labels, one on each line"
          hint="Indent a line to put it under the one above. The id in square brackets is what answers hold: leave it there when you rename or move a label."
          problem={problem}
        >
          {(control) => (
            <textarea
              {...control}
              ref={box}
              form={form}
              rows={12}
              wrap="off"
              spellCheck={false}
              value={lines}
              onChange={(event) => setLines(event.target.value)}
              onBlur={() => {
                if (lines !== current) use(readOutline(lines, labels));
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || lines === current) return;
                event.stopPropagation();
                setLines(current);
              }}
              className={cx(boxClass, 'font-mono')}
            />
          )}
        </Labelled>
      ) : (
        <div className="space-y-2">
          <Labelled
            label="CSV with a header line"
            hint="A column for each level, or one “path” (Shoes > Boots), or “name” and “parent”. A column “id” is optional. Cells copied from a spreadsheet work too."
          >
            {(control) => (
              <textarea
                {...control}
                rows={8}
                wrap="off"
                spellCheck={false}
                value={csv}
                placeholder={'category,label\nShoes,Boots\nShoes,Sandals'}
                onChange={(event) => setCsv(event.target.value)}
                className={cx(boxClass, 'font-mono')}
              />
            )}
          </Labelled>
          <label className="block text-sm text-slate-700">
            <span className="mb-1 block">Or open a file</span>
            <input
              type="file"
              accept=".csv,.tsv,.txt,text/csv"
              onChange={(event) => {
                void openFile(event.target.files?.[0]);
                event.target.value = '';
              }}
              className="block max-w-full text-sm"
            />
          </label>
          {fileProblem && (
            <p role="alert" className="text-xs text-rose-700">
              {fileProblem}
            </p>
          )}
        </div>
      )}
      {(from === 'lines' || csv.trim() !== '') && (
        <Understood read={read} draft={draft} usage={usage} columns={read.columns} />
      )}
      {from === 'csv' && (
        <button
          type="button"
          disabled={read.problems.length > 0 || read.tree.length === 0}
          onClick={() => {
            if (!use(readTreeCsv(csv, labels))) return;
            setCsv('');
            setFrom('lines');
          }}
          className="rounded-md bg-white px-2.5 py-1.5 text-sm font-medium text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-500"
        >
          Use these labels instead
        </button>
      )}
      <TickBox
        label="An answer may stop at a branch"
        hint="For when a text does not say which label under it is right."
        checked={draft.stopAtBranch ?? false}
        onChange={(stopAtBranch) => set({ stopAtBranch: stopAtBranch || undefined })}
      />
    </div>
  );
}

/** What was read from the text: how much, what is wrong with it, and the tree with what is new in it. */
function Understood({
  read,
  draft,
  usage,
  columns,
}: {
  read: TreeRead;
  draft: TreeDraft;
  usage: SchemaUsage | null;
  /** CSV: the columns the labels were read from */
  columns: string[] | null;
}) {
  const { tree, problems } = read;
  const before = useMemo(() => new Set(labelIds(draft.labels)), [draft.labels]);
  const { all } = labelTree(tree);
  const now = new Set(all.map((label) => label.id));
  const used = (id: string) => usedBy(usage?.names.get(id));
  const gone = [...before].filter((id) => !now.has(id));
  const goneUsed = gone.filter((id) => used(id) > 0);
  const wrong = problems.length > 0;
  return (
    <section
      aria-label="What was understood"
      className="rounded-md p-3 text-sm ring-1 ring-slate-200"
    >
      <p className="font-medium">{describeTree({ ...draft, labels: tree })}</p>
      {columns && columns.length > 0 && (
        <p className="text-xs text-slate-600">Read from the columns {columns.join(', ')}.</p>
      )}
      {wrong && (
        <div className="mt-1 text-xs text-rose-700">
          <p>Not used yet. Put this right first:</p>
          <ul className="list-disc pl-5">
            {problems.slice(0, MAX_PROBLEMS).map((problem, i) => (
              <li key={i}>
                {problem.line === null ? '' : `Line ${problem.line}: `}
                {problem.message}.
              </li>
            ))}
            {problems.length > MAX_PROBLEMS && <li>And {problems.length - MAX_PROBLEMS} more.</li>}
          </ul>
        </div>
      )}
      {!wrong && gone.length > 0 && (
        <p className={cx('mt-1 text-xs', goneUsed.length > 0 ? 'text-rose-700' : 'text-slate-600')}>
          {count(gone.length, 'label')} gone:{' '}
          {gone
            .slice(0, 3)
            .map((id) => `“${labelText(draft.labels, id)}”`)
            .join(', ')}
          {gone.length > 3 && ` and ${gone.length - 3} more`}
          {goneUsed.length > 0 &&
            `. Stored answers use ${goneUsed.length === gone.length ? 'them' : `${goneUsed.length} of them`}`}
          .
        </p>
      )}
      {all.length > 0 && (
        <details className="mt-1">
          <summary className="cursor-pointer text-xs text-slate-600">The labels one by one</summary>
          <ul className="mt-1 max-h-64 overflow-y-auto text-xs" tabIndex={0} aria-label="Labels">
            {all.slice(0, MAX_SHOWN).map((label) => (
              <li
                key={label.id}
                className="py-0.5"
                style={{ paddingLeft: `${(label.ids.length - 1) * 1.25}rem` }}
              >
                {label.name} <code className="text-slate-500">{label.id}</code>
                {!before.has(label.id) && <span className="text-emerald-700"> new</span>}
                {used(label.id) > 0 && (
                  <span className="text-slate-500">
                    {' '}
                    in {count(used(label.id), 'stored answer')}
                  </span>
                )}
              </li>
            ))}
            {all.length > MAX_SHOWN && <li>And {all.length - MAX_SHOWN} more.</li>}
          </ul>
        </details>
      )}
    </section>
  );
}
