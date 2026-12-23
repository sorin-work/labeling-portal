import { useEffect, useRef } from 'react';

import { LabelingInterface } from '~/components/labeling';
import { MarkdownBody } from '~/components/markdown';
import { DiffView } from '~/components/review/diff-view';
import { Card, cx } from '~/components/ui';
import type { AnswerDiff } from '~/domain/answer-diff';
import type { Answer } from '~/domain/answers';
import type { TaskSchema } from '~/domain/task-schema';

export type Feedback = {
  answer: Answer;
  rightAnswer: Answer;
  explanationHtml: string;
  right: boolean;
  diff: AnswerDiff;
};

const heading = 'mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500';

/** The outcome in a sentence, for the top of the page and the live region. */
export function feedbackSentence({ right, diff }: Pick<Feedback, 'right' | 'diff'>): string {
  if (right) return 'That is right.';
  const n = diff.entries.length;
  return `Not quite: ${n === 1 ? 'one thing is' : `${n} things are`} different from the right answer.`;
}

/**
 * What an answer to a practice task was worth: right or not, why, and what
 * differs, in this order. When it has just been given the focus comes here,
 * because the button that was pressed is gone.
 */
export function PracticeFeedback({
  schema,
  data,
  feedback,
  taskId,
  fresh,
}: {
  schema: TaskSchema;
  data: Record<string, unknown>;
  feedback: Feedback;
  taskId: string;
  fresh: boolean;
}) {
  const top = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (fresh) top.current?.focus();
  }, [fresh]);
  const { right, diff } = feedback;
  return (
    <>
      <section
        aria-labelledby="practice-outcome"
        className={cx(
          'space-y-3 rounded-lg p-5 ring-1',
          right ? 'bg-emerald-50 ring-emerald-200' : 'bg-amber-50 ring-amber-200',
        )}
      >
        <h2
          id="practice-outcome"
          ref={top}
          tabIndex={-1}
          className={cx(
            'text-base font-semibold focus:outline-none',
            right ? 'text-emerald-900' : 'text-amber-900',
          )}
        >
          {feedbackSentence(feedback)}
        </h2>
        <div className="min-w-0 break-words rounded-md bg-white p-4">
          <h3 className={heading}>Why</h3>
          <MarkdownBody html={feedback.explanationHtml} />
        </div>
      </section>
      {!right && (
        <Card>
          <h3 className={heading}>What is different</h3>
          <DiffView schema={schema} data={data} diff={diff} kind="practice" />
        </Card>
      )}
      <div className={cx('grid gap-4', !right && 'lg:grid-cols-2')}>
        <Card className="task-card min-w-0">
          <h3 className={heading}>Your answer</h3>
          <LabelingInterface
            schema={schema}
            data={data}
            value={feedback.answer}
            onChange={() => {}}
            readOnly
            viewKey={`${taskId}:answer`}
          />
        </Card>
        {!right && (
          <Card className="task-card min-w-0">
            <h3 className={heading}>Right answer</h3>
            <LabelingInterface
              schema={schema}
              data={data}
              value={feedback.rightAnswer}
              onChange={() => {}}
              readOnly
              viewKey={`${taskId}:right`}
            />
          </Card>
        )}
      </div>
    </>
  );
}
