/**
 * Two model runs of the sentiment project, uploaded the way the app takes
 * them: an older model and a newer one that is better, but not everywhere. A
 * few lines of the older one's file are no good, as happens.
 */
import type { PrismaClient } from '@prisma/client';

import { createRun, MODEL_RUN_JOB, modelRunJob } from '../app/models/model-runs.server';

const LABELS = ['positive', 'neutral', 'negative'];

export async function seedModelRuns(
  prisma: PrismaClient,
  projectId: string,
  manager: { id: string },
) {
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
  const tasks = await prisma.task.findMany({
    where: { projectId, isGold: false, isQualification: false },
    orderBy: { position: 'asc' },
    select: { id: true, consensus: true },
  });
  if (tasks.length < 10) return;

  const upload = async (name: string, note: string, lines: object[]) => {
    const made = await createRun(project, manager, {
      name,
      note,
      target: { scope: 'PROJECT' },
      fileName: `${name}.jsonl`,
      requestKey: `demo:${name}`,
      bytes: new TextEncoder().encode(lines.map((line) => JSON.stringify(line)).join('\n')),
    });
    if (!made.ok) throw new Error(made.error);
    // here and now, and not a second time by an app that runs on this database
    await prisma.job.deleteMany({
      where: { kind: MODEL_RUN_JOB, payload: { equals: { runId: made.id } } },
    });
    await modelRunJob.run(
      { runId: made.id },
      {
        job: { id: 'seed', attempts: 1, maxAttempts: 1 },
        now: () => new Date(),
        holds: async () => true,
      },
    );
  };

  /** What a model says: the result, but for some of the tasks that have one. */
  const answers = (mistakes: Record<number, 1 | 2>) => {
    let finished = 0;
    return tasks.map((task) => {
      const result = (task.consensus as { labels?: string[] } | null)?.labels?.[0];
      const at = Math.max(0, LABELS.indexOf(result ?? 'neutral'));
      const off = result === undefined ? 0 : (mistakes[finished++] ?? 0);
      return { task_id: task.id, prediction: LABELS[(at + off) % LABELS.length] };
    });
  };
  await upload('sentiment-small', 'The model in use today.', [
    ...answers({ 0: 1, 2: 1, 5: 2, 8: 1 }),
    { task_id: 'not-a-task', prediction: 'positive' },
    { task_id: tasks[0].id, prediction: 'negative' },
  ]);
  await upload(
    'sentiment-large',
    'Trained on the first delivery.',
    // misses less, but one that the small one gets right
    answers({ 2: 1, 6: 2 }).slice(0, -2),
  );
}
