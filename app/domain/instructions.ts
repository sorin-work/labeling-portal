/**
 * Versions of a project's instructions: who still has to confirm one, and
 * which one a piece of work was made under.
 */

/** The longest line on what changed. */
export const MAX_CHANGE_NOTE = 200;

/** What a manager says about a new version when they save it. */
export type InstructionChange = { note: string; mustConfirm: boolean };

/** A save that says nothing about the change, and asks nobody to confirm it. */
export const PLAIN_CHANGE: InstructionChange = { note: '', mustConfirm: false };

/** Reads `instructionsNote` and `instructionsConfirm` of the settings form. */
export function parseInstructionChange(form: FormData): InstructionChange {
  const note = String(form.get('instructionsNote') ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    note: [...note].slice(0, MAX_CHANGE_NOTE).join(''),
    mustConfirm: form.get('instructionsConfirm') === 'on',
  };
}

/** Where one person stands with the instructions of one project, in version numbers. */
export type Standing = {
  /** the newest version; null for a project without any */
  current: number | null;
  /** the newest version that annotators have to confirm */
  required: number | null;
  /** the newest version this person has confirmed */
  confirmed: number | null;
};

/**
 * Whether the person gets no new task before they have read the change. A
 * later version counts as well: whoever has read that has read what the
 * manager asked about. So a typo fixed after a big change does not lift the
 * wait, and does not start a second one.
 */
export function mustReadFirst({ required, confirmed }: Standing): boolean {
  return required !== null && (confirmed ?? 0) < required;
}

/** The two marks an assignment carries (`instructionsAtClaim`, `instructionsAtHandIn`). */
export type VersionMarks = {
  atClaim: number | null;
  atHandIn: number | null;
  /** it was handed in again after a send-back or a take-back */
  revised: boolean;
};

/**
 * The version a submission was made under, as one number: the last one its
 * annotator is known to have had on the page. The text may change while they
 * hold a claim, and nothing tells an open page, so for a first submission that
 * is the version of the claim. The page of a revision says what is new when
 * it is opened, so once it was handed in again it is the version at that
 * moment. Null for work from before versions were kept.
 */
export function madeUnder({ atClaim, atHandIn, revised }: VersionMarks): number | null {
  if (atHandIn === null) return null;
  return revised ? atHandIn : (atClaim ?? atHandIn);
}

/**
 * What a reviewer is told about a submission, or null when it was made under
 * the current instructions or nobody knows under which.
 */
export function describeOlderWork(marks: VersionMarks, current: number | null): string | null {
  const version = madeUnder(marks);
  if (version === null || current === null || version >= current) return null;
  const now = `The instructions are at version ${current} now.`;
  if (marks.atHandIn === version) return `Made under version ${version}. ${now}`;
  // the text changed between the claim and the hand-in
  return marks.atHandIn === current
    ? `Claimed under version ${version}. Version ${current} came before it was handed in, so the annotator may not have seen it.`
    : `Claimed under version ${version} and handed in under version ${marks.atHandIn}, which the annotator may not have seen. ${now}`;
}

/**
 * Whether there are instructions this person has not seen, for the notice on
 * the labeling pages. `known` is the version their last work was made under;
 * confirming a version counts too, so nobody is told again about what they
 * have confirmed. Work from before versions were kept goes by the dates.
 */
export function hasNews(
  standing: Standing,
  known: number | null,
  dates: { changedAt: Date | null; handedInAt: Date | null },
): boolean {
  const seen = Math.max(known ?? 0, standing.confirmed ?? 0);
  if (standing.current !== null && seen > 0) return standing.current > seen;
  return Boolean(dates.changedAt && dates.handedInAt && dates.changedAt > dates.handedInAt);
}

/**
 * The two versions an address asks to compare (`from`, `to`), the older one
 * first, or null when it asks for none or for one that does not exist.
 */
export function readComparison(
  search: URLSearchParams,
  newest: number | null,
): { from: number; to: number } | null {
  const read = (name: string) => {
    const raw = search.get(name) ?? '';
    const n = /^\d{1,9}$/.test(raw) ? Number(raw) : 0;
    return n >= 1 && newest !== null && n <= newest ? n : null;
  };
  const from = read('from');
  const to = read('to');
  if (from === null || to === null) return null;
  return from <= to ? { from, to } : { from: to, to: from };
}

/** Where a member stands, for the members page. */
export function describeConfirmation({ current, confirmed }: Standing): string {
  if (current === null) return '';
  if (confirmed === null) return `Has not confirmed version ${current}`;
  return confirmed >= current
    ? `Confirmed version ${current}`
    : `Confirmed version ${confirmed}, not ${current}`;
}
