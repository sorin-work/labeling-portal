/**
 * Who a batch is for: everyone on the project, or only certain teams, tags
 * and people. Someone who is in any of them gets its tasks. The rule itself is
 * one SQL condition in `models/audience.server.ts`; here are the words for it,
 * the form it is chosen with, and the reasons a batch cannot be finished.
 */

export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 40;
export const MAX_TEAM_NAME = 60;
/** teams and people one batch can name */
export const MAX_AUDIENCE = 200;

/** Lower case, single spaces, so "French" and " french" are one tag. */
export function normaliseTag(text: string): string {
  return text.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function sortedUnique(values: string[]): string[] {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Tags as a manager types them, separated by commas or new lines. */
export function parseTags(
  text: string,
): { ok: true; tags: string[] } | { ok: false; error: string } {
  const tags = sortedUnique(
    text
      .split(/[,;\n]/)
      .map(normaliseTag)
      .filter((tag) => tag !== ''),
  );
  const long = tags.find((tag) => tag.length > MAX_TAG_LENGTH);
  if (long) {
    return {
      ok: false,
      error: `Tags can be ${MAX_TAG_LENGTH} characters at most: “${long.slice(0, MAX_TAG_LENGTH)}…” is longer.`,
    };
  }
  if (tags.length > MAX_TAGS) {
    return { ok: false, error: `A person can have ${MAX_TAGS} tags at most.` };
  }
  return { ok: true, tags };
}

/** A team's name as it is stored: single spaces, 1 to 60 characters. */
export function parseTeamName(
  text: string,
): { ok: true; name: string } | { ok: false; error: string } {
  const name = text.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (name === '') return { ok: false, error: 'Give the team a name.' };
  if (name.length > MAX_TEAM_NAME) {
    return { ok: false, error: `A team name can be ${MAX_TEAM_NAME} characters at most.` };
  }
  return { ok: true, name };
}

/** What a form asks for: null is everyone. The ids are not checked yet. */
export type AudienceChoice = { teamIds: string[]; tags: string[]; userIds: string[] } | null;

/**
 * Reads the fields of `AudienceFields`. A form without them, such as an
 * import made before they existed, means everyone. "Only" with nothing ticked
 * is refused: it would be a batch for nobody.
 */
export function readAudience(form: {
  get(name: string): unknown;
  getAll(name: string): unknown[];
}): { ok: true; choice: AudienceChoice } | { ok: false; error: string } {
  const audience = form.get('audience');
  if (audience === null || audience === 'everyone') return { ok: true, choice: null };
  if (audience !== 'chosen') return { ok: false, error: 'Say who the batch is for.' };
  const texts = (name: string) => sortedUnique(form.getAll(name).map(String).filter(Boolean));
  return checkChoice({
    teamIds: texts('audienceTeam'),
    tags: texts('audienceTag'),
    userIds: texts('audiencePerson'),
  });
}

export function checkChoice(choice: {
  teamIds: string[];
  tags: string[];
  userIds: string[];
}): { ok: true; choice: AudienceChoice } | { ok: false; error: string } {
  const tags = sortedUnique(choice.tags.map(normaliseTag).filter(Boolean));
  const { teamIds, userIds } = choice;
  if (teamIds.length + tags.length + userIds.length === 0) {
    return { ok: false, error: 'Choose at least one team, tag or person, or everyone.' };
  }
  if (
    teamIds.length > MAX_AUDIENCE ||
    userIds.length > MAX_AUDIENCE ||
    tags.length > MAX_AUDIENCE ||
    tags.some((tag) => tag.length > MAX_TAG_LENGTH)
  ) {
    return { ok: false, error: 'That is too much to choose for one batch. Use a team or a tag.' };
  }
  return { ok: true, choice: { teamIds, tags, userIds } };
}

/** Who a batch is for, by name; null is everyone. The audit trail keeps this. */
export type AudienceNames = { teams: string[]; tags: string[]; people: string[] } | null;

/** `a, b and c`; from the `max`-th on, only how many more. */
export function joinNames(names: string[], max = 6): string {
  const shown = names.length > max ? names.slice(0, max - 1) : names;
  const parts =
    names.length > shown.length ? [...shown, `${names.length - shown.length} more`] : shown;
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** The audience as a phrase after "for": `the team “Nurses”, the tag “french” and Ana`. */
export function describeAudience(audience: AudienceNames, max = 6): string {
  if (audience === null) return 'everyone';
  const parts = [
    ...audience.teams.map((name) => `the team “${name}”`),
    ...audience.tags.map((tag) => `the tag “${tag}”`),
    ...audience.people,
  ];
  return parts.length === 0 ? 'nobody' : joinNames(parts, max);
}

/** The audience as it is kept in the audit trail, read back with care. */
export function readAudienceNames(value: unknown): AudienceNames {
  if (typeof value !== 'object' || value === null) return null;
  const list = (key: string) => {
    const names = (value as Record<string, unknown>)[key];
    return Array.isArray(names) ? names.map(String) : [];
  };
  return { teams: list('teams'), tags: list('tags'), people: list('people') };
}

/** The numbers behind whether the people a batch is for can finish it. */
export type Coverage = {
  everyone: boolean;
  /** who can label in the organisation and is in the audience */
  inAudience: number;
  /** those of them who may work on the project */
  onProject: number;
  /** those of them who have passed the qualification test, where there is one */
  able: number;
  /** answers per task */
  overlap: number;
  /** open ordinary tasks, and how many of them can never get all their answers */
  open: number;
  stuck: number;
};

const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * Why a batch cannot be finished by the people it is for, in a sentence or
 * two, or null when it can. A person gives a task one answer at most, so a
 * task needs as many people as answers.
 */
export function coverageProblem(c: Coverage): string | null {
  if (c.open === 0 || c.stuck === 0) return null;
  const open = count(c.open, 'open task');
  if (c.able === 0) return `Nobody can work on it: ${open}. ${whyNobody(c)}`;
  const tasks = c.stuck === c.open ? open : `${c.stuck.toLocaleString('en-US')} of ${open}`;
  const waits = `${tasks} can never be finished.`;
  if (c.able < c.overlap) {
    return `${waits} A task needs answers from ${count(c.overlap, 'different person', 'different people')}, and only ${count(c.able, 'person', 'people')} can get this batch.`;
  }
  return `${waits} Too few of the ${count(c.able, 'person', 'people')} who can get this batch are left who have not done or skipped ${c.stuck === 1 ? 'it' : 'them'} already.`;
}

function whyNobody(c: Coverage): string {
  if (c.onProject > 0) {
    if (c.everyone) return 'Nobody on this project has passed the qualification test.';
    return c.onProject === 1
      ? 'The one person it is for has not passed the qualification test.'
      : `None of the ${c.onProject} people it is for has passed the qualification test.`;
  }
  if (c.everyone) return 'There is no annotator on this project.';
  if (c.inAudience === 0) return 'Nobody who labels is among those it is for.';
  return c.inAudience === 1
    ? 'The one person it is for is not on this project.'
    : `None of the ${c.inAudience} people it is for is on this project.`;
}
