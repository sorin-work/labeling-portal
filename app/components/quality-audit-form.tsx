import type { Ref } from 'react';

import { labelsIn, type ErrorCategory } from '~/domain/error-categories';
import { pageShortcut } from '~/domain/hotkeys';
import {
  MAX_AUDIT_NOTE,
  MAX_FINDING_NOTE,
  MAX_FINDINGS,
  SEVERITIES,
  SEVERITY_HINTS,
  SEVERITY_LABELS,
  VERDICTS,
  type AuditRecord,
  type Finding,
  type Severity,
  type Verdict,
} from '~/domain/quality-audit';
import { formatDateTime } from '~/lib/format';

import { Badge, cx } from './ui';

export type AuditDraft = { verdict: Verdict | null; findings: Finding[]; note: string };

/** A finding of a category, with the severity its verdict suggests. */
export function newFinding(category: ErrorCategory, verdict: Verdict | null): Finding {
  return { category: category.key, severity: verdict === 'RIGHT' ? 'MINOR' : 'MAJOR', note: '' };
}

const box =
  'block w-full rounded-md bg-white px-2 py-1.5 text-sm font-normal ring-1 ring-slate-300';

/** The fields of the findings form. The page owns the form, the state and the save button. */
export function QualityAuditFields({
  draft,
  onChange,
  onAdd,
  categories,
  noteRef,
}: {
  draft: AuditDraft;
  onChange: (draft: AuditDraft) => void;
  onAdd: (category: ErrorCategory) => void;
  categories: ErrorCategory[];
  noteRef: Ref<HTMLTextAreaElement>;
}) {
  const labelOf = labelsIn(categories);
  const setFinding = (index: number, change: Partial<Finding>) =>
    onChange({
      ...draft,
      findings: draft.findings.map((f, i) => (i === index ? { ...f, ...change } : f)),
    });
  return (
    <>
      <fieldset>
        <legend className="mb-1 text-sm font-medium">The audited answer is</legend>
        <div className="grid grid-cols-2 gap-2">
          {(['RIGHT', 'WRONG'] as const).map((verdict) => (
            <label key={verdict} className="relative">
              <input
                type="radio"
                name="verdict"
                value={verdict}
                checked={draft.verdict === verdict}
                onChange={() => onChange({ ...draft, verdict })}
                className="peer sr-only"
              />
              <span
                className={cx(
                  'flex cursor-pointer items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium ring-1',
                  'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-indigo-600',
                  draft.verdict === verdict
                    ? 'bg-indigo-600 text-white ring-indigo-600'
                    : 'bg-white text-slate-800 ring-slate-300 hover:bg-slate-50',
                )}
              >
                {draft.verdict === verdict && <span aria-hidden>✓</span>}
                {VERDICTS[verdict]}
                <kbd className="font-mono text-xs font-normal" aria-hidden>
                  {pageShortcut(
                    'qualityAudit',
                    verdict === 'RIGHT' ? 'verdictRight' : 'verdictWrong',
                  )}
                </kbd>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div role="group" aria-label="Findings" className="space-y-2">
        <p className="text-sm font-medium">
          Findings{' '}
          <span className="font-normal text-slate-500">
            {draft.verdict === 'RIGHT' ? '(optional, minor ones only)' : '(what is wrong)'}
          </span>
        </p>
        <div className="flex flex-wrap gap-1.5">
          {categories.map((category, i) => (
            <button
              key={category.key}
              type="button"
              disabled={draft.findings.length >= MAX_FINDINGS}
              onClick={() => onAdd(category)}
              className="rounded-full bg-white px-2.5 py-1 text-xs text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50 disabled:text-slate-400"
            >
              <span className="sr-only">Add a finding: </span>
              <span aria-hidden className="mr-1 font-mono text-slate-500">
                {i + 1}
              </span>
              {category.label}
            </button>
          ))}
        </div>
        {draft.findings.length > 0 && (
          <ol className="space-y-2">
            {draft.findings.map((finding, i) => (
              <li
                key={i}
                className="space-y-1.5 rounded-md bg-slate-50 p-2 ring-1 ring-slate-200"
                data-finding={i}
              >
                <input type="hidden" name="findingCategory" value={finding.category} />
                <div className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 font-medium">{labelOf(finding.category)}</span>
                  <select
                    name="findingSeverity"
                    aria-label={`Severity of finding ${i + 1}, ${labelOf(finding.category)}`}
                    value={finding.severity}
                    onChange={(event) =>
                      setFinding(i, { severity: event.target.value as Severity })
                    }
                    className="rounded-md bg-white px-2 py-1 text-sm ring-1 ring-slate-300"
                  >
                    {SEVERITIES.map((s) => (
                      <option key={s} value={s}>
                        {SEVERITY_LABELS[s]}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    aria-label={`Remove finding ${i + 1}, ${labelOf(finding.category)}`}
                    onClick={() =>
                      onChange({ ...draft, findings: draft.findings.filter((_, at) => at !== i) })
                    }
                    className="rounded px-1.5 text-slate-600 hover:bg-slate-200"
                  >
                    ×
                  </button>
                </div>
                <input
                  type="text"
                  name="findingNote"
                  aria-label={`Note on finding ${i + 1}, ${labelOf(finding.category)}`}
                  placeholder={
                    categories.find((c) => c.key === finding.category)?.needsNote
                      ? 'Say what is wrong'
                      : 'Where or what (optional)'
                  }
                  maxLength={MAX_FINDING_NOTE}
                  value={finding.note}
                  onChange={(event) => setFinding(i, { note: event.target.value })}
                  className={box}
                />
              </li>
            ))}
          </ol>
        )}
        <details className="text-xs text-slate-600">
          <summary className="cursor-pointer">What the severities mean</summary>
          <ul className="mt-1 list-disc pl-5">
            {SEVERITIES.map((s) => (
              <li key={s}>
                {SEVERITY_LABELS[s]}: {SEVERITY_HINTS[s]}
              </li>
            ))}
          </ul>
        </details>
      </div>

      <label className="block text-sm font-medium">
        Note{' '}
        <span className="font-normal text-slate-500">
          (key {pageShortcut('qualityAudit', 'auditNote')})
        </span>
        <textarea
          ref={noteRef}
          name="note"
          rows={3}
          maxLength={MAX_AUDIT_NOTE}
          value={draft.note}
          onChange={(event) => onChange({ ...draft, note: event.target.value })}
          className={`mt-1 ${box}`}
        />
      </label>
    </>
  );
}

const SEVERITY_TONES = { MINOR: 'slate', MAJOR: 'amber', CRITICAL: 'rose' } as const;

/** What was recorded, to read. */
export function AuditRecordView({
  record,
  labelOf,
  by,
  at,
}: {
  record: AuditRecord;
  /** the names of the audit's categories */
  labelOf: (key: string) => string;
  by?: string;
  at?: Date | string | null;
}) {
  return (
    <div className="space-y-2 text-sm">
      <p>
        <Badge tone={record.verdict === 'RIGHT' ? 'emerald' : 'rose'}>
          {VERDICTS[record.verdict]}
        </Badge>
        {by && (
          <span className="ml-2 text-slate-600">
            {by}
            {at && `, ${formatDateTime(at)}`}
          </span>
        )}
      </p>
      {record.findings.length > 0 && (
        <ul className="space-y-1.5">
          {record.findings.map((f, i) => (
            <li key={i}>
              <span className="font-medium">{labelOf(f.category)}</span>{' '}
              <Badge tone={SEVERITY_TONES[f.severity]}>{SEVERITY_LABELS[f.severity]}</Badge>
              {f.note && <p className="break-words text-slate-600">{f.note}</p>}
            </li>
          ))}
        </ul>
      )}
      {record.note && (
        <p className="whitespace-pre-wrap break-words text-slate-600">{record.note}</p>
      )}
    </div>
  );
}
