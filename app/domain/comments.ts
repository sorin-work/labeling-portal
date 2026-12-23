/**
 * Comments on tasks: who may see a thread, what a thread points at, and how
 * the text of a comment is read.
 *
 * `threadScope` is the one rule for who sees what. Every query and every
 * action of `models/comments.server.ts` asks it: the lists, the counts, the
 * names offered after "@", and who is told about a comment. A thread on
 * someone's work gives away what they answered, so an annotator only ever
 * sees the threads on their own claims and submissions. A thread that is
 * about no one's work in particular is for reviewers and managers. Clients are
 * a third group of readers: they see a thread once a manager has opened it to
 * them and not before (`ThreadPlace.toClients`).
 */
import type { Answer, BboxAnswer, Box, NerAnswer, Span } from './answers';
import { turnName, turnsOf, type Role } from './conversation';
import { iou, round } from './geometry';
import { withoutImportId } from './import';
import { SHOWN_KEY, shownResponses } from './ranking';
import type { TaskSchema } from './task-schema';

export const MAX_COMMENT_LENGTH = 2000;
/** How long the author of a comment can still change it. */
export const COMMENT_EDIT_MINUTES = 10;
/** Past this a thread takes no more comments and the next question is a new one. */
export const MAX_COMMENTS_PER_THREAD = 200;
/** Open threads one submission, or one task's reviewers-only side, can have. */
export const MAX_OPEN_THREADS = 20;
/** Comments and edits one person can send in `COMMENT_WINDOW_MINUTES`. */
export const COMMENTS_PER_WINDOW = 30;
export const COMMENT_WINDOW_MINUTES = 10;
/** How often an open page asks for new comments while a thread waits for an answer. */
export const COMMENT_REFRESH_SECONDS = 30;

// ---------- who sees a thread ----------

/** A member of an organisation, as far as threads go. What the role may do comes from `can`. */
export type Viewer = {
  userId: string;
  orgId: string;
  /** may manage projects: sees every project of the organisation */
  manages: boolean;
  /** may review */
  reviews: boolean;
  /** is a member of the project the thread is in */
  onProject: boolean;
  /** is a client of the project the thread is in; nothing above is true for one */
  client?: boolean;
};

export type ThreadProject = { orgId: string; status: string };

/**
 * `ownerId` is whose claim or submission the thread is on; null: the task
 * itself. `toClients` is whether a manager opened it to clients; left out, it
 * is closed to them.
 */
export type ThreadPlace = { ownerId: string | null; toClients?: boolean };

export type ThreadScope = 'all' | 'own' | 'opened' | 'none';

/**
 * Which threads of a project someone may see: all of them, those on their own
 * work, those opened to clients, or none. Managers see every project of their organisation; everyone
 * else only projects they are on, while those are active or paused, which is
 * the rule for the project's pages. Having written in a thread does not count
 * for more: a reviewer who became an annotator no longer sees the threads on
 * other people's work.
 */
export function threadScope(viewer: Viewer, project: ThreadProject): ThreadScope {
  if (viewer.orgId !== project.orgId) return 'none';
  if (viewer.manages) return 'all';
  if (!viewer.onProject && !viewer.client) return 'none';
  if (project.status !== 'ACTIVE' && project.status !== 'PAUSED') return 'none';
  if (viewer.client) return 'opened';
  return viewer.reviews ? 'all' : 'own';
}

export function maySeeThread(viewer: Viewer, project: ThreadProject, thread: ThreadPlace): boolean {
  switch (threadScope(viewer, project)) {
    case 'all':
      return true;
    case 'own':
      return thread.ownerId === viewer.userId;
    case 'opened':
      return thread.toClients === true;
    case 'none':
      return false;
  }
}

/**
 * Whether the viewer may be told that the task is gold. Not on their own
 * work, whatever their role: an admin who labels is an annotator there, and
 * the work page does not tell them either.
 */
export function maySeeGold(viewer: Viewer, project: ThreadProject, thread: ThreadPlace): boolean {
  return threadScope(viewer, project) === 'all' && thread.ownerId !== viewer.userId;
}

/**
 * Reviewers and managers settle any thread. An annotator settles what they
 * asked themselves, not a remark a reviewer made to them; anyone who sees a
 * resolved thread can open it again, which a reply does too.
 */
export function mayResolve(
  viewer: Viewer,
  project: ThreadProject,
  thread: ThreadPlace & { openedById: string },
): boolean {
  if (!maySeeThread(viewer, project, thread)) return false;
  return threadScope(viewer, project) === 'all' || thread.openedById === viewer.userId;
}

export type EditRefusal = 'not_author' | 'removed' | 'too_late';

export function editUntil(createdAt: Date): Date {
  return new Date(createdAt.getTime() + COMMENT_EDIT_MINUTES * 60_000);
}

/** Why someone cannot change a comment, or null when they can. */
export function editRefusal(
  comment: { authorId: string; createdAt: Date; removedAt: Date | null },
  userId: string,
  now: Date,
): EditRefusal | null {
  if (comment.authorId !== userId) return 'not_author';
  if (comment.removedAt) return 'removed';
  return now < editUntil(comment.createdAt) ? null : 'too_late';
}

// ---------- the text of a comment ----------

// control characters (PostgreSQL refuses a NUL) and the marks that turn the
// reading direction around, which can make a text or a link read as another
// eslint-disable-next-line no-control-regex
const UNWANTED = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

export function parseCommentBody(
  raw: unknown,
): { ok: true; body: string } | { ok: false; error: string } {
  const body = (typeof raw === 'string' ? raw : '')
    .replace(/\r\n?/g, '\n')
    .replace(UNWANTED, '')
    .normalize('NFC')
    .trim();
  if (!body) return { ok: false, error: 'Write something first.' };
  if (body.length > MAX_COMMENT_LENGTH) {
    return { ok: false, error: `Keep a comment under ${MAX_COMMENT_LENGTH} characters.` };
  }
  return { ok: true, body };
}

/** The key a page gives each comment it posts, so that posting it twice makes one. */
export function isCommentKey(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(raw);
}

export type CommentPart = { kind: 'text' | 'link' | 'mention' | 'unknown'; text: string };

const LINK = /https?:\/\/[^\s<>"'`]+/gi;

const unopened = (text: string, open: string, close: string) =>
  text.split(close).length > text.split(open).length;

/** A web address without the punctuation of the sentence it stands in. */
function trimLink(url: string): string {
  let end = url.length;
  while (end > 0) {
    const last = url[end - 1];
    if ('.,;:!?*_'.includes(last)) end -= 1;
    // a closing bracket belongs to the address only when it was opened in it
    else if (last === ')' && unopened(url.slice(0, end), '(', ')')) end -= 1;
    else if (last === ']' && unopened(url.slice(0, end), '[', ']')) end -= 1;
    else break;
  }
  return url.slice(0, end);
}

function isWebAddress(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return (protocol === 'http:' || protocol === 'https:') && hostname !== '';
  } catch {
    return false;
  }
}

const wordChar = (ch: string | undefined) => ch !== undefined && /[\p{L}\p{N}_]/u.test(ch);

/** The longest of `names` that stands at the start of `text` as a whole word. */
function nameAt(text: string, names: readonly string[]): string | null {
  let best: string | null = null;
  for (const name of names) {
    if (!name || (best !== null && name.length <= best.length)) continue;
    const found = text.slice(0, name.length);
    if (found.toLowerCase() === name.toLowerCase() && !wordChar(text[name.length])) best = found;
  }
  return best;
}

function mentionParts(text: string, names: readonly string[]): CommentPart[] {
  const parts: CommentPart[] = [];
  let from = 0;
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    // an address like ann@example.com, or a package name, is not a mention
    const before = text[at - 1];
    if (at > 0 && (wordChar(before) || '@./-+'.includes(before))) continue;
    const rest = text.slice(at + 1);
    const name = nameAt(rest, names);
    const word = name ?? /^\p{L}[\p{L}\p{N}_'’-]*/u.exec(rest)?.[0];
    if (!word) continue;
    if (at > from) parts.push({ kind: 'text', text: text.slice(from, at) });
    parts.push({ kind: name ? 'mention' : 'unknown', text: `@${word}` });
    from = at + 1 + word.length;
    at = from - 1;
  }
  if (from < text.length) parts.push({ kind: 'text', text: text.slice(from) });
  return parts;
}

/**
 * A comment as pieces of plain text: words, web addresses (http and https,
 * nothing else) and the names after an "@". The page renders each piece as
 * text, never as HTML. An "@word" that is none of `names` is 'unknown'.
 */
export function commentParts(body: string, names: readonly string[]): CommentPart[] {
  const parts: CommentPart[] = [];
  let from = 0;
  for (const match of body.matchAll(LINK)) {
    const url = trimLink(match[0]);
    if (!isWebAddress(url)) continue;
    parts.push(...mentionParts(body.slice(from, match.index), names));
    parts.push({ kind: 'link', text: url });
    from = match.index + url.length;
  }
  parts.push(...mentionParts(body.slice(from), names));
  return parts;
}

export type Person = { id: string; name: string };
/** Someone a comment names: who, and how the comment writes them. */
export type Mention = { id: string; text: string };

const firstName = (name: string) => name.split(/\s+/)[0] ?? '';

/**
 * Who a comment names, out of the people who may see its thread. A first name
 * is enough when only one of them has it. Two people with the same name are
 * both meant. `unknown` are the words after an "@" that are none of them: a
 * typo, or someone who may not see the thread, and the two are not told apart
 * here, so that an "@" cannot be used to find out who else is on a project.
 */
export function findMentions(
  body: string,
  people: readonly Person[],
): { mentions: Mention[]; unknown: string[] } {
  const byName = new Map<string, Person[]>();
  const add = (name: string, person: Person) => {
    const key = name.toLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), person]);
  };
  for (const person of people) add(person.name, person);
  for (const person of people) {
    const first = firstName(person.name);
    const same = people.filter((p) => firstName(p.name).toLowerCase() === first.toLowerCase());
    if (same.length === 1 && !byName.has(first.toLowerCase())) add(first, person);
  }
  const mentions = new Map<string, Mention>();
  const unknown = new Set<string>();
  for (const part of commentParts(body, [...byName.keys()])) {
    const text = part.text.slice(1);
    if (part.kind === 'unknown') unknown.add(text);
    if (part.kind !== 'mention') continue;
    for (const person of byName.get(text.toLowerCase()) ?? []) {
      if (!mentions.has(person.id)) mentions.set(person.id, { id: person.id, text });
    }
  }
  return { mentions: [...mentions.values()], unknown: [...unknown] };
}

/** The stored mentions of a comment, whatever the column holds. */
export function readMentions(value: unknown): Mention[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (m): m is Mention =>
      typeof m === 'object' && m !== null && typeof m.id === 'string' && typeof m.text === 'string',
  );
}

/**
 * The "@" the cursor is in, while someone types a name: where it starts and
 * what is typed of it so far. Null when the cursor is not in one.
 */
export function mentionQuery(
  text: string,
  cursor: number,
): { start: number; query: string } | null {
  const match = /(^|[^\p{L}\p{N}_@./+-])@([\p{L}\p{N}_'’-]*(?: [\p{L}\p{N}_'’-]*)?)$/u.exec(
    text.slice(0, cursor),
  );
  if (!match) return null;
  return { start: cursor - match[2].length - 1, query: match[2] };
}

/** The names that fit what is typed: any word of the name may start with it. */
export function matchNames<P extends { name: string }>(
  people: readonly P[],
  query: string,
  max = 6,
): P[] {
  const wanted = query.toLowerCase();
  return people
    .filter((p) => {
      const name = p.name.toLowerCase();
      // a name that is typed in full needs no more help
      return name !== wanted && (name.startsWith(wanted) || name.includes(` ${wanted}`));
    })
    .slice(0, max);
}

// ---------- what a thread points at ----------

/**
 * Kept with its words: the start of the field, the text of the span, the
 * label of the box, the start of the turn. So it still reads when the answer has changed since.
 */
export type Anchor =
  | { on: 'task' }
  | { on: 'field'; field: string; quote: string }
  | { on: 'span'; field: string; start: number; end: number; label: string; quote: string }
  | { on: 'box'; x: number; y: number; w: number; h: number; label: string }
  | { on: 'turn'; turn: number; role: Role; quote: string };

const QUOTE_LENGTH = 160;

/** Cut to a length without leaving half of an emoji at the end. */
export function cut(text: string, max = QUOTE_LENGTH): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line.length <= max) return line;
  return `${line.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '')}…`;
}

function fieldText(data: Record<string, unknown>, field: string): string {
  const value = data[field];
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

const whole = (value: unknown): value is number => Number.isInteger(value);
const number = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e6;

/**
 * Reads what a page says a new thread points at. The quoted text is taken
 * from the row, not from the page. The id column of the import does not exist
 * here for anyone: only some tasks have one, and a gold copy does not.
 */
export function parseAnchor(
  schema: TaskSchema,
  rowData: Record<string, unknown>,
  raw: unknown,
): { ok: true; anchor: Anchor } | { ok: false; error: string } {
  const bad = { ok: false as const, error: 'That part of the task does not exist.' };
  let input: Record<string, unknown>;
  try {
    const value: unknown = typeof raw === 'string' && raw !== '' ? JSON.parse(raw) : { on: 'task' };
    if (typeof value !== 'object' || value === null) return bad;
    input = value as Record<string, unknown>;
  } catch {
    return bad;
  }
  const data = withoutImportId(rowData);
  switch (input.on) {
    case 'task':
      return { ok: true, anchor: { on: 'task' } };
    case 'field': {
      const { field } = input;
      if (typeof field !== 'string' || !Object.hasOwn(data, field)) return bad;
      return { ok: true, anchor: { on: 'field', field, quote: cut(fieldText(data, field)) } };
    }
    case 'span': {
      if (schema.kind !== 'ner') return bad;
      const { start, end, label } = input;
      const text = fieldText(data, schema.textField);
      if (!whole(start) || !whole(end) || start < 0 || start >= end || end > text.length)
        return bad;
      const entity = schema.entities.find((e) => e.name === label);
      if (!entity) return bad;
      return {
        ok: true,
        anchor: {
          on: 'span',
          field: schema.textField,
          start,
          end,
          label: entity.name,
          quote: cut(text.slice(start, end)),
        },
      };
    }
    case 'box': {
      if (schema.kind !== 'bbox') return bad;
      const { x, y, w, h } = input;
      const label = schema.labels.find((l) => l === input.label);
      if (!label || !number(x) || !number(y) || !number(w) || !number(h)) return bad;
      if (w === 0 || h === 0) return bad;
      return {
        ok: true,
        anchor: { on: 'box', x: round(x), y: round(y), w: round(w), h: round(h), label },
      };
    }
    case 'turn': {
      if (schema.kind !== 'conversation') return bad;
      const read = turnsOf(schema, data);
      const turn = read.ok && whole(input.turn) ? read.turns[input.turn - 1] : undefined;
      if (!turn) return bad;
      return {
        ok: true,
        anchor: {
          on: 'turn',
          turn: input.turn as number,
          role: turn.role,
          quote: cut(turn.text),
        },
      };
    }
    default:
      return bad;
  }
}

/** The stored anchor of a thread. Anything this does not know points at the whole task. */
export function readAnchor(value: unknown): Anchor {
  const anchor = value as Anchor | null;
  return anchor &&
    typeof anchor === 'object' &&
    ['field', 'span', 'box', 'turn'].includes(anchor.on)
    ? anchor
    : { on: 'task' };
}

const boxText = (box: Pick<Box, 'x' | 'y' | 'w' | 'h' | 'label'>) =>
  `${box.label} box at ${Math.round(box.x)}, ${Math.round(box.y)} (${Math.round(box.w)} × ${Math.round(box.h)})`;

/**
 * What a thread points at, in words. An annotator ranks responses without the
 * names of their columns (`blind`), and what is quoted says which one it is.
 */
export function describeAnchor(anchor: Anchor, blind: readonly string[] = []): string {
  switch (anchor.on) {
    case 'task':
      return 'The whole task';
    case 'field': {
      const name = blind.includes(anchor.field) ? 'A response' : anchor.field;
      return anchor.quote ? `${name}: “${anchor.quote}”` : `${name} (empty)`;
    }
    case 'span':
      return `${anchor.label} “${anchor.quote}”`;
    case 'box':
      return boxText(anchor);
    case 'turn': {
      const place = `Turn ${anchor.turn}, ${anchor.role}`;
      return anchor.quote ? `${place}: “${anchor.quote}”` : `${place} (empty)`;
    }
  }
}

/** Boxes that overlap this much are the same object, moved or resized. */
const SAME_BOX_IOU = 0.5;

/**
 * What to say when the answer no longer has what a thread points at the way
 * it was: a sentence, or null when it is still there. `answer` is the answer
 * as it is now, null when there is none to compare with. Fields and turns are
 * parts of the task, which no answer changes.
 */
export function anchorChange(
  anchor: Anchor,
  rowData: Record<string, unknown>,
  answer: Answer | null,
): string | null {
  if (!answer) return null;
  if (anchor.on === 'span') {
    const spans = (answer as Partial<NerAnswer>).spans;
    if (!Array.isArray(spans)) return null;
    const same = spans.find((s) => s.start === anchor.start && s.end === anchor.end);
    if (same?.label === anchor.label) return null;
    const now: Span | undefined =
      same ?? spans.find((s) => s.start < anchor.end && s.end > anchor.start);
    if (!now) return 'The answer has changed since: this is not marked any more.';
    const text = cut(fieldText(rowData, anchor.field).slice(now.start, now.end));
    return `The answer has changed since: this is now ${now.label} “${text}”.`;
  }
  if (anchor.on === 'box') {
    const boxes = (answer as Partial<BboxAnswer>).boxes;
    if (!Array.isArray(boxes)) return null;
    let best: Box | null = null;
    let score = 0;
    for (const box of boxes) {
      const same = ['x', 'y', 'w', 'h'].every(
        (k) => round(box[k as 'x']) === round(anchor[k as 'x']),
      );
      if (same && box.label === anchor.label) return null;
      const overlap = iou(box, anchor);
      if (overlap >= SAME_BOX_IOU && overlap > score) [best, score] = [box, overlap];
    }
    return best
      ? `The answer has changed since: this is now a ${boxText(best)}.`
      : 'The answer has changed since: this box is not there any more.';
  }
  return null;
}

export type AnchorChoice = { value: string; label: string };

/** What a new thread can point at: the task, its fields, and its turns or what the answer marks. */
export function anchorChoices(
  schema: TaskSchema,
  rowData: Record<string, unknown>,
  answer: Answer | null,
): { fields: AnchorChoice[]; marks: AnchorChoice[] } {
  const data = withoutImportId(rowData);
  const fields = Object.keys(data).map((field) => ({
    value: JSON.stringify({ on: 'field', field }),
    label: field,
  }));
  if (schema.kind === 'ner') {
    const text = fieldText(data, schema.textField);
    return {
      fields,
      marks: ((answer as NerAnswer | null)?.spans ?? []).map(({ start, end, label }) => ({
        value: JSON.stringify({ on: 'span', start, end, label }),
        label: `${label} “${cut(text.slice(start, end), 40)}”`,
      })),
    };
  }
  if (schema.kind === 'bbox') {
    return {
      fields,
      marks: ((answer as BboxAnswer | null)?.boxes ?? []).map(({ x, y, w, h, label }) => ({
        value: JSON.stringify({ on: 'box', x, y, w, h, label }),
        label: boxText({ x, y, w, h, label }),
      })),
    };
  }
  if (schema.kind === 'conversation') {
    const read = turnsOf(schema, data);
    if (!read.ok) return { fields, marks: [] };
    return {
      // turn by turn, not as one field
      fields: fields.filter((f) => f.label !== schema.turnsField),
      marks: read.turns.map((turn, i) => ({
        value: JSON.stringify({ on: 'turn', turn: i + 1 }),
        label: `${turnName(turn, i + 1)}: “${cut(turn.text, 40)}”`,
      })),
    };
  }
  if (schema.kind === 'ranking') {
    const names = new Map(shownResponses(schema, data, null).map((r) => [r.field, r.name]));
    return {
      fields: fields
        .filter(({ label }) => label !== SHOWN_KEY)
        .map(({ value, label }) => ({ value, label: names.get(label) ?? label })),
      marks: [],
    };
  }
  return { fields, marks: [] };
}

/** The columns whose names an annotator of the project does not get to see. */
export function blindFields(schema: TaskSchema): readonly string[] {
  return schema.kind === 'ranking' ? schema.responseFields : [];
}

/** Spans and boxes are part of the answer they were picked from; the rest is part of the task. */
export function isOfAnswer(choice: string): boolean {
  if (choice === '') return false;
  const { on } = JSON.parse(choice) as { on: Anchor['on'] };
  switch (on) {
    case 'span':
    case 'box':
      return true;
    case 'task':
    case 'field':
    case 'turn':
      return false;
  }
}

/** What the marks of `anchorChoices` are called as a group. */
export function marksName(schema: TaskSchema): string {
  switch (schema.kind) {
    case 'bbox':
      return 'Boxes';
    case 'conversation':
      return 'Turns';
    case 'ner':
      return 'Marked text';
    // these kinds mark nothing, so no group is shown
    case 'text_classification':
    case 'image_classification':
    case 'pairwise':
    case 'form':
    case 'ranking':
      return 'Parts';
  }
}
