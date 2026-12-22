/**
 * The review stages of a project: an ordered list of one to three reviews a
 * submission goes through after it is handed in. Work is accepted, and with
 * that payable, when it leaves the last one. Adjudication is no stage: it is
 * about a task whose accepted answers disagree.
 *
 * A project without stages (`Project.reviewStages` empty) has the one review
 * every project had before: anyone who can review the project may do it.
 *
 * `reviewStatus` keeps its meaning. A submission is `PENDING` from the moment
 * it is handed in until it leaves the last stage or goes back to its
 * annotator, and `Assignment.reviewStage` says where it is in between. So
 * whatever asks "is this accepted", "is it payable" or "does it wait" gets
 * the right answer without knowing about stages.
 */
import { z } from 'zod';

export const MAX_REVIEW_STAGES = 3;
export const MAX_STAGE_NAME = 40;

/** Who may work on a stage. A group of people can become one more kind. */
export type StageWho =
  /** everyone who can review the project */
  | { kind: 'reviewers' }
  /** admins and project managers */
  | { kind: 'managers' }
  | { kind: 'people'; userIds: string[] };

/** Where "send back" leads from a stage. */
export type SendBackTo = 'annotator' | 'previous';

export type ReviewStage = {
  /** stays with the stage for good, and is never used for another one */
  key: string;
  name: string;
  who: StageWho;
  /**
   * the share of the work that reaches the stage it looks at, 1 to 100. The
   * first stage has none of its own: "Share to review" of the project is its
   * share, with the rules for new and flagged annotators.
   */
  share: number;
  sendBack: SendBackTo;
};

const whoSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('reviewers') }),
  z.object({ kind: z.literal('managers') }),
  z.object({ kind: z.literal('people'), userIds: z.array(z.string()).min(1) }),
]);

const stagesSchema = z
  .array(
    z.object({
      key: z.string().min(1),
      name: z.string().min(1).max(MAX_STAGE_NAME),
      who: whoSchema,
      share: z.number().int().min(1).max(100),
      sendBack: z.enum(['annotator', 'previous']),
    }),
  )
  .min(1)
  .max(MAX_REVIEW_STAGES);

/** The stored stages, or null for a project that has none. */
export function readStages(stored: unknown): ReviewStage[] | null {
  if (stored === null || stored === undefined) return null;
  return stagesSchema.parse(stored);
}

/**
 * Stages that come from outside the app, in a template: as strict as the
 * settings form (`parseStagesForm`), and without people, whom a template
 * never names.
 */
export function readStageList(
  value: unknown,
): { ok: true; value: ReviewStage[] } | { ok: false; error: string } {
  const wrong = (error: string) => ({ ok: false as const, error });
  const parsed = stagesSchema.safeParse(value);
  if (!parsed.success) {
    const { path, message } = parsed.error.issues[0];
    const where = path.map((p) => (typeof p === 'number' ? p + 1 : String(p))).join('.');
    return wrong(where ? `${where}: ${message}` : message);
  }
  const stages = parsed.data;
  for (const [i, stage] of stages.entries()) {
    const earlier = stages.slice(0, i);
    if (!/^[a-z0-9-]{1,60}$/i.test(stage.key)) return wrong(`${i + 1}.key: cannot be used`);
    if (earlier.some((s) => s.key === stage.key)) return wrong(`${i + 1}.key: is used twice`);
    if (stage.name.trim() !== stage.name) return wrong(`${i + 1}.name: has spaces around it`);
    if (earlier.some((s) => s.name.toLowerCase() === stage.name.toLowerCase())) {
      return wrong(`${i + 1}.name: another stage has this name`);
    }
    if (stage.who.kind === 'people') return wrong(`${i + 1}.who: a template cannot name people`);
  }
  // its share is the project's "Share to review", and nothing comes before it
  if (stages[0].share !== 100) return wrong('1.share: the first stage always has 100');
  if (stages[0].sendBack !== 'annotator') return wrong('1.sendBack: nothing comes before it');
  return { ok: true, value: stages };
}

/** Someone who can review the project. */
export type StagePerson = { userId: string; role: string };

const MANAGERS = ['ADMIN', 'PROJECT_MANAGER'];

/**
 * Who works here: the one place that says whether a person may work on a
 * stage. It is asked about people who can review the project in the first
 * place (`requireProject`), so it only ever narrows that.
 */
export function worksOn(stage: Pick<ReviewStage, 'who'>, person: StagePerson): boolean {
  const { who } = stage;
  switch (who.kind) {
    case 'reviewers':
      return true;
    case 'managers':
      return MANAGERS.includes(person.role);
    case 'people':
      return who.userIds.includes(person.userId);
  }
}

/** The stage a submission is in. One without a stage of its own is in the first. */
export function stageAt(stages: ReviewStage[], key: string | null): ReviewStage {
  return stages.find((s) => s.key === key) ?? stages[0];
}

/** What someone did on a submission, as far as the four-eyes rule goes. */
export type StageHand = {
  /** the reviewer who decided, or who settled a dispute on the decision */
  userId: string;
  /** the stage of the decision; empty for one from before the project had stages */
  stage: string | null;
};

/**
 * Four eyes: whether the person had a hand in this submission in another
 * stage than the one it is in. Someone who decided on it in this stage may do
 * so again, when it comes back. A decision from before the project had stages
 * was the first review.
 */
export function decidedElsewhere(
  stages: ReviewStage[],
  at: ReviewStage,
  hands: readonly StageHand[],
  userId: string,
): boolean {
  return hands.some((h) => h.userId === userId && (h.stage ?? stages[0].key) !== at.key);
}

/**
 * The stage that looks at the work next, after `from`, or null when it leaves
 * the last one. Each stage draws its share of what reaches it, and what it
 * does not draw goes on to the one after. A stage that has decided on this
 * submission before sees it again without a draw, so sending work back is
 * never a way around the stage that sent it.
 */
export function nextStage(
  stages: ReviewStage[],
  from: ReviewStage,
  decidedBefore: ReadonlySet<string>,
  random: () => number,
): ReviewStage | null {
  for (const stage of stages.slice(stages.indexOf(from) + 1)) {
    if (stage.share >= 100 || decidedBefore.has(stage.key)) return stage;
    if (random() * 100 < stage.share) return stage;
  }
  return null;
}

/** Where a send-back from this stage leads: a stage, or null for the annotator. */
export function sendBackTarget(stages: ReviewStage[], from: ReviewStage): ReviewStage | null {
  if (from.sendBack === 'annotator') return null;
  return stages[stages.indexOf(from) - 1] ?? null;
}

// ---------- changing the stages ----------

/**
 * Where work of a stage is after the stages changed. A stage that is still
 * there keeps its work. Work of one that is gone goes on to the next stage
 * after it that is left, and to the last stage when there is none: taking a
 * stage out never accepts work, since that would pay it unseen. Null when no
 * stages are left: it waits for the one review of a project without stages.
 */
export function stageAfterChange(
  before: ReviewStage[] | null,
  after: ReviewStage[] | null,
  key: string | null,
): string | null {
  if (!after) return null;
  if (!before) return after[0].key;
  const at = stageAt(before, key);
  const left = new Set(after.map((s) => s.key));
  if (left.has(at.key)) return at.key;
  const next = before.slice(before.indexOf(at) + 1).find((s) => left.has(s.key));
  return next?.key ?? after[after.length - 1].key;
}

/** How much unfinished work a stage has. */
export type StageLoad = {
  stage: string | null;
  /** waiting for a reviewer */
  waiting: number;
  /** with the annotator, coming back to this stage */
  sentBack: number;
};

export type StageMove = {
  from: string | null;
  to: string | null;
  /** the names, "Review" for the one of a project without stages */
  fromName: string;
  toName: string;
  waiting: number;
  sentBack: number;
};

/** What a project without stages has. */
export const PLAIN_REVIEW = 'Review';

/** The unfinished work a change of the stages would move, stage by stage. */
export function stageMoves(
  before: ReviewStage[] | null,
  after: ReviewStage[] | null,
  loads: readonly StageLoad[],
): StageMove[] {
  const nameIn = (stages: ReviewStage[] | null, key: string | null) =>
    stages ? stageAt(stages, key).name : PLAIN_REVIEW;
  const moves: StageMove[] = [];
  // in the order of the stages, whatever order they were counted in
  const at = (load: StageLoad) => (before ? before.indexOf(stageAt(before, load.stage)) : 0);
  for (const { stage, waiting, sentBack } of [...loads].sort((a, b) => at(a) - at(b))) {
    const to = stageAfterChange(before, after, stage);
    if (to === stage || waiting + sentBack === 0) continue;
    moves.push({
      from: stage,
      to,
      fromName: nameIn(before, stage),
      toName: nameIn(after, to),
      waiting,
      sentBack,
    });
  }
  return moves;
}

/** Whether every stage can have a person of its own, nobody in two of them. */
function canStaff(
  stages: readonly ReviewStage[],
  people: readonly StagePerson[],
  taken: readonly string[] = [],
): boolean {
  if (stages.length === 0) return true;
  const [stage, ...rest] = stages;
  return people.some(
    (p) =>
      !taken.includes(p.userId) &&
      worksOn(stage, p) &&
      canStaff(rest, people, [...taken, p.userId]),
  );
}

/**
 * The first stage nobody would be left for, or null. Nobody decides on a
 * submission in two stages, so there have to be as many different people as
 * stages.
 */
export function unstaffedStage(
  stages: readonly ReviewStage[],
  people: readonly StagePerson[],
): ReviewStage | null {
  return stages.find((_, i) => !canStaff(stages.slice(0, i + 1), people)) ?? null;
}

// ---------- in words ----------

/** The stages as a phrase: "First review, then Expert (20%)". */
export function describeStages(stages: readonly ReviewStage[]): string {
  return stages
    .map((s, i) => (i > 0 && s.share < 100 ? `${s.name} (${s.share}%)` : s.name))
    .join(', then ');
}

/** What the change does to unfinished work, in the words of the settings page. */
export function describeMove(move: StageMove): string {
  const parts = [
    move.waiting > 0 &&
      `${move.waiting} submission${move.waiting === 1 ? '' : 's'} waiting in “${move.fromName}”`,
    move.sentBack > 0 &&
      `${move.sentBack} sent back from ${move.waiting > 0 ? 'it' : `“${move.fromName}”`}`,
  ].filter(Boolean);
  const one = move.waiting + move.sentBack === 1;
  const goes = move.waiting > 0 ? (one ? 'moves' : 'move') : one ? 'returns' : 'return';
  return `${parts.join(' and ')} ${goes} to “${move.toName}”.`;
}

// ---------- the form ----------

/** The stages as the settings form holds them, one row per stage. */
export type StageDraft = {
  /** empty for a stage that is not saved yet */
  key: string;
  name: string;
  who: StageWho['kind'];
  userIds: string[];
  share: string;
  sendBack: SendBackTo;
};

export function toStageDraft(stage: ReviewStage): StageDraft {
  return {
    key: stage.key,
    name: stage.name,
    who: stage.who.kind,
    userIds: stage.who.kind === 'people' ? stage.who.userIds : [],
    share: String(stage.share),
    sendBack: stage.sendBack,
  };
}

/** What is wrong, by row; `list` is about all of them. */
export type StageErrors = {
  list?: string;
  rows: Array<{ name?: string; who?: string; share?: string }>;
};

/**
 * Reads the form: `name.0`, `who.0`, `people.0`, `share.0`, `sendBack.0` and
 * so on, with `stages` rows. No rows turn the stages off. A stage that exists
 * keeps its key and a new one gets one from `newKey`; a key that is not of
 * `before` counts as new, so nobody can bring back the key of a stage that
 * was taken out. `reviewers` are the people who can review the project now.
 */
export function parseStagesForm(
  form: FormData,
  before: ReviewStage[] | null,
  reviewers: readonly StagePerson[],
  newKey: () => string,
): { ok: true; stages: ReviewStage[] | null } | { ok: false; errors: StageErrors } {
  const count = Number(form.get('stages') ?? 0);
  if (count === 0) return { ok: true, stages: null };
  if (!Number.isInteger(count) || count < 0 || count > MAX_REVIEW_STAGES) {
    return {
      ok: false,
      errors: { list: `A project has at most ${MAX_REVIEW_STAGES} review stages.`, rows: [] },
    };
  }
  const known = new Set(reviewers.map((r) => r.userId));
  const rows: StageErrors['rows'] = [];
  const stages: ReviewStage[] = [];
  for (let i = 0; i < count; i += 1) {
    const errors: StageErrors['rows'][number] = {};
    const text = (name: string) => String(form.get(`${name}.${i}`) ?? '').trim();

    const name = text('name');
    if (!name) errors.name = 'Give the stage a name.';
    else if (name.length > MAX_STAGE_NAME) {
      errors.name = `Keep the name under ${MAX_STAGE_NAME} characters.`;
    } else if (stages.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
      errors.name = 'Another stage has this name.';
    }

    let who: StageWho = { kind: 'reviewers' };
    const kind = text('who');
    if (kind === 'managers') who = { kind: 'managers' };
    else if (kind === 'people') {
      const userIds = [...new Set(form.getAll(`people.${i}`).map(String))];
      who = { kind: 'people', userIds };
      if (userIds.length === 0) errors.who = 'Pick at least one person.';
      else if (userIds.some((id) => !known.has(id))) {
        errors.who = 'Someone picked here can no longer review this project.';
      }
    } else if (kind !== 'reviewers') errors.who = 'Choose who works on the stage.';

    // the first stage's share is the project's "Share to review"
    const share = i === 0 ? 100 : Number(text('share') || Number.NaN);
    if (!Number.isInteger(share) || share < 1 || share > 100) {
      errors.share = 'Enter a share from 1 to 100.';
    }

    const key = text('key');
    const kept =
      before?.some((s) => s.key === key) && !stages.some((s) => s.key === key) ? key : newKey();
    stages.push({
      key: kept,
      name,
      who,
      share,
      // there is nothing before the first stage
      sendBack: i > 0 && text('sendBack') === 'previous' ? 'previous' : 'annotator',
    });
    rows.push(errors);
  }
  if (rows.some((r) => Object.keys(r).length > 0)) return { ok: false, errors: { rows } };
  return { ok: true, stages };
}

/** What the review page showed when a decision was posted; see `ReviewInput.shown`. */
export function readShownStage(
  form: FormData,
): { stage: string; sendBack: SendBackTo } | undefined {
  const stage = form.get('stage');
  if (typeof stage !== 'string' || stage === '') return undefined;
  return { stage, sendBack: form.get('sendBack') === 'previous' ? 'previous' : 'annotator' };
}

/** Whether two lists are the same stages; the keys of new ones do not count. */
export function sameStages(a: ReviewStage[] | null, b: ReviewStage[] | null): boolean {
  const plain = (stages: ReviewStage[] | null) =>
    JSON.stringify(
      stages?.map(({ name, who, share, sendBack }) => [
        name,
        who.kind,
        who.kind === 'people' ? [...who.userIds].sort() : [],
        share,
        sendBack,
      ]) ?? null,
    );
  return plain(a) === plain(b);
}

/**
 * What approving (or correcting) in this stage leads to, for the reviewer.
 * `decidedBefore` are the stages that look at it again without a draw.
 */
export function approvalLeadsTo(
  stages: ReviewStage[],
  from: ReviewStage,
  decidedBefore: ReadonlySet<string>,
): string {
  const later = stages.slice(stages.indexOf(from) + 1);
  if (later.length === 0) return 'This is the last stage: approving accepts the work.';
  const sure = later.findIndex((s) => s.share >= 100 || decidedBefore.has(s.key));
  if (sure === 0) return `Approving passes it on to “${later[0].name}”.`;
  const maybe = later.slice(0, sure < 0 ? later.length : sure);
  const shares = maybe.map((s) => `“${s.name}” looks at ${s.share}% of it`).join(', then ');
  const rest = sure < 0 ? 'the rest is accepted' : `the rest goes on to “${later[sure].name}”`;
  return `Approving passes it on: ${shares}, and ${rest}.`;
}

/** Who works on a stage, for people: `names` are those of a stage of named people. */
export function describeWho(who: StageWho, names: readonly string[]): string {
  switch (who.kind) {
    case 'reviewers':
      return 'everyone who can review this project';
    case 'managers':
      return 'admins and project managers';
    case 'people':
      return names.length ? names.join(', ') : 'nobody who can still review this project';
  }
}

/**
 * How many reviews a submission goes through by the settings, as an average:
 * the shares of the stages added up. A stage after the first draws from
 * everything that reaches it, also what the project's draw left out.
 */
export function plannedReviews(project: {
  reviewRequired: boolean;
  reviewSamplePercent: number;
  reviewStages: unknown;
}): number {
  if (!project.reviewRequired) return 0;
  const later = readStages(project.reviewStages)?.slice(1) ?? [];
  const percent = later.reduce((sum, stage) => sum + stage.share, project.reviewSamplePercent);
  return percent / 100;
}
