import { describe, expect, it } from 'vitest';

import {
  FALSE_ALARMS,
  findSigns,
  logChance,
  type Finding,
  type SignKind,
  type Work,
  type WorkTask,
} from '~/domain/sign-statistics';

import {
  honest,
  LABELS,
  madeUpProject,
  misreads,
  numbers,
  picksAny,
  pressesOne,
  tiredFor,
  twoAccounts,
  type Setup,
  type Way,
} from './made-up-people';

const SLOW = 60_000;

/**
 * Looks at `runs` made-up projects and counts: how many of the odd people
 * something was found about, and how many of the honest ones.
 */
function counted(runs: number, make: (seed: number) => Setup) {
  const result = { people: 0, honestFound: 0, odd: 0, oddFound: 0 };
  const kinds: Partial<Record<SignKind, number>> = {};
  for (let run = 1; run <= runs; run += 1) {
    const setup = make(run);
    const odd = setup.odd?.length ?? 0;
    const { work, tasks } = madeUpProject(run * 7919, setup);
    const found = findSigns(work, tasks).findings.filter((f) => f.sure);
    const about = new Set(found.flatMap((f) => [f.person, f.other ?? f.person]));
    const isOdd = (person: string) => Number(person.slice(1)) < odd;
    result.people += setup.people - odd;
    result.odd += odd;
    result.oddFound += [...about].filter(isOdd).length;
    result.honestFound += [...about].filter((person) => !isOdd(person)).length;
    for (const { kind } of found) kinds[kind] = (kinds[kind] ?? 0) + 1;
  }
  return { ...result, kinds };
}

describe('honest teams', () => {
  const TEAMS: Array<[people: number, runs: number]> = [
    [5, 60],
    [20, 10],
    [100, 2],
  ];
  const WORK: Array<[string, Omit<Setup, 'people' | 'each'>]> = [
    ['one answer to a task', { overlap: 1 }],
    ['two answers to a task', { overlap: 2 }],
    ['three, batches for one half of the people each', { overlap: 3, teams: true }],
    ['one, batches for one half each, sorted by topic', { overlap: 1, teams: true, sorted: true }],
  ];
  for (const [people, runs] of TEAMS) {
    it.each(WORK)(
      `${people} people, %s: nobody`,
      (_name, setup) => {
        const found = counted(runs, () => ({
          people,
          each: 400,
          goldEvery: 20,
          length: 900,
          ...setup,
        }));
        expect(found).toMatchObject({ people: people * runs, honestFound: 0 });
      },
      SLOW,
    );
  }

  it('people who take one label for another are not careless', () => {
    // a third of these gives most tasks of one topic another label, always the same
    const usual = (random: ReturnType<typeof numbers>): Way =>
      random.next() < 0.3 ? misreads(random) : honest(random);
    const same = counted(60, () => ({ people: 5, each: 400, overlap: 2, goldEvery: 20, usual }));
    const near = counted(60, () => ({ people: 5, each: 400, overlap: 1, goldEvery: 20, usual }));
    // it cannot always be told apart where nobody else did the task
    expect(same.honestFound).toBe(0);
    expect(near.honestFound).toBeLessThanOrEqual(1);
  });
});

describe('honest reasons for odd numbers', () => {
  const base = { people: 5, each: 300, overlap: 2, goldEvery: 15 };

  it('a skilled person who is much faster than the rest', () => {
    const slow = (random: ReturnType<typeof numbers>) => honest(random, { reading: 15 });
    const found = counted(30, (seed) => ({
      ...base,
      length: 1500,
      usual: slow,
      // sees after a line or two what it is, and is right
      odd: [honest(numbers(seed), { reading: 160, skill: 5 })],
    }));
    expect(found).toMatchObject({ odd: 30, oddFound: 0, honestFound: 0 });
  });

  it('short texts, however fast', () => {
    const found = counted(20, (seed) => ({
      ...base,
      length: 60,
      odd: [honest(numbers(seed), { reading: 1000 })],
    }));
    expect(found.oddFound).toBe(0);
  });

  it('few tasks, whatever is done with them', () => {
    const found = counted(20, (seed) => ({
      ...base,
      goldEvery: 0,
      each: 25,
      odd: [pressesOne(numbers(seed), 1)],
    }));
    expect(found.oddFound).toBe(0);
  });

  it('two people who agree because both are right', () => {
    const found = counted(30, (seed) => ({
      ...base,
      goldEvery: 3,
      odd: [honest(numbers(seed), { skill: 50 }), honest(numbers(seed), { skill: 50 })],
    }));
    expect(found).toMatchObject({ oddFound: 0, honestFound: 0 });
  });

  it('gold tasks that mislead everybody, or have a wrong expected answer', () => {
    const { work, tasks } = madeUpProject(3, { ...base, goldEvery: 3 });
    const wrongGold = new Set([...tasks].filter(([, t]) => t.judged).map(([id]) => id));
    const changed = work.map((w) =>
      wrongGold.has(w.task) && w.wrong === null ? { ...w, wrong: w.answer, score: 0 } : w,
    );
    expect(findSigns(changed, tasks).findings).toEqual([]);
  });

  it('the careful one in a team where most are careless', () => {
    for (const goldEvery of [0, 15]) {
      const found = counted(30, (seed) => ({
        ...base,
        goldEvery,
        odd: [1, 2, 3].map((i) => pressesOne(numbers(seed + i), 1, 6)),
      }));
      expect(found.honestFound).toBe(0);
    }
  });

  it('a project with only two people cannot say who of them is odd', () => {
    const found = counted(20, (seed) => ({
      ...base,
      people: 2,
      odd: [pressesOne(numbers(seed), 0.8)],
    }));
    expect(found.honestFound).toBe(0);
  });
});

describe('careless people', () => {
  const RUNS = 20;
  const team = (people: number, overlap: number, odd: (seed: number) => Way[], more = {}) =>
    counted(people > 5 ? RUNS / 2 : RUNS, (seed) => ({
      people,
      each: 300,
      overlap,
      goldEvery: 15,
      odd: odd(seed),
      ...more,
    }));

  it.each([
    [5, 1],
    [5, 2],
    [20, 1],
    [20, 2],
  ])(
    'always the first key, team of %i, %i answers to a task: all are found',
    (people, overlap) => {
      for (const share of [1, 0.8]) {
        const found = team(people, overlap, (seed) => [pressesOne(numbers(seed), share)]);
        expect(found.oddFound).toBe(found.odd);
        expect(found.kinds.LABELS).toBe(found.odd);
        expect(found.honestFound).toBe(0);
      }
    },
    SLOW,
  );

  it('any key in a moment is found by the time it takes, not by the labels', () => {
    const found = team(5, 2, () => [picksAny]);
    expect(found).toMatchObject({ oddFound: RUNS, honestFound: 0, kinds: { PACE: RUNS } });
    expect(found.kinds.LABELS).toBeUndefined();
  });

  it('a stretch of 80 tasks with one label in otherwise honest work: most are found', () => {
    const found = team(5, 1, (seed) => [tiredFor(numbers(seed), 100, 80)]);
    expect(found.oddFound).toBeGreaterThanOrEqual(RUNS * 0.75);
    expect(found.honestFound).toBe(0);
  });

  it('two accounts that hand in the same: found with enough known answers, silent without', () => {
    const many = team(5, 2, (seed) => twoAccounts(numbers(seed)), { goldEvery: 3 });
    expect(many.kinds.PAIR).toBeGreaterThanOrEqual(RUNS * 0.75);
    expect(many.honestFound).toBe(0);
    const few = team(5, 2, (seed) => twoAccounts(numbers(seed)), { goldEvery: 20 });
    expect(few.oddFound).toBe(0);
  });

  it('two people who both press the first key are not said to copy each other', () => {
    const found = team(20, 2, (seed) => [1, 2].map((i) => pressesOne(numbers(seed + i), 1, 6)), {
      goldEvery: 4,
    });
    expect(found.oddFound).toBe(found.odd);
    expect(found.kinds.PAIR).toBeUndefined();
  });
});

describe('the threshold', () => {
  it('is never more lenient than the exact chance', () => {
    const exact = (n: number, from: number, p: number) => {
      let sum = 0;
      for (let k = from; k <= n; k += 1) {
        let term = p ** k * (1 - p) ** (n - k);
        for (let i = 0; i < k; i += 1) term *= (n - i) / (i + 1);
        sum += term;
      }
      return sum;
    };
    for (const [n, k, p] of [
      [40, 30, 0.5],
      [60, 60, 0.6],
      [100, 40, 0.2],
    ]) {
      expect(Math.exp(logChance(k / n, p, n))).toBeGreaterThan(exact(n, k, p) * 0.999);
    }
    expect(logChance(0.4, 0.5, 100)).toBe(0);
    expect(logChance(1, 1, 100)).toBe(0);
  });

  /** Teams of five with tasks of their own, and in the first one somebody with a label on `hits` of 60. */
  const crowd = (teams: number, hits: number) => {
    const work: Work[] = [];
    const tasks = new Map<string, WorkTask>();
    for (let i = 0; i < 60 * teams; i += 1) {
      const team = Math.floor(i / 60);
      const task = `t${i}`;
      tasks.set(task, { place: null, length: null, right: null, judged: false });
      for (let p = 0; p < 5; p += 1) {
        const odd = team === 0 && p === 0;
        const first = odd ? i < hits : (i * 7 + p * 3) % 10 < 4;
        const answer = first ? 'a' : 'b';
        work.push({
          person: `p${team * 5 + p}`,
          task,
          at: i,
          answer,
          labels: [answer],
          seconds: null,
          wrong: null,
          score: null,
          recent: true,
        });
      }
    }
    return findSigns(work, tasks);
  };

  it('gets stricter with every comparison: what is a sign among 5 is none among 200', () => {
    const [small, large] = [crowd(1, 52), crowd(40, 52)];
    expect(large.comparisons).toBeGreaterThan(small.comparisons * 30);
    expect(small.findings).toMatchObject([{ person: 'p0', kind: 'LABELS', sure: true }]);
    // one that is there already may stay, a new one is not made
    expect(large.findings).toMatchObject([{ person: 'p0', kind: 'LABELS', sure: false }]);
    expect(FALSE_ALARMS).toBeLessThanOrEqual(0.001);
  });
});

describe('what a finding holds', () => {
  const setup: Setup = { people: 5, each: 300, overlap: 2, goldEvery: 15 };
  const project = madeUpProject(11, { ...setup, odd: [pressesOne(numbers(1), 1, 20)] });

  it('is about the odd person only: the label, the numbers and the tasks behind it', () => {
    const { findings } = findSigns(project.work, project.tasks);
    expect(findings).toHaveLength(1);
    const [finding] = findings as [Extract<Finding, { kind: 'LABELS' }>];
    const own = project.work.filter((w) => w.person === 'p0');
    expect(finding).toMatchObject({ kind: 'LABELS', person: 'p0', other: null, sure: true });
    expect(finding.facts).toMatchObject({
      label: LABELS[0],
      count: finding.tasks,
      tasks: finding.tasks,
      compared: 'same',
    });
    expect(finding.evidence).toHaveLength(finding.facts.count);
    expect(finding.until).toBe(Math.max(...own.map((w) => w.at)));
  });

  it('does not come back for the work a decision was about, only for as much that is new', () => {
    const [first] = findSigns(project.work, project.tasks).findings;
    const decided = [
      { kind: first.kind, person: 'p0', other: null, until: first.until, tasks: first.tasks },
    ];
    expect(findSigns(project.work, project.tasks, decided).findings).toEqual([]);
    // decided when a third of it was there: the rest is new, and enough
    const own = project.work.filter((w) => w.person === 'p0');
    const third = Math.floor(own.length / 3);
    const early = [{ ...decided[0], until: own[third].at, tasks: third }];
    expect(findSigns(project.work, project.tasks, early).findings).toMatchObject([
      { kind: 'LABELS', person: 'p0' },
    ]);
    // decided when two thirds were there: the last third is not as much
    const late = [{ ...decided[0], until: own[third * 2].at, tasks: third * 2 }];
    expect(findSigns(project.work, project.tasks, late).findings).toEqual([]);
    // and it says nothing about anybody else
    const others = [{ ...decided[0], person: 'p1' }];
    expect(findSigns(project.work, project.tasks, others).findings).toHaveLength(1);
  });

  it('keeps two people apart from what each of them did', () => {
    const pair = madeUpProject(5, { ...setup, goldEvery: 3, odd: twoAccounts(numbers(4)) });
    const [found] = findSigns(pair.work, pair.tasks).findings;
    expect(found).toMatchObject({ kind: 'PAIR', person: 'p0', other: 'p1' });
    const decided = { kind: 'PAIR' as const, person: 'p1', other: 'p0' };
    const { until, tasks } = found;
    expect(findSigns(pair.work, pair.tasks, [{ ...decided, until, tasks }]).findings).toEqual([]);
  });

  it('is nothing when there is no work', () => {
    expect(findSigns([], new Map())).toEqual({ findings: [], comparisons: 0 });
  });
});
