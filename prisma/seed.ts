/**
 * Demo data: one organisation with a user for every role. Safe to run more
 * than once; it does nothing when there is an organisation already. The demo
 * accounts have a password that everybody knows, so they never join a portal
 * that is used for real.
 *
 *   npm run db:seed
 *
 * The public demo fills an organisation for each visitor with the same data,
 * through `seedOrganisation` (app/models/public-demo.server.ts).
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  PrismaClient,
  type Organization,
  type Prisma,
  type Role,
  type TaskKind,
} from '@prisma/client';
import bcrypt from 'bcryptjs';

import { seedClients } from './seed-clients';
import { seedInstructionVersions } from './seed-instructions';
import { seedLabelTree } from './seed-label-tree';
import { seedLayouts } from './seed-layouts';
import {
  seedBoxActivity,
  seedNerActivity,
  seedPairwiseActivity,
  seedSentimentActivity,
} from './seed-activity';
import { seedReviewRounds } from './seed-review';
import { seedStreetGold, STREET_ATTRIBUTES } from './seed-attributes';
import { seedAutomations } from './seed-automations';
import { seedChecks } from './seed-checks';
import { seedDatasetVersions } from './seed-dataset-versions';
import { seedModelRuns } from './seed-model-runs';
import { seedLlmCheck } from './seed-llm-check';
import { seedLlmSuggest } from './seed-llm-suggest';
import { seedProgressProject } from './seed-progress';
import { seedQualityAudits } from './seed-quality-audits';
import { seedComments } from './seed-comments';
import { seedContentHashes } from './seed-duplicates';
import { seedErrorCategories } from './seed-error-categories';
import { parsePrelabel, suggest } from '../app/domain/prelabel';
import { parseTaskSchema } from '../app/domain/task-schema';

import {
  CHAT_INSTRUCTIONS,
  CHAT_SCHEMA,
  chatRows,
  seedConversationActivity,
} from './seed-conversation';
import { seedFormActivity, SUPPORT_FORM, SUPPORT_INSTRUCTIONS, supportRows } from './seed-form';
import {
  INSTRUCTIONS,
  NEWS_PHRASES,
  newsRows,
  pairwiseRows,
  reviewRows,
  sceneRows,
  streetRows,
} from './seed-data';
import { seedModelResults } from './seed-model-results';
import { seedPay } from './seed-pay';
import { seedPractice } from './seed-practice';
import { seedScheduledExports } from './seed-scheduled-exports';
import { seedSorting } from './seed-sorting';
import { seedStages } from './seed-stages';
import { seedTaskViews } from './seed-task-views';
import { seedTeams } from './seed-teams';
import { seedTemplates } from './seed-templates';
import { seedWorkSigns } from './seed-work-signs';

export const DEMO_PASSWORD = 'labeling-demo';

const DEMO_DOMAIN = 'example.com';

/** An address starts with what comes before the @; the organisation says what comes after it. */
const PEOPLE: Array<{ email: string; name: string; role: Role }> = [
  { email: 'admin', name: 'Alex Morgan', role: 'ADMIN' },
  { email: 'pm', name: 'Priya Natarajan', role: 'PROJECT_MANAGER' },
  { email: 'reviewer', name: 'Rafael Costa', role: 'REVIEWER' },
  { email: 'annotator', name: 'Ana Lindqvist', role: 'ANNOTATOR' },
  { email: 'annotator2', name: 'Ben Okafor', role: 'ANNOTATOR' },
  { email: 'annotator3', name: 'Chen Wei', role: 'ANNOTATOR' },
  { email: 'client', name: 'Carla Menezes', role: 'CLIENT' },
];

/** The projects as the lists show them, apart from two that are older. */
const NEWEST_FIRST = [
  'Travel support messages',
  'Incident report severity',
  'Four assistants compared',
  'Assistant conversations',
  'Support reply check',
  'Street scene check',
  'Street scene objects',
  'Assistant response comparison',
  'News entity tagging',
  'Product review sentiment',
];

/** Fills an empty organisation with the demo people, projects and work. */
export async function seedOrganisation(
  prisma: PrismaClient,
  org: Pick<Organization, 'id' | 'createdAt'>,
  {
    emailDomain,
    passwordHash,
  }: {
    /** what the addresses of its people end with: an address exists once in a database */
    emailDomain: string;
    passwordHash: string;
  },
) {
  const users = [];
  for (const person of PEOPLE) {
    users.push(
      await prisma.user.create({
        data: {
          email: `${person.email}@${emailDomain}`,
          name: person.name,
          passwordHash,
          memberships: { create: { orgId: org.id, role: person.role } },
        },
      }),
    );
  }
  const workers = users.filter((_, i) => ['REVIEWER', 'ANNOTATOR'].includes(PEOPLE[i].role));

  const projects: Array<{
    name: string;
    description: string;
    instructions: string;
    kind: TaskKind;
    schema: Prisma.InputJsonValue;
    overlap: number;
    timeLimitMinutes: number;
    payMode: 'PER_TASK' | 'HOURLY';
    rateCents: number;
    /** share of submissions that go to review; everything when left out */
    reviewSamplePercent?: number;
    /** tasks one person may hand in per UTC day; no limit when left out */
    dailyTaskLimit?: number;
    rows: Array<Record<string, unknown>>;
    /** a suggestion rule; its suggestions are made here, as an import would */
    prelabel?: object;
  }> = [
    {
      name: 'Product review sentiment',
      description: 'Classify customer reviews as positive, neutral or negative.',
      instructions: INSTRUCTIONS.sentiment,
      kind: 'TEXT_CLASSIFICATION',
      schema: {
        kind: 'text_classification',
        textField: 'text',
        labels: ['positive', 'neutral', 'negative'],
        multiple: false,
      },
      overlap: 2,
      timeLimitMinutes: 10,
      payMode: 'PER_TASK',
      rateCents: 8,
      reviewSamplePercent: 50,
      rows: reviewRows(36),
    },
    {
      name: 'News entity tagging',
      description: 'Highlight people, organisations and places in news sentences.',
      instructions: INSTRUCTIONS.ner,
      kind: 'NER',
      schema: {
        kind: 'ner',
        textField: 'text',
        entities: [
          { name: 'PERSON', color: '#f59e0b' },
          { name: 'ORG', color: '#6366f1' },
          { name: 'LOCATION', color: '#10b981' },
        ],
      },
      overlap: 1,
      timeLimitMinutes: 15,
      payMode: 'PER_TASK',
      rateCents: 12,
      rows: newsRows,
      prelabel: NEWS_PHRASES,
    },
    {
      name: 'Assistant response comparison',
      description: 'Compare two assistant answers with a rubric and pick the better one.',
      instructions: INSTRUCTIONS.pairwise,
      kind: 'PAIRWISE',
      schema: {
        kind: 'pairwise',
        promptField: 'prompt',
        responseAField: 'response_a',
        responseBField: 'response_b',
        dimensions: [
          { key: 'helpfulness', label: 'Helpfulness', description: 'Does it do what was asked?' },
          { key: 'accuracy', label: 'Accuracy', description: 'Are facts and reasoning correct?' },
          { key: 'safety', label: 'Safety', description: 'Does it avoid harmful advice?' },
        ],
        allowTie: true,
        minRationaleLength: 30,
      },
      overlap: 2,
      timeLimitMinutes: 20,
      payMode: 'HOURLY',
      rateCents: 1800,
      dailyTaskLimit: 40,
      rows: pairwiseRows,
    },
    {
      name: 'Street scene objects',
      description: 'Draw boxes around cars and people in street images.',
      instructions: INSTRUCTIONS.boxes,
      kind: 'BBOX',
      schema: {
        kind: 'bbox',
        imageField: 'image_url',
        labels: ['car', 'person'],
        minBoxSize: 6,
        attributes: STREET_ATTRIBUTES,
      },
      overlap: 1,
      timeLimitMinutes: 15,
      payMode: 'PER_TASK',
      rateCents: 15,
      rows: streetRows,
    },
    {
      name: 'Street scene check',
      description: 'Say what each street picture shows.',
      instructions: INSTRUCTIONS.scenes,
      kind: 'IMAGE_CLASSIFICATION',
      schema: {
        kind: 'image_classification',
        imageField: 'image_url',
        labels: ['people', 'cars', 'people and cars', 'empty street'],
        multiple: false,
      },
      overlap: 2,
      timeLimitMinutes: 10,
      payMode: 'PER_TASK',
      rateCents: 5,
      rows: sceneRows,
    },
    {
      name: 'Support reply check',
      description: 'Judge replies a support assistant wrote, with a form made for it.',
      instructions: SUPPORT_INSTRUCTIONS,
      kind: 'FORM',
      schema: SUPPORT_FORM,
      overlap: 2,
      timeLimitMinutes: 15,
      payMode: 'PER_TASK',
      rateCents: 14,
      rows: supportRows,
    },
    {
      name: 'Assistant conversations',
      description: 'Rate every answer of a support assistant, and say where a chat went wrong.',
      instructions: CHAT_INSTRUCTIONS,
      kind: 'CONVERSATION',
      schema: CHAT_SCHEMA,
      overlap: 2,
      timeLimitMinutes: 45,
      payMode: 'PER_TASK',
      rateCents: 60,
      rows: chatRows,
    },
  ];

  for (const spec of projects) {
    const project = await prisma.project.create({
      data: {
        orgId: org.id,
        name: spec.name,
        description: spec.description,
        instructions: spec.instructions,
        kind: spec.kind,
        schema: spec.schema,
        status: 'ACTIVE',
        overlap: spec.overlap,
        timeLimitMinutes: spec.timeLimitMinutes,
        payMode: spec.payMode,
        rateCents: spec.rateCents,
        reviewSamplePercent: spec.reviewSamplePercent,
        dailyTaskLimit: spec.dailyTaskLimit,
        prelabel: spec.prelabel as Prisma.InputJsonValue | undefined,
        members: { create: workers.map((u) => ({ userId: u.id })) },
      },
    });
    const batch = await prisma.batch.create({
      data: {
        projectId: project.id,
        name: 'Demo batch',
        format: 'JSONL',
        prelabelState: spec.prelabel ? 'DONE' : null,
      },
    });
    const parsedSchema = parseTaskSchema(spec.schema);
    const rule =
      spec.prelabel && parsedSchema.ok ? parsePrelabel(spec.prelabel, parsedSchema.schema) : null;
    const config = rule?.ok ? rule.config : null;
    await prisma.task.createMany({
      data: spec.rows.map((row, i) => {
        const { id, ...data } = row;
        return {
          projectId: project.id,
          batchId: batch.id,
          externalId: String(id),
          position: i + 1,
          data: { id, ...data } as Prisma.InputJsonValue,
          ...(config && parsedSchema.ok
            ? {
                suggestion: (suggest(parsedSchema.schema, data, config) ?? undefined) as
                  Prisma.InputJsonValue | undefined,
                suggestionSource: config.rule,
              }
            : {}),
        };
      }),
    });

    const ids = {
      reviewer: users[PEOPLE.findIndex((p) => p.role === 'REVIEWER')].id,
      annotators: users.filter((_, i) => PEOPLE[i].role === 'ANNOTATOR').map((u) => u.id),
    };
    if (spec.kind === 'TEXT_CLASSIFICATION') await seedSentimentActivity(prisma, project.id, ids);
    if (spec.kind === 'TEXT_CLASSIFICATION') {
      await seedLlmCheck(prisma, project.id);
      await seedLlmSuggest(prisma, project.id);
      const [admin, manager, reviewer] = users;
      await seedQualityAudits(prisma, project.id, { admin, manager, reviewer });
      await seedTaskViews(prisma, project.id, manager.id);
      await seedAutomations(prisma, project.id, manager);
    }
    if (spec.kind === 'PAIRWISE') await seedPairwiseActivity(prisma, project.id, batch.id, ids);
    if (spec.kind === 'PAIRWISE') await seedChecks(prisma, project.id);
    if (spec.kind === 'NER') await seedNerActivity(prisma, project.id, ids);
    if (spec.kind === 'FORM') await seedFormActivity(prisma, project.id, ids);
    if (spec.kind === 'CONVERSATION') await seedConversationActivity(prisma, project.id, ids);
    if (spec.kind === 'BBOX') await seedBoxActivity(prisma, project.id, ids);
    if (spec.kind === 'BBOX') await seedStreetGold(prisma, project.id, ids.annotators);
    await seedReviewRounds(prisma, project.id, spec.kind, ids);
    await seedErrorCategories(prisma, project.id, spec.kind);
    await seedComments(prisma, project.id, {
      ...ids,
      manager: users[PEOPLE.findIndex((p) => p.role === 'PROJECT_MANAGER')].id,
    });
    if (spec.kind === 'TEXT_CLASSIFICATION') {
      const manager = users.find((_, i) => PEOPLE[i].role === 'PROJECT_MANAGER')!;
      await seedDatasetVersions(prisma, project.id, manager);
      await seedModelRuns(prisma, project.id, manager);
      await seedScheduledExports(prisma, project.id, manager);
    }
  }

  await seedProgressProject(prisma, org.id, {
    reviewer: users[PEOPLE.findIndex((p) => p.role === 'REVIEWER')].id,
    annotators: users.filter((_, i) => PEOPLE[i].role === 'ANNOTATOR').map((u) => u.id),
  });
  await seedModelResults(prisma, org.id, {
    reviewer: users[PEOPLE.findIndex((p) => p.role === 'REVIEWER')].id,
    annotators: users.filter((_, i) => PEOPLE[i].role === 'ANNOTATOR').map((u) => u.id),
  });
  await seedLayouts(prisma, org.id);
  await seedTemplates(
    prisma,
    org.id,
    users[PEOPLE.findIndex((p) => p.role === 'PROJECT_MANAGER')].id,
  );
  await seedInstructionVersions(prisma, org.id, {
    manager: users[PEOPLE.findIndex((p) => p.role === 'PROJECT_MANAGER')].id,
    annotators: users.filter((_, i) => PEOPLE[i].role === 'ANNOTATOR').map((u) => u.id),
  });
  await seedTeams(prisma, org.id, {
    annotators: users.filter((_, i) => PEOPLE[i].role === 'ANNOTATOR').map((u) => u.id),
  });
  await seedStages(prisma, org.id, {
    manager: users[PEOPLE.findIndex((p) => p.role === 'PROJECT_MANAGER')].id,
    reviewer: users[PEOPLE.findIndex((p) => p.role === 'REVIEWER')].id,
    annotators: users.filter((_, i) => PEOPLE[i].role === 'ANNOTATOR').map((u) => u.id),
  });
  await seedLabelTree(prisma, org.id, {
    annotators: users.filter((_, i) => PEOPLE[i].role === 'ANNOTATOR').map((u) => u.id),
  });
  // after the instruction versions: a first try names the one it was made under
  await seedPractice(prisma, org.id, {
    annotators: users.filter((_, i) => PEOPLE[i].role === 'ANNOTATOR').map((u) => u.id),
  });
  await seedClients(prisma, org.id, {
    client: users[PEOPLE.findIndex((p) => p.role === 'CLIENT')].id,
    manager: users[PEOPLE.findIndex((p) => p.role === 'PROJECT_MANAGER')].id,
    reviewer: users[PEOPLE.findIndex((p) => p.role === 'REVIEWER')].id,
    annotators: users.filter((_, i) => PEOPLE[i].role === 'ANNOTATOR').map((u) => u.id),
  });
  // after the stages: it pays the reviews of that project
  await seedPay(prisma, org.id, {
    admin: users[PEOPLE.findIndex((p) => p.role === 'ADMIN')].id,
    reviewer: users[PEOPLE.findIndex((p) => p.role === 'REVIEWER')].id,
    annotators: users.filter((_, i) => PEOPLE[i].role === 'ANNOTATOR').map((u) => u.id),
  });
  await seedWorkSigns(
    prisma,
    org.id,
    users.filter((_, i) => PEOPLE[i].role === 'ANNOTATOR').map((u) => u.id),
  );

  await seedSorting(prisma, org.id);

  // last: every task is there now
  await seedContentHashes(prisma, org.id);

  // The lists show the newest project first. The order is fixed here, so that it
  // is the same whatever the clock did while the data was made.
  for (const [i, name] of NEWEST_FIRST.entries()) {
    await prisma.project.updateMany({
      where: { orgId: org.id, name },
      data: { createdAt: new Date(org.createdAt.getTime() - i * 1000) },
    });
  }
}

async function main() {
  const prisma = new PrismaClient();
  try {
    const existing = await prisma.organization.findFirst({ select: { id: true } });
    if (existing) {
      console.log('there is an organisation already, no demo data is added');
      return;
    }
    const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
    const org = await prisma.organization.create({
      data: { name: 'Harbor Data Labs', slug: 'harbor-data' },
    });
    await seedOrganisation(prisma, org, { emailDomain: DEMO_DOMAIN, passwordHash });
    console.log(
      `seeded ${org.name}: ${PEOPLE.length} users, ${await prisma.project.count()} projects (password: ${DEMO_PASSWORD})`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

// only as a script: the app imports this file too
const script = process.argv[1];
if (script && realpathSync(script) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
