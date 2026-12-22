import type { ReviewDecision } from '@prisma/client';
import type { ReactNode } from 'react';
import { Link } from 'react-router';

import { SPOT_CHECK_VERDICTS } from '~/domain/spot-check';
import { DECISION_WORDS, formatDateTime, formatRelative } from '~/lib/format';
import type { AnnotatorRecord } from '~/models/review-view.server';

import { MarkdownBody } from '../markdown';
import { Card, cx } from '../ui';
import { formatDuration } from '../use-active-time';
import { PickedCategories } from './category-picker';

/**
 * What is known about a submission, one section under the other. A feature
 * that has something to say to a reviewer adds a `PanelSection` of its own to
 * the list in `routes/review.tsx`.
 */
export function SidePanel({ children }: { children: ReactNode }) {
  return (
    <aside aria-label="About this submission" className="space-y-4">
      {children}
    </aside>
  );
}

export function PanelSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card className="p-4 text-sm">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">{title}</h2>
      {children}
    </Card>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="shrink-0 text-slate-500">{label}</dt>
      <dd className="min-w-0 break-words text-right">{children}</dd>
    </div>
  );
}

const SUGGESTION_WORDS = {
  unchanged: 'The task had a suggested answer, and this is it, handed in unchanged.',
  changed: 'The annotator started from the suggested answer and changed it.',
  ignored: 'The task had a suggested answer, and the annotator answered on their own.',
};

export function AboutSubmission({
  submittedAt,
  activeSeconds,
  usualSeconds,
  batch,
  sampleNote,
  suggestionUse,
}: {
  submittedAt: Date | string | null;
  activeSeconds: number;
  /** the annotator's usual time in this project */
  usualSeconds: number | null;
  batch: string;
  sampleNote: string | null;
  suggestionUse: keyof typeof SUGGESTION_WORDS | null;
}) {
  return (
    <PanelSection title="This submission">
      <dl className="space-y-1">
        <Row label="Time spent">
          {formatDuration(activeSeconds)}
          {usualSeconds !== null && (
            <span className="block text-xs text-slate-500">
              {formatDuration(usualSeconds)} is usual for them here
            </span>
          )}
        </Row>
        {submittedAt && <Row label="Submitted">{formatDateTime(submittedAt)}</Row>}
        <Row label="Batch">{batch}</Row>
      </dl>
      {sampleNote && <p className="mt-2 text-slate-600">{sampleNote}.</p>}
      {suggestionUse && <p className="mt-2 text-slate-600">{SUGGESTION_WORDS[suggestionUse]}</p>}
    </PanelSection>
  );
}

const DECISION_STYLE: Record<ReviewDecision, string> = {
  APPROVE: 'text-emerald-700',
  SEND_BACK: 'text-amber-700',
  FIX: 'text-sky-700',
  RETURN: 'text-amber-700',
};

export type Round = {
  id: string;
  reviewer: string;
  decision: ReviewDecision;
  qaScore: number | null;
  feedback: string;
  /** the names of what was picked as wrong */
  categories: string[];
  createdAt: Date | string;
  overturned: boolean;
  spotCheck: boolean;
  /** the review stage it was decided in, by its name at the time */
  stage?: string;
  /** `compare` value of the version this round sent back; null when there is none to compare */
  compare: string | null;
  /** it was replaced before earlier versions were kept */
  versionLost: boolean;
};

export function EarlierRounds({
  rounds,
  hrefFor,
  onCompare,
}: {
  rounds: Round[];
  hrefFor: (compare: string) => string;
  /** a comparison was asked for from here, away from where it shows */
  onCompare: () => void;
}) {
  if (rounds.length === 0) return null;
  return (
    <PanelSection title="Earlier rounds">
      <ul className="space-y-3">
        {rounds.map((r) => (
          <li key={r.id}>
            <div>
              <span className={cx('font-medium', DECISION_STYLE[r.decision])}>
                {r.spotCheck
                  ? `spot check: ${SPOT_CHECK_VERDICTS[r.decision as keyof typeof SPOT_CHECK_VERDICTS]?.toLowerCase() ?? r.decision.toLowerCase()}`
                  : DECISION_WORDS[r.decision]}
              </span>{' '}
              by {r.reviewer}
              {r.stage && <span className="text-slate-500"> in {r.stage}</span>}
              {r.overturned && (
                <span className="text-slate-500"> · overturned after a dispute</span>
              )}
              {r.qaScore !== null && <span className="text-slate-500"> · score {r.qaScore}</span>}
            </div>
            <PickedCategories labels={r.categories} className="mt-0.5" />
            {r.feedback && (
              <p className="mt-0.5 whitespace-pre-wrap break-words text-slate-600">{r.feedback}</p>
            )}
            <div
              className="text-xs text-slate-500"
              title={formatDateTime(r.createdAt)}
              suppressHydrationWarning
            >
              {formatRelative(r.createdAt)}
            </div>
            {r.compare && (
              <Link
                to={hrefFor(r.compare)}
                preventScrollReset
                onClick={onCompare}
                className="text-indigo-700 hover:underline"
              >
                What changed since
              </Link>
            )}
            {r.versionLost && (
              <p className="text-xs text-slate-500">
                The answer of this round was not kept, so it cannot be compared.
              </p>
            )}
          </li>
        ))}
      </ul>
    </PanelSection>
  );
}

export function AnnotatorRecordSection({
  name,
  href,
  record,
}: {
  name: string;
  /** the annotator's page in the project */
  href: string;
  record: AnnotatorRecord;
}) {
  const { decided } = record;
  return (
    <PanelSection title="The annotator here">
      <p>
        <Link to={href} className="text-indigo-700 hover:underline">
          {name}
        </Link>
      </p>
      {decided === 0 ? (
        <p className="mt-1 text-slate-600">None of their other work here was reviewed yet.</p>
      ) : (
        <>
          <p className="mt-1 text-slate-600">
            {decided === 1
              ? 'Their one other reviewed submission'
              : `Their last ${decided} reviewed submissions`}
            , without this one:
          </p>
          <dl className="mt-1 space-y-1">
            <Row label="Approved">{record.approved}</Row>
            <Row label="Sent back">{record.sentBack}</Row>
            <Row label="Corrected">{record.fixed}</Row>
            {record.avgScore !== null && (
              <Row label="Average score">{record.avgScore.toFixed(1)} of 5</Row>
            )}
          </dl>
        </>
      )}
    </PanelSection>
  );
}

export function InstructionsSection({ html }: { html: string }) {
  if (!html) return null;
  return (
    <PanelSection title="Instructions">
      <details>
        <summary className="cursor-pointer text-indigo-700">What annotators were told</summary>
        <MarkdownBody html={html} className="mt-3 break-words" />
      </details>
    </PanelSection>
  );
}
