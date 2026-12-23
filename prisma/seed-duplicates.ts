import { Prisma, type PrismaClient } from '@prisma/client';

import { contentHasher } from '../app/domain/content-hash';
import { parseTaskSchema } from '../app/domain/task-schema';

/**
 * The hash of what each task shows, which an import writes with the task: with
 * it, importing a row of the demo data again is noticed at once.
 */
export async function seedContentHashes(prisma: PrismaClient, orgId: string) {
  const projects = await prisma.project.findMany({
    where: { orgId },
    select: {
      schema: true,
      tasks: {
        where: { isGold: false, isQualification: false },
        select: { id: true, data: true },
      },
    },
  });
  for (const { schema, tasks } of projects) {
    const parsed = parseTaskSchema(schema);
    const hasher = parsed.ok ? contentHasher(parsed.schema) : null;
    if (!hasher || tasks.length === 0) continue;
    const made = tasks.map(
      (task) => Prisma.sql`(${task.id}, ${hasher.hash(task.data as Record<string, unknown>)})`,
    );
    await prisma.$executeRaw`
      UPDATE "Task" t SET "contentHash" = made.hash
      FROM (VALUES ${Prisma.join(made)}) AS made(id, hash)
      WHERE t.id = made.id`;
  }
}
