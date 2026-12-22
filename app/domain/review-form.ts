import type { ReviewDecision } from '@prisma/client';

/** What a reviewer can choose. Where a send-back leads is up to the review stage. */
export type ReviewChoice = Exclude<ReviewDecision, 'RETURN'>;

export type ReviewForm = {
  decision: ReviewChoice;
  qaScore: number | null;
  feedback: string;
};

const DECISIONS: Record<string, ReviewChoice> = {
  approve: 'APPROVE',
  send_back: 'SEND_BACK',
  fix: 'FIX',
};

/** Reads the reviewer's form. Sending work back always needs feedback. */
export function parseReviewForm(
  form: FormData,
): { ok: true; value: ReviewForm } | { ok: false; error: string } {
  // own keys only: "constructor" and the like are on every object
  const intent = String(form.get('intent') ?? '');
  const decision = Object.hasOwn(DECISIONS, intent) ? DECISIONS[intent] : undefined;
  if (!decision) return { ok: false, error: 'Choose approve, send back or fix.' };

  const rawScore = String(form.get('qaScore') ?? '').trim();
  let qaScore: number | null = null;
  if (rawScore !== '') {
    qaScore = Number(rawScore);
    if (!Number.isInteger(qaScore) || qaScore < 1 || qaScore > 5) {
      return { ok: false, error: 'The quality score must be between 1 and 5.' };
    }
  }

  const feedback = String(form.get('feedback') ?? '').trim();
  if (feedback.length > 2000) return { ok: false, error: 'Keep feedback under 2000 characters.' };
  if (decision === 'SEND_BACK' && !feedback) {
    return { ok: false, error: 'Tell the annotator what to change when sending work back.' };
  }
  return { ok: true, value: { decision, qaScore, feedback } };
}
