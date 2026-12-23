/**
 * Practice in the demo: three reviews that people tend to get wrong, and two
 * products for the tree of categories. Everybody has done the first review, and
 * most got it wrong at first, so the members page has something to say. The
 * first annotator has the rest still to do.
 */
import type { Prisma, PrismaClient } from '@prisma/client';

import { practiceFeedback } from '../app/domain/practice';
import { parseTaskSchema } from '../app/domain/task-schema';

const HOUR = 3600_000;

type Example = {
  data: Record<string, string>;
  /** the right label */
  right: string;
  explanation: string;
  /** what the annotators said at first, in their order; whoever is missing has not done it */
  first?: string[];
};

const ROUNDS: Record<string, Example[]> = {
  'Product review sentiment': [
    {
      data: {
        text: 'Great, another charger that dies after two weeks. Exactly what I needed before my holiday.',
      },
      right: 'negative',
      explanation: `This is **negative**, although it starts with "Great" and ends with "exactly what I needed".

The customer means the opposite of these words. What they *tell* is that the charger broke after two weeks, and a defect makes a review negative.

When the words and the story do not fit together, go by what happened to the product.`,
      first: ['negative', 'positive', 'positive'],
    },
    {
      data: {
        text: 'The parcel came four days late and the box was torn. The lamp itself is lovely, bright and easy to put together.',
      },
      right: 'positive',
      explanation: `This is **positive**. The instructions say to ignore complaints about the delivery unless the review talks about nothing else, and here it goes on to the lamp.

- late, torn box: the delivery, which does not count
- lovely, bright, easy to put together: the product, and all of it good`,
      first: ['positive', 'positive', 'neutral'],
    },
    {
      data: {
        text: 'Does what it says. The sound is good for the price, but the battery is weaker than that of my old one.',
      },
      right: 'neutral',
      explanation: `This is **neutral**: one good thing, one bad thing, and no word on which of them matters more.

It would be negative if the battery were a reason to send the product back, and positive if the customer said that they would buy it again.`,
      first: ['neutral', 'negative', 'neutral'],
    },
  ],
  'Product categories': [
    {
      data: { title: 'Chukkas, suede, ankle high, with rubber sole' },
      right: 'shoes',
      explanation: `The right place to stop is **Shoes**.

Boots reach *over* the ankle and these only reach the ankle. Trainers have a flat rubber sole, and the text says nothing about how flat it is. When the text does not settle it, stop at the branch and do not guess.`,
    },
    {
      data: { title: 'Waxed laces for hiking boots, 150 cm, one pair' },
      right: 'shoes',
      explanation: `An accessory goes with the thing it is for, and stops at the branch: laces are **Shoes**.

**Boots** looks closer, because the word is in the title. But the product is not a pair of boots.`,
    },
  ],
};

export async function seedPractice(
  prisma: PrismaClient,
  orgId: string,
  people: { annotators: string[] },
): Promise<void> {
  const now = Date.now();
  for (const [name, examples] of Object.entries(ROUNDS)) {
    const project = await prisma.project.findFirstOrThrow({
      where: { orgId, name },
      include: { instructionVersions: { orderBy: { number: 'desc' }, take: 1 } },
    });
    const schema = parseTaskSchema(project.schema);
    if (!schema.ok) throw new Error(`The schema of ${name} cannot be read`);
    for (const [i, { data, right, explanation, first = [] }] of examples.entries()) {
      const answer = { labels: [right] };
      await prisma.practiceTask.create({
        data: {
          projectId: project.id,
          position: i + 1,
          data,
          answer,
          explanation,
          answers: {
            create: first.flatMap(
              (label, who): Prisma.PracticeAnswerUncheckedCreateWithoutPracticeTaskInput[] => {
                // the first annotator has only begun
                if (who === 0 && i > 0) return [];
                const given = { labels: [label] };
                const isRight = practiceFeedback(schema.schema, data, answer, given).right;
                const at = new Date(now - (50 - i * 2 - who) * HOUR);
                return [
                  {
                    userId: people.annotators[who],
                    firstAnswer: given,
                    firstRight: isRight,
                    firstAt: at,
                    instructions: project.instructionVersions.at(0)?.number ?? null,
                    // whoever was wrong tried again and got it
                    lastAnswer: answer,
                    lastRight: true,
                    lastAt: isRight ? at : new Date(at.getTime() + 60_000),
                    tries: isRight ? 1 : 2,
                  },
                ];
              },
            ),
          },
        },
      });
    }
  }
}
