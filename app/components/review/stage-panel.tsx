import { DECISION_WORDS } from '~/lib/format';
import type { StageView } from '~/models/review-stages.server';

import { cx } from '../ui';

import { NothingToDecide } from './decision-bar';
import { PanelSection } from './side-panel';

const STATES = {
  here: 'It is here now',
  ahead: 'Still to come',
  done: 'Done',
  // each later stage looks at a share of the work
  passed: 'Did not look at it',
} as const;

/** Where the submission is among the review stages, and what each has decided. */
export function StagePanel({ stages }: { stages: StageView }) {
  return (
    <PanelSection title="Review stages">
      <ol className="space-y-2">
        {stages.steps.map((step, i) => (
          <li
            key={step.key}
            aria-current={step.state === 'here' ? 'step' : undefined}
            className={cx(
              'rounded-md px-2 py-1.5 ring-1',
              step.state === 'here' ? 'bg-indigo-50 ring-indigo-300' : 'ring-slate-200',
            )}
          >
            <div className="break-words font-medium">
              {i + 1}. {step.name}
            </div>
            <div className="text-slate-600">
              {step.state !== 'done' && STATES[step.state]}
              {step.share !== null && step.state === 'ahead' && `, for ${step.share}% of the work`}
              {step.decided && (
                <span className={cx(step.state !== 'done' && 'block')}>
                  {step.state !== 'done' && 'Last time '}
                  {DECISION_WORDS[step.decided.decision]} by {step.decided.reviewer}
                  {step.decided.qaScore !== null && `, score ${step.decided.qaScore}`}
                </span>
              )}
            </div>
          </li>
        ))}
      </ol>
    </PanelSection>
  );
}

/** In place of the decision form for someone who may not decide in this stage. */
export function StageWait({ here }: { here: NonNullable<StageView['here']> }) {
  return (
    <NothingToDecide>
      {here.refusal === 'four_eyes'
        ? `You already decided on this submission in another review stage, so someone else has to look at it in “${here.name}”.`
        : `This submission is in “${here.name}”. That stage is for ${here.who}.`}
    </NothingToDecide>
  );
}
