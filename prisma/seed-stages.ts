/**
 * A demo project with two review stages: the reviewers look at everything
 * first, and a manager at half of what they let through. There is work in
 * every place it can be: waiting in either stage, returned to the first,
 * sent back to the annotator, and accepted.
 */
import type { Prisma, PrismaClient, ReviewDecision, ReviewStatus } from '@prisma/client';

import type { ReviewStage } from '../app/domain/review-stages';
import type { TaskSchema } from '../app/domain/task-schema';

const HOUR = 3600_000;
const RATE_CENTS = 12;

const SCHEMA = {
  kind: 'text_classification',
  textField: 'text',
  labels: ['minor', 'serious', 'critical'],
  multiple: false,
} satisfies TaskSchema;

const FIRST: ReviewStage = {
  key: 'first',
  name: 'First review',
  who: { kind: 'reviewers' },
  share: 100,
  sendBack: 'annotator',
};
const EXPERT: ReviewStage = {
  key: 'expert',
  name: 'Safety expert',
  who: { kind: 'managers' },
  share: 50,
  sendBack: 'previous',
};

const INSTRUCTIONS = `# Severity of incident reports

Say how severe each incident **could have been**, not how it happened to end.

- **minor**: nobody could have been hurt
- **serious**: somebody could have been hurt
- **critical**: somebody could have died
`;

type Step = {
  by: 'reviewer' | 'manager';
  decision: ReviewDecision;
  score: number;
  note?: string;
  corrected?: string;
};
type Row = {
  text: string;
  /** what the annotator said; without it nobody has labeled the report */
  label?: string;
  steps?: Step[];
  /** where the steps left it; waiting in the first stage without them */
  status?: ReviewStatus;
  stage?: string;
};

const pass: Step = { by: 'reviewer', decision: 'APPROVE', score: 4 };

const ROWS: Row[] = [
  {
    text: 'A pallet fell from the second shelf into an aisle that was closed at the time.',
    label: 'serious',
    steps: [pass, { by: 'manager', decision: 'APPROVE', score: 5 }],
    status: 'APPROVED',
  },
  {
    text: 'The coffee machine in the canteen leaked over the counter.',
    label: 'minor',
    steps: [pass],
    status: 'APPROVED',
  },
  {
    text: 'A forklift reversed without its warning sound and stopped a step away from a driver.',
    label: 'serious',
    steps: [
      pass,
      {
        by: 'manager',
        decision: 'RETURN',
        score: 2,
        note: 'A forklift that hits a person can kill. Please look at the rule for “critical” again.',
      },
    ],
    status: 'PENDING',
    stage: FIRST.key,
  },
  {
    text: 'A worker cut a finger on a box knife and went on working with a plaster.',
    label: 'minor',
    steps: [
      {
        by: 'reviewer',
        decision: 'FIX',
        score: 3,
        note: 'He was hurt, so it is at least serious.',
        corrected: 'serious',
      },
    ],
    status: 'PENDING',
    stage: EXPERT.key,
  },
  {
    text: 'The emergency exit behind the loading dock was blocked by empty crates for a day.',
    label: 'critical',
    steps: [pass],
    status: 'PENDING',
    stage: EXPERT.key,
  },
  {
    text: 'A light tube in the stairwell flickers.',
    label: 'serious',
    steps: [
      {
        by: 'reviewer',
        decision: 'SEND_BACK',
        score: 2,
        note: 'The other lights work. What could happen here?',
      },
    ],
    status: 'SENT_BACK',
    stage: FIRST.key,
  },
  { text: 'Oil on the workshop floor was found during the evening round.', label: 'serious' },
  { text: 'The guard of the saw was taken off and not put back.', label: 'critical' },
  { text: 'A visitor went into the yard without a safety vest.', label: 'minor' },
  { text: 'A ladder slipped while somebody was standing on the third step.' },
  { text: 'The printer in the shift office ran out of toner.' },
  { text: 'A gas alarm went off and was silenced without a check.' },
  { text: 'A trolley rolled down the ramp and hit a parked car.' },
  { text: 'The first-aid box on the upper floor was empty.' },
];

export async function seedStages(
  prisma: PrismaClient,
  orgId: string,
  people: { manager: string; reviewer: string; annotators: string[] },
) {
  const start = Date.now() - 50 * HOUR;
  const project = await prisma.project.create({
    data: {
      orgId,
      name: 'Incident report severity',
      description: 'Say how severe an incident could have been. Reviewed in two stages.',
      instructions: INSTRUCTIONS,
      kind: 'TEXT_CLASSIFICATION',
      schema: SCHEMA,
      status: 'ACTIVE',
      overlap: 1,
      timeLimitMinutes: 10,
      payMode: 'PER_TASK',
      rateCents: RATE_CENTS,
      reviewStages: [FIRST, EXPERT],
      members: {
        create: [people.reviewer, ...people.annotators].map((userId) => ({ userId })),
      },
    },
  });
  const batch = await prisma.batch.create({
    data: { projectId: project.id, name: 'Reports of the last quarter', format: 'CSV' },
  });
  for (const [i, row] of ROWS.entries()) {
    const submittedAt = new Date(start + i * HOUR);
    const steps = row.steps ?? [];
    // a day after it was handed in, and the next stage some hours later
    const decidedAt = (n: number) => new Date(submittedAt.getTime() + (24 + n * 5) * HOUR);
    const status = row.status ?? 'PENDING';
    const accepted = status === 'APPROVED';
    const lastAt = steps.length > 0 ? decidedAt(steps.length - 1) : null;
    const answer = row.label ? { labels: [row.label] } : null;
    const assignment: Prisma.AssignmentUncheckedCreateWithoutTaskInput | null = answer && {
      projectId: project.id,
      userId: people.annotators[i % people.annotators.length],
      status: 'SUBMITTED',
      claimedAt: new Date(submittedAt.getTime() - 60_000),
      expiresAt: new Date(submittedAt.getTime() + 9 * 60_000),
      submittedAt,
      activeSeconds: 25 + ((i * 7) % 30),
      rateCents: RATE_CENTS,
      payMode: 'PER_TASK',
      answer,
      reviewStatus: status,
      reviewStage: accepted ? null : (row.stage ?? FIRST.key),
      reviewedAt: status === 'PENDING' ? null : lastAt,
      payableAt: accepted ? lastAt : null,
      reviews: {
        create: steps.map((step, n) => {
          const stage = step.by === 'reviewer' ? FIRST : EXPERT;
          return {
            reviewerId: people[step.by],
            decision: step.decision,
            qaScore: step.score,
            feedback: step.note ?? '',
            correctedAnswer: step.corrected ? { labels: [step.corrected] } : undefined,
            answer,
            stage: stage.key,
            stageName: stage.name,
            createdAt: decidedAt(n),
          };
        }),
      },
    };
    await prisma.task.create({
      data: {
        projectId: project.id,
        batchId: batch.id,
        externalId: `incident-${i + 1}`,
        position: i + 1,
        data: { id: `incident-${i + 1}`, text: row.text },
        ...(accepted && answer
          ? { status: 'COMPLETE', completedAt: lastAt, consensus: answer }
          : {}),
        ...(assignment ? { assignments: { create: assignment } } : {}),
      },
    });
  }
}
