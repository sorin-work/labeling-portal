import { useState } from 'react';

import { LabelingInterface } from '~/components/labeling';
import { MarkdownBody } from '~/components/markdown';
import { Button, Field } from '~/components/ui';
import {
  emptyAnswer,
  type Answer,
  type ImageSize,
  type PairwiseAnswer,
  type Preference,
} from '~/domain/answers';
import { renderMarkdown } from '~/domain/markdown';
import { MAX_EXPLANATION } from '~/domain/practice';
import type { TaskSchema } from '~/domain/task-schema';

const PREFERENCES: ReadonlyArray<[Preference, string]> = [
  ['A', 'Response A is better'],
  ['tie', 'About the same'],
  ['B', 'Response B is better'],
];

/**
 * The task with the right answer on it, posted as `answer`. A comparison has
 * only its preference: scores and reasons are not right or wrong.
 */
export function RightAnswerField({
  schema,
  data,
  value,
  onChange,
  viewKey,
}: {
  schema: TaskSchema;
  data: Record<string, unknown>;
  value: Answer | null;
  onChange: (value: Answer) => void;
  viewKey: string;
}) {
  const [size, setSize] = useState<ImageSize | null>(null);
  const empty = value ? null : emptyAnswer(schema, size);
  const pairwise = schema.kind === 'pairwise';
  const preferences = PREFERENCES.filter(
    ([preference]) => preference !== 'tie' || (schema.kind === 'pairwise' && schema.allowTie),
  );
  return (
    <div className="space-y-3">
      {/* of a comparison only what is compared: the choice is below */}
      <div className={pairwise ? '[&_.task-answer]:hidden' : undefined}>
        <LabelingInterface
          schema={schema}
          data={data}
          value={value}
          onChange={onChange}
          onImageSize={setSize}
          readOnly={pairwise}
          viewKey={viewKey}
        />
      </div>
      {pairwise && (
        <fieldset className="flex flex-wrap gap-4 text-sm">
          <legend className="mb-1 font-medium text-slate-700">Right preference</legend>
          {preferences.map(([preference, label]) => (
            <label key={preference} className="flex items-center gap-2">
              <input
                type="radio"
                name="preference"
                checked={(value as PairwiseAnswer | null)?.preference === preference}
                onChange={() => onChange({ preference, scores: { a: {}, b: {} }, rationale: '' })}
              />
              {label}
            </label>
          ))}
        </fieldset>
      )}
      {empty && (
        <Button type="button" variant="secondary" onClick={() => onChange(empty)}>
          There is nothing to label here
        </Button>
      )}
      <input type="hidden" name="answer" value={value ? JSON.stringify(value) : ''} />
    </div>
  );
}

export function ExplanationField({ defaultValue = '' }: { defaultValue?: string }) {
  const [text, setText] = useState(defaultValue);
  return (
    <Field
      label="Why this is the right answer"
      htmlFor="explanation"
      hint="Markdown, like the instructions. People read it after they have answered, so say what to look at in this task and which rule decides."
    >
      <textarea
        id="explanation"
        name="explanation"
        rows={6}
        maxLength={MAX_EXPLANATION}
        value={text}
        onChange={(event) => setText(event.target.value)}
        className="block w-full rounded-md border-0 px-3 py-2 text-sm shadow-sm ring-1 ring-slate-300 focus:ring-2 focus:ring-indigo-600"
      />
      {text.trim() !== '' && (
        <div className="max-h-60 min-w-0 overflow-y-auto break-words rounded-md bg-slate-50 p-3">
          <div className="mb-1 text-xs font-medium text-slate-500">How people see it</div>
          <MarkdownBody html={renderMarkdown(text)} />
        </div>
      )}
    </Field>
  );
}
