/**
 * A demo project whose labels are a tree: products put into the categories of
 * the template of the same name. The answers show what half right means: the
 * same label, two labels of one branch, a stop at the branch, and two that
 * have nothing in common. Some products are left to label.
 */
import type { Prisma, PrismaClient } from '@prisma/client';

import { BUILTIN_TEMPLATES } from '../app/domain/builtin-templates';
import { consensus } from '../app/domain/consensus';
import { scoreAgainstGold } from '../app/domain/gold';

const HOUR = 3600_000;
const RATE_CENTS = 5;

type Row = {
  title: string;
  /** what the annotators picked, the first two of them unless it is a gold task */
  picked?: string[];
  gold?: string;
};

const ROWS: Row[] = [
  { title: 'Winter boots with laces, black leather, size 41', picked: ['boots', 'boots'] },
  { title: 'Cast iron frying pan, 28 cm', picked: ['pans', 'pans'] },
  { title: 'Slip-on summer shoes, open at the heel', picked: ['sandals', 'trainers'] },
  { title: 'Rain jacket with hood, reaches over the hip', picked: ['coats', 'jackets'] },
  { title: 'Shoes, size 42, used once', picked: ['shoes', 'shoes'] },
  { title: 'Running shoes for women, size 38', picked: ['trainers', 'shoes'] },
  { title: 'Electric kettle, 1.7 litres, switches itself off', picked: ['kettles', 'kettles'] },
  { title: 'Hand blender with two speeds', picked: ['appliances_other', 'appliances_other'] },
  { title: 'Wool hat with ear flaps', picked: ['clothing_other', 'clothing_other'] },
  { title: 'Gardening gloves, one size', picked: ['garden_tools', 'clothing_other'] },
  { title: 'Folding bench for the terrace', picked: ['garden_furniture', 'garden_furniture'] },
  { title: 'Tomato seeds, 20 pieces', picked: ['plants', 'plants'] },
  {
    title: 'Ankle boots with a zip, brown',
    gold: 'boots',
    picked: ['boots', 'boots', 'shoes'],
  },
  {
    title: 'Springform tin for cakes, 26 cm',
    gold: 'baking_tins',
    picked: ['baking_tins', 'pans', 'baking_tins'],
  },
  { title: 'Stock pot with glass lid, 5 litres' },
  { title: 'Leather sandals with a buckle' },
  { title: 'Toaster for four slices' },
  { title: 'Spade with ash handle' },
  { title: 'Laces, 120 cm, waxed' },
  { title: 'Down coat, ankle length' },
  { title: 'Set of three pots and a pan' },
  { title: 'Bird bath made of stone' },
];

export async function seedLabelTree(
  prisma: PrismaClient,
  orgId: string,
  people: { annotators: string[] },
) {
  const template = BUILTIN_TEMPLATES.find((t) => t.ref === 'app-product-categories')!;
  const { schema, instructions } = template.setup;
  const start = Date.now() - 40 * HOUR;
  const project = await prisma.project.create({
    data: {
      orgId,
      name: 'Product categories',
      description: 'Put products into a tree of categories, level by level.',
      instructions,
      kind: 'TEXT_CLASSIFICATION',
      schema,
      status: 'ACTIVE',
      overlap: 2,
      reviewRequired: false,
      timeLimitMinutes: 5,
      payMode: 'PER_TASK',
      rateCents: RATE_CENTS,
      members: { create: people.annotators.map((userId) => ({ userId })) },
    },
  });
  const batch = await prisma.batch.create({
    data: { projectId: project.id, name: 'Products without a category', format: 'CSV' },
  });
  for (const [i, { title, picked = [], gold }] of ROWS.entries()) {
    const answers = picked.map((label) => ({ labels: [label] }));
    const goldAnswer = gold ? { labels: [gold] } : null;
    const merged = !gold && answers.length > 0 ? consensus(schema, answers) : null;
    const assignments = answers.map((answer, who) => {
      const submittedAt = new Date(start + (i + who * 5) * HOUR);
      return {
        projectId: project.id,
        userId: people.annotators[who],
        status: 'SUBMITTED',
        claimedAt: new Date(submittedAt.getTime() - 30_000),
        expiresAt: new Date(submittedAt.getTime() + 5 * 60_000),
        submittedAt,
        activeSeconds: 9 + ((i * 7 + who * 4) % 20),
        rateCents: RATE_CENTS,
        payMode: 'PER_TASK',
        payableAt: submittedAt,
        answer,
        reviewStatus: 'NOT_REQUIRED',
        goldScore: goldAnswer && scoreAgainstGold(schema, answer, goldAnswer),
      } satisfies Prisma.AssignmentUncheckedCreateWithoutTaskInput;
    });
    await prisma.task.create({
      data: {
        projectId: project.id,
        batchId: batch.id,
        externalId: `product-${i + 1}`,
        position: i + 1,
        data: { id: `product-${i + 1}`, title },
        ...(goldAnswer ? { isGold: true, goldAnswer } : {}),
        ...(merged
          ? {
              status: 'COMPLETE',
              completedAt: assignments.at(-1)!.submittedAt,
              consensus: (merged.answer ?? undefined) as Prisma.InputJsonValue | undefined,
              agreement: merged.agreement,
            }
          : {}),
        assignments: { create: assignments },
      },
    });
  }
}
