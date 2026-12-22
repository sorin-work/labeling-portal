/**
 * What the clients of a project see and decide: where a batch stands with
 * them, when they can accept it or send it back, what they are called and
 * what everyone else is called to them.
 *
 * Clients never learn who did the work, what anyone is paid, which tasks are
 * gold or that somebody is watched. Names become "Annotator 1" and
 * "Reviewer 1" (`clientLabel`), also inside text people wrote (`withoutNames`).
 */
import type { StoredScope } from './quality-audit';

export const MAX_CLIENT_COMMENT = 2000;
export const MAX_CLIENT_NOTE = 500;

// ---------- names ----------

/** Someone is called by what they did in the place that names them. */
export type AliasKind = 'ANNOTATOR' | 'REVIEWER';

const ALIAS_WORDS: Record<AliasKind, string> = { ANNOTATOR: 'Annotator', REVIEWER: 'Reviewer' };

export function clientLabel(kind: AliasKind, number: number): string {
  return `${ALIAS_WORDS[kind]} ${number}`;
}

/** Someone whose name may stand in a text that a client is about to read. */
export type Named = {
  name: string;
  email?: string;
  /** what the client reads in its place */
  label: string;
  /** takes part here, so that people write about them by their first name */
  close?: boolean;
};

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const normal = (text: string) => text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * A text people wrote, with the names in it replaced: full names and mail
 * addresses in any spelling of upper and lower case, and the first names of
 * those who take part in the place (only as they are written: "Mark" the
 * reviewer, not "mark the span"). `also` are the exact words of its mentions.
 * Nicknames and misspelt names stay, which is why opening a thread to clients
 * asks the manager to read it first.
 */
export function withoutNames(
  text: string,
  people: readonly Named[],
  also: ReadonlyArray<{ text: string; label: string }> = [],
): string {
  const anyCase = new Map<string, string>();
  const asWritten = new Map<string, string>();
  for (const person of people) {
    if (normal(person.name)) anyCase.set(normal(person.name), person.label);
    if (person.email) anyCase.set(normal(person.email), person.label);
    const first = person.name.normalize('NFC').trim().split(/\s+/)[0];
    if (person.close && first && !asWritten.has(first)) asWritten.set(first, person.label);
  }
  for (const mention of also) {
    if (normal(mention.text)) anyCase.set(normal(mention.text), mention.label);
  }
  const words = [...anyCase.keys(), ...[...asWritten.keys()].map(normal)]
    .sort((a, b) => b.length - a.length)
    .map((word) => escaped(word).replace(/ /g, '\\s+'));
  if (words.length === 0) return text;
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}_])(?:${words.join('|')})(?![\\p{L}\\p{N}_])`,
    'giu',
  );
  return text
    .normalize('NFC')
    .replace(pattern, (found) => anyCase.get(normal(found)) ?? asWritten.get(found) ?? found);
}

// ---------- where a batch stands ----------

export type ClientDecision = 'ACCEPTED' | 'SENT_BACK';

export type BatchStanding = {
  /** ordinary tasks; gold and qualification tasks are in no number a client gets */
  total: number;
  finished: number;
  /** the client's last decision while it stands (`Batch.clientDecision`) */
  decision: ClientDecision | null;
  /** results that changed since the batch was accepted */
  changed: number;
};

export type ClientBatchState =
  'empty' | 'working' | 'ready' | 'sent_back' | 'accepted' | 'accepted_changed';

export function clientBatchState(batch: BatchStanding): ClientBatchState {
  if (batch.decision === 'SENT_BACK') return 'sent_back';
  if (batch.decision === 'ACCEPTED') {
    return batch.changed > 0 || batch.finished < batch.total ? 'accepted_changed' : 'accepted';
  }
  if (batch.total === 0) return 'empty';
  return batch.finished === batch.total ? 'ready' : 'working';
}

type Tone = 'slate' | 'indigo' | 'emerald' | 'amber';

/** The state in a word or two, the same for the client and for the managers. */
export const CLIENT_STATE_BADGES: Record<ClientBatchState, { label: string; tone: Tone }> = {
  empty: { label: 'Nothing in it yet', tone: 'slate' },
  working: { label: 'In progress', tone: 'slate' },
  ready: { label: 'Waiting for the client', tone: 'indigo' },
  sent_back: { label: 'Sent back', tone: 'amber' },
  accepted: { label: 'Accepted', tone: 'emerald' },
  accepted_changed: { label: 'Accepted, changed since', tone: 'amber' },
};

export type DecisionRefusal =
  'stale' | 'not_finished' | 'with_reviewers' | 'already_accepted' | 'has_marks' | 'nothing_marked';

/** What a refused decision says to the client. */
export const DECISION_REFUSALS: Record<DecisionRefusal, string> = {
  stale: 'Someone decided on this batch since you opened the page. This is how it stands now.',
  not_finished: 'This batch is not finished yet, so there is nothing to decide on.',
  with_reviewers: 'This batch was sent back, and the reviewers are still working on it.',
  already_accepted: 'This batch is accepted already.',
  has_marks:
    'Some tasks of this batch are marked as wrong. Send them back, or take the marks off first.',
  nothing_marked:
    'No task is marked. Mark the ones that are wrong, or send back all tasks of the batch.',
};

/** Why the batch cannot be decided on at all, whichever way; null when it can. */
function notNow(state: ClientBatchState, batch: BatchStanding): DecisionRefusal | null {
  if (state === 'sent_back') return 'with_reviewers';
  return batch.total === 0 || batch.finished < batch.total ? 'not_finished' : null;
}

/** Accepting takes a finished batch without marks. One that changed since can be accepted again. */
export function acceptRefusal(batch: BatchStanding, marks: number): DecisionRefusal | null {
  const state = clientBatchState(batch);
  const refusal = notNow(state, batch);
  if (refusal) return refusal;
  if (state === 'accepted') return 'already_accepted';
  return marks > 0 ? 'has_marks' : null;
}

/** Sending back takes a finished batch too, an accepted one included: mistakes are found late. */
export function sendBackRefusal(
  batch: BatchStanding,
  marks: number,
  which: 'marked' | 'all',
): DecisionRefusal | null {
  const refusal = notNow(clientBatchState(batch), batch);
  if (refusal) return refusal;
  return which === 'marked' && marks === 0 ? 'nothing_marked' : null;
}

/** A short text from a form: without control characters, and no longer than allowed. */
export function parseClientText(
  raw: unknown,
  { max, required }: { max: number; required?: string },
): { ok: true; value: string } | { ok: false; error: string } {
  const value = (typeof raw === 'string' ? raw : '')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim();
  if (!value && required) return { ok: false, error: required };
  if (value.length > max) return { ok: false, error: `Keep it under ${max} characters.` };
  return { ok: true, value };
}

// ---------- who settles what was sent back ----------

export type SettleRefusal = 'own_work' | 'other_stage' | 'four_eyes';

export const SETTLE_REFUSALS: Record<SettleRefusal, string> = {
  own_work: 'You labeled this task, so someone else has to look at it.',
  other_stage: 'Tasks a client sent back go to the last review stage, and you do not work on it.',
  four_eyes: 'You decided on this task in an earlier review stage, so someone else has to look.',
};

// ---------- quality audits ----------

/**
 * Whether the result of a quality audit can be shown to clients: only of one
 * that is closed, and never one about the work of a single person, which says
 * that this person was looked into.
 */
export function shareAuditRefusal(audit: { closedAt: Date | null; scope: unknown }) {
  const scope = audit.scope as StoredScope;
  if (scope.annotatorId || scope.reviewerId) return 'about_a_person' as const;
  return audit.closedAt === null ? ('open' as const) : null;
}

/** What an audit was drawn from, without its own name, which a manager wrote for colleagues. */
export function describeSharedScope(stored: unknown): string {
  const scope = stored as StoredScope;
  const where = scope.batchId ? `the batch “${scope.batchName ?? 'one batch'}”` : 'the project';
  const when =
    scope.from && scope.to
      ? `, accepted from ${scope.from} to ${scope.to}`
      : scope.from
        ? `, accepted since ${scope.from}`
        : scope.to
          ? `, accepted up to ${scope.to}`
          : '';
  return `A random sample of the finished work in ${where}${when}`;
}
