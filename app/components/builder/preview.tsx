import { useDeferredValue, useMemo, useState } from 'react';

import { validateAnswer, type Answer } from '~/domain/answers';
import { fitDraft } from '~/domain/drafts';
import { asAnnotator } from '~/domain/ranking';
import { exampleRow, previewSchema, type TaskDraft } from '~/domain/task-builder';
import { labelIds } from '~/domain/label-tree';
import { requiredFields, shownFields, type TaskSchema } from '~/domain/task-schema';

import { LabelingInterface } from '../labeling';
import { KeyScopeProvider, useKeyScope } from '../labeling/use-hotkeys';
import { RememberChoices } from '../labeling/use-remembered';
import { TaskContext } from '../task-context';
import { cx } from '../ui';

import { boxClass, Labelled, SelectBox } from './fields';
import { PanelTitle } from './form-editor';

/** A task of the project to try the page on. */
export type PreviewTask = { id: string; name: string; data: Record<string, unknown> };

/** Names that an interface keeps in its own state: with others it starts over. */
function namesOf(schema: TaskSchema): string {
  switch (schema.kind) {
    case 'ner':
      return schema.entities.map((e) => e.name).join('\n');
    case 'form':
      return '';
    case 'pairwise':
      return schema.dimensions.map((d) => d.key).join('\n');
    case 'conversation':
      return '';
    case 'ranking':
      return '';
    case 'text_classification':
    case 'image_classification':
      return labelIds(schema.labels).join('\n');
    case 'bbox':
      return schema.labels.join('\n');
  }
}

/**
 * The page as annotators get it, to look at and to try. It draws the draft
 * with the real interface on an example row or on a task of the project. What
 * is tried stays in this component: nothing is posted, saved as a draft or
 * kept in the browser. It stands outside the project form, so its boxes and
 * its Enter key have nothing to do with saving the project.
 */
export function Preview({
  draft,
  tasks,
  panel,
  className,
}: {
  draft: TaskDraft | null;
  tasks: PreviewTask[];
  panel: string;
  /** its place in the builder's grid */
  className?: string;
}) {
  // typing comes first; the preview follows when there is time
  const late = useDeferredValue(draft);
  const current = useMemo(() => (late ? previewSchema(late) : null), [late]);
  const [good, setGood] = useState<TaskSchema | null>(current);
  if (current && current !== good) setGood(current);
  // half-way through an edit the last page that worked stays in sight, but
  // never the page of another kind, and an emptied form is empty
  const schema =
    current ?? (good && late?.kind === good.kind && late.kind !== 'form' ? good : null);

  // real work says more than an example, where there is some
  const [source, setSource] = useState(tasks[0]?.id ?? '');
  const task = tasks.find((t) => t.id === source) ?? null;
  const [own, setOwn] = useState<Record<string, string>>({});
  const [value, setValue] = useState<Answer | null>(null);
  const [round, setRound] = useState(0);
  const [verdict, setVerdict] = useState<{ ok: boolean; text: string } | null>(null);
  const scope = useKeyScope();

  const example = useMemo(() => (schema ? exampleRow(schema) : {}), [schema]);
  const data = useMemo(() => {
    const row = task?.data ?? { ...example, ...own };
    return schema?.kind === 'ranking' ? asAnnotator(schema, row) : row;
  }, [schema, task, example, own]);
  // what was tried and still fits the page as it is now
  const answer = useMemo(
    () => (schema && value ? fitDraft(schema, data, value).answer : null),
    [schema, data, value],
  );
  const columns = schema ? shownFields(schema) : [];
  const needed = schema ? requiredFields(schema) : [];
  const missing = task ? needed.filter((column) => !(column in task.data)) : [];

  const startOver = () => {
    setValue(null);
    setVerdict(null);
    setRound((n) => n + 1);
  };

  return (
    <section
      aria-label="Preview"
      data-preview
      className={cx('min-w-0', className)}
      {...scope.props}
    >
      <PanelTitle>Preview</PanelTitle>
      <div
        className={cx(
          'space-y-4 overflow-y-auto rounded-md bg-white p-3 ring-1',
          scope.active ? 'ring-2 ring-indigo-500' : 'ring-slate-200',
          panel,
        )}
      >
        <p className="text-xs text-slate-600">
          Try it out: nothing you do here is saved.
          {current === null && schema && ' It shows the last version without mistakes.'}
        </p>
        {tasks.length > 0 && (
          <SelectBox
            label="Shown with"
            value={task?.id ?? ''}
            options={[
              { value: '', label: 'Example values' },
              ...tasks.map((t) => ({ value: t.id, label: `Task ${t.name}` })),
            ]}
            onChange={(id) => {
              setSource(id);
              startOver();
            }}
          />
        )}
        {missing.length > 0 && (
          <p className="text-xs text-amber-700">
            This task has no {missing.join(', ')}. Tasks keep the columns they were imported with.
          </p>
        )}
        {schema ? (
          <>
            {task && <TaskContext schema={schema} data={data} />}
            <div className="border-y border-slate-200 py-4">
              <RememberChoices value={false}>
                <KeyScopeProvider value={scope.token}>
                  <LabelingInterface
                    key={`${schema.kind} ${task?.id ?? ''} ${round} ${namesOf(schema)}`}
                    schema={schema}
                    data={data}
                    value={answer}
                    onChange={(next) => {
                      setValue(next);
                      setVerdict(null);
                    }}
                  />
                </KeyScopeProvider>
              </RememberChoices>
            </div>
            {!task && columns.length > 0 && (
              <details className="text-sm">
                <summary className="cursor-pointer text-slate-600">
                  Change the example values
                </summary>
                <div className="mt-2 space-y-3">
                  {columns.map((column) => (
                    <Labelled key={column} label={column}>
                      {(control) => (
                        <textarea
                          {...control}
                          rows={2}
                          value={own[column] ?? example[column] ?? ''}
                          onChange={(event) => setOwn({ ...own, [column]: event.target.value })}
                          className={boxClass}
                        />
                      )}
                    </Labelled>
                  ))}
                </div>
              </details>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={BUTTON}
                onClick={() => {
                  const result = validateAnswer(schema, data, answer);
                  setVerdict(
                    result.ok
                      ? { ok: true, text: 'This answer could be handed in.' }
                      : { ok: false, text: `Not ready to hand in: ${result.error}.` },
                  );
                }}
              >
                Check this answer
              </button>
              <button type="button" className={BUTTON} onClick={startOver}>
                Start over
              </button>
              <p
                role="status"
                className={cx('text-xs', verdict?.ok ? 'text-emerald-700' : 'text-amber-700')}
              >
                {verdict?.text}
              </p>
            </div>
          </>
        ) : (
          <p className="py-6 text-center text-sm text-slate-500">
            {late?.kind === 'form'
              ? 'The page shows up here as you build it.'
              : 'Nothing to show yet.'}
          </p>
        )}
      </div>
    </section>
  );
}

const BUTTON =
  'rounded-md bg-white px-2.5 py-1.5 text-sm font-medium text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50';
