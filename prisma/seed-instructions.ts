/**
 * Versions of the instructions in the demo: version 1 for every project, and
 * for the first one an earlier text, a change people had to confirm and a
 * small fix after it. Nobody is waiting, so every demo annotator can start.
 */
import type { PrismaClient } from '@prisma/client';

const DAY = 24 * 3600_000;

/** The first half of the text: what there was before the rest was added. */
function earlier(text: string): string {
  const lines = text.trimEnd().split('\n');
  return lines.slice(0, Math.max(1, Math.ceil(lines.length / 2))).join('\n');
}

export async function seedInstructionVersions(
  prisma: PrismaClient,
  orgId: string,
  people: { manager: string; annotators: string[] },
) {
  const projects = await prisma.project.findMany({
    where: { orgId, instructionVersions: { none: {} } },
    orderBy: { createdAt: 'asc' },
  });
  const told = projects.find((p) => p.kind === 'TEXT_CLASSIFICATION' && p.instructions.trim());
  for (const project of projects) {
    if (project.id === told?.id) continue;
    await prisma.instructionVersion.create({
      data: {
        projectId: project.id,
        number: 1,
        text: project.instructions,
        createdById: people.manager,
        createdAt: project.createdAt,
      },
    });
  }
  if (!told) return;

  const now = Date.now();
  const at = (days: number) => new Date(now - days * DAY);
  const texts = [
    { text: earlier(told.instructions), note: '', mustConfirm: false, createdAt: at(30) },
    {
      text: `${told.instructions.trimEnd()}\n\nWhen in dout, choose by the last sentence.`,
      note: 'Each topic now says what belongs to it',
      mustConfirm: true,
      createdAt: at(12),
    },
    {
      text: `${told.instructions.trimEnd()}\n\nWhen in doubt, choose by the last sentence.`,
      note: 'Fixed a typo',
      mustConfirm: false,
      createdAt: at(6),
    },
  ];
  for (const [i, version] of texts.entries()) {
    await prisma.instructionVersion.create({
      data: {
        projectId: told.id,
        number: i + 1,
        createdById: people.manager,
        ...version,
        // everyone read the big change; the first of them also the fix
        reads: {
          create:
            i === 1
              ? people.annotators.map((userId) => ({ userId, readAt: at(11) }))
              : i === 2
                ? people.annotators.slice(0, 1).map((userId) => ({ userId, readAt: at(5) }))
                : [],
        },
      },
    });
  }
  await prisma.project.update({
    where: { id: told.id },
    data: { instructions: texts[2].text, instructionsUpdatedAt: texts[2].createdAt },
  });

  // the version each piece of work was made under, by its own dates
  const versionAt = (date: Date) =>
    texts.reduce((last, version, i) => (version.createdAt <= date ? i + 1 : last), 1);
  const work = await prisma.assignment.findMany({
    where: { projectId: told.id },
    select: { id: true, claimedAt: true, submittedAt: true },
  });
  for (const a of work) {
    await prisma.assignment.update({
      where: { id: a.id },
      data: {
        instructionsAtClaim: versionAt(a.claimedAt),
        instructionsAtHandIn: a.submittedAt ? versionAt(a.submittedAt) : null,
      },
    });
  }
}
