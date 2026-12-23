/**
 * Made-up projects for the signs of careless work: people with opinions,
 * weak and strong days of their own, tasks that are hard, batches with
 * another mix or for some of the people only. Everything follows from the seed.
 */
import type { Work, WorkTask } from '~/domain/sign-statistics';

export const LABELS = ['billing', 'delivery', 'account', 'other'];

/** A small generator, so that a failing run can be repeated. */
export function numbers(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  const pick = <T>(list: readonly T[], weights: number[]) => {
    let at = next() * weights.reduce((a, b) => a + b, 0);
    for (const [i, weight] of weights.entries()) if ((at -= weight) < 0) return list[i];
    return list[list.length - 1];
  };
  return { next, normal, pick };
}

type Random = ReturnType<typeof numbers>;

type MadeUpTask = {
  id: string;
  batch: number;
  gold: boolean;
  truth: string;
  /** how likely a careful person is misled, and by what */
  hard: number;
  misleading: string;
  length: number;
  position: number;
};

/** What somebody hands in, and how many seconds it took. */
export type Way = (task: MadeUpTask, nth: number, random: Random) => [string, number];

/**
 * Somebody who reads and decides. Better or worse, quicker or slower, and
 * with an opinion: a part of the hard tasks always goes to the label they lean to.
 */
export function honest(random: Random, more: { reading?: number; skill?: number } = {}): Way {
  const reading = more.reading ?? 15 + random.next() * 45;
  const slips = 0.01 + random.next() * 0.07;
  const skill = more.skill ?? 0.6 + random.next() * 0.8;
  const leansTo = random.pick(
    LABELS,
    LABELS.map(() => 1),
  );
  const leaning = random.next() * 0.5;
  // some look at the first lines of a long text only
  const skims = random.next() < 0.3 ? random.next() * 0.4 : 0;
  return (task, _nth, r) => {
    const read = r.next() < skims ? Math.min(task.length, 300) : task.length;
    const seconds = Math.round((1.5 + read / reading) * Math.exp(r.normal() * 0.35));
    if (r.next() < slips)
      return [
        r.pick(
          LABELS,
          LABELS.map(() => 1),
        ),
        seconds,
      ];
    if (r.next() >= task.hard / skill) return [task.truth, seconds];
    return [r.next() < leaning ? leansTo : task.misleading, seconds];
  };
}

/** Honest, but takes most tasks of one topic for another one. */
export function misreads(random: Random): Way {
  const usual = honest(random);
  const from = random.pick(LABELS, [1, 1, 1, 1]);
  const to = random.pick(LABELS, [1, 1, 1, 1]);
  return (task, nth, r) => {
    const [answer, seconds] = usual(task, nth, r);
    return [answer === from && r.next() < 0.6 ? to : answer, seconds];
  };
}

/** Presses the first key on a share of the tasks without looking, and works honestly on the rest. */
export function pressesOne(random: Random, share: number, seconds = 2): Way {
  const usual = honest(random);
  return (task, nth, r) =>
    r.next() < share ? [LABELS[0], Math.round(seconds + r.next() * 2)] : usual(task, nth, r);
}

/** Picks any label in a moment. */
export const picksAny: Way = (_task, _nth, r) => [
  r.pick(
    LABELS,
    LABELS.map(() => 1),
  ),
  1 + Math.round(r.next() * 2),
];

/** Honest, but for a stretch of tasks on which only the first key is pressed. */
export function tiredFor(random: Random, from: number, length: number): Way {
  const usual = honest(random);
  return (task, nth, r) =>
    nth >= from && nth < from + length ? [LABELS[0], 4] : usual(task, nth, r);
}

/** Two accounts of one person who does not work well: the second repeats the first. */
export function twoAccounts(random: Random): [Way, Way] {
  const given = new Map<string, string>();
  const usual = honest(random, { skill: 0.35 });
  const once: Way = (task, nth, r) => {
    const [answer, seconds] = usual(task, nth, r);
    const said = given.get(task.id) ?? (r.next() < 0.15 ? r.pick(LABELS, [1, 1, 1, 1]) : answer);
    given.set(task.id, said);
    return [r.next() < 0.03 ? answer : said, seconds];
  };
  return [once, once];
}

export type Setup = {
  people: number;
  /** tasks each of them does */
  each: number;
  overlap: number;
  /** one in this many of a person's tasks is gold; everybody gets the same ones */
  goldEvery?: number;
  batches?: number;
  /** each batch is for a part of the people only */
  teams?: boolean;
  /** the tasks of a batch are sorted by what they are about */
  sorted?: boolean;
  /** the median length of the texts */
  length?: number;
  /** people who are not honest, first in the list */
  odd?: Way[];
  /** instead of `honest` */
  usual?: (random: Random) => Way;
};

export function madeUpProject(seed: number, setup: Setup) {
  const random = numbers(seed);
  const { people, each, overlap, goldEvery = 0, batches = 4, length = 500 } = setup;
  const names = Array.from({ length: people }, (_, i) => `p${i}`);
  const ways = names.map((_, i) => setup.odd?.[i] ?? (setup.usual ?? honest)(random));
  const activity = names.map(() => 0.5 + random.next());
  const perBatch = Math.ceil((people * each) / overlap / batches);
  const goldGap = Math.max(2, Math.round((goldEvery * people) / overlap));

  const work: Work[] = [];
  const tasks = new Map<string, WorkTask>();
  const done = names.map(() => 0);
  let clock = 0;
  let position = 0;
  const handIn = (task: MadeUpTask, who: number) => {
    const [answer, seconds] = ways[who](task, done[who], random);
    done[who] += 1;
    clock += 1;
    const known = task.gold;
    work.push({
      person: names[who],
      task: task.id,
      at: clock,
      answer,
      labels: [answer],
      seconds,
      wrong: known && answer !== task.truth ? answer : null,
      score: known ? Number(answer === task.truth) : null,
      recent: true,
    });
  };

  for (let batch = 0; batch < batches; batch += 1) {
    // another mix in every batch
    const mix = LABELS.map(() => 0.1 + random.next() ** 2 * 2);
    const hardness = 0.05 + random.next() * 0.15;
    const members = names
      .map((_, i) => i)
      .filter((i) => !setup.teams || people < 4 || i % 2 === batch % 2);
    const batchTasks = Array.from({ length: perBatch }, (): MadeUpTask => {
      const truth = random.pick(LABELS, mix);
      return {
        id: '',
        batch,
        gold: false,
        truth,
        // most are clear, some split everybody
        hard: random.next() < hardness * 2 ? random.next() * 0.9 : 0.01,
        misleading: random.pick(
          LABELS,
          LABELS.map((l) => (l === truth ? 0 : 1)),
        ),
        length: Math.round(length * Math.exp(random.normal() * 0.8)),
        position: 0,
      };
    });
    if (setup.sorted) batchTasks.sort((a, b) => a.truth.localeCompare(b.truth));
    for (const task of batchTasks) {
      position += 1;
      task.position = position;
      task.id = `t${position}`;
      task.gold = goldEvery > 0 && position % goldGap === 0;
      tasks.set(task.id, {
        place: task.gold ? null : `${batch}:${Math.floor(position / 25)}`,
        length: task.length,
        right: task.gold ? [task.truth] : null,
        judged: task.gold,
      });
      if (task.gold) {
        for (const who of members) handIn(task, who);
        continue;
      }
      const weights = members.map((i) => activity[i]);
      const took = new Set<number>();
      while (took.size < Math.min(overlap, members.length)) {
        const who = random.pick(members, weights);
        if (!took.has(who)) handIn(task, who);
        took.add(who);
      }
    }
  }
  return { work, tasks, names };
}
