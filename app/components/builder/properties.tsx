import { MAX_CHOICES, type FormComponentType } from '~/domain/form-schema';
import { optionKey } from '~/domain/schema-diff';
import {
  addChoices,
  changeType,
  componentName,
  conditionSources,
  conditionValues,
  describeCondition,
  hasChoices,
  isQuestion,
  mainCandidates,
  moveChoice,
  problemAt,
  removeChoice,
  renameComponent,
  setChoiceLabel,
  setChoiceValue,
  setCondition,
  setLabel,
  setMainInput,
  SWITCHABLE_TYPES,
  typeName,
  updateComponent,
  type ChoiceInput,
  type DraftComponent,
  type FormDraft,
} from '~/domain/task-builder';

import { Input } from '../ui';

import {
  boxClass,
  CommittedBox,
  Labelled,
  NumberBox,
  SelectBox,
  TextBox,
  TickBox,
  useCommitted,
} from './fields';
import { UsedNote, usedBy } from './changes';
import { RowList } from './row-list';
import type { TaskBuilderState } from './use-task-builder';

type Props = {
  builder: TaskBuilderState;
  draft: FormDraft;
  index: number;
  columns: string[];
};

/**
 * What stored answers hold on to: the inputs and choices of the saved schema
 * once there are answers. Their ids and values do not follow the text any more.
 */
function useStored({ builder }: Props) {
  const { saved } = builder;
  const answered = saved
    ? Object.values(saved.usage.answers).some((count) => (count ?? 0) > 0)
    : false;
  const usage = saved?.usage;
  const before = answered && saved?.draft.kind === 'form' ? saved.draft.components : [];
  return {
    /** how many answers have a value for an input, and how many gave a choice */
    answers: (id: string) => usedBy(usage?.inputs.get(id)),
    picks: (id: string, value: string) => usedBy(usage?.options.get(optionKey(id, value))),
    id: (id: string) => before.some((c) => c.id === id),
    value: (id: string, value: string) =>
      before.some((c) => c.id === id && hasChoices(c) && c.choices.some((x) => x.value === value)),
  };
}

/** The controls of the picked component. */
export function Properties(props: Props) {
  const { builder, draft, index, columns } = props;
  const component = draft.components[index];
  const stored = useStored(props);
  const { problems } = builder;
  const wrong = (field: string) => problemAt(problems, ['components', index, field]);
  const set = (field: string, value: unknown) =>
    builder.edit(updateComponent(draft, index, { [field]: value }), { tag: `${index}.${field}` });
  /** for choices from a list, each an undo step of its own */
  const put = (field: string, value: unknown) =>
    builder.edit(updateComponent(draft, index, { [field]: value }));

  return (
    <div className="space-y-4">
      {isQuestion(component) && (
        <>
          <TextBox
            label="Question"
            value={component.label}
            maxLength={200}
            problem={wrong('label')}
            onChange={(label) =>
              builder.edit(setLabel(draft, index, label, !stored.id(component.id)), {
                tag: `${index}.label`,
              })
            }
          />
          <UsedNote
            count={stored.answers(component.id)}
            can="the words can change, the question cannot be removed or get another id"
          />
          <TextBox
            label="Hint"
            hint="Shown under the question."
            value={component.hint ?? ''}
            maxLength={500}
            problem={wrong('hint')}
            onChange={(hint) => set('hint', hint || undefined)}
          />
          <TickBox
            label="Needs an answer"
            checked={component.required ?? true}
            onChange={(required) => put('required', required)}
          />
          {SWITCHABLE_TYPES[component.type] && (
            <SelectBox
              label="Kind of question"
              value={component.type}
              options={SWITCHABLE_TYPES[component.type]!.map((type) => ({
                value: type,
                label: typeName(type),
              }))}
              onChange={(type) => {
                const edit = changeType(draft, index, type as FormComponentType);
                builder.edit(edit.draft, { said: edit.said });
              }}
            />
          )}
        </>
      )}

      {component.type === 'section' && (
        <>
          <TextBox
            label="Title"
            hint="What comes below belongs to this section, up to the next one."
            value={component.title ?? ''}
            maxLength={200}
            problem={wrong('title')}
            onChange={(title) => set('title', title)}
          />
          <SelectBox
            label="Columns"
            hint="Two columns are one on a narrow screen."
            value={String(component.columns ?? 1)}
            options={[
              { value: '1', label: 'One' },
              { value: '2', label: 'Two' },
            ]}
            onChange={(columns) => put('columns', Number(columns))}
          />
        </>
      )}
      {component.type === 'heading' && (
        <TextBox
          label="Text"
          value={component.text}
          maxLength={200}
          problem={wrong('text')}
          onChange={(text) => set('text', text)}
        />
      )}
      {component.type === 'note' && (
        <Labelled
          label="Text"
          hint="Markdown is supported: lists, links, emphasis and code."
          problem={wrong('markdown')}
        >
          {(control) => (
            <textarea
              {...control}
              rows={6}
              maxLength={10_000}
              value={component.markdown}
              onChange={(event) => set('markdown', event.target.value)}
              className={boxClass}
            />
          )}
        </Labelled>
      )}
      {component.type === 'field' && (
        <>
          <TextBox
            label="Column"
            hint="The name of a column in your import file. Every row needs it."
            mono
            value={component.field}
            options={columns}
            maxLength={64}
            problem={wrong('field')}
            onChange={(field) => set('field', field)}
          />
          <SelectBox
            label="Show it as"
            value={component.format ?? 'text'}
            options={[
              { value: 'text', label: 'Text' },
              { value: 'markdown', label: 'Markdown' },
              { value: 'code', label: 'Code or JSON' },
              { value: 'image', label: 'Picture (an address)' },
            ]}
            onChange={(format) => put('format', format)}
          />
          <TextBox
            label="Label"
            hint="Shown above it. Optional."
            value={component.label ?? ''}
            maxLength={200}
            problem={wrong('label')}
            onChange={(label) => set('label', label || undefined)}
          />
        </>
      )}

      {hasChoices(component) && <Choices {...props} component={component} stored={stored} />}

      {component.type === 'rating' && (
        <>
          <SelectBox
            label="Highest score"
            value={String(component.max ?? 5)}
            problem={wrong('max')}
            options={[...new Set([2, 3, 4, 5, 6, 7, 8, 9, 10, component.max ?? 5])].map((n) => ({
              value: String(n),
              label: String(n),
            }))}
            onChange={(max) => put('max', Number(max))}
          />
          <TextBox
            label="Words at 1"
            placeholder="Not at all"
            value={component.lowLabel ?? ''}
            maxLength={80}
            onChange={(low) => set('lowLabel', low || undefined)}
          />
          <TextBox
            label={`Words at ${component.max ?? 5}`}
            placeholder="Completely"
            value={component.highLabel ?? ''}
            maxLength={80}
            onChange={(high) => set('highLabel', high || undefined)}
          />
        </>
      )}
      {(component.type === 'short_text' || component.type === 'long_text') && (
        <div className="grid grid-cols-2 gap-3">
          <NumberBox
            label="Shortest"
            hint="Characters"
            value={component.minLength}
            min={0}
            max={5000}
            placeholder="0"
            problem={wrong('minLength')}
            onChange={(minLength) => set('minLength', minLength)}
          />
          <NumberBox
            label="Longest"
            hint="Characters"
            value={component.maxLength}
            min={1}
            max={20_000}
            placeholder="no limit"
            problem={wrong('maxLength')}
            onChange={(maxLength) => set('maxLength', maxLength)}
          />
        </div>
      )}
      {component.type === 'number' && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <NumberBox
              label="Lowest"
              value={component.min}
              step="any"
              placeholder="no limit"
              onChange={(min) => set('min', min)}
            />
            <NumberBox
              label="Highest"
              value={component.max}
              step="any"
              placeholder="no limit"
              onChange={(max) => set('max', max)}
            />
          </div>
          <TickBox
            label="Whole numbers only"
            checked={component.integer ?? false}
            onChange={(integer) => put('integer', integer)}
          />
        </>
      )}

      <Condition {...props} component={component} />

      {mainCandidates(draft).includes(component as never) && (
        <TickBox
          label="Main question"
          hint="Agreement between annotators (kappa) is measured on it. A form has one at most."
          checked={draft.mainInput === component.id}
          onChange={(main) => builder.edit(setMainInput(draft, main ? component.id : null))}
        />
      )}
      <CommittedBox
        label="Id"
        hint={
          isQuestion(component)
            ? stored.id(component.id)
              ? 'Stored answers are kept under this id. Another id leaves them behind.'
              : 'Answers are stored under it, and it names the column in exports.'
            : 'Names this part in the JSON.'
        }
        value={component.id}
        onCommit={(typed) => {
          const renamed = renameComponent(draft, index, typed);
          if (!renamed.ok) return renamed.error;
          builder.edit(renamed.draft, { said: `The id is ${typed.trim()} now.` });
          return null;
        }}
      />
    </div>
  );
}

function Condition({ builder, draft, index, component }: Props & { component: DraftComponent }) {
  const sources = conditionSources(draft, index);
  const { showWhen } = component;
  const source = sources.find((c) => c.id === showWhen?.input);
  const values = source && conditionValues(source);
  if (sources.length === 0 && !showWhen) {
    return (
      <p className="text-xs text-slate-500">
        Always shown. It can depend on a choice, rating, yes or no or number that comes before it.
      </p>
    );
  }
  const known = values?.some((v) => v.value === showWhen?.equals);
  const wait = (equals: string | number | boolean, tag?: string) =>
    builder.edit(updateComponent(draft, index, { showWhen: { input: showWhen!.input, equals } }), {
      tag,
    });
  return (
    <div className="space-y-2">
      <SelectBox
        label="Show it"
        value={showWhen?.input ?? ''}
        options={[
          { value: '', label: 'Always' },
          ...sources.map((c) => ({ value: c.id, label: `Depending on “${componentName(c)}”` })),
          ...(showWhen && !source
            ? [{ value: showWhen.input, label: `If ${describeCondition(draft, showWhen)}` }]
            : []),
        ]}
        problem={
          showWhen && !source
            ? 'The question it waits for has to come before it on the page.'
            : undefined
        }
        onChange={(id) => builder.edit(setCondition(draft, index, id || null))}
      />
      {showWhen && source && values && (
        <SelectBox
          label={
            source.type === 'multi_choice' ? 'only if the answer has' : 'only if the answer is'
          }
          value={JSON.stringify(showWhen.equals)}
          options={[
            ...values.map((v) => ({ value: JSON.stringify(v.value), label: v.label })),
            ...(known
              ? []
              : [{ value: JSON.stringify(showWhen.equals), label: `${showWhen.equals} (gone)` }]),
          ]}
          problem={known ? undefined : 'The question has no such answer any more.'}
          onChange={(value) => wait(JSON.parse(value) as string | number | boolean)}
        />
      )}
      {showWhen && source && !values && (
        <NumberBox
          label="only if the answer is"
          value={typeof showWhen.equals === 'number' ? showWhen.equals : undefined}
          step="any"
          onChange={(value) => wait(value ?? 0, `${index}.showWhen`)}
        />
      )}
    </div>
  );
}

function Choices({
  builder,
  draft,
  index,
  component,
  stored,
}: Props & { component: ChoiceInput; stored: ReturnType<typeof useStored> }) {
  const { problems } = builder;
  const path = ['components', index, 'choices'];
  return (
    <RowList
      legend="Choices"
      hint="Enter adds the next one. Paste a column to add many at once."
      noun="choice"
      names={component.choices.map((c) => c.label || c.value)}
      max={MAX_CHOICES}
      problem={problemAt(problems, path)}
      say={builder.say}
      onAdd={(at, pasted) =>
        builder.edit(
          addChoices(draft, index, at, pasted),
          pasted ? {} : { said: `Added choice ${at + 1}.` },
        )
      }
      onMove={(from, to, said) => builder.edit(moveChoice(draft, index, from, to), { said })}
      onRemove={(at) => {
        const edit = removeChoice(draft, index, at);
        builder.edit(edit.draft, { said: edit.said });
      }}
      row={(at, box) => {
        const choice = component.choices[at];
        const wrong = problemAt(problems, [...path, at], true);
        return (
          <>
            <Input
              {...box}
              aria-label={`Choice ${at + 1}`}
              aria-invalid={wrong ? true : undefined}
              value={choice.label}
              maxLength={200}
              autoComplete="off"
              onChange={(event) =>
                builder.edit(
                  setChoiceLabel(
                    draft,
                    index,
                    at,
                    event.target.value,
                    !stored.value(component.id, choice.value),
                  ),
                  { tag: `${index}.choices.${at}` },
                )
              }
            />
            <StoredValue
              name={`Stored value of choice ${at + 1}`}
              value={choice.value}
              onCommit={(typed) => {
                const renamed = setChoiceValue(draft, index, at, typed);
                if (!renamed.ok) return renamed.error;
                builder.edit(renamed.draft);
                return null;
              }}
            />
            <UsedNote
              count={stored.picks(component.id, choice.value)}
              can="the words can change, the stored value cannot"
            />
            {wrong && <p className="text-xs text-rose-700">{wrong}</p>}
          </>
        );
      }}
    />
  );
}

function StoredValue({
  name,
  value,
  onCommit,
}: {
  name: string;
  value: string;
  onCommit: (typed: string) => string | null;
}) {
  const { box, error } = useCommitted(value, onCommit);
  return (
    <>
      <div className="mt-0.5 flex items-center gap-1 text-xs text-slate-500">
        <span aria-hidden>stored as</span>
        <input
          {...box}
          aria-label={name}
          aria-invalid={error ? true : undefined}
          maxLength={64}
          autoComplete="off"
          className="min-w-0 flex-1 rounded border-0 bg-transparent px-1 py-0.5 font-mono text-xs text-slate-600 hover:bg-slate-100 focus:bg-white"
        />
      </div>
      {error && (
        <p role="alert" className="text-xs text-rose-700">
          {error}. It is still {value}.
        </p>
      )}
    </>
  );
}
