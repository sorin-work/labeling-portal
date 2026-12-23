/**
 * Completes the tasks of batches, for a test of the Python client that waits
 * for them: the API leaves labeling to people. Only for the database of these
 * tests, which `run.ts` names in DATABASE_URL.
 *
 *   npx tsx tests/python/finish-batch.ts <batch id>...
 */
import { PrismaClient } from '@prisma/client';

import { readTestDatabase } from '../browser/database';

const { url } = readTestDatabase(process.env.DATABASE_URL ?? '');
const prisma = new PrismaClient({ datasourceUrl: url });
const done = await prisma.task.updateMany({
  where: { batchId: { in: process.argv.slice(2) }, status: 'OPEN' },
  data: { status: 'COMPLETE', completedAt: new Date() },
});
await prisma.$disconnect();
if (done.count === 0) {
  console.error('No open tasks in batches with these ids.');
  process.exitCode = 1;
}
