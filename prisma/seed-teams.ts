import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * Two teams, a few tags, and two batches that are not for everyone, on the
 * news project (one answer per task) and on the street pictures (two):
 *
 * - "Medical news" is for the team "Medical readers" and for whoever has the tag
 *   "medical", which works;
 * - "Night pictures" is for one person by name while every task needs two
 *   answers, so the dashboard and the batch say that it cannot be finished.
 */
export async function seedTeams(
  prisma: PrismaClient,
  orgId: string,
  people: { annotators: string[] },
) {
  const [ana, ben, chen] = people.annotators;
  const team = await prisma.team.create({
    data: {
      orgId,
      name: 'Medical readers',
      members: { create: [{ userId: ana }, { userId: ben }] },
    },
  });
  await prisma.team.create({
    data: { orgId, name: 'Night shift', members: { create: [{ userId: chen }] } },
  });

  const news = await prisma.project.findFirst({ where: { orgId, kind: 'NER' } });
  if (news) {
    const tags: Array<[string, string[]]> = [
      [ana, ['french', 'medical']],
      [chen, ['medical']],
    ];
    for (const [userId, list] of tags) {
      await prisma.projectMember.updateMany({
        where: { projectId: news.id, userId },
        data: { tags: list },
      });
    }
    await addBatch(prisma, news.id, 'Medical news', MEDICAL, {
      audienceTags: ['medical'],
      teams: { create: [{ teamId: team.id }] },
    });
  }

  const scenes = await prisma.project.findFirst({ where: { orgId, kind: 'IMAGE_CLASSIFICATION' } });
  const picture = scenes && (await prisma.task.findFirst({ where: { projectId: scenes.id } }));
  if (scenes && picture) {
    const image = (picture.data as { image_url: string }).image_url;
    const rows = ['night-1', 'night-2'].map((id) => ({ id, image_url: image }));
    await addBatch(prisma, scenes.id, 'Night pictures', rows, {
      people: { create: [{ userId: chen }] },
    });
  }
}

const MEDICAL = [
  { id: 'med-1', text: 'The Brightwater Clinic in Stockholm opened a new trial ward.' },
  { id: 'med-2', text: 'Dr Imani Clarke will lead the vaccine study at Lagos General.' },
  { id: 'med-3', text: 'Nurses in Porto asked the health ministry for more staff.' },
];

async function addBatch(
  prisma: PrismaClient,
  projectId: string,
  name: string,
  rows: Array<{ id: string } & Record<string, unknown>>,
  audience: Partial<Prisma.BatchCreateWithoutProjectInput>,
) {
  const last = await prisma.task.aggregate({ where: { projectId }, _max: { position: true } });
  const start = (last._max.position ?? 0) + 1;
  await prisma.batch.create({
    data: {
      project: { connect: { id: projectId } },
      name,
      format: 'JSONL',
      audience: 'CHOSEN',
      ...audience,
      tasks: {
        create: rows.map((row, i) => ({
          project: { connect: { id: projectId } },
          externalId: row.id,
          position: start + i,
          data: row as Prisma.InputJsonValue,
        })),
      },
    },
  });
}
