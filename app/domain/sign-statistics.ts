/**
 * Finds what is odd in the work of the people of a project. Pure: what was
 * handed in goes in, findings come out, and nothing about anybody else.
 *
 * People are judged by this, so it is built to stay silent when in doubt:
 *
 * - **Everybody is compared with others on comparable work**, never with a
 *   fixed idea of what is normal: on the same tasks where people share tasks,
 *   otherwise on tasks next to theirs in the same batch. A batch with another
 *   mix, or tasks for a team only, is then no difference.
 * - **Honest people differ**, so a difference alone is nothing. What is tested
 *   is whether somebody is further from the others than an honest opinion
 *   explains (`MARGIN`), with the others' numbers counted as uncertain too.
 * - **The threshold is divided by the number of comparisons** made in the
 *   project that day (`FALSE_ALARMS`), so 100 people are not 20 times as
 *   likely to have a chance find among them as 5.
 * - **Who is right is not odd.** Where the right answer is known and the
 *   person gives it, their numbers may look as they like.
 * - **Two people** are compared by the wrong answers they share. Two people
 *   who are both right agree all the time.
 */

export type SignKind = 'LABELS' | 'RUN' | 'PACE' | 'PAIR';

/** One thing somebody handed in. */
export type Work = {
  person: string;
  task: string;
  /** when it was claimed; a revision does not move it */
  at: number;
  /** the answer as one value, or null when it has none that can be compared */
  answer: string | null;
  /** the labels in it that count: the answer itself, each of several, or none */
  labels: string[];
  /** how long it took, or null when nobody measured it */
  seconds: number | null;
  /** the whole answer when it is known to be wrong, to compare with other wrong ones */
  wrong: string | null;
  /** how right it is, from 0 to 1, where that is known; null elsewhere */
  score: number | null;
  /** among the last of this person, which are looked at; the rest is only compared with */
  recent: boolean;
};

/** What is known about a task somebody worked on. */
export type WorkTask = {
  /** tasks next to each other in a batch have the same place; null for gold tasks */
  place: string | null;
  /** how many characters there are to read; null for pictures */
  length: number | null;
  /** the labels of the right answer, where somebody other than the annotators gave it */
  right: string[] | null;
  /** whether wrong answers can be told here at all */
  judged: boolean;
};

/** Signs a manager has decided about: the work they were about is not looked at again. */
export type Decided = {
  kind: SignKind;
  person: string;
  other: string | null;
  /** the claim of the newest work that was looked at */
  until: number;
  tasks: number;
};

/** Whom somebody was compared with: other people on the same tasks, or on the tasks around them. */
export type Compared = 'same' | 'near';

export type SignFacts = {
  LABELS: { label: string; count: number; tasks: number; others: number; compared: Compared };
  RUN: { label: string; count: number; others: number; compared: Compared };
  PACE: { count: number; tasks: number; seconds: number; length: number; others: number };
  /** `count` of the `tasks` one of the two got wrong, of the `shared` both did */
  PAIR: { count: number; tasks: number; shared: number; others: number };
};

export type Finding = {
  [K in SignKind]: {
    kind: K;
    person: string;
    other: string | null;
    facts: SignFacts[K];
    /** the tasks behind it */
    evidence: string[];
    /** how many tasks were looked at */
    tasks: number;
    until: number;
    /** holds against every comparison made; without it, only enough to keep a sign that is there */
    sure: boolean;
  };
}[SignKind];

/** The chance that a project of honest people gets even one sign on a day, before the margins. */
export const FALSE_ALARMS = 0.001;

/** How far from the others an honest person may be, as a share of their tasks. */
export const MARGIN: Record<SignKind, number> = {
  /** opinions on what a label means */
  LABELS: 0.15,
  RUN: 0.15,
  /** people who know the matter and see after a few lines what it is */
  PACE: 0.3,
  /** two people who learned the task together and share a misreading */
  PAIR: 0.3,
};

/** The tasks around somebody's own are only much like them, so the difference has to be larger. */
export const NEAR_MARGIN = 0.1;

/** Fewer tasks than this say nothing, whatever they look like. For a pair: wrong ones of each. */
export const MIN_TASKS: Record<SignKind, number> = { LABELS: 40, RUN: 40, PACE: 30, PAIR: 12 };

/** Texts under this many characters are taken in at a glance. */
export const LONG_TEXT = 400;
/** About a thousand words a minute: nobody reads faster, and few skim that fast. */
export const FASTEST_READING = 100;

/** Answers near a task that make a fair picture of what is there. */
const MIN_NEAR = 5;
/** Tasks in common with one other person before the two are held side by side. */
const MIN_COMMON = 10;
/** Known answers that say something about a person. */
const MIN_KNOWN = 5;
const RIGHT_ENOUGH = 0.8;

/** Right often enough to be left alone. Few known answers leave room for bad luck. */
const isSkilled = (known: number, right: number) =>
  known >= MIN_KNOWN && right / known >= RIGHT_ENOUGH - 0.5 / Math.sqrt(known);
/** Both of two people repeat this much of what the other gets wrong. */
const SHARED_ERRORS = 0.8;
/** Observations on which the usual share of equal errors in a project rests. */
const MIN_BASIS = 20;

/**
 * The logarithm of how likely `share` or more of `n` is when `expected` is
 * the truth (Chernoff's bound, so never too small). It holds as well when the
 * chance differs from task to task.
 */
export function logChance(share: number, expected: number, n: number): number {
  if (n <= 0 || expected >= 1 || share <= expected) return 0;
  if (expected <= 0) return -Infinity;
  const part = (x: number, y: number) => (x === 0 ? 0 : x * Math.log(x / y));
  return -n * (part(share, expected) + part(1 - share, 1 - expected));
}

type Tally = { answers: number; labels: Map<string, number> };
/** Comparable answers: to one task, near one place, or on texts of one length. */
type Group = Tally & { people: Map<string, Tally> };
/** What one person did in a group. */
type Own = { group: Group; answers: number; hits: number };

const newTally = (): Tally => ({ answers: 0, labels: new Map() });

function count(tally: Tally, labels: Iterable<string>) {
  tally.answers += 1;
  for (const label of labels) tally.labels.set(label, (tally.labels.get(label) ?? 0) + 1);
}

function addTo(groups: Map<string, Group>, key: string, person: string, labels: Set<string>) {
  let group = groups.get(key);
  if (!group) groups.set(key, (group = { ...newTally(), people: new Map() }));
  let own = group.people.get(person);
  if (!own) group.people.set(person, (own = newTally()));
  count(group, labels);
  count(own, labels);
}

const inTally = (tally: Tally | undefined, label: string) => tally?.labels.get(label) ?? 0;

type Contrast = {
  share: number;
  others: number;
  /** log of the chance that an honest person gets there */
  chance: number;
  /** share of the other people this person stands apart from, or null when too few can be compared */
  apart: number | null;
};

/** Less than this is not even kept as a sign that is there already. */
const ENOUGH = Math.log(FALSE_ALARMS);

/**
 * One person's share of a label in some groups, against what the others in
 * the same groups say. The others are a sample as well, often one answer to a
 * task, so the test counts fewer tasks than there are when they are few. Null
 * when an honest person can easily get there.
 */
function contrast(own: Own[], person: string, label: string, margin: number): Contrast | null {
  let n = 0;
  let hits = 0;
  let expected = 0;
  let noise = 0;
  for (const { group, answers, hits: mine } of own) {
    const self = group.people.get(person);
    const others = group.answers - (self?.answers ?? 0);
    n += answers;
    hits += mine;
    expected += (answers * (inTally(group, label) - inTally(self, label))) / others;
    noise += answers ** 2 / others;
  }
  const share = hits / n;
  const others = expected / n;
  const sample = n ** 2 / noise;
  const chance = logChance(share, others + margin, (n * sample) / (n + sample));
  if (!(chance <= ENOUGH)) return null;

  // next to each of the others: only now, since it is most of the work
  const each = new Map<string, { weight: number; apart: number }>();
  for (const { group, answers, hits: mine } of own) {
    for (const [other, tally] of group.people) {
      if (other === person) continue;
      const weight = Math.min(answers, tally.answers);
      const sum = each.get(other) ?? { weight: 0, apart: 0 };
      sum.weight += weight;
      sum.apart += weight * (mine / answers - inTally(tally, label) / tally.answers);
      each.set(other, sum);
    }
  }
  // one other person cannot say which of the two is odd
  if (each.size < 2) return null;
  const beside = [...each.values()].filter((o) => o.weight >= MIN_COMMON);
  const apart = beside.filter((o) => o.apart / o.weight >= margin).length;
  return { share, others, chance, apart: beside.length === 0 ? null : apart / beside.length };
}

const marginFor = (margin: number, compared: Compared) =>
  compared === 'near' ? margin + NEAR_MARGIN : margin;

/** What known answers say about somebody who gives one label a lot. */
type Known = 'honest' | 'careless' | 'unknown';

/**
 * Looks at the tasks whose right answer is known to be another one. Who
 * finds it there gives the label because it is right, however often. Who
 * gives the label there too does what it looks like.
 */
function knownAbout(work: Work[], tasks: ReadonlyMap<string, WorkTask>, label: string): Known {
  const elsewhere = work.filter((w) => {
    const right = tasks.get(w.task)?.right;
    return right != null && !right.includes(label);
  });
  if (elsewhere.length < MIN_KNOWN) return 'unknown';
  const given = elsewhere.filter((w) => w.labels.includes(label)).length / elsewhere.length;
  return given < 0.3 ? 'honest' : given >= 0.5 ? 'careless' : 'unknown';
}

/**
 * In a team where most are careless it is the careful one who stands out. So
 * somebody has to stand apart from nearly everybody, unless known answers say
 * who is careless.
 */
function standsOut(apart: number | null, known: Known): boolean {
  if (known !== 'unknown') return known === 'careless';
  return apart === null || apart >= 0.8;
}

/** The label a group gives most, or null when it is split. */
function mostGiven({ labels }: Tally, but: Tally | undefined): string | null {
  let best: string | null = null;
  let most = 0;
  for (const [label, times] of labels) {
    const others = times - inTally(but, label);
    if (others === most) best = null;
    else if (others > most) [best, most] = [label, others];
  }
  return best;
}

type Candidate = {
  chance: number;
  finding: Finding extends infer F ? (F extends Finding ? Omit<F, 'sure'> : never) : never;
};

const latest = (work: Work[]) => Math.max(...work.map((w) => w.at));
const round = (value: number) => Math.round(value * 1000) / 1000;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function lengthBand(length: number): string {
  return String(Math.floor(Math.log2(length / LONG_TEXT)));
}

const FAST = 'fast';
const tooFast = (w: Work, length: number) => (w.seconds ?? 0) * FASTEST_READING < length;

export type Search = { findings: Finding[]; comparisons: number };

/**
 * The findings in a project, and how many comparisons were made to get them.
 * `decided` takes out the work that a decided sign was about, and waits until
 * there is as much new work as that sign had.
 */
export function findSigns(
  work: readonly Work[],
  tasks: ReadonlyMap<string, WorkTask>,
  decided: readonly Decided[] = [],
): Search {
  const search = searchSigns(work, tasks, decided);
  for (;;) {
    const step = search.next();
    if (step.done) return step.value;
  }
}

/** The same in steps of a few milliseconds, so that a server can do other things in between. */
export function* searchSigns(
  work: readonly Work[],
  tasks: ReadonlyMap<string, WorkTask>,
  decided: readonly Decided[] = [],
): Generator<void, Search> {
  const byTask = new Map<string, Group>();
  const byPlace = new Map<string, Group>();
  const byLength = new Map<string, Group>();
  const people = new Map<string, Work[]>();
  for (const w of work) {
    const task = tasks.get(w.task);
    if (!task) continue;
    if (w.recent) {
      const list = people.get(w.person);
      if (list) list.push(w);
      else people.set(w.person, [w]);
    }
    if (w.answer !== null) {
      const labels = new Set([...w.labels, w.answer]);
      addTo(byTask, w.task, w.person, labels);
      if (task.place !== null) addTo(byPlace, task.place, w.person, labels);
    }
    if (task.length !== null && task.length >= LONG_TEXT && w.seconds !== null) {
      const labels = new Set(tooFast(w, task.length) ? [FAST] : []);
      addTo(byLength, lengthBand(task.length), w.person, labels);
    }
  }
  for (const list of people.values()) list.sort((a, b) => a.at - b.at);

  const candidates: Candidate[] = [];
  let comparisons = 0;

  /** What is left to look at after what was decided before, or nothing yet. */
  const fresh = (list: Work[], person: string, kinds: SignKind[]) => {
    const before = decided.filter((d) => d.person === person && kinds.includes(d.kind));
    if (before.length === 0) return list;
    const until = Math.max(...before.map((d) => d.until));
    const left = list.filter((w) => w.at > until);
    return left.length < Math.max(...before.map((d) => d.tasks)) ? [] : left;
  };

  /** The person's work that can be compared, and with what. */
  const comparable = (list: Work[], person: string) => {
    const answered = list.filter((w) => w.answer !== null);
    const same = answered.flatMap((w) => {
      const group = byTask.get(w.task)!;
      return group.people.size > 1 ? [{ w, group }] : [];
    });
    if (same.length >= MIN_TASKS.LABELS) return { compared: 'same' as const, items: same };
    const near = answered.flatMap((w) => {
      const place = tasks.get(w.task)!.place;
      const group = place === null ? undefined : byPlace.get(place);
      const others = group ? group.answers - group.people.get(person)!.answers : 0;
      return group && others >= MIN_NEAR && group.people.size > 2 ? [{ w, group }] : [];
    });
    return { compared: 'near' as const, items: near };
  };
  type Item = { w: Work; group: Group };

  const ownIn = (items: Item[], has: (w: Work) => boolean): Own[] => {
    const own = new Map<Group, Own>();
    for (const { w, group } of items) {
      const sum = own.get(group) ?? { group, answers: 0, hits: 0 };
      sum.answers += 1;
      sum.hits += Number(has(w));
      own.set(group, sum);
    }
    return [...own.values()];
  };

  /** One label far more often than others give it. */
  const labelFindings = (person: string, list: Work[]) => {
    const { compared, items } = comparable(list, person);
    if (items.length < MIN_TASKS.LABELS) return { tests: 0, found: [] as Candidate[] };
    const labels = new Set(items.flatMap(({ w }) => w.labels));
    const found: Candidate[] = [];
    for (const label of labels) {
      const has = (w: Work) => w.labels.includes(label);
      const c = contrast(ownIn(items, has), person, label, marginFor(MARGIN.LABELS, compared));
      if (!c || !standsOut(c.apart, knownAbout(list, tasks, label))) continue;
      if (mixesUpOne(person, list, label)) continue;
      const evidence = items.filter(({ w }) => has(w)).map(({ w }) => w.task);
      found.push({
        chance: c.chance,
        finding: {
          kind: 'LABELS',
          person,
          other: null,
          facts: {
            label,
            count: evidence.length,
            tasks: items.length,
            others: round(c.others),
            compared,
          },
          evidence,
          tasks: items.length,
          until: latest(list),
        },
      });
    }
    return { tests: labels.size, found };
  };

  /**
   * Somebody who takes one label for another reads the instructions wrong, and
   * is right about the rest. Who does not look gives the label whatever the
   * task is. Told apart where the tasks say what they are: by a known answer,
   * or by what others said.
   */
  const mixesUpOne = (person: string, list: Work[], label: string): boolean => {
    const byOther = new Map<string, { tasks: number; given: number }>();
    for (const w of list) {
      if (w.answer === null) continue;
      const group = byTask.get(w.task)!;
      const right = tasks.get(w.task)!.right;
      const is = right ? right.join(' + ') : mostGiven(group, group.people.get(person));
      if (is === null || is === label || right?.includes(label)) continue;
      const sum = byOther.get(is) ?? { tasks: 0, given: 0 };
      sum.tasks += 1;
      sum.given += Number(w.labels.includes(label));
      byOther.set(is, sum);
    }
    const rates = [...byOther.values()]
      .filter((o) => o.tasks >= MIN_KNOWN)
      .map((o) => o.given / o.tasks)
      .sort((a, b) => b - a);
    return rates.length > 1 && rates[1] < 0.3;
  };

  /** The longest odd row of one answer, in the order the tasks were taken. */
  const runFinding = (person: string, list: Work[]): Candidate | null => {
    const { compared, items } = comparable(list, person);
    const groupOf = new Map(items.map(({ w, group }) => [w, group]));
    const answered = list.filter((w) => w.answer !== null);
    let best: Candidate | null = null;
    for (let start = 0, end = 0; start < answered.length; start = end) {
      const { answer } = answered[start];
      while (end < answered.length && answered[end].answer === answer) end += 1;
      const run = answered.slice(start, end);
      const inRun = run.flatMap((w) => {
        const group = groupOf.get(w);
        return group ? [{ w, group }] : [];
      });
      if (answer === null || run[0].labels.length === 0 || inRun.length < MIN_TASKS.RUN) continue;
      const own = ownIn(inRun, () => true);
      const c = contrast(own, person, answer, marginFor(MARGIN.RUN, compared));
      if (!c) continue;
      // it could have started at any of the tasks
      const chance = c.chance + Math.log(answered.length);
      const { right, known } = rightIn(run, tasks);
      const honest = isSkilled(known, right);
      if (chance > ENOUGH || honest || (best && best.chance <= chance)) continue;
      best = {
        chance,
        finding: {
          kind: 'RUN',
          person,
          other: null,
          facts: { label: answer, count: run.length, others: round(c.others), compared },
          evidence: run.map((w) => w.task),
          tasks: run.length,
          until: latest(list),
        },
      };
    }
    return best;
  };

  /** Long texts handed in faster than they can be read. */
  const paceFinding = (person: string, list: Work[]) => {
    const long = list.flatMap((w) => {
      const length = tasks.get(w.task)!.length;
      if (length === null || length < LONG_TEXT || w.seconds === null) return [];
      const group = byLength.get(lengthBand(length))!;
      return group.people.size > 1 ? [{ w, group, length }] : [];
    });
    if (long.length < MIN_TASKS.PACE) return null;
    const c = contrast(
      ownIn(long, (w) => tooFast(w, tasks.get(w.task)!.length!)),
      person,
      FAST,
      MARGIN.PACE,
    );
    const scores = list.flatMap((w) => (w.score === null ? [] : [w.score]));
    const skilled = isSkilled(
      scores.length,
      scores.reduce((sum, s) => sum + s, 0),
    );
    if (!c || c.share < 0.5 || skilled || !standsOut(c.apart, 'unknown')) {
      return { candidate: null };
    }
    const fast = long.filter(({ w, length }) => tooFast(w, length));
    return {
      candidate: {
        chance: c.chance,
        finding: {
          kind: 'PACE',
          person,
          other: null,
          facts: {
            count: fast.length,
            tasks: long.length,
            seconds: median(fast.map(({ w }) => w.seconds!)),
            length: median(fast.map(({ length }) => length)),
            others: round(c.others),
          },
          evidence: fast.map(({ w }) => w.task),
          tasks: long.length,
          until: latest(list),
        },
      } satisfies Candidate,
    };
  };

  /** Whose label shares explain equal errors: two who always press 1 did not copy. */
  const explained = new Set<string>();
  for (const [person, all] of people) {
    const list = fresh(all, person, ['LABELS', 'RUN']);
    const labels = labelFindings(person, list);
    comparisons += labels.tests;
    candidates.push(...labels.found);
    const before = list === all ? labels : labelFindings(person, all);
    if (before.found.length > 0) explained.add(person);
    if (list.length >= MIN_TASKS.RUN) {
      comparisons += 1;
      const run = runFinding(person, list);
      if (run) candidates.push(run);
    }
    const pace = paceFinding(person, fresh(all, person, ['PACE']));
    if (pace) comparisons += 1;
    if (pace?.candidate) candidates.push(pace.candidate);
    yield;
  }

  const pairs = yield* comparePairs(work, tasks, decided);
  comparisons += pairs.tests;
  candidates.push(
    ...pairs.found.filter(
      ({ finding: f }) => !explained.has(f.person) && !explained.has(f.other ?? ''),
    ),
  );

  const findings = candidates
    .filter((c) => c.chance <= ENOUGH)
    .map(
      ({ chance, finding }) =>
        ({ ...finding, sure: chance <= ENOUGH - Math.log(Math.max(1, comparisons)) }) as Finding,
    );
  // a row of a label is not news about somebody who gives it nearly always
  const often = new Set(
    findings.flatMap((f) => (f.kind === 'LABELS' ? [`${f.person} ${f.facts.label}`] : [])),
  );
  return {
    findings: findings.filter(
      (f) => f.kind !== 'RUN' || !often.has(`${f.person} ${f.facts.label}`),
    ),
    comparisons,
  };
}

function rightIn(work: Work[], tasks: ReadonlyMap<string, WorkTask>) {
  const known = work.filter((w) => tasks.get(w.task)?.right != null);
  const right = known.filter((w) => {
    const labels = tasks.get(w.task)!.right!;
    return w.labels.length === labels.length && w.labels.every((l) => labels.includes(l));
  });
  return { known: known.length, right: right.length };
}

/** How often the second of two people repeats what the first got wrong. */
type OneWay = {
  wrong: number;
  same: number;
  /** what others did on those tasks: the part that is known, and the part the project's usual share fills in */
  others: number;
  open: number;
  answers: number;
};
const oneWay = (): OneWay => ({ wrong: 0, same: 0, others: 0, open: 0, answers: 0 });

type Pair = {
  a: string;
  b: string;
  ab: OneWay;
  ba: OneWay;
  shared: number;
  bothWrong: number;
  same: string[];
  until: number;
};

/** The weight of the project's usual share next to what others said on the task itself. */
const USUAL = 2;

/**
 * Every two people who did the same tasks, by the wrong answers they share.
 * A task that misleads one misleads others, so what is expected is how many
 * of the others gave that same wrong answer to the task; where nobody else
 * did it, how often two people of the project share a wrong answer.
 */
function* comparePairs(
  work: readonly Work[],
  tasks: ReadonlyMap<string, WorkTask>,
  decided: readonly Decided[],
): Generator<void, { tests: number; found: Candidate[] }> {
  const answers = new Map<string, Work[]>();
  for (const w of work) {
    if (!tasks.get(w.task)?.judged) continue;
    const list = answers.get(w.task);
    if (list) list.push(w);
    else answers.set(w.task, [w]);
  }
  const keyOf = (a: string, b: string) => (a < b ? `${a} ${b}` : `${b} ${a}`);
  const before = new Map<string, { until: number; tasks: number }>();
  for (const d of decided) {
    if (d.kind !== 'PAIR' || d.other === null) continue;
    const key = keyOf(d.person, d.other);
    const seen = before.get(key);
    before.set(key, {
      until: Math.max(d.until, seen?.until ?? 0),
      tasks: Math.max(d.tasks, seen?.tasks ?? 0),
    });
  }

  const pairs = new Map<string, Pair>();
  const shared = new Map<string, number>();
  let usual = 0;
  let usualSame = 0;
  let looked = 0;
  for (const [task, list] of answers) {
    if (list.length < 2) continue;
    looked += list.length ** 2;
    if (looked > 20_000) {
      looked = 0;
      yield;
    }
    const given = new Map<string, number>();
    for (const { wrong } of list) if (wrong !== null) given.set(wrong, (given.get(wrong) ?? 0) + 1);
    if (given.size === 0) continue;
    for (const first of list) {
      if (first.wrong === null) continue;
      const alike = given.get(first.wrong)! - 1;
      usual += list.length - 1;
      usualSame += alike;
      for (const second of list) {
        if (second === first) continue;
        const key = keyOf(first.person, second.person);
        const cut = before.get(key);
        if (cut && Math.min(first.at, second.at) <= cut.until) continue;
        let pair = pairs.get(key);
        if (!pair) {
          const [a, b] = [first.person, second.person].sort();
          pair = { a, b, ab: oneWay(), ba: oneWay(), shared: 0, bothWrong: 0, same: [], until: 0 };
          pairs.set(key, pair);
        }
        const forward = first.person === pair.a;
        const way = forward ? pair.ab : pair.ba;
        const same = Number(second.wrong === first.wrong);
        const rest = list.length - 2;
        way.wrong += 1;
        way.same += same;
        way.others += (alike - same) / (rest + USUAL);
        way.open += USUAL / (rest + USUAL);
        way.answers += rest;
        if (second.wrong !== null && forward) pair.bothWrong += 1;
        if (same && forward) pair.same.push(task);
        pair.until = Math.max(pair.until, first.at, second.at);
      }
    }
  }

  const found: Candidate[] = [];
  let tests = 0;
  for (const [key, pair] of pairs) {
    const { ab, ba } = pair;
    const wrong = ab.wrong + ba.wrong - pair.bothWrong;
    if (Math.min(ab.wrong, ba.wrong) < MIN_TASKS.PAIR) continue;
    if (wrong < (before.get(key)?.tasks ?? 0)) continue;
    // the pair itself says nothing about what is usual
    const basis = usual - ab.wrong - ba.wrong;
    const rate = basis > 0 ? (usualSame - ab.same - ba.same) / basis : 0;
    const both = [ab, ba].map((way) => {
      const others = (way.others + way.open * rate) / way.wrong;
      const sample = way.answers + basis;
      const n = (way.wrong * sample) / (way.wrong + sample);
      return {
        share: way.same / way.wrong,
        others,
        chance: sample < MIN_BASIS ? 0 : logChance(way.same / way.wrong, others + MARGIN.PAIR, n),
      };
    });
    tests += 1;
    if (both.some((way) => way.share < SHARED_ERRORS)) continue;
    const chance = Math.max(...both.map((way) => way.chance));
    if (chance > ENOUGH) continue;
    if (shared.size === 0) countShared(answers, before, keyOf, shared);
    found.push({
      chance,
      finding: {
        kind: 'PAIR',
        person: pair.a,
        other: pair.b,
        facts: {
          count: pair.same.length,
          tasks: wrong,
          shared: shared.get(key) ?? wrong,
          others: round((both[0].others + both[1].others) / 2),
        },
        evidence: pair.same,
        tasks: wrong,
        until: pair.until,
      },
    });
  }
  return { tests, found };
}

/** How many judged tasks each two people both did. Only worked out when a pair is found. */
function countShared(
  answers: ReadonlyMap<string, Work[]>,
  before: ReadonlyMap<string, { until: number }>,
  keyOf: (a: string, b: string) => string,
  shared: Map<string, number>,
) {
  for (const list of answers.values()) {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const key = keyOf(list[i].person, list[j].person);
        const cut = before.get(key);
        if (cut && Math.min(list[i].at, list[j].at) <= cut.until) continue;
        shared.set(key, (shared.get(key) ?? 0) + 1);
      }
    }
  }
}
