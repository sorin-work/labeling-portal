import { MAX_TAGS } from '~/domain/conversation-schema';
import { isTree, labelIds, type LabelSet } from '~/domain/label-tree';
import { MAX_RESPONSES } from '~/domain/ranking-schema';
import { MAX_RUBRIC } from '~/domain/rubric';
import { attributeUse, type SchemaUsage } from '~/domain/schema-diff';
import { ENTITY_COLORS } from '~/domain/palette';
import {
  boxLabels,
  freshId,
  idFrom,
  insertAt,
  moveItem,
  problemAt,
  removeAt,
  replaceAt,
  writeBoxLabels,
  type BoxLabel,
  type DraftAttribute,
  type DraftOf,
  type TaskDraft,
} from '~/domain/task-builder';

import { Input } from '../ui';

import { AttributeList } from './attribute-list';
import { ChangeNotes, UsedNote, usedBy } from './changes';
import { CommittedBox, NumberBox, TextBox, TickBox } from './fields';
import { LabelForm, LabelTreeEditor } from './label-tree-editor';
import { RatingList } from './rating-list';
import { RowList } from './row-list';
import type { EditOptions, TaskBuilderState } from './use-task-builder';

type Fixed = Exclude<TaskDraft, { kind: 'form' }>;
type Named = { name: string; [more: string]: unknown };
type Dimension = DraftOf<'pairwise'>['dimensions'][number];

/** The controls of the kinds with a fixed page. */
export function KindEditor({
  builder,
  draft,
  columns,
}: {
  builder: TaskBuilderState;
  draft: Fixed;
  /** columns seen in the project's tasks, to choose from */
  columns: string[];
}) {
  const { problems, changes, saved } = builder;
  const usage: SchemaUsage | null = saved?.usage ?? null;
  const set = (change: Record<string, unknown>, options?: EditOptions) => {
    const next: Record<string, unknown> = { ...draft, ...change };
    for (const [key, value] of Object.entries(change)) if (value === undefined) delete next[key];
    builder.edit(next as TaskDraft, options);
  };
  const about = (field: string) => (
    <ChangeNotes changes={changes.filter((c) => c.field === field)} />
  );

  const column = (field: string, label: string, hint: string) => (
    <div>
      <TextBox
        label={label}
        hint={hint}
        mono
        value={String((draft as Record<string, unknown>)[field] ?? '')}
        options={columns}
        maxLength={64}
        problem={problemAt(problems, [field])}
        onChange={(value) => set({ [field]: value }, { tag: field })}
      />
      {about(field)}
    </div>
  );

  /** Labels and entity types: names, with whatever else a row has beside them. */
  const nameList = <T,>(list: {
    field: 'labels' | 'entities' | 'tags' | 'responseFields';
    legend: string;
    noun: string;
    hint: string;
    max: number;
    items: T[];
    nameOf: (item: T) => string;
    named: (name: string, item?: T) => T;
    beside?: (item: T, index: number) => React.ReactNode;
    /** folded away under the row */
    below?: (item: T, index: number) => React.ReactNode;
    /** where the rows are not a list of the schema as they are: how to read and write them */
    rows?: { of: (draft: TaskDraft) => T[]; write: (items: T[]) => Record<string, unknown> };
  }) => {
    const { field, items, nameOf, named, noun } = list;
    const written = list.rows?.write ?? ((next: T[]) => ({ [field]: next }));
    // what is wrong with the questions about a label is said there
    const own = problems.filter((p) => p.path[2] !== 'attributes');
    const names = items.map(nameOf);
    // names that stored answers use and the draft no longer has
    const before = saved?.draft as {
      labels?: LabelSet;
      entities?: Named[];
      tags?: string[];
      responseFields?: string[];
      kind?: string;
    };
    const lost =
      before?.kind === draft.kind
        ? (list.rows
            ? list.rows.of(saved!.draft)
            : ((field === 'labels' ? labelIds(before.labels ?? []) : (before[field] ?? [])) as T[])
          ).filter(
            (item) => !names.includes(nameOf(item)) && usedBy(usage?.names.get(nameOf(item))) > 0,
          )
        : [];
    return (
      <div>
        <RowList
          legend={list.legend}
          hint={list.hint}
          noun={noun}
          names={names}
          max={list.max}
          problem={problemAt(problems, [field])}
          say={builder.say}
          onAdd={(at, pasted) =>
            set(
              written(
                insertAt(
                  items,
                  at,
                  ...(pasted ?? ['']).slice(0, list.max - items.length).map((n) => named(n)),
                ),
              ),
              pasted ? {} : { said: `Added ${noun} ${at + 1}.` },
            )
          }
          onMove={(from, to, said) => set(written(moveItem(items, from, to)), { said })}
          onRemove={(index) =>
            set(written(removeAt(items, index)), {
              said: `Removed ${names[index].trim() || `${noun} ${index + 1}`}.`,
            })
          }
          row={(index, box) => (
            <>
              <div className="flex gap-2">
                <Input
                  {...box}
                  aria-label={`${noun[0].toUpperCase()}${noun.slice(1)} ${index + 1}`}
                  aria-invalid={problemAt(own, [field, index], true) ? true : undefined}
                  value={names[index]}
                  maxLength={64}
                  autoComplete="off"
                  onChange={(event) =>
                    set(written(replaceAt(items, index, named(event.target.value, items[index]))), {
                      tag: `${field}.${index}`,
                    })
                  }
                />
                {list.beside?.(items[index], index)}
              </div>
              {problemAt(own, [field, index], true) && (
                <p className="mt-0.5 text-xs text-rose-700">
                  {problemAt(own, [field, index], true)}
                </p>
              )}
              <UsedNote count={usedBy(usage?.names.get(names[index]))} />
            </>
          )}
          under={list.below && ((index) => list.below!(items[index], index))}
        />
        {about(field)}
        {lost.map((item) => (
          <button
            key={nameOf(item)}
            type="button"
            className="mr-2 mt-1 rounded-md px-2 py-1 text-xs font-medium text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-50"
            onClick={() =>
              set(written([...items, item]), {
                said: `Put back ${nameOf(item)} at the end of the list.`,
              })
            }
          >
            Put back “{nameOf(item)}”
          </button>
        ))}
      </div>
    );
  };

  const labels = (legend: string, hint: string, items: string[]) =>
    nameList<string>({
      field: 'labels',
      legend,
      hint,
      noun: 'label',
      max: 30,
      items,
      nameOf: (label) => label,
      named: (name) => name,
    });

  /** What is asked about the boxes or entities of one label. */
  const attributes = (
    label: string,
    index: number,
    path: PropertyKey[],
    items: DraftAttribute[] | undefined,
    onChange: (items: DraftAttribute[], options?: EditOptions) => void,
  ) => (
    <AttributeList
      label={label.trim() || `label ${index + 1}`}
      path={path}
      items={items ?? []}
      problems={problems}
      used={(key, value) => usedBy(usage?.attributes.get(attributeUse(label, key, value)))}
      say={builder.say}
      onChange={onChange}
    />
  );

  switch (draft.kind) {
    case 'text_classification':
    case 'image_classification':
      return (
        <div className="space-y-5">
          {draft.kind === 'text_classification'
            ? column('textField', 'Column with the text', COLUMN_HINT)
            : column('imageField', 'Column with the picture', PICTURE_HINT)}
          <LabelForm draft={draft} set={set} />
          {isTree(draft.labels) ? (
            <div>
              <LabelTreeEditor
                draft={{ ...draft, labels: draft.labels }}
                usage={usage}
                problem={problemAt(problems, ['labels'], true)}
                set={set}
              />
              {about('labels')}
              {about('stopAtBranch')}
            </div>
          ) : (
            labels('Labels', LIST_HINT, draft.labels)
          )}
          <div>
            <TickBox
              label="Annotators can pick more than one label"
              checked={draft.multiple ?? false}
              onChange={(multiple) => set({ multiple })}
            />
            {about('multiple')}
          </div>
        </div>
      );
    case 'ner':
      return (
        <div className="space-y-5">
          {column('textField', 'Column with the text', COLUMN_HINT)}
          {nameList<Named>({
            field: 'entities',
            legend: 'Entity types',
            hint: `${LIST_HINT} The colour marks the words in the text.`,
            noun: 'entity type',
            max: 20,
            items: draft.entities as Named[],
            nameOf: (entity) => entity.name,
            named: (name, entity) => ({ ...entity, name }),
            beside: (entity, index) => (
              <input
                type="color"
                aria-label={`Colour of ${entity.name.trim() || `entity type ${index + 1}`}`}
                value={
                  /^#[0-9a-f]{6}$/i.test(String(entity.color))
                    ? String(entity.color)
                    : ENTITY_COLORS[index % ENTITY_COLORS.length]
                }
                onChange={(event) =>
                  set(
                    {
                      entities: replaceAt(draft.entities as Named[], index, {
                        ...entity,
                        color: event.target.value,
                      }),
                    },
                    { tag: `color.${index}` },
                  )
                }
                className="h-9 w-11 shrink-0 cursor-pointer rounded-md bg-white p-1 ring-1 ring-slate-300"
              />
            ),
            below: (entity, index) =>
              attributes(
                entity.name,
                index,
                ['entities', index, 'attributes'],
                entity.attributes as DraftAttribute[] | undefined,
                (items, options) => {
                  const { attributes: _, ...rest } = entity;
                  const next = items.length > 0 ? { ...rest, attributes: items } : rest;
                  set(
                    { entities: replaceAt(draft.entities as Named[], index, next as Named) },
                    options,
                  );
                },
              ),
          })}
        </div>
      );
    case 'bbox': {
      const rows = boxLabels(draft);
      return (
        <div className="space-y-5">
          {column('imageField', 'Column with the picture', PICTURE_HINT)}
          {nameList<BoxLabel>({
            field: 'labels',
            legend: 'Box labels',
            hint: LIST_HINT,
            noun: 'label',
            max: 30,
            items: rows,
            nameOf: (row) => row.name,
            named: (name, row) => ({ ...row, name }),
            rows: {
              of: (saved) => boxLabels(saved as DraftOf<'bbox'>),
              write: (next) => writeBoxLabels(draft, next),
            },
            below: (row, index) =>
              attributes(
                row.name,
                index,
                ['attributes', row.name],
                row.attributes,
                (items, options) =>
                  set(
                    writeBoxLabels(draft, replaceAt(rows, index, { ...row, attributes: items })),
                    options,
                  ),
              ),
          })}
          {about('attributes')}
          <NumberBox
            label="Smallest box (pixels)"
            hint="A box with a side under this is not taken. Empty is 4."
            value={draft.minBoxSize}
            min={1}
            max={200}
            placeholder="4"
            problem={problemAt(problems, ['minBoxSize'])}
            onChange={(minBoxSize) => set({ minBoxSize }, { tag: 'minBoxSize' })}
          />
        </div>
      );
    }
    case 'pairwise': {
      const { dimensions } = draft;
      const setDimension = (index: number, dimension: Dimension, tag?: string) =>
        set({ dimensions: replaceAt(dimensions, index, dimension) }, { tag });
      const others = (index: number) => removeAt(dimensions, index).map((d) => d.key);
      const scored = (key: string) => usedBy(usage?.dimensions.get(key));
      return (
        <div className="space-y-5">
          <div className="grid gap-4 @md:grid-cols-3">
            {column('promptField', 'Column with the prompt', '')}
            {column('responseAField', 'Column with response A', '')}
            {column('responseBField', 'Column with response B', '')}
          </div>
          <div>
            <RowList
              legend="Rubric"
              hint="Both responses get a score from 1 to 5 on each of these."
              noun="dimension"
              names={dimensions.map((d) => d.label)}
              max={10}
              problem={problemAt(problems, ['dimensions'])}
              say={builder.say}
              onAdd={(at, pasted) => {
                const taken = dimensions.map((d) => d.key);
                const added = (pasted ?? ['']).slice(0, 10 - dimensions.length).map((label) => {
                  const key = freshId(idFrom(label, 'dimension'), taken);
                  taken.push(key);
                  return { key, label };
                });
                set(
                  { dimensions: insertAt(dimensions, at, ...added) },
                  pasted ? {} : { said: `Added dimension ${at + 1}.` },
                );
              }}
              onMove={(from, to, said) =>
                set({ dimensions: moveItem(dimensions, from, to) }, { said })
              }
              onRemove={(index) =>
                set(
                  { dimensions: removeAt(dimensions, index) },
                  { said: `Removed ${dimensions[index].label || `dimension ${index + 1}`}.` },
                )
              }
              row={(index, box) => {
                const dimension = dimensions[index];
                const name = dimension.label.trim() || `dimension ${index + 1}`;
                const wrong = problemAt(problems, ['dimensions', index], true);
                return (
                  <div className="space-y-2 rounded-md p-2 ring-1 ring-slate-200">
                    <Input
                      {...box}
                      aria-label={`Name of dimension ${index + 1}`}
                      aria-invalid={wrong ? true : undefined}
                      placeholder="Helpfulness"
                      value={dimension.label}
                      maxLength={80}
                      autoComplete="off"
                      onChange={(event) => {
                        const label = event.target.value;
                        const old = idFrom(dimension.label, 'dimension');
                        // the key follows the name until answers have scores under it
                        const follows =
                          scored(dimension.key) === 0 &&
                          freshId(old, others(index)) === dimension.key;
                        const key = follows
                          ? freshId(idFrom(label, 'dimension'), others(index))
                          : dimension.key;
                        setDimension(index, { ...dimension, label, key }, `dimension.${index}`);
                      }}
                    />
                    <Input
                      aria-label={`What annotators should look at for ${name}`}
                      placeholder="What to look at (optional)"
                      value={dimension.description ?? ''}
                      maxLength={500}
                      autoComplete="off"
                      onChange={(event) =>
                        setDimension(
                          index,
                          { ...dimension, description: event.target.value || undefined },
                          `description.${index}`,
                        )
                      }
                    />
                    <details className="text-sm">
                      <summary className="cursor-pointer text-xs text-slate-600">
                        Stored as <code>{dimension.key || '(nothing)'}</code>
                      </summary>
                      <div className="mt-2">
                        <CommittedBox
                          label={`Key of ${name}`}
                          hint="Names the scores in answers and exports."
                          value={dimension.key}
                          onCommit={(typed) => {
                            const key = typed.trim();
                            if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key)) {
                              return 'Keys start with a letter and use letters, digits, _ . and -';
                            }
                            if (others(index).some((k) => k.toLowerCase() === key.toLowerCase())) {
                              return `Another dimension has the key ${key}`;
                            }
                            setDimension(index, { ...dimension, key });
                            return null;
                          }}
                        />
                      </div>
                    </details>
                    {wrong && <p className="text-xs text-rose-700">{wrong}</p>}
                  </div>
                );
              }}
            />
            {about('dimensions')}
          </div>
          <div>
            <TickBox
              label="Annotators can say that both are about the same"
              checked={draft.allowTie ?? true}
              onChange={(allowTie) => set({ allowTie })}
            />
            {about('allowTie')}
          </div>
          <NumberBox
            label="Shortest reason (characters)"
            hint="0 makes the reason optional. Empty is 20."
            value={draft.minRationaleLength}
            min={0}
            max={2000}
            placeholder="20"
            problem={problemAt(problems, ['minRationaleLength'])}
            onChange={(minRationaleLength) =>
              set({ minRationaleLength }, { tag: 'minRationaleLength' })
            }
          />
        </div>
      );
    }
    case 'conversation': {
      const ratings = (field: 'dimensions' | 'overall', legend: string, hint: string) => (
        <div>
          <RatingList
            legend={legend}
            hint={hint}
            items={draft[field] ?? []}
            problems={problems}
            field={field}
            stored={(key) =>
              usedBy(usage?.inputs.get(`${field === 'overall' ? 'overall' : 'turn'}:${key}`))
            }
            say={builder.say}
            onChange={(items, options) => set({ [field]: items }, options)}
          />
          {about(field)}
        </div>
      );
      const tick = (field: 'markWrongTurn' | 'rewrite', label: string) => (
        <div>
          <TickBox
            label={label}
            checked={draft[field] ?? false}
            onChange={(on) => set({ [field]: on })}
          />
          {about(field)}
        </div>
      );
      return (
        <div className="space-y-5">
          {column(
            'turnsField',
            'Column with the conversation',
            'A list of turns, each with a role (system, user, assistant or tool) and a text. In a CSV file it is JSON text.',
          )}
          <p className="text-sm text-slate-600">
            Annotators read the conversation and judge each answer of the assistant. Every part
            below can be left out, but not all of them.
          </p>
          {ratings('dimensions', 'Ratings of each answer', 'Every answer gets a number on each.')}
          {nameList<string>({
            field: 'tags',
            legend: 'Tags of an answer',
            hint: 'What can be wrong or right about an answer. Annotators pick any number of them, or none.',
            noun: 'tag',
            max: MAX_TAGS,
            items: draft.tags ?? [],
            nameOf: (tag) => tag,
            named: (name) => name,
          })}
          {tick('markWrongTurn', 'Ask where the conversation went wrong')}
          {tick('rewrite', 'Annotators can write a better answer')}
          {ratings('overall', 'Ratings of the whole conversation', 'Asked once, at the end.')}
          <div>
            <NumberBox
              label="Highest rating"
              hint="All ratings go from 1 to this. Empty is 5."
              value={draft.scale}
              min={2}
              max={10}
              placeholder="5"
              problem={problemAt(problems, ['scale'])}
              onChange={(scale) => set({ scale }, { tag: 'scale' })}
            />
            {about('scale')}
          </div>
        </div>
      );
    }
    case 'ranking': {
      const { responseFields } = draft;
      return (
        <div className="space-y-5">
          {column('promptField', 'Column with the prompt', COLUMN_HINT)}
          {nameList<string>({
            field: 'responseFields',
            legend: 'Columns with the responses',
            hint: 'One column for each response. A row can leave some empty as long as two are there. Annotators see letters in an order of their own and not these names, but reviewers do see them: do not put the name of a model in one.',
            noun: 'response',
            max: MAX_RESPONSES,
            items: responseFields,
            nameOf: (field) => field,
            named: (name, before) =>
              name === '' && before === undefined
                ? freshId(`response_${responseFields.length + 1}`, responseFields)
                : name,
          })}
          <div>
            <TickBox
              label="Two responses can share a place"
              checked={draft.allowTies ?? true}
              onChange={(allowTies) => set({ allowTies })}
            />
            {about('allowTies')}
          </div>
          <div>
            <RatingList
              legend="Rubric"
              hint="Every response gets a score from 1 to 5 on each of these. Leave it empty to ask for the order alone."
              items={draft.dimensions ?? []}
              problems={problems}
              field="dimensions"
              max={MAX_RUBRIC}
              stored={(key) => usedBy(usage?.dimensions.get(key))}
              say={builder.say}
              onChange={(items, options) => set({ dimensions: items }, options)}
            />
            {about('dimensions')}
          </div>
          <NumberBox
            label="Shortest reason (characters)"
            hint="0 makes the reason optional. Empty is 20."
            value={draft.minRationaleLength}
            min={0}
            max={2000}
            placeholder="20"
            problem={problemAt(problems, ['minRationaleLength'])}
            onChange={(minRationaleLength) =>
              set({ minRationaleLength }, { tag: 'minRationaleLength' })
            }
          />
        </div>
      );
    }
  }
}

const COLUMN_HINT = 'The name of a column in your import file.';
const PICTURE_HINT = 'The column of your import file that holds the address of the picture.';
const LIST_HINT = 'Enter adds the next one. Paste a column to add many at once.';
