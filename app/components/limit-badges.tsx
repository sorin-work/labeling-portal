import type { LimitState } from '~/domain/forecast';

import { Badge } from './ui';

const STATE_TONE = { within: 'emerald', part: 'amber', past: 'rose', unknown: 'slate' } as const;

/** How the forecast of a project stands to its due date, in two or three words. */
export function DueBadge({ state, today, due }: { state: LimitState; today: string; due: string }) {
  const text = {
    within: 'In time',
    part: 'May be late',
    past: today > due ? 'Overdue' : 'Likely late',
    unknown: 'No forecast to compare',
  }[state];
  return <Badge tone={STATE_TONE[state]}>{text}</Badge>;
}

/** How its cost stands to its budget. */
export function BudgetBadge({ state, over }: { state: LimitState; over: boolean }) {
  const text = {
    within: 'Inside the budget',
    part: 'May go over',
    past: over ? 'Over the budget' : 'Likely over the budget',
    unknown: 'No estimate to compare',
  }[state];
  return <Badge tone={STATE_TONE[state]}>{text}</Badge>;
}
