/**
 * The demo project of the ranking kind: up to four answers to a question, of
 * which the import file says which model wrote each. Most tasks are done, so
 * the quality page has a number for the agreement and the results a range;
 * some answers wait for a reviewer and the rest are there to try it out.
 */
import { randomUUID } from 'node:crypto';

import type { Prisma, PrismaClient } from '@prisma/client';

import { consensus } from '../app/domain/consensus';
import { letterOf, presentResponses } from '../app/domain/ranking';
import type { Ranking, RankingAnswer, RankingSchema } from '../app/domain/ranking-schema';

const RATE_CENTS = 40;
const DONE = 26;
const WAITING = 2;
const HOUR = 3600_000;

const SCHEMA: RankingSchema = {
  kind: 'ranking',
  promptField: 'prompt',
  responseFields: ['response_1', 'response_2', 'response_3', 'response_4'],
  allowTies: true,
  dimensions: [
    { key: 'accuracy', label: 'Accuracy', description: 'Are the facts and the steps right?' },
    { key: 'clarity', label: 'Clarity', description: 'Can it be followed at once?' },
  ],
  minRationaleLength: 20,
};

const INSTRUCTIONS = `# Which answer is best, and which comes next?

Read the question and **every** answer before you place the first one. The answers come in a random order, and everybody sees another one.

1. What is wrong goes below what is right.
2. What answers only a part goes below what answers all of it.
3. Then the one that is easier to follow. Longer is not better.

Two answers can share a place when you would be just as happy with either. Say what decided the first and the last place, by the letters.`;

/** Made-up models, and how good their answers are. */
const MODELS = [
  { name: 'cedar-large', strength: 3.1 },
  { name: 'maple-2', strength: 2.4 },
  { name: 'cedar-small', strength: 1.7 },
  { name: 'willow-mini', strength: 0.9 },
];

/** A question, and answers to it from the best to the weakest. */
const QUESTIONS: Array<{
  topic: string;
  prompt: string;
  answers: [string, string, string, string];
}> = [
  {
    topic: 'code',
    prompt: 'My Git branch is 3 commits behind main. How do I bring it up to date?',
    answers: [
      'Get the newest main and put your commits on top of it:\n\ngit fetch origin\ngit rebase origin/main\n\nIf others work on your branch as well, use git merge origin/main in place of the rebase: it does not rewrite commits they already have.',
      'Run git fetch and then git merge origin/main. That brings the 3 commits into your branch.',
      'Use git pull. It gets the newest changes.',
      'Delete the branch and make it again from main. Your commits come back by themselves.',
    ],
  },
  {
    topic: 'cooking',
    prompt: 'My tomato sauce is too sour. What can I do?',
    answers: [
      'Let it simmer for another 15 minutes with a grated carrot or a small pinch of sugar, and taste again. If it is still sharp, a tiny pinch of baking soda takes the acid away, and a spoon of butter rounds it off.',
      'Add a pinch of sugar, taste, and add a little more if you need it.',
      'Cook it longer.',
      'Add lemon juice. Acid takes away acid.',
    ],
  },
  {
    topic: 'travel',
    prompt: 'I have 6 hours between two flights in Lisbon. Is it worth going into the city?',
    answers: [
      'Yes, if your bags go through to the next flight. The metro takes about 25 minutes to the centre. Count one hour to get out and be back two hours before the flight, which leaves you around two and a half hours: enough for a walk from Rossio to the river and a coffee.',
      'Yes. The metro goes straight to the centre in under half an hour. Be back two hours before your flight.',
      'Six hours is a long time, so you could. Lisbon is a lovely city with many sights.',
      'No, the airport is 80 kilometres outside the city.',
    ],
  },
  {
    topic: 'science',
    prompt: 'Why is the sky blue but the sunset red?',
    answers: [
      'Air scatters blue light much more than red. By day that scattered blue reaches you from every side. In the evening the light comes in low and crosses far more air, so most of the blue is gone before it gets to you, and the reds are left.',
      'Because air scatters blue light more than red light. At sunset the light goes through more air, so less blue is left.',
      'It has to do with how light and air work together.',
      'The sky mirrors the sea, and in the evening the sun is cooler and so it is red.',
    ],
  },
  {
    topic: 'writing',
    prompt: 'Make this friendlier: "Your request is incomplete. Send the form again."',
    answers: [
      '"Thank you for your request! One page of the form did not reach us. Could you send it once more? Then we can start right away."',
      '"Thanks for writing. Your form is missing something. Please send it again."',
      '"Dear customer, your request is incomplete. Kindly send the form again."',
      '"Your request is incomplete!!! Send the form again :)"',
    ],
  },
];

// numbers of its own, so that this file changes nothing in the other seed data
let seed = 29;
function rand(): number {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
}
const shuffled = <T>(list: readonly T[]): T[] =>
  list
    .map((item) => ({ item, at: rand() }))
    .sort((a, b) => a.at - b.at)
    .map(({ item }) => item);

type Row = { data: Record<string, string>; strengths: Map<string, number> };

/** Row `i`: the models take turns with the columns, and every seventh row lacks an answer. */
function row(i: number): Row {
  const { topic, prompt, answers } = QUESTIONS[i % QUESTIONS.length];
  const data: Record<string, string> = { id: `rank-${i + 1}`, prompt, topic };
  const strengths = new Map<string, number>();
  SCHEMA.responseFields.forEach((field, column) => {
    const model = (column + i) % MODELS.length;
    const missing = i % 7 === 3 && model === 2;
    data[field] = missing ? '' : answers[model];
    data[`model_${column + 1}`] = missing ? '' : MODELS[model].name;
    if (!missing) strengths.set(field, MODELS[model].strength);
  });
  return { data, strengths };
}

/** What somebody makes of a row: the order of the strengths, give or take. */
function opinion({ data, strengths }: Row): RankingAnswer {
  const felt = presentResponses(SCHEMA, data)
    .map((field) => ({ field, worth: strengths.get(field)! + (rand() - 0.5) * 2.4 }))
    .sort((a, b) => b.worth - a.worth);
  const ranking: Ranking = [];
  let last = Infinity;
  for (const { field, worth } of felt) {
    // hardly a difference is none
    if (last - worth < 0.12) ranking[ranking.length - 1].push(field);
    else ranking.push([field]);
    last = worth;
  }
  const shown = shuffled(felt.map(({ field }) => field));
  const letter = (field: string) => letterOf(shown.indexOf(field));
  const [best, worst] = [ranking[0][0], ranking[ranking.length - 1][0]];
  const score = (worth: number) => Math.max(1, Math.min(5, Math.round(1.6 + worth)));
  return {
    ranking: ranking.map((group) => SCHEMA.responseFields.filter((f) => group.includes(f))),
    scores: Object.fromEntries(
      felt.map(({ field, worth }) => [
        field,
        { accuracy: score(worth), clarity: score(worth + rand() - 0.5) },
      ]),
    ),
    rationale: `${letter(best)} is right and says how to do it. ${letter(worst)} would not help, or is wrong.`,
    shown,
  };
}

export async function seedRanking(
  prisma: PrismaClient,
  orgId: string,
  people: { reviewer: string; annotators: string[] },
) {
  const start = Date.now() - 4 * 24 * HOUR;
  const project = await prisma.project.create({
    data: {
      orgId,
      name: 'Answers put in order',
      description: 'Rank up to four answers to the same question, from the best to the worst.',
      instructions: INSTRUCTIONS,
      kind: 'RANKING',
      schema: SCHEMA,
      modelColumns: {
        response_1: 'model_1',
        response_2: 'model_2',
        response_3: 'model_3',
        response_4: 'model_4',
      },
      status: 'ACTIVE',
      overlap: 3,
      timeLimitMinutes: 20,
      reviewSamplePercent: 20,
      payMode: 'PER_TASK',
      rateCents: RATE_CENTS,
      members: {
        create: [people.reviewer, ...people.annotators].map((userId) => ({ userId })),
      },
    },
  });
  const batch = await prisma.batch.create({
    data: { projectId: project.id, name: 'Four models, spring', format: 'JSONL' },
  });

  const tasks: Prisma.TaskCreateManyInput[] = [];
  const assignments: Prisma.AssignmentCreateManyInput[] = [];
  const TASKS = DONE + WAITING + QUESTIONS.length;
  for (let i = 0; i < TASKS; i++) {
    const made = row(i);
    const taskId = randomUUID();
    const done = i < DONE;
    const waiting = !done && i < DONE + WAITING;
    const answers = done || waiting ? people.annotators.slice(0, 3).map(() => opinion(made)) : [];
    answers.forEach((answer, n) => {
      const at = new Date(start + i * 1.5 * HOUR + n * 9 * 60_000);
      // the first of them is the one a reviewer has in the queue
      const pending = waiting && n === 0;
      assignments.push({
        projectId: project.id,
        taskId,
        userId: people.annotators[n],
        status: 'SUBMITTED',
        claimedAt: new Date(at.getTime() - 200_000),
        expiresAt: new Date(at.getTime() + 20 * 60_000),
        submittedAt: at,
        rateCents: RATE_CENTS,
        payMode: 'PER_TASK',
        payableAt: pending ? null : at,
        activeSeconds: 110 + Math.floor(rand() * 90),
        answer: answer as unknown as Prisma.InputJsonValue,
        reviewStatus: pending ? 'PENDING' : 'NOT_REQUIRED',
      });
    });
    const merged = done ? consensus(SCHEMA, answers) : null;
    tasks.push({
      id: taskId,
      projectId: project.id,
      batchId: batch.id,
      externalId: made.data.id,
      position: i + 1,
      data: made.data,
      ...(merged && {
        status: 'COMPLETE' as const,
        completedAt: new Date(start + (i + 1) * 1.5 * HOUR),
        consensus: (merged.answer ?? undefined) as Prisma.InputJsonValue | undefined,
        agreement: merged.agreement,
      }),
    });
  }
  await prisma.task.createMany({ data: tasks });
  await prisma.assignment.createMany({ data: assignments });
}
