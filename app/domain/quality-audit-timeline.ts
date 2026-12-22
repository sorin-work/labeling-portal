/**
 * The life of one submission as a list of events, for the audit view: handed
 * in, reviewed, corrected, disputed, settled, taken back. Oldest first. An
 * event that left an answer names it (`answer`), so the page can show it.
 */
import { SPOT_CHECK_VERDICTS } from './spot-check';

export type TimelineInput = {
  annotator: string;
  claimedAt: Date;
  submittedAt: Date | null;
  takenBackAt: Date | null;
  reviews: Array<{
    id: string;
    reviewer: string;
    decision: 'APPROVE' | 'SEND_BACK' | 'FIX' | 'RETURN';
    /** the review stage it was decided in, in a project that has them */
    stage?: string | null;
    qaScore: number | null;
    feedback: string;
    createdAt: Date;
    overturnedAt: Date | null;
    spotCheck: boolean;
    hasCorrection: boolean;
    /** the review kept the answer it was about, and that can still be shown */
    hasAnswer: boolean;
  }>;
  disputes: Array<{
    id: string;
    openedBy: string;
    reason: string;
    createdAt: Date;
    status: 'OPEN' | 'UPHELD' | 'OVERTURNED' | 'WITHDRAWN';
    resolvedBy: string | null;
    resolution: string | null;
    resolvedAt: Date | null;
  }>;
  adjudication: { by: string; at: Date; note: string } | null;
  drawnAt: Date;
};

export type TimelineEvent = {
  key: string;
  at: Date;
  text: string;
  /** what someone wrote with it */
  note: string | null;
  /** the key of the answer it left, when it is still stored */
  answer: string | null;
  /** the audit is not about anything from here on */
  afterDraw: boolean;
};

const DECISIONS = {
  APPROVE: 'approved the work',
  SEND_BACK: 'sent the work back',
  FIX: 'corrected the answer',
  RETURN: 'sent the work back to the stage before',
} as const;

export function submissionTimeline(input: TimelineInput): TimelineEvent[] {
  const events: Array<Omit<TimelineEvent, 'afterDraw'> & { order: number }> = [];
  const add = (
    order: number,
    key: string,
    at: Date,
    text: string,
    more: { note?: string | null; answer?: string } = {},
  ) => events.push({ order, key, at, text, note: more.note || null, answer: more.answer ?? null });

  add(0, 'claimed', input.claimedAt, `${input.annotator} took the task`);
  if (input.submittedAt) {
    const { submittedAt } = input;
    // An assignment holds the last version of its answer. When something
    // happened to an earlier one, this is a later version; a review keeps the
    // version it was about, a take-back does not.
    const again =
      input.reviews.some((r) => !r.spotCheck && r.createdAt < submittedAt) ||
      (input.takenBackAt !== null && input.takenBackAt < submittedAt);
    const kept = input.reviews.some((r) => r.hasAnswer && r.createdAt < submittedAt);
    add(
      1,
      'submitted',
      submittedAt,
      again
        ? `${input.annotator} handed in a changed answer`
        : `${input.annotator} handed in the answer`,
      {
        answer: 'submitted',
        note: again && !kept ? 'The version before it was replaced and is not stored.' : null,
      },
    );
  }
  if (input.takenBackAt) {
    add(2, 'taken-back', input.takenBackAt, `${input.annotator} took the answer back to change it`);
  }
  for (const r of input.reviews) {
    // the correction, or else an earlier version that was replaced since
    const earlier = input.submittedAt !== null && r.createdAt < input.submittedAt;
    const left = r.hasCorrection || (r.hasAnswer && earlier);
    const what = r.spotCheck
      ? `spot checked the work: ${(r.decision === 'SEND_BACK'
          ? SPOT_CHECK_VERDICTS.SEND_BACK
          : SPOT_CHECK_VERDICTS.APPROVE
        ).toLowerCase()}`
      : `${DECISIONS[r.decision]}${r.stage ? ` in “${r.stage}”` : ''}`;
    add(
      3,
      `review:${r.id}`,
      r.createdAt,
      `${r.reviewer} ${what}${r.qaScore === null ? '' : `, quality score ${r.qaScore} of 5`}${
        r.overturnedAt ? ' (overturned later)' : ''
      }`,
      { note: r.feedback, ...(left ? { answer: `review:${r.id}` } : {}) },
    );
  }
  for (const d of input.disputes) {
    add(4, `dispute:${d.id}`, d.createdAt, `${d.openedBy} disputed the decision`, {
      note: d.reason,
      answer: `dispute:${d.id}`,
    });
    if (d.resolvedAt && d.status !== 'OPEN') {
      const text =
        d.status === 'WITHDRAWN'
          ? `${d.openedBy} withdrew the dispute`
          : `${d.resolvedBy ?? 'Someone'} ${
              d.status === 'OVERTURNED' ? 'overturned' : 'upheld'
            } the decision after the dispute`;
      add(5, `resolved:${d.id}`, d.resolvedAt, text, { note: d.resolution });
    }
  }
  if (input.adjudication) {
    const { by, at, note } = input.adjudication;
    add(6, 'adjudicated', at, `${by} settled the task in adjudication`, {
      note,
      answer: 'adjudicated',
    });
  }
  add(7, 'drawn', input.drawnAt, 'Drawn for this audit', { answer: 'drawn' });

  return events
    .sort((a, b) => a.at.getTime() - b.at.getTime() || a.order - b.order)
    .map(({ order: _order, ...event }) => ({ ...event, afterDraw: event.at > input.drawnAt }));
}
