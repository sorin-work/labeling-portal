import { normaliseTag } from './audience';

/**
 * Under what a project is listed: its client, in a manager's own words, and
 * labels of one's own. They sort the page over all projects and do nothing
 * else. The people who follow a project as its clients are `ProjectClient`.
 */
export type ProjectSorting = { clientName: string; ownLabels: string[] };

export const MAX_CLIENT_NAME = 80;
export const MAX_OWN_LABELS = 10;
export const MAX_OWN_LABEL = 40;

export type SortingErrors = { clientName?: string; ownLabels?: string };

/** Reads the form. Labels are lower case, like tags, so that "Pilot" and "pilot" are one group. */
export function parseProjectSorting(
  form: FormData,
): { ok: true; value: ProjectSorting } | { ok: false; errors: SortingErrors } {
  const text = (name: string) => String(form.get(name) ?? '').replaceAll('\u0000', '');
  const errors: SortingErrors = {};
  const clientName = text('clientName').normalize('NFC').trim().replace(/\s+/g, ' ');
  if (clientName.length > MAX_CLIENT_NAME) {
    errors.clientName = `Keep the name of the client under ${MAX_CLIENT_NAME + 1} characters`;
  }
  const ownLabels = [
    ...new Set(
      text('ownLabels')
        .split(/[,;\n]/)
        .map(normaliseTag)
        .filter((label) => label !== ''),
    ),
  ].sort((a, b) => (a < b ? -1 : 1));
  if (ownLabels.some((label) => label.length > MAX_OWN_LABEL)) {
    errors.ownLabels = `A label can be ${MAX_OWN_LABEL} characters at most`;
  } else if (ownLabels.length > MAX_OWN_LABELS) {
    errors.ownLabels = `A project can have ${MAX_OWN_LABELS} labels at most`;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { clientName, ownLabels } };
}

/**
 * The name as other projects write it: "acme" for a client that is "Acme"
 * elsewhere would be a group of its own, with half of the sums.
 */
export function knownSpelling(name: string, known: readonly string[]): string {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return known.find((other) => same(other, name)) ?? name;
}
