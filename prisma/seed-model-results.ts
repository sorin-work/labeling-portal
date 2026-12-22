/**
 * A demo project that compares four models, for the page with the results by
 * model. The import file named the model behind each response, and the project
 * hides those two columns from the people who judge.
 */
import { randomUUID } from 'node:crypto';

import type { Prisma, PrismaClient } from '@prisma/client';

import type { PairwiseAnswer } from '../app/domain/answers';
import { consensus } from '../app/domain/consensus';
import { SCHEMA_TEMPLATES } from '../app/domain/task-schema';

const TASKS = 180;
const RATE_CENTS = 25;
const SCHEMA = SCHEMA_TEMPLATES.pairwise;

/** Made-up models, and how strong each is: twice the number wins two of three. */
const MODELS = [
  { name: 'cedar-large', strength: 3.2 },
  { name: 'cedar-small', strength: 1.4 },
  { name: 'maple-2', strength: 2.6 },
  { name: 'willow-mini', strength: 0.8 },
];
const PAIRS = [
  [0, 1],
  [2, 0],
  [3, 1],
  [1, 2],
  [0, 3],
  [2, 3],
];

const QUESTIONS: Array<[topic: string, prompt: string, short: string, long: string]> = [
  [
    'code',
    'How do I read the last {n} lines of a file in a shell?',
    'tail -n {n} file.txt',
    'Use `tail -n {n} file.txt`. Add `-f` to keep watching the file while it grows.',
  ],
  [
    'code',
    'How do I get {n} random rows from a PostgreSQL table?',
    'SELECT * FROM t ORDER BY random() LIMIT {n};',
    '`ORDER BY random() LIMIT {n}` works on a small table. On a large one, look at TABLESAMPLE.',
  ],
  [
    'cooking',
    'How long do I boil {n} eggs for a soft yolk?',
    'Six minutes.',
    'About six and a half minutes from the moment the water boils again, then into cold water.',
  ],
  [
    'cooking',
    'How much rice do I need for {n} people?',
    'Around 75 g of dry rice each.',
    'Count 75 g of dry rice for each person as a main dish, and 50 g as a side.',
  ],
  [
    'travel',
    'What should I pack for {n} days in the mountains?',
    'Warm layers, a rain jacket and good shoes.',
    'Layers you can take off, a rain jacket, worn-in boots, a map, and more water than you expect.',
  ],
];

// numbers of its own, so that this file changes nothing in the other seed data
let seed = 11;
function rand(): number {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
}
const score = (strength: number) =>
  Math.max(1, Math.min(5, Math.round(2 + strength / 1.6 + (rand() - 0.5) * 2)));

export async function seedModelResults(
  prisma: PrismaClient,
  orgId: string,
  people: { reviewer: string; annotators: string[] },
) {
  const start = Date.now() - 6 * 24 * 3600_000;
  const project = await prisma.project.create({
    data: {
      orgId,
      name: 'Four assistants compared',
      description: 'Which of two answers is better? The results page says which model wins.',
      instructions:
        '# Which answer is better?\n\nRead the question first and both answers to the end. Choose the one you would rather have got. Length alone is no reason.\n',
      kind: 'PAIRWISE',
      schema: SCHEMA,
      modelColumns: { a: 'model_a', b: 'model_b' },
      status: 'ACTIVE',
      overlap: 2,
      timeLimitMinutes: 20,
      reviewRequired: false,
      payMode: 'PER_TASK',
      rateCents: RATE_CENTS,
      members: {
        create: [people.reviewer, ...people.annotators].map((userId) => ({ userId })),
      },
    },
  });
  const batch = await prisma.batch.create({
    data: { projectId: project.id, name: 'First comparison', format: 'JSONL' },
  });

  const tasks: Prisma.TaskCreateManyInput[] = [];
  const assignments: Prisma.AssignmentCreateManyInput[] = [];
  for (let i = 0; i < TASKS; i++) {
    const [topic, prompt, short, long] = QUESTIONS[i % QUESTIONS.length];
    const text = (template: string) => template.replaceAll('{n}', String(2 + (i % 9)));
    const pair = PAIRS[i % PAIRS.length];
    // every pair on both sides equally often
    const [a, b] = i % 12 < 6 ? pair : [pair[1], pair[0]];
    const [left, right] = [MODELS[a], MODELS[b]];
    const taskId = randomUUID();
    const answers = [0, 1].map((n): PairwiseAnswer => {
      const chance = left.strength / (left.strength + right.strength);
      const preference = rand() < 0.1 ? 'tie' : rand() < chance ? 'A' : 'B';
      const scores = (strength: number) =>
        Object.fromEntries(SCHEMA.dimensions.map(({ key }) => [key, score(strength)]));
      const at = new Date(start + i * 20 * 60_000 + n * 9 * 60_000);
      const answer: PairwiseAnswer = {
        preference,
        scores: { a: scores(left.strength), b: scores(right.strength) },
        rationale:
          preference === 'tie'
            ? 'Both say the same thing and both are right.'
            : `Response ${preference} answers what was asked and says why.`,
      };
      assignments.push({
        projectId: project.id,
        taskId,
        userId: people.annotators[(i + n) % people.annotators.length],
        status: 'SUBMITTED',
        claimedAt: new Date(at.getTime() - 90_000),
        expiresAt: new Date(at.getTime() + 20 * 60_000),
        submittedAt: at,
        rateCents: RATE_CENTS,
        payMode: 'PER_TASK',
        payableAt: at,
        activeSeconds: 60 + Math.floor(rand() * 60),
        answer: answer as unknown as Prisma.InputJsonValue,
        reviewStatus: 'NOT_REQUIRED',
      });
      return answer;
    });
    const merged = consensus(SCHEMA, answers);
    tasks.push({
      id: taskId,
      projectId: project.id,
      batchId: batch.id,
      externalId: `pair-${i + 1}`,
      position: i + 1,
      data: {
        id: `pair-${i + 1}`,
        prompt: text(prompt),
        response_a: text(i % 2 ? short : long),
        response_b: text(i % 2 ? long : short),
        topic,
        model_a: left.name,
        model_b: right.name,
      },
      status: 'COMPLETE',
      completedAt: new Date(start + i * 20 * 60_000 + 10 * 60_000),
      consensus: (merged.answer ?? undefined) as Prisma.InputJsonValue | undefined,
      agreement: merged.agreement,
    });
  }
  await prisma.task.createMany({ data: tasks });
  await prisma.assignment.createMany({ data: assignments });
}
